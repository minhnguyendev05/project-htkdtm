# ERP Smart Pricing — Chrome Extension (Price Clipper v1.3)

Extension Chrome (Manifest V3) giúp người dùng **duyệt sản phẩm đúng danh mục trên Shopee, TikTok Shop và Lazada bằng chính trình duyệt & tài khoản thật của mình**, tự động đọc dữ liệu hiển thị/JSON tải sẵn trên trang và đồng bộ thẳng về FastAPI ERP (`/api/v1/crawler/ingest-cdp`).

- **Thu thập thụ động 60/60 + đa phân loại + shopRating (v1.3):** Đọc đồng thời JSON tìm kiếm/chi tiết trang vừa tải (`page_bridge.js`) và fallback DOM/JSON-LD giới hạn đúng vùng PDP để lấy đủ **60/60 sản phẩm trên trang tìm kiếm** kèm `sold`, `rating`, `shopRating`, `shopName`, `brand`, khoảng giá và tự động tách **từng phân loại khác giá** khi bạn mở trang chi tiết sản phẩm (PDP), đồng bộ an toàn không xung đột Auto-Sync.
- **Tiện ích hỗ trợ thao tác tay (v1.3):** Nút **"Cuộn trang này"** cuộn mượt trang hiện tại (tự dừng khi hết trang hoặc khi bạn chạm chuột/phím) và **"Đóng tab SP xong (N)"** dọn các tab chi tiết mở nền đã bắt xong (giữ nguyên tab đang xem). Không tự động nhảy qua nhiều trang tìm kiếm hay tự mở hàng loạt tab ngầm để tránh rủi ro khóa tài khoản sàn.
- **An toàn cho tài khoản thật:** Không gửi request ngầm ngoài thao tác của bạn, không tự động click chuyển trang liên tục, không can thiệp chống bot hoặc CAPTCHA.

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
