# ERP Smart Pricing — Chrome Extension (Price Clipper)

Extension Chrome (Manifest V3) giúp người dùng **duyệt sản phẩm đúng danh mục trên Shopee, TikTok Shop và Lazada bằng chính trình duyệt & tài khoản thật của mình**, tự động đọc thông tin giá/lượt bán đang hiển thị trên trang và đồng bộ thẳng về FastAPI ERP (`/api/v1/crawler/ingest-cdp`).

- **Không can thiệp chống bot, không vượt CAPTCHA, không click tự động**: Extension chỉ đọc thụ động dữ liệu đang hiển thị cho người dùng (DOM / JSON-LD / dữ liệu công khai trên trang) tương tự các tiện ích so sánh giá (BeeCost / LichSuGia / Keepa).

## Cài đặt trong 30 giây

1. Khởi động hệ thống backend trước (theo `README.md` ở thư mục gốc nhóm):
   ```bash
   docker compose up -d
   ```
2. Mở Google Chrome (dùng **chính profile thường ngày** của bạn), truy cập:
   `chrome://extensions`
3. Bật **Developer mode** (góc trên bên phải).
4. Bấm **Load unpacked** và chọn thư mục:
   `nhom02-65httt/src/extension`

## Cách sử dụng

1. Bấm biểu tượng **ERP Price Clipper** trên thanh công cụ Chrome.
2. Đăng nhập nhanh với tài khoản demo (`admin@erp.demo` / `demo1234`, API `http://localhost:8000/api/v1`) để Extension tự tải **65 SKU gợi ý** từ ERP.
3. Trong tab **Gợi ý tìm kiếm**:
   - Lọc theo danh mục (`Chuột`, `Bàn phím`, `Tai nghe & Loa`, `Sạc & Pin`, `Lưu trữ & Mạng`, `Phụ kiện`) hoặc bấm **"Mở SKU tiếp theo chưa duyệt"** để mở tab tìm kiếm đúng từ khóa trên **Shopee / TikTok Shop / Lazada**.
4. Cuộn xem sản phẩm như người dùng bình thường:
   - Extension tự bắt các sản phẩm hiển thị trên trang, gắn badge số lượng và (khi bật **Auto-Sync**) tự động đẩy từng đợt 50 sản phẩm về `/api/v1/crawler/ingest-cdp` kèm tự động ghép SKU bằng `RapidFuzz`.
5. (Tùy chọn) Bấm **"Xuất JSON"** ở tab **Dữ liệu đã bắt**, sau đó chạy lệnh sau để gộp dữ liệu vào snapshot dùng chung cho cả nhóm (`real_market_crawl.json.gz`):
   ```bash
   cd nhom02-65httt/src/backend
   python -m app.scripts.merge_extension_capture path/to/erp-extension-capture.json
   ```
