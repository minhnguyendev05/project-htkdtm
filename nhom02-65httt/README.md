# Nhóm 02 - 65HTTT

Đề tài: **Hệ thống ERP Smart Pricing đa kênh tích hợp AI & BI**
(Multi-channel Intelligent ERP & Dynamic Pricing System)

Thư mục mã nguồn, tài liệu và báo cáo của nhóm `nhom02-65httt`.

## Cấu trúc

- `danhsachnhom.md`: thông tin thành viên và phân công.
- `docs/`: đề cương, tài liệu và báo cáo đồ án.
- `src/`: mã nguồn dự án (`backend/`, `frontend/`, `database/`, `extension/`).

## Công nghệ dự kiến

React + Vite + Tailwind, FastAPI, PostgreSQL, Redis, Celery, Scikit-learn/XGBoost, Apache Superset, Docker Compose.

Hướng dẫn cài đặt và khởi chạy sẽ được bổ sung cùng mã nguồn của nhóm.

## Mục tiêu và phạm vi dự án

- Quản lý danh mục, sản phẩm, nhà cung cấp, tồn kho và kênh bán.
- Thu thập và chuẩn hóa dữ liệu giá lịch sử từ đa nguồn.
- Đề xuất giá bán dựa trên giá vốn, tồn kho, nhu cầu và quy tắc giá sàn.
- Kết nối chợ thương mại điện tử thông qua các adapter có thể mở rộng.
- Trình bày KPI, doanh thu và xu hướng giá trên dashboard BI.
- Hỗ trợ quy trình phê duyệt đề xuất giá trước khi áp dụng ra kênh bán.

## Quy trình xử lý smart pricing

1. ERP thu thập dữ liệu sản phẩm, tồn kho, giá vốn và lịch sử bán hàng.
2. Crawler/API đồng bộ dữ liệu giá tham chiếu từ các nguồn ngoài.
3. Dữ liệu được chuẩn hóa và khớp theo mã SKU.
4. Rule Engine tính giá sàn Pmin theo chính sách kinh doanh.
5. Mô hình dự báo nhu cầu và mô hình XGBoost hỗ trợ đề xuất giá.
6. Người dùng xem đề xuất, điều chỉnh nếu cần và gửi phê duyệt.
7. Giá đã duyệt được áp dụng vào kênh bán và theo dõi lại qua Superset.

## Khởi chạy nhanh toàn bộ 7 dịch vụ (1 lệnh)

```bash
cd nhom02-65httt
cp .env.example .env   # Tuỳ chọn: mặc định dev đã cấu hình sẵn nếu chưa tạo .env
docker compose up -d --build
```

Khi khởi chạy, hệ thống sẽ tự động:
1. Chạy Alembic migrations (`0001` → `0004`: 18 bảng OLTP + 3 view BI `vw_bi_*` + 7 view Star Schema `dim_*`/`fact_*`).
2. Nạp idempotent dữ liệu demo chuẩn (`python -m app.scripts.seed_demo_data`): 5 tài khoản RBAC, 4 kênh bán, 65 SKU công nghệ thật + giá vốn/tồn kho/lịch sử bán hàng, snapshot giá đối thủ & 30 ngày lịch sử giá, 5 quy tắc định giá, đối chiếu ML (`LinearRegression` vs `XGBoost`), đề xuất mẫu và nhật ký đồng bộ Simulator.
3. Khởi tạo tự động kết nối PostgreSQL, 10 datasets và **3 Dashboard Apache Superset**.

### Truy cập hệ thống & Tài khoản demo

- **Web Frontend (React):** `http://localhost:5173`
- **Backend API & Swagger Docs:** `http://localhost:8000/docs`
- **Apache Superset BI:** `http://localhost:8088` (đăng nhập `admin` / `admin`)
- **Tài khoản ERP Demo (mật khẩu chung `demo1234`):**
  - Admin: `admin@erp.demo`
  - Manager (Duyệt giá): `manager@erp.demo`
  - Pricing Analyst (Chạy AI Pricing & Crawl): `analyst@erp.demo`
  - Inventory Staff (Sản phẩm & Kho): `inventory@erp.demo`
  - Viewer (Chỉ xem): `viewer@erp.demo`

### Kịch bản Demo đầu-cuối (cho Minh & Tú)

1. Đăng nhập `analyst@erp.demo` trên Web (`5173`) → xem **Tổng quan** (KPI doanh thu, lợi nhuận, cảnh báo tồn thấp & chờ duyệt) → vào **Sản phẩm** (65 SKU) và **Dữ liệu đối thủ** (có bản ghi thật + cảnh báo sale ảo).
2. Vào **Chạy định giá** → chọn SKU + kênh → kiểm tra **Xem trước đầu vào** → chạy chế độ `ML_ASSISTED` hoặc `RULE_BASED` → xem giải thích & gửi duyệt (`PENDING_APPROVAL`).
3. Đăng nhập `manager@erp.demo` → vào **Đề xuất giá** → mở chi tiết đề xuất → bấm **Duyệt đề xuất** → bấm **Đồng bộ giá (Simulator)** → kiểm tra **Lịch sử thực thi** (`SUCCEEDED`, `SIMULATED`) và **Nhật ký kiểm toán**.
4. Mở Superset (`8088`) xem 3 dashboard: `1. Profitability & Margin Overview`, `2. Competitor & Price History`, `3. Pricing Strategy Performance`.
5. Nếu muốn quét thêm giá đối thủ live từ sàn ngoài:
   `docker compose exec backend python -m market_data.load_postgres --crawl-active-products --limit 100 --min-products 60`
6. Hoặc thu thập trực tiếp bằng **Chrome Extension (Price Clipper)** trên trình duyệt thật (`src/extension/`): bật Developer mode tại `chrome://extensions` → **Load unpacked** thư mục `nhom02-65httt/src/extension`, đăng nhập để gợi ý 65 SKU và lướt Shopee / TikTok Shop / Lazada bình thường (Extension tự đẩy về `/api/v1/crawler/ingest-cdp`, hoặc xuất JSON rồi chạy `python -m app.scripts.merge_extension_capture <file.json>`).

- Quy trình nhánh, PR và phân vùng thư mục: xem [CONTRIBUTING.md](CONTRIBUTING.md).
- Hướng dẫn chạy local, test và quy ước API: xem [src/backend/README.md](src/backend/README.md).
