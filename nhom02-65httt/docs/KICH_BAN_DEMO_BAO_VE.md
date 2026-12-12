# Kịch Bản Demo Bảo Vệ & Số Liệu Nghiệm Thu — Nhóm 02 (65HTTT)

**Đề tài:** Hệ thống ERP Smart Pricing đa kênh tích hợp AI & BI  
**Môi trường chạy chuẩn:** `docker compose up -d --build` tại `nhom02-65httt/`  
**Địa chỉ truy cập:**
- Web ERP & Superset BI nhúng: `http://localhost:5173`
- Backend Swagger API: `http://localhost:8000/docs`
- Apache Superset độc lập: `http://localhost:8088` (`admin` / `admin`)

---

## 1. Bảng số liệu nghiệm thu thực tế (Live PostgreSQL & Mô hình)

### 1.1. Quy mô kho dữ liệu ERP & Lịch sử giao dịch
| Thành phần dữ liệu | Số lượng thực tế | Ghi chú nguồn |
|---|---:|---|
| Danh mục sản phẩm (`products`) | **65 SKU** | 6 ngành hàng công nghệ, đầy đủ `cost_components` & `inventory` |
| Nhà cung cấp (`suppliers`) | **5** | Kèm báo giá nhập ưu tiên (`supplier_products`) |
| Kênh bán (`sales_channels`) & Mapping (`channel_products`) | **4 kênh / 260 mapping** | Shopee, Lazada, Website / Other, TikTok Shop (đủ 65 SKU/kênh) |
| Giao dịch bán hàng lịch sử (`sales_records`) | **34.149** | Làm sạch từ UCI / E-commerce Retail, đồng bộ vào `vw_bi_sales_profitability` |
| Dữ liệu giá đối thủ thật (`competitor_prices`) | **45.462** | Phủ **65/65 SKU** từ **1.266** đối thủ/shop across 4 kênh |
| Chuỗi lịch sử giá thị trường (`competitor_price_history`) | **61.948** | Đồng bộ đầy đủ qua `vw_bi_competitor_price_history` |

### 1.2. Phân bố dữ liệu thị trường thật theo sàn sau chuẩn hóa (`process_market_data.py`)
| Kênh (`marketplace_code`) | Khớp tự động (`AUTO_MATCHED`) | Chờ duyệt tay (`NEEDS_REVIEW`) | Ngoài danh mục (`REJECTED`) | Tổng bản ghi |
|---|---:|---:|---:|---:|
| **SHOPEE** (`user_chrome_extension`, `lichsugia`, `giarevn`) | **3.564** *(711 outlier · 169 sale ảo)* | **85** | **19.132** | **22.781** *(65/65 SKU)* |
| **WEBSITE** (CellphoneS, VNShop, Phong Vũ & 25 nhà bán lẻ VN) | **469** *(100 outlier · 10 sale ảo)* | **7** | **21.109** | **21.585** *(63/65 SKU)* |
| **TIKI** (`tiki_open_api`) | **176** *(24 outlier · 3 sale ảo)* | **0** | **875** | **1.051** *(47/65 SKU)* |
| **LAZADA** (`lazada_direct_pdp`) | **40** *(7 outlier · 0 sale ảo)* | **0** | **5** | **45** *(32/65 SKU)* |
| **Tổng cộng** | **4.249** *(65/65 SKU)* | **92** | **41.121** *(0 outlier giả)* | **45.462** |

### 1.3. Kết quả đối chiếu mô hình AI (`model_runs` `v2.0.0` — Causal Per-SKU Features, Time-based Split 80/20)
| Mô hình | Thuật toán | Tập huấn luyện (`train`) | Tập kiểm thử (`test`) | MAE | RMSE |
|---|---|---:|---:|---:|---:|
| **DemandLinearBaseline** | `LINEAR_REGRESSION` | 27.319 | 6.830 | 24,2183 | 47,1000 |
| **DemandXGBoost** | `XGBOOST` | 27.319 | 6.830 | **17,1832** *(giảm ~29,0%)* | **39,3946** *(giảm ~16,4%)* |

