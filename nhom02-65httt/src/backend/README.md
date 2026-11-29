# Backend API — ERP Smart Pricing (FastAPI)

Dịch vụ backend lõi sử dụng FastAPI, SQLAlchemy 2.0, Alembic, PostgreSQL 15, Celery & Redis.

## 1. Chạy cục bộ (Local Development)

Yêu cầu Python >= 3.12 (tương thích Python 3.13).

```powershell
cd nhom02-65httt\src\backend
python -m venv .venv
.venv\Scripts\pip install -r requirements-dev.txt
```

Chạy kiểm thử tự động và kiểm tra lint (không cần PostgreSQL nhờ SQLite in-memory):

```powershell
.venv\Scripts\python -m pytest -q
.venv\Scripts\python -m ruff check .
```

Khi kết nối tới PostgreSQL cục bộ hoặc container:

```powershell
# Đảm bảo đã có biến môi trường DATABASE_URL, JWT_SECRET_KEY, SEED_DEFAULT_PASSWORD
.venv\Scripts\python -m alembic upgrade head
.venv\Scripts\python -m app.scripts.seed_demo_data
.venv\Scripts\uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Tài liệu Swagger UI: `http://localhost:8000/docs`.

## 2. Chạy qua Docker Compose (Đầy đủ 7 dịch vụ)

Tại thư mục `nhom02-65httt/`:

```bash
cp .env.example .env   # Tuỳ chọn; nếu bỏ qua, Compose dùng giá trị dev mặc định
docker compose up -d --build
```

Container `backend` tự động chạy `alembic upgrade head` và `python -m app.scripts.seed_demo_data` khi khởi động; container `superset` tự chạy `bootstrap_superset.py` sau khi backend healthy để khởi tạo 3 dashboard BI.

## 3. Quy ước API (Contract với Frontend)

Mọi endpoint dưới prefix `/api/v1` tuân thủ thống nhất:

- **Envelope thành công:**
  ```json
  { "data": { ... }, "meta": null }
  ```
  Với danh sách phân trang, `meta` có dạng `{"page": 1, "pageSize": 20, "total": 42, "totalPages": 3}` (tham số query: `page`, `pageSize` tối đa 100).
