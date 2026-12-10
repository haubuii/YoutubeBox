# MASTER PROJECT PROMPT: CROSS-PLATFORM YOUTUBE MUSIC STREAMING APP

## 1. Tổng quan dự án (Project Overview)
- **Tên ứng dụng:** Ứng dụng nghe nhạc đa nền tảng (iOS, Android, Windows, macOS, Web) lấy cảm hứng từ Spotify.
- **Tính năng cốt lõi:** 
  1. Phát nhạc nguồn mở từ YouTube mà **không cần Google API/OAuth**.
  2. Quản lý tài khoản cá nhân (Đăng ký/Đăng nhập bằng Email/Password) và lưu trữ danh sách phát, bài hát yêu thích.
  3. **Đồng bộ đa thiết bị (Multi-device Remote Control):** Cho phép một thiết bị làm máy phát chính (Player) và các thiết bị khác điều khiển từ xa (Play, Pause, Next, Seek) theo thời gian thực.
  4. Hỗ trợ import playlist thông qua link YouTube công khai, tìm kiếm bài hát bằng từ khóa (`ytsearch`), và lấy luồng phát trực tiếp qua `yt-dlp`.

## 2. Ngăn xếp công nghệ bắt buộc (Tech Stack)
- **Frontend / Client Framework:** Expo (React Native), sử dụng TypeScript, hỗ trợ biên dịch đa nền tảng (Mobile, Desktop, Web).
- **Backend, Database & Realtime (Supabase):** 
  - Sử dụng **Supabase Auth** cho xác thực (Email/Password).
  - Sử dụng **Supabase Database (PostgreSQL)** để lưu trữ `profiles`, `playlists`, `playlist_tracks`.
  - Sử dụng **Supabase Realtime (WebSockets)** thông qua bảng `playback_sessions` để đồng bộ trạng thái phát nhạc thời gian thực giữa các thiết bị (lắng nghe sự kiện `postgres_changes`).
- **Audio Processing & Background:** 
  - Thư viện phát âm thanh: `expo-av` hoặc `react-native-track-player`.
  - Bắt buộc cấu hình Background Audio mode để app tiếp tục phát nhạc khi khóa màn hình hoặc chạy ngầm.
- **Nguồn nhạc YouTube (Audio Extractor):**
  - Không sử dụng YouTube Data API v3 hoặc Google Sign-In.
  - Sử dụng custom API Server trung gian chạy **`yt-dlp`** (Hỗ trợ cú pháp tìm kiếm `ytsearchN:"từ_khóa"`, bóc tách link playlist công khai để lấy direct audio stream URL).

## 3. Kiến trúc cơ sở dữ liệu Supabase (Database Schema)
Hệ thống sử dụng các bảng đã được khởi tạo sẵn trên Supabase:
- **`profiles`**: Quản lý thông tin user (`id` liên kết `auth.users`, `email`, `created_at`).
- **`playlists`**: Quản lý danh sách phát (`id`, `user_id`, `title`, `youtube_playlist_id`, `created_at`).
- **`playlist_tracks`**: Chi tiết bài hát trong playlist (`id`, `playlist_id`, `video_id`, `title`, `thumbnail_url`, `duration`, `created_at`).
- **`playback_sessions`**: Quản lý trạng thái đồng bộ đa thiết bị (`id`, `user_id`, `current_video_id`, `is_playing`, `position_ms`, `updated_at`).

## 4. Biến môi trường (.env)
Dự án sử dụng các biến cấu hình Supabase sau ở phía client:
```env
EXPO_PUBLIC_SUPABASE_URL=[https://jknincqctibwpvabkicy.supabase.co](https://jknincqctibwpvabkicy.supabase.co)
EXPO_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_a85J2Yz-HBLPVYBuZPREew_MTC8KLBc

## 5. Quy tắc phát triển code (Coding Guidelines for Agent):
TypeScript First: Viết code chuẩn TypeScript, định nghĩa rõ các interface/type, tuyệt đối tránh dùng kiểu any ở các logic quan trọng.

Clean Architecture: Phân tách rõ ràng các thư mục:

/app hoặc /screens (Giao diện các màn hình)

/components (UI dùng chung)

/services (Kết nối Supabase client và gọi API yt-dlp trung gian)

/hooks (Custom hooks cho trạng thái âm thanh và Supabase Realtime subscription)

Error Handling: Luôn xử lý các ngoại lệ khi mất kết nối mạng, link stream YouTube bị chết/hết hạn, hoặc lỗi xác thực Supabase.

Cross-Platform Compatibility: Đảm bảo mọi component UI và logic âm thanh đều hoạt động trơn tru trên cả Mobile (Android/iOS) lẫn Desktop/Web.

## 6. Nhiệm vụ hiện tại cần thực hiện (Current Milestone):
Khi bắt đầu phiên làm việc, hãy khởi tạo kết nối Supabase Client trong Expo dựa trên các biến môi trường đã cung cấp, sau đó hỏi ý kiến tôi về việc triển khai tiếp module giao diện hoặc dịch vụ gọi yt-dlp.