# Đếm nút (OpenCV.js)

Phiên bản nâng cấp sử dụng **OpenCV.js** với:

- Adaptive Threshold + CLAHE (chịu ánh sáng không đều tốt hơn)
- Watershed để tách nút dính
- Lọc circularity (độ tròn) và convexity (độ lồi)
- Giữ nguyên toàn bộ tính năng cũ: camera, auto-capture theo nghiêng + rung, torch, lưu lịch sử, CSV, PWA

## Cách dùng

1. Upload toàn bộ thư mục này lên GitHub repository (GitHub Pages).
2. Bật GitHub Pages (Settings → Pages → Deploy from branch `main` / `root`).
3. Truy cập trang, lần đầu sẽ tải OpenCV.js (5–15 giây). Các lần sau nhanh hơn nhờ cache.

## Lưu ý

- OpenCV.js được load từ CDN (`cdn.jsdelivr.net`). Cần có mạng lần đầu.
- Nếu muốn offline hoàn toàn, tải file `opencv.js` về và host cùng thư mục, rồi sửa đường dẫn trong `index.html`.
- Điều chỉnh 2 thanh **Độ tròn** và **Độ lồi** cho phù hợp với kiểu nút đang đếm.

## Tác giả

Phiên bản gốc + nâng cấp OpenCV / Watershed.
