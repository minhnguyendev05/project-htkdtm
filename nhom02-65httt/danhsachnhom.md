# Danh Sách Nhóm Và Phân Công Nhiệm Vụ

## 1. Thông Tin Chung

- **Tên nhóm:** nhom02-65httt
- **Tên lớp học phần:** Hệ thống kinh doanh thông minh
- **Tên đề tài:** Hệ thống ERP Smart Pricing đa kênh tích hợp AI & BI
- **Giảng viên hướng dẫn:** TS. Đỗ Oanh Cường

---

## 2. Danh Sách Thành Viên

| STT | Họ và Tên | Mã Sinh Viên | Lớp Sinh Hoạt | Vai Trò | Nhiệm Vụ Phân Công | Tỷ Lệ Đóng Góp (%) | Email |
| :-: | :--- | :-: | :-: | :--- | :--- | :-: | :--- |
| 1 | Nguyễn Anh Minh | 2351160537 | 65HTTT | Nhóm trưởng / System Architect & Backend Integration Lead | Thiết kế kiến trúc tổng thể ERP–AI–BI, cấu hình Docker Compose 7 dịch vụ, xây dựng FastAPI lõi (JWT, phân quyền RBAC), Schema 18 bảng ORM & Alembic, Star Schema OLAP views (`views_bi.sql`), API ERP CRUD & quản trị (`users`, `channels`, `executions`, `audit-logs`, `dashboard`), Marketplace Adapter/Simulator, phát triển Chrome Extension (`Price Clipper v1.5.2`), trực tiếp thu thập, làm sạch, chuẩn hóa và đóng gói bộ dữ liệu thị trường thật đa sàn (Shopee, Lazada, Tiki, Website bán lẻ — 45.462 bản ghi giá đối thủ phủ 65/65 SKU và 34.149 giao dịch bán hàng thực tế UCI), điều phối review/merge PR và tích hợp cuối kỳ | 100% | 2351160537@e.tlu.edu.vn |
| 2 | Lê Minh Tú | 2351160562 | 65HTTT | AI / ML & Smart Pricing Backend Engineer | Tiền xử lý dữ liệu ERP & lịch sử giá, thiết kế đặc trưng nhân quả, cài đặt công thức giá sàn $P_{\min}$, Rule Engine (4 chốt chặn & Explainability), huấn luyện và đánh giá Linear Regression vs XGBoost (Time-based Split, MAE/RMSE, bảng `model_runs`), mô phỏng Digital Twin What-If & đánh giá Closed-Loop, phát triển API Smart Pricing & Approval (`pricing-rules`, `pricing/preview`, `pricing/run`, `recommendations`, `approve/reject`) và viết unit/API test phân hệ AI Pricing | 100% | 2351160562@e.tlu.edu.vn |
| 3 | Nghiêm Xuân Trường | 2351160561 | 65HTTT | Data Crawler, Market Intelligence & Scheduler Engineer | Kế thừa và chuẩn hóa 5-Adapter Crawler (`market_data/`), thuật toán khớp nối SKU (RapidFuzz + phát hiện sale ảo & ngoại lệ giá), phát triển API Competitor & Crawler (`competitors`, `competitor-prices`, `/crawler/run`, `/crawler/ingest-cdp`, duyệt `NEEDS_REVIEW`), cấu hình lịch chạy định kỳ Celery Beat, xây dựng lớp BI views nền (`0003_market_data_bi_views`, `DASHBOARD_GUIDE.md`), lập kế hoạch kiểm thử (`kiem_thu_he_thong.md`) và kiểm thử tích hợp/E2E | 100% | 2351160561@e.tlu.edu.vn |
| 4 | Trần Đức Trung | 2251162191 | 64HTTT1 | ERP Data & Seed Developer | Tham gia rà soát schema bảng ERP, xây dựng bộ dữ liệu mẫu danh mục sản phẩm công nghệ (SKU, nhà cung cấp, giá vốn, tồn kho), viết script khởi tạo dữ liệu danh mục ERP và unit test (`seed_erp.py`, `test_seed_erp.py`), hỗ trợ kiểm tra dữ liệu và hoàn thiện tài liệu nhóm | 75% | 2251162191@e.tlu.edu.vn |
| 5 | Nguyễn Thị Yên | 2351160567 | 65HTTT | Frontend & BI Visualization Lead | Xây dựng toàn bộ giao diện React + TypeScript + Tailwind CSS (`src/frontend/`) cho mọi phân hệ (ERP, Đối thủ, Đề xuất giá, AI Lab, Phê duyệt, Quy tắc, Thực thi, Quản trị), thiết kế & hoàn thiện 3 Dashboard Apache Superset (Lợi nhuận & Biên, Đối thủ & Lịch sử giá, Hiệu quả định giá) trên Star Schema views, tích hợp nhúng trực tiếp Apache Superset & biểu đồ điều hành vào Web Frontend, đối chiếu số liệu hiển thị BI, xây dựng thư viện tiện ích (`src/lib/`) và kiểm thử đơn vị Frontend (Vitest) | 100% | 2351160567@e.tlu.edu.vn |

