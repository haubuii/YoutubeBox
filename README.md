# YoutubeBox v2 — Zero-DB & Ultra-Fast Edition

Ứng dụng nghe nhạc đa nền tảng (**iOS, Android, Desktop, Web**) giao diện **Dark Glassmorphism**, tối ưu cho tốc độ phản hồi tức thì và **Điều khiển từ xa đa thiết bị (Multi-Device Remote Control)** không cần tài khoản hay cơ sở dữ liệu.

## Kiến trúc nổi bật

1. **Zero-DB Multi-Device Sync (`ws` In-Memory Room Hub):**
   - Ghép đôi thiết bị qua **Mã phòng 6 số** (tương tự *Link with TV Code*) hoặc **1 chạm phát hiện phòng trong mạng LAN**.
   - Độ trễ điều khiển Play / Pause / Chọn bài / Tua (`Seek`) / **Chỉnh âm lượng từ xa (`0% – 100%`)** chỉ **`< 15ms`** trực tiếp trên RAM, không tốn lượt ghi Database.
   - Thư viện **Bài hát yêu thích & Playlist** lưu **Local-First (`0ms`)** kết hợp đồng bộ tự động qua WebSocket & file JSON nguyên tử (`server/data/libraries.json`).

2. **Ultra-Fast YouTube Audio Engine (3 tầng):**
   - **Tầng 1 — InnerTube JSON API:** Tìm kiếm bài hát & import YouTube Playlist công khai trong **`~120–150ms`** (không cần Google API Key/OAuth).
   - **Tầng 2 — `youtubei.js` In-Memory V8 Decipher:** Giải mã luồng âm thanh `audio/mp4` trực tiếp trên RAM trong **`~250ms`**, kết hợp bộ đệm RAM 3 giờ và tự động **Pre-warm** 2 kết quả đầu tiên.
   - **Tầng 3 — `yt-dlp` Fallback & RFC 7233 HTTP 206 Range Proxy:** Tự động chuyển sang `bin/yt-dlp.exe` nếu gặp video bị giới hạn chữ ký, hỗ trợ tua mượt và tự làm mới link khi hết hạn trên cả iOS `AVPlayer`, Android `ExoPlayer` và trình duyệt Web.

3. **Background Audio (`expo-av`):**
   - Cấu hình `staysActiveInBackground: true`, `UIBackgroundModes: ["audio"]` (iOS) và `FOREGROUND_SERVICE_MEDIA_PLAYBACK` (Android) để phát nhạc liên tục khi tắt màn hình.

## Cấu trúc thư mục

```text
├── App.tsx                         # Entry kết nối Player Engine, Library & Responsive Shell
├── server/
│   ├── index.js                    # Express REST API + HTTP 206 Audio Proxy + WS Bootstrap
│   ├── youtubeEngine.js            # Lõi 3 tầng: InnerTube + youtubei.js + yt-dlp fallback
│   ├── wsHub.js                    # Phòng ghép đôi WebSocket 6 số (<15ms Remote Control)
│   └── libraryStore.js             # Lưu trữ Playlist/Yêu thích trên RAM + Atomic JSON
├── src/
│   ├── types/music.types.ts        # Strict TypeScript definitions (không dùng any)
│   ├── theme/glassTheme.ts         # Hệ màu & token Dark Glassmorphism
│   ├── services/
│   │   ├── apiService.ts           # Tự động dò IP LAN / Server & gọi REST API
│   │   └── storageService.ts       # Lưu trữ Local-First đa nền tảng
│   ├── hooks/
│   │   ├── usePlayerEngine.ts      # Quản lý expo-av Background Audio & WebSocket Sync
│   │   └── useLibrary.ts           # Quản lý Playlist, Yêu thích & Import YouTube
│   ├── components/                 # GlassPanel, NavigationShell, TrackItem, MiniPlayerBar, FullPlayerModal
│   └── screens/                    # DiscoverScreen, LibraryScreen, RemoteHubScreen
└── tests/zerodb_ultrafast.test.mjs # Kiểm thử tự động E2E WebSocket & kiến trúc
```

## Hướng dẫn khởi chạy

```bash
# Chạy ứng dụng (tự động bật kèm HTTP + WebSocket Server trên cổng 3001 qua Metro)
npm start

# Hoặc chạy riêng trên trình duyệt Web / Desktop
npm run web

# Hoặc chạy độc lập Backend Server (khi host trên VPS / máy chủ riêng)
npm run server
```

## Kiểm tra chất lượng mã nguồn

```bash
npm run typecheck
npm test
```
