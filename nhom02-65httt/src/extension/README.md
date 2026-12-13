# ERP Smart Pricing — Chrome Extension (Price Clipper v1.4)

Extension Chrome (Manifest V3) giúp người dùng **duyệt sản phẩm đúng danh mục trên Shopee, TikTok Shop và Lazada bằng chính trình duyệt & tài khoản thật của mình**, tự động đọc dữ liệu hiển thị/JSON tải sẵn trên trang và đồng bộ thẳng về FastAPI ERP (`/api/v1/crawler/ingest-cdp`).

- **Thu thập thụ động 60/60 + đa phân loại + shopRating:** Đọc đồng thời JSON tìm kiếm/chi tiết trang vừa tải (`page_bridge.js`) và fallback DOM/JSON-LD giới hạn đúng vùng PDP để lấy đủ **60/60 sản phẩm trên trang tìm kiếm** kèm `sold`, `rating`, `shopRating`, `shopName`, `brand`, khoảng giá và tự động tách **từng phân loại khác giá** khi mở trang chi tiết sản phẩm (PDP), đồng bộ an toàn không xung đột Auto-Sync.
- **Tự chạy thông minh & Loạt SKU (v1.4):**
  - **"Tự chạy tab này"**: tự cuộn mượt trang kết quả -> lọc các SP ưu tiên (khớp SKU ERP / có nhiều phân loại / thiếu tên shop, bỏ qua SP đã ghé) để tự mở tab SP ở chế độ nền, bắt xong tự đóng tab -> sang trang kế tiếp (`1..5` trang) -> tự đẩy về ERP.
  - **"Tự chạy loạt SKU"**: chạy lần lượt `3` / `5` / `10` / tất cả SKU chưa duyệt trên **cùng 1 tab tìm kiếm** (không mở tràn RAM), tự đánh dấu đã duyệt từng SKU và báo tiến độ trực tiếp ngay trên popup (vẫn chạy tiếp ở service worker dù bạn đóng popup).
- **Bảo vệ an toàn tuyệt đối:** Hỗ trợ cấu hình độ trễ (`2.5s–7s`) và giới hạn tab nền (`1–3` tab). Nếu phát hiện trang chuyển sang yêu cầu đăng nhập hoặc xác minh (CAPTCHA), hệ thống **tự động dừng ngay** để bạn tự thao tác trực tiếp trên trình duyệt — không bao giờ vượt hay giải CAPTCHA tự động.

## Cài đặt / Cập nhật nhanh

1. Đảm bảo backend Docker đang chạy:
   ```bash
   docker compose up -d
   ```
2. Mở Chrome → truy cập `chrome://extensions` → bật **Developer mode**.
3. - Lần đầu: bấm **Load unpacked** → chọn thư mục `nhom02-65httt/src/extension`.
   - Khi cập nhật từ v1.0 → v1.1: chỉ cần bấm nút **Reload (↻)** ngay trên thẻ **ERP Smart Pricing — Price Clipper**.

## Cách sử dụng

1. Bấm icon **ERP Price Clipper** → đăng nhập bằng `admin@erp.demo` / `demo1234` (API `http://localhost:8000/api/v1`) để tải **65 SKU gợi ý**.
2. Ở tab **Gợi ý tìm kiếm**, chọn sàn (`Shopee` / `TikTok Shop` / `Lazada`) và bấm **"Mở SKU tiếp theo chưa duyệt"**.
3. Cuộn xem trang kết quả bình thường — Extension tự bắt đủ thẻ hiển thị, tự nâng cấp bản ghi khi vào trang PDP có nhiều phân loại giá khác nhau, và tự đồng bộ về ERP khi bật **Auto-Sync**.
4. Nếu cần gom dữ liệu vào snapshot dùng chung của nhóm, bấm **Xuất JSON** rồi chạy:
   ```bash
   cd nhom02-65httt/src/backend
   python -m app.scripts.merge_extension_capture path/to/erp-extension-capture.json
   ```
