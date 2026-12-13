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
1. Chạy Alembic migrations (`0001` → `0005`: 18 bảng OLTP + 3 view BI `vw_bi_*` + 7 view Star Schema `dim_*`/`fact_*` + `shop_rating`).
2. Nạp idempotent dữ liệu thật & demo (`python -m app.scripts.seed_demo_data`): 5 tài khoản RBAC, 4 kênh bán, 65 SKU công nghệ thật + giá vốn/tồn kho/`34.149` giao dịch bán hàng, snapshot thị trường thật [real_market_crawl.json.gz](src/backend/data/real_market_crawl.json.gz) (`45.383` tin đăng gốc / `45.462` bản ghi trên DB live phủ `65/65` SKU across **Shopee, Website bán lẻ VN, Tiki, Lazada** + `61.948` điểm lịch sử giá), 5 quy tắc định giá, đối chiếu ML (`DemandLinearBaseline` vs `DemandXGBoost`), đề xuất đa kênh (`32` bản ghi trên Shopee/Website/Lazada) và nhật ký đồng bộ Simulator.
3. Khởi tạo tự động kết nối PostgreSQL, 10 datasets và **3 Dashboard Apache Superset tiếng Việt có dấu** (xem trực tiếp tại `:8088` hoặc **nhúng toàn khung ngay trong tab Tổng quan** trên Web `:5173`).

### Truy cập hệ thống & Tài khoản demo

- **Web Frontend (React + Superset BI nhúng):** `http://localhost:5173`
- **Backend API & Swagger Docs:** `http://localhost:8000/docs`
- **Apache Superset BI (độc lập):** `http://localhost:8088` (đăng nhập `admin` / `admin`)
- **Tài khoản ERP Demo (mật khẩu chung `demo1234`):**
  - Admin: `admin@erp.demo`
  - Manager (Duyệt giá): `manager@erp.demo`
  - Pricing Analyst (Chạy AI Pricing & Crawl): `analyst@erp.demo`
  - Inventory Staff (Sản phẩm & Kho): `inventory@erp.demo`
  - Viewer (Chỉ xem): `viewer@erp.demo`

### Kịch bản Demo đầu-cuối (cho Nhóm 02)

Xem kịch bản trình bày bảo vệ chi tiết 5–7 phút và bảng số liệu nghiệm thu tại [docs/KICH_BAN_DEMO_BAO_VE.md](docs/KICH_BAN_DEMO_BAO_VE.md).

1. Đăng nhập `analyst@erp.demo` trên Web (`5173`) → xem **Tổng quan** (KPI doanh thu `~1.002 tỷ ₫`, lợi nhuận ròng `~152 tỷ ₫`, chuyển tab **Apache Superset BI (Toàn khung)** để trình chiếu trực tiếp 3 dashboard: `1. Lợi nhuận & Biên`, `2. Đối thủ & Lịch sử giá`, `3. Hiệu quả định giá`).
2. Vào **Sản phẩm / SKU** (`65` SKU) và **Dữ liệu thu thập** (`45.462` bản ghi đa sàn: **Shopee 22.781 · Website 21.585 · Tiki 1.051 · Lazada 45**, lọc `AUTO_MATCHED`, `NEEDS_REVIEW`, cảnh báo sale ảo $\ge 50\%$ và outlier giá).
3. Vào **Mô hình AI & What-If** (`/pricing/ai-lab`) để xem đối chiếu `DemandXGBoost` (`MAE = 17.18 · RMSE = 39.39`) vs `DemandLinearBaseline` (`MAE = 24.22 · RMSE = 47.10`) và mô phỏng **Digital Twin What-If**; sau đó vào **Chạy định giá** (`/pricing/run`) chọn SKU + kênh (`Shopee`, `Lazada`, `Website / Other`) → kiểm tra **Xem trước đầu vào** → chạy chế độ `ML_ASSISTED` hoặc `RULE_BASED` → xem giải thích (`Pmin`, 4 chốt chặn) & gửi duyệt (`PENDING_APPROVAL`).
4. Đăng nhập `manager@erp.demo` → vào **Đề xuất giá** → mở chi tiết đề xuất → bấm **Duyệt đề xuất** → kiểm tra **Lịch sử thực thi** (`SUCCEEDED`, `SIMULATED` trên Shopee/Lazada/Website) và **Nhật ký hoạt động**.
5. Khi cần làm mới dữ liệu thị trường & chuẩn hóa lại DB:
   - Kéo toàn bộ public API + 28 cửa hàng/sàn (`CellphoneS`, `VNShop`, `Phong Vũ`, `UGREEN`, `Tin Học Ngôi Sao`, `Lazada Direct PDP`, `LichSuGia`...):
     `docker compose exec backend python -m app.scripts.crawl_real_market_data` (hoặc `--lazada-only` để chỉ kéo bổ sung Lazada).
   - Chuẩn hóa entity resolution, tách `NEEDS_REVIEW` vs `REJECTED`, tính lại outlier & chạy Smart Pricing đa kênh:
     `docker compose exec backend python -m app.scripts.process_market_data --run-pricing`
6. Thu thập bổ sung trực tiếp trên Shopee/Lazada bằng **Chrome Extension (`Price Clipper v1.5.2`)** trong `src/extension/`: bật Developer mode tại `chrome://extensions` → **Load unpacked** `nhom02-65httt/src/extension`, hỗ trợ tự cuộn, mở/đóng tab chi tiết nền, chạy hàng loạt 65 SKU có tạm dừng/chạy tiếp/lưu không giới hạn và đẩy về `/api/v1/crawler/ingest-cdp` (sau đó gộp snapshot bằng `python -m app.scripts.merge_extension_capture --from-db --sync-db`).

- Quy trình nhánh, PR và phân vùng thư mục: xem [CONTRIBUTING.md](CONTRIBUTING.md).
- Hướng dẫn chạy local, test và quy ước API: xem [src/backend/README.md](src/backend/README.md).
