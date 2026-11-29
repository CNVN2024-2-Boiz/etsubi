# Etsubi Frontend

Etsubi là diễn đàn giao lưu Việt – Nhật dành cho sinh viên. Frontend dùng HTML, CSS và JavaScript ES modules. Trình duyệt tải trực tiếp các tệp từ thư mục này. Dự án không cần bước build hay framework giao diện.

## Chạy trên máy

Từ thư mục gốc của repo:

```sh
cd frontend
npm ci
npm run dev
```

Mở `http://127.0.0.1:12321/`. Nếu chỉ cần máy chủ tĩnh, có thể chạy `python -m http.server 12321 --bind 127.0.0.1` ngay trong `frontend/`.

- API local mặc định là `http://localhost:11432/api/v1`. Backend cần đang chạy để đăng nhập và thao tác với dữ liệu.
- Nếu nhóm chạy API qua Docker ở cổng 21432, mở `http://127.0.0.1:12321/?api=http://localhost:21432/api/v1` một lần để lưu cấu hình cho trình duyệt. Mở `/?api=reset` để quay về mặc định.
- Khi triển khai, phục vụ `frontend/` tại gốc của website để các URL như `/pages/...` và `/assets/...` hoạt động. Xem [cấu hình chuyển hướng URL cũ trên nginx](dev/nginx-clean-urls.md). Dockerfile hiện nhận tham số build `API_BASE` để đặt địa chỉ API.

## Bản đồ thư mục

| Nơi | Trách nhiệm |
| --- | --- |
| `index.html`, `forum/index.html`, `post/index.html` và các thư mục route | HTML đầu vào của từng trang, giữ URL dạng `/forum/`, `/post/?id=...`. |
| `pages/` | Module điều phối của từng trang. Các thư mục con chứa phần logic riêng của trang. Các tệp HTML cũ ở đây chuyển hướng sang URL hiện hành. |
| `components/` | Header, footer, thẻ bài viết, rich editor, bộ chọn địa điểm và hộp thoại tái sử dụng. |
| `services/api/` | Hàm theo nghiệp vụ như bài viết, bình luận, tài khoản. [client.js](services/api/client.js) lo request, Bearer token, hàng đợi, xử lý 401 và retry 429. |
| `services/geo/` | Tìm địa điểm, tra địa chỉ từ tọa độ và chuẩn hóa tên địa danh cho bản đồ. |
| `utils/`, `i18n/` | Đường dẫn, phiên đăng nhập, DOM, nội dung an toàn, tùy chọn và từ điển giao diện Việt, Nhật, Anh. |
| `styles/`, `assets/`, `public/`, `vendor/` | Token, CSS dùng chung và theo trang, tài nguyên tĩnh và MapLibre đi kèm giấy phép. |
| `dev/` | Hướng dẫn kỹ thuật và các bộ kiểm tra chạy bằng Node.js. |

## Tìm code theo thao tác

| Thao tác | Bắt đầu từ |
| --- | --- |
| Đăng bài ở Diễn đàn | [pages/forum.js](pages/forum.js) cho bảng tin, [pages/forum/composer.js](pages/forum/composer.js) cho bản nháp, chủ đề, ảnh, địa điểm và gửi bài. |
| Đọc bài và tương tác | [pages/post.js](pages/post.js) điều phối bài viết, tác giả, sidebar và nút tương tác. [discussion.js](pages/post/discussion.js) quản lý danh sách, trả lời, sửa và kiểm duyệt bình luận. [comment-composer.js](pages/post/comment-composer.js) quản lý ô viết bình luận gốc. |
| CSS của trang đọc bài | [styles/pages/post.css](styles/pages/post.css) nạp lần lượt các tệp bài viết, thảo luận, sidebar, responsive và kiểm duyệt trong [styles/pages/post/](styles/pages/post/). Thứ tự nạp quyết định ưu tiên CSS. |
| Tìm kiếm theo từ khóa và thẻ | [pages/search.js](pages/search.js) điều phối URL, bộ lọc và phân trang. [pages/search/heading.js](pages/search/heading.js) hiển thị tiêu đề và số kết quả đã tải. |
| Cài đặt hồ sơ | [pages/settings.js](pages/settings.js) quản lý biểu mẫu và lưu từng mục. [pages/settings/leave-dialog.js](pages/settings/leave-dialog.js) xử lý xác nhận khi rời trang còn thay đổi. |
| Đăng nhập, đăng ký, xác nhận email | `pages/profile/` chứa module trang, [services/api/auth.js](services/api/auth.js) gọi API và [utils/auth.js](utils/auth.js) quản lý phiên. |

Một luồng điển hình là HTML nạp module trang, module trang gắn các sự kiện, rồi gọi hàm nghiệp vụ qua `services/api/`. Khi request trả kết quả, trang cập nhật DOM thông qua component hoặc module con. Đặt URL dùng chung trong [routes.js](utils/routes.js), dùng `data-*` để gắn JavaScript và đặt nội dung giao diện mới trong từ điển theo [hướng dẫn i18n](dev/i18n-guide.md). Quy ước chi tiết nằm trong [AGENTS.md](../AGENTS.md). Thư mục ảnh tham chiếu `design-ref/` đã được gỡ khỏi checkout. ID khung Figma vẫn tra được trong tài liệu gốc.

## Kiểm tra

Từ thư mục `frontend/`, chạy ví dụ:

```sh
node dev/tests/i18n.mjs
node --experimental-vm-modules dev/tests/backend-integration.mjs
node --experimental-vm-modules dev/tests/profile-identity.mjs
```

Các tệp `.mjs` còn lại trong [dev/tests/](dev/tests/) kiểm tra xác thực, bảng tin, thông báo, điều hướng khi còn dữ liệu chưa lưu và xử lý nội dung. Khi kiểm tra giao diện, mở trang đã sửa ở desktop và mobile, xem Console và thử luồng có API tương ứng.
