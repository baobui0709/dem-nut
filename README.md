# Đếm nút

Ứng dụng web đếm nút bằng camera điện thoại. **Chạy hoàn toàn trong trình duyệt** (GitHub Pages), không máy chủ, không huấn luyện mô hình, không phụ thuộc thư viện ngoài (không OpenCV), dùng được offline sau lần mở đầu.

## Cấu trúc

| File | Vai trò |
|---|---|
| `index.html` | Giao diện, camera, cảm biến, lưu số liệu |
| `engine.js` | Toàn bộ thuật toán xử lý ảnh (tách riêng để kiểm thử được) |
| `sw.js`, `manifest.json`, `icon-*.png` | PWA / offline |

> Khi cập nhật lên GitHub phải upload **đủ cả `index.html` lẫn `engine.js`** (và `sw.js`).

## Cách dùng (bố cục 5 vùng)

Khi mở camera, màn hình hiện 5 vùng: **4 ô nhỏ ở dải trái (ô 1–4)** và **vùng lớn bên phải (vùng 5)**.

1. Đặt **1 nút mẫu vào mỗi ô 1–4**, mỗi ô một góc độ khác nhau (mặt trước, sau, nghiêng trái, nghiêng phải).
2. Rải các nút cần đếm ở **vùng 5**.
3. Giữ máy thẳng và chụp. Máy đo diện tích 4 nút mẫu (cùng ảnh nên cùng khoảng cách và góc máy, cầm tay vẫn đúng), lấy trung bình làm kích thước 1 nút rồi chỉ đếm trong vùng 5.
4. Ô mẫu hợp lệ hiện ✓ xanh, ô thiếu/nút chạm mép hiện ✗ cam. Cần ít nhất 2 ô hợp lệ, nếu không máy tự ước lượng kích thước và báo cảnh báo.

Chụp bằng nút **📷 Ảnh** (camera gốc) thì tự bố trí ảnh sao cho dải 20% bên trái, chia 4 phần bằng nhau, chứa các nút mẫu. Có thể tắt bố cục này trong **Tinh chỉnh**.

## Thuật toán (v11)

Ảnh chụp → gộp khung (nếu tối) → khử nhiễu → mô hình nền → ngưỡng theo nhiễu thật → tách cụm → đếm.

1. **Gộp nhiều khung hình khi thiếu sáng**: tự phát hiện cảnh tối/nhiễu, chụp 8–12 khung, căn chỉnh rồi lấy trung bình (nhiễu giảm ~√N lần). Cảnh sáng giữ cách cũ (chọn khung nét nhất).
2. **Đo độ sáng và mức nhiễu thật của ảnh**, tự tăng sáng, khử nhiễu màu mạnh hơn nhiễu sáng. Ảnh tối được hiển thị bản đã tăng sáng để nhìn thấy nút.
3. **Mô hình nền chịu được ánh sáng lệch**: màu nền chung + mặt cong trơn khớp bền (loại ô bị nút chiếm), lặp lại sau khi loại vùng vật thể. Không còn giả định nền phải trung tính (chạy được với khay xanh, gỗ…).
4. **Ngưỡng tự tính từ mức nhiễu thực đo của nền**, không dùng hằng số cố định; điểm số "khác nền" gồm sai khác màu (vuông góc với hướng màu nền, không phụ thuộc độ sáng nên bóng đổ không bị tính là vật) và sai khác độ sáng ngoài khoảng sáng–tối bình thường của nền. Mặt nạ lấy liền khối (không xé vụn mặt nút có nhiều mặt/khía).
5. **Kích thước 1 nút**: ưu tiên đo từ 4 ô mẫu (bố cục 5 vùng); nếu không có thì ước lượng từ các vật không có "chỗ thắt" (nút nằm riêng), ưu tiên theo khối diện tích để mảnh vụn/vệt bóng không lấn át; vệt mảnh bị loại. Nếu ảnh chỉ có cụm dính hoàn toàn, máy báo cam thay vì đoán bừa.
   Nút chỉ khác nền ở độ sáng (sẫm/nhạt, không khác màu) được nhận ra tự động để không bị coi là bóng đổ.
6. **Tự kiểm tra**: nếu kích thước nút phi lý hoặc mặt nạ vỡ vụn, máy tự thử chế độ viền mảnh; nếu vẫn không chắc sẽ hiện cảnh báo cam thay vì báo số bừa.
7. **Dốc trượt**: ngưỡng học theo nhiễu từng điểm ảnh lúc "học nền" + bù lệch phơi sáng tự động của camera.

## Mẹo thao tác khi thiếu sáng

- Bật 💡 hoặc dùng đèn bàn **khuếch tán** (tránh chiếu chói làm nút bóng loá).
- Nút **📷 Ảnh** mở camera gốc của máy (có chế độ ban đêm): thường tốt hơn camera trong trình duyệt khi rất tối.
- Chọn nền **tương phản** với nút (nút trắng → khay đen/xanh). Nút cùng màu nền là giới hạn vật lý, không thuật toán nào tách chắc được.
- Ảnh nút dính thành cụm, không có nút nào nằm riêng: đặt 1 nút riêng ra khay, bấm **Chọn mẫu** rồi chạm vào nó; bật "Giữ mẫu" nếu máy cố định thì các lần chụp sau dùng lại kích thước này.
- Rải nút một lớp, hạn chế chồng đè; chạm **Chọn mẫu** vào 1 nút đơn để chốt kích thước chính xác nhất.


## Giới hạn đã biết

- Cụm nút 3D dài chồng đè dày đặc (nhiều tầng) là bài toán khó: số tự động có thể lệch hàng chục %. Hãy rải nút một lớp, hoặc dùng bố cục 5 vùng / **Chọn mẫu**.
- Bóng đổ rất đậm (do tay/điện thoại che đèn) làm nút bị chia mảnh; hãy chụp có ánh sáng đều.
- Nút trong suốt đặt trên nền giấy trắng vẫn có thể bị bỏ sót.