- **Envelope lỗi:**
  ```json
  {
    "error": {
      "code": "VALIDATION_ERROR",
      "message": "Thông báo tiếng Việt ngắn gọn",
      "details": [{ "field": "email", "message": "..." }]
    }
  }
  ```
  Các mã lỗi chuẩn: `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409), `VALIDATION_ERROR` (422), `RATE_LIMITED` (429), `PROVIDER_UNAVAILABLE` (503), `INTERNAL_ERROR` (500).
- **Định dạng dữ liệu:**
  - Key JSON dùng `camelCase` bằng cách kế thừa `ApiModel` (`app/schemas/common.py`).
  - Không ẩn trường có giá trị `null` (ví dụ `lastLoginAt: null` luôn được giữ nguyên).
  - Các trường tiền tệ sử dụng `NUMERIC(15, 2)` ở DB và xuất dạng **decimal string** trong JSON để tránh sai số dấu phẩy động.
- **Phân quyền RBAC:** Dùng `Depends(require_permission(Permission.<KEY>))` hoặc `require_any_permission(...)` từ `app/api/deps.py`. Giữ đồng bộ `Role` và `Permission` trong `app/core/rbac.py` với `frontend/src/lib/rbac.ts`.

## 4. Mở rộng module cho thành viên

- **Thêm Model & Migration (Trung):**
  1. Tạo model mới kế thừa `Base` (`app/db/base.py`) trong `app/models/`.
  2. Import model đó vào `app/models/__init__.py`.
  3. Tạo migration mới trong `alembic/versions/` (`alembic revision --autogenerate -m "..."` hoặc viết tay), không sửa migration đã merge.
- **Thêm Router API:**
  1. Tạo file endpoint trong `app/api/v1/endpoints/` dùng `Envelope[...]`, `ApiModel`, và `require_permission(...)`.
  2. Đăng ký router vào `app/api/v1/router.py`.
- **Sử dụng Marketplace Adapter (Trường):**
  ```python
  from decimal import Decimal
  from app.integrations.marketplace import PriceUpdateRequest, get_adapter

  adapter = get_adapter("SHOPEE", mode="SIMULATED")
  result = adapter.update_price(
      PriceUpdateRequest(
          channel_code="SHOPEE",
          external_listing_id="1592328943",
          external_sku="M185-BLK",
          new_price=Decimal("199000.00"),
          previous_price=Decimal("219000.00"),
          idempotency_key="rec-123-attempt-1",
      )
  )
  ```
  Khi triển khai Seller Partner API thật cho một kênh, dùng `register_adapter(channel_code, "LIVE", factory)`.

## 5. Schema 18 bảng & Các API đã sẵn sàng

- **Schema & Migrations:** Toàn bộ 18 bảng (ERP lõi, kênh bán, dữ liệu đối thủ, Smart Pricing, phê duyệt, đồng bộ giá, ML runs, `audit_logs`) đã được khai báo trong `app/models/` (`erp.py`, `market.py`, `pricing.py`, `audit_log.py`, `user.py`), migration `alembic/versions/0002_erp_smart_pricing_schema.py` và file SQL tham chiếu tại [../database/schema.sql](../database/schema.sql).
- **Endpoints hiện có dưới `/api/v1`:**
  - `GET /health`
  - `POST /auth/login`, `GET /auth/me`
  - `GET /users`, `POST /users`, `PATCH /users/{user_id}`
  - `GET /audit-logs` (`AUDIT_READ`)
  - `GET/POST /categories`, `PATCH /categories/{category_id}`
  - `GET/POST /suppliers`, `PATCH /suppliers/{supplier_id}`
  - `GET/POST /products`, `GET/PATCH /products/{product_id}`, `PATCH /products/{product_id}/costs`
  - `GET /inventory`, `PATCH /inventory/{product_id}`
  - `GET /channels`, `GET /channel-fees`, `POST /channels/{channel_id}/test-connection`, `GET/POST /channel-listings`, `PATCH /channel-listings/{listing_id}`
  - `GET /dashboard` (`BI_READ`)
  - `GET /competitors`, `GET /competitor-prices`, `GET /competitor-prices/{competitor_price_id}/history` (`COMPETITOR_READ`)
  - `POST /crawler/run`, `POST /crawler/ingest-cdp`, `POST /competitor-prices/{competitor_price_id}/review` (`COMPETITOR_WRITE`)
  - `GET/POST /pricing-rules`, `GET/PATCH /pricing-rules/{rule_id}`, `POST /pricing-rules/{rule_id}/status`
  - `POST /pricing/preview`, `POST /pricing/run`, `POST /pricing/simulate`, `GET /pricing/evaluations`
  - `GET /pricing/model-runs`, `POST /pricing/model-runs/train`, `GET /pricing/model-runs/summary`
  - `GET /recommendations`, `GET /recommendations/{id}`, `POST /recommendations/{id}/{submit|approve|reject}`
  - `GET /executions`, `POST /executions`, `POST /executions/from-recommendation/{recommendation_id}`, `POST /executions/{execution_id}/retry`, `POST /executions/{execution_id}/cancel`

- **Celery tasks:**
  - `app.worker.tasks.execute_price_sync_task(execution_id)` thực thi tác vụ `QUEUED` qua `MarketplaceAdapter`.
  - `market_data.tasks.crawl_and_store_task` thu thập, chuẩn hóa và ghi `competitor_prices` cùng `competitor_price_history`.
  - `market_data.tasks.crawl_active_products_task` được Celery Beat chạy hằng ngày lúc 02:00 giờ Việt Nam; yêu cầu ít nhất 60 SKU ACTIVE và crawl tối đa 100 SKU trên Tiki.
- **Crawler đa nền tảng (`app/crawler/`):** Khung Mode A/B/C và dữ liệu mẫu kiểm chứng; xem [app/crawler/README.md](app/crawler/README.md) và `requirements-crawler.txt`. Dùng `/api/v1/crawler/run` để gọi adapter tích hợp trong `market_data/`.
- **Cảnh báo sale sâu:** `fake_sale_warning` được bật khi giá tham chiếu hợp lệ cho thấy mức giảm từ 50% trở lên. Đây là cờ để người dùng kiểm tra, không kết luận gian lận; schema chuẩn không lưu lịch sử giá gốc/discount riêng.
- **BI:** Migration `0003_market_data_bi_views.py` tạo các view `vw_bi_sales_profitability`, `vw_bi_competitor_price_history` và `vw_bi_pricing_strategy_performance`. Cấu hình chart Superset xem [bi/DASHBOARD_GUIDE.md](bi/DASHBOARD_GUIDE.md).

### Nạp snapshot hoặc crawl 60–100 SKU vào PostgreSQL

Sau khi PostgreSQL đã chạy và `alembic upgrade head` đã tạo schema 18 bảng,
chạy trong thư mục backend:

```powershell
# Nạp toàn bộ snapshot CSV vào competitor_prices và competitor_price_history
.\.venv\Scripts\python.exe -m market_data.load_postgres ..\..\datasets\competitor-prices-vnd.csv

# Crawl sản phẩm ERP ACTIVE trên Tiki; mặc định yêu cầu ít nhất 60 SKU
.\.venv\Scripts\python.exe -m market_data.load_postgres --crawl-active-products --limit 100 --min-products 60
```

Chế độ crawl lấy SKU từ bảng `products`; nó dừng có thông báo nếu chưa có đủ
sản phẩm ACTIVE. Mỗi SKU dùng tên ERP làm từ khóa Tiki, giới hạn 20 kết quả,
nghỉ ngẫu nhiên 2–4 giây giữa các yêu cầu và commit từng SKU để giữ tiến độ
nếu một yêu cầu mạng thất bại. Không cần Redis cho lệnh CLI này.

### Nạp dữ liệu từ Chrome CDP

Collector CDP có thể gửi structured records sau khi crawl URL hoặc lắng nghe tab
đang mở. Cấu hình endpoint và JWT của người dùng có quyền `COMPETITOR_WRITE`
trong biến môi trường (không ghi token vào file theo dõi Git), sau đó chạy:

```powershell
$env:CRAWLER_CDP_INGEST_URL = "http://127.0.0.1:8000/api/v1/crawler/ingest-cdp"
$env:CRAWLER_CDP_INGEST_TOKEN = "<JWT>"
.\.venv\Scripts\python.exe -m app.crawler.chrome_cdp_collector --url "https://shopee.vn/"
```

Hoặc truyền `--ingest-url` và giữ token trong `CRAWLER_CDP_INGEST_TOKEN`.
Endpoint chỉ nhận dữ liệu cấu trúc, không nhận URL để máy chủ đi crawl; các
record không có mã sản phẩm, tên hoặc giá sẽ được tính vào `rowsSkipped`.