---

## 3. Cấu Trúc Mã Nguồn Trong Thư Mục Nhóm

```text
nhom02-65httt/
├── danhsachnhom.md       # Tệp tin thông tin nhóm
├── README.md             # Hướng dẫn cài đặt và chạy mã nguồn của nhóm
├── docs/                 # Tài liệu phân tích, thiết kế, báo cáo đồ án
│   ├── BaoCao_ERP_Smart_Pricing.docx     # Báo cáo đồ án chính thức
│   ├── Slide_BaoVe_ERP_Smart_Pricing.pdf # Slide thuyết trình bảo vệ đồ án
│   ├── decuong_doan.docx                 # Đề cương bài tập lớn
│   ├── kiem_thu_he_thong.md              # Kế hoạch & kịch bản kiểm thử hệ thống
│   └── KICH_BAN_DEMO_BAO_VE.md           # Kịch bản trình diễn bảo vệ đồ án
└── src/                  # Mã nguồn của dự án
    ├── backend/
    ├── frontend/
    ├── extension/        # Chrome Extension thu thập dữ liệu thật (Price Clipper v1.5.2)
    └── database/
```

---

## 4. Hướng Dẫn Cài Đặt Và Thực Thi Mã Nguồn

### 4.1. Môi trường yêu cầu

- Hệ điều hành: Windows 10/11, Ubuntu 22.04
- Nền tảng thực thi: Node.js >= 18.x, Python >= 3.10
- Cơ sở dữ liệu: PostgreSQL 15
- Dịch vụ phụ trợ: Redis, Celery, Apache Superset
- Triển khai: Docker Compose

### 4.2. Các bước cài đặt và khởi chạy

1. Bước 1: Tại `nhom02-65httt/`, sao chép `.env.example` thành `.env` và cấu hình tham số PostgreSQL, Redis, `JWT_SECRET_KEY`, `SEED_DEFAULT_PASSWORD`.
2. Bước 2: Khởi chạy hạ tầng và backend bằng Docker Compose:
   `docker compose up -d --build postgres redis backend celery_worker celery_beat`
3. Bước 3: Tự động migrate & nạp đầy đủ dữ liệu thật và tài khoản mẫu (nếu chạy thủ công ngoài entrypoint):
   `docker compose exec backend python -m app.scripts.seed_demo_data`
4. Bước 4: Xem chi tiết quy trình phát triển và chạy local trong `CONTRIBUTING.md` và `src/backend/README.md`.

---

## 5. Tiến Độ Và Cột Mốc Hiện Tại

| Cột mốc | Nội dung | Trạng thái |
| :--- | :--- | :--- |
| Phân tích đề tài | Xác định phạm vi ERP, AI, BI và quy trình smart pricing | Hoàn thành |
| Thiết kế dữ liệu | Schema 18 bảng PostgreSQL, views Star Schema và script seed 65 SKU + dữ liệu thật 45k | Hoàn thành |
| Thu thập & chuẩn hóa | Crawler đa nguồn + Chrome Extension v1.5.2, khớp nối SKU & cảnh báo sale ảo/outlier | Hoàn thành |
| Mô hình AI & Rule Engine | Linear Regression vs XGBoost (`model_runs`), giá sàn $P_{\min}$, 4 chốt chặn & phê duyệt | Hoàn thành |
| Giao diện & đồng bộ | React + TypeScript đầy đủ phân hệ ERP, Smart Pricing, Approval & Celery Simulator | Hoàn thành |
| Tích hợp BI & kiểm thử | 3 Dashboard Apache Superset tiếng Việt có dấu nhúng trực tiếp + 129 backend tests & 11 frontend unit tests (Vitest) | Hoàn thành |