### 1.4. Kết quả định giá, phê duyệt & đồng bộ đa kênh
- **Đề xuất giá (`price_recommendations` / `vw_bi_pricing_strategy_performance`):** **32** đề xuất (`SHOPEE`: 14 · `WEBSITE`: 12 · `LAZADA`: 6).
- **Lịch sử thực thi (`price_sync_logs`):** **8** tác vụ (`Thành công`: **6** across Shopee/Lazada/Website chế độ `SIMULATED`, `Đang chờ`: **1**, `Thất bại`: **1** `SIMULATED_TIMEOUT` minh họa kiểm soát lỗi).
- **Lịch sử phê duyệt & kiểm toán:** `price_approvals = 8`, `audit_logs = 22`.

---

## 2. Kịch bản Demo trực tiếp (5–7 phút)

### Phút 0:00 – 1:00 | Tổng quan bài toán & Dữ liệu thật đa kênh
1. Mở Web tại `http://localhost:5173/login`, đăng nhập tài khoản **`analyst@erp.demo`** / **`demo1234`**.
2. Tại **Tổng quan** (`/dashboard`):
   - Giới thiệu nhanh KPI thực tế (`Tổng doanh thu ~1.002 tỷ ₫`, `Tổng lợi nhuận ròng ~152 tỷ ₫`, cảnh báo tồn thấp & đề xuất chờ duyệt).
   - Nhấn mạnh kiến trúc thu thập 3 lớp: **Chrome Extension (Price Clipper v1.5.2)** bắt dữ liệu Shopee thật từ trình duyệt người dùng + **28 nguồn API/Cửa hàng bán lẻ VN** (`CellphoneS GraphQL`, `VNShop Teko`, `Phong Vũ`, `Lazada Direct PDP`, `Tiki API`, `LichSuGia`, v.v.).

### Phút 1:00 – 2:30 | Quản trị ERP & Chuẩn hóa dữ liệu đối thủ
1. Mở **Sản phẩm / SKU** (`/products`) và click vào 1 SKU (ví dụ `LOGI-M185` hoặc `AKKO-3087`) để trình bày cấu trúc **giá vốn cấu thành (`CostComponent`)**, **tồn kho (`Inventory`)** và **listing đa kênh (`ChannelProduct`)**.
2. Mở **Dữ liệu thu thập** (`/competitor-prices/collected`):
   - Chỉ ra **45.462 bản ghi thật** trải đều 4 kênh (`SHOPEE`, `WEBSITE`, `TIKI`, `LAZADA`).
   - Lọc theo trạng thái `AUTO_MATCHED` (`4.249` bản ghi khớp **65/65 SKU**), `NEEDS_REVIEW` (chỉ còn `92` bản ghi gần khớp do đã tách `41.121` bản ghi ngoài danh mục sang `REJECTED`).
   - Minh họa cờ **Sale ảo $\ge 50\%$** (`fake_sale_warning`) và **Ngoại lệ giá (`is_outlier`)** khi giá đối thủ lệch khỏi dải `[0,55; 1,65] × trung vị SKU`.

### Phút 2:30 – 4:30 | Luồng Smart Pricing AI → What-If Digital Twin → Phê duyệt RBAC → Simulator Sync
1. Mở **Mô hình AI & What-If** (`/pricing/ai-lab`):
   - Trình bày bảng đối chiếu **`DemandXGBoost` (`MAE = 17,1832 · RMSE = 39,3946`)** vượt trội **`DemandLinearBaseline` (`MAE = 24,2183 · RMSE = 47,1000`)** trên tập kiểm thử theo thời gian (`9` đặc trưng causal theo từng SKU/kênh), biểu đồ **Digital Twin What-If** (điều chỉnh độ co giãn giá & tìm giá tối ưu lợi nhuận), và bảng **Closed-Loop**.
2. Vào **Chạy định giá** (`/pricing/run`):
   - Chọn 1 SKU (ví dụ `LOGI-M331` hoặc `SONY-CH520`) và chọn kênh **Lazada** hoặc **Shopee**.
   - Bấm **Xem trước đầu vào** để trình bày cách hệ thống tính tự động **giá sàn $P_{\min} = \frac{\text{Unit Cost}}{1 - f - m_{\min}}$**, lấy trung vị đối thủ thật cùng kênh (đã lọc bỏ `outlier`, `sale ảo` & `NEEDS_REVIEW`) và dự báo nhu cầu từ **XGBoost**.
   - Chạy chế độ **`ML_ASSISTED`**, xem phần giải thích (4 chốt chặn an toàn + biên lợi nhuận kỳ vọng) và bấm **Gửi duyệt** (`PENDING_APPROVAL`).
3. Đăng xuất `analyst@erp.demo` → đăng nhập **`manager@erp.demo`** / **`demo1234`** (minh họa kiểm soát **RBAC**: người đề xuất không tự duyệt):
   - Vào **Đề xuất giá** (`/pricing/recommendations`), mở đề xuất vừa tạo, bấm **Duyệt đề xuất** (có thể điều chỉnh giá $\ge P_{\min}$) → kích hoạt tác vụ đồng bộ nền.
   - Chuyển sang **Lịch sử thực thi** (`/automation/runs`) để xem log **`SIMULATED` / `Thành công`** trên cả **Shopee, Lazada, Website** cùng **Nhật ký hoạt động** (`/settings/audit-logs`).

### Phút 4:30 – 6:30 | Phân tích kinh doanh trên 3 Dashboard Apache Superset BI nhúng
1. Quay lại **Tổng quan** (`/dashboard`) và chuyển sang tab **Apache Superset BI (Toàn khung)**.
2. Chuyển lần lượt 3 dashboard tiếng Việt có dấu chạy trực tiếp trên Star Schema views (`dim_*`, `fact_*`, `vw_bi_*`):
   - **1. Lợi nhuận & Biên:** Tổng doanh thu, lợi nhuận ròng, xu hướng theo ngày, lợi nhuận theo kênh bán & danh mục.
   - **2. Đối thủ & Lịch sử giá:** Số tin đăng đối thủ theo sàn (`SHOPEE`, `WEBSITE`, `TIKI`, `LAZADA`), biến động giá theo ngày trên `61.948` điểm lịch sử, bảng cảnh báo sale ảo.
   - **3. Hiệu quả định giá:** Phân bố đề xuất theo chiến lược & trạng thái, bảng đối chiếu hiệu quả duyệt và đồng bộ giá.

---

## 3. Đối chiếu tiêu chí nghiệm thu (`docs/kiem_thu_he_thong.md`)
- [x] **ERP & RBAC:** Đủ 5 vai trò phân quyền, ràng buộc khóa ngoại 18 bảng PostgreSQL + Alembic `0001`→`0005`.
- [x] **Rule Engine & AI:** Kiểm soát giá sàn $P_{\min}$, chặn dưới giá hòa vốn, ghi nhận `MAE`/`RMSE` (`LinearRegression` vs `XGBoost`) vào `model_runs`.
- [x] **Phê duyệt & Kiểm toán:** Tách quyền Đề xuất / Phê duyệt, lưu đầy đủ `price_approvals`, `price_sync_logs`, `audit_logs`.
- [x] **Kiểm thử tự động:** Backend `ruff check` sạch + **`129 passed`** (`pytest -q`); Frontend `tsc --noEmit` + **`11 passed` Vitest** + `vite build` pass (`2.053` modules); E2E trình duyệt + 3 dashboard Superset BI verified.
