# Multi-Agent Software Development Team Architecture

Dự án này được vận hành theo mô hình phát triển phần mềm chuẩn với các vai trò chuyên biệt:

## 1. Team Roles & Responsibilities

| Role | Subagent Name | Responsibilities | Focus |
| :--- | :--- | :--- | :--- |
| **Lead Architect / Tech Lead** | `self` (Main Agent) | Điều phối toàn team, định hướng kiến trúc, tương tác trực tiếp với Product Owner (User), quản lý memory (mem0). | High-level System Architecture, Roadmaps |
| **Frontend / Mobile Engineer** | `expo-dev` | Xây dựng giao diện Expo React Native, component UI (Spotify theme), quản lý audio player (`expo-av`), background audio, responsive design. | UI/UX, Navigation, Audio Player hooks |
| **Backend & Realtime Engineer** | `supabase-backend` | Kết nối Supabase Auth/PostgreSQL, xử lý realtime websocket sync (`playback_sessions`), phát triển service proxy `yt-dlp`. | Database, Realtime WebSockets, Audio Extractor |
| **QA & Reviewer** | `qa-reviewer` | Kiểm tra chất lượng, review code theo chuẩn **Ponytail** (chống over-engineering) & **Superpower** (TDD, test verification). | Code Review, Security, Typing, Error Boundaries |

---

## 2. Mandatory Guidelines
1. **TypeScript First:** Strict type definitions in `src/types/`. No `any` for core logic.
2. **Clean Architecture:** Strict folder separation (`src/screens`, `src/components`, `src/services`, `src/hooks`, `src/types`).
3. **No Google API/OAuth:** Direct audio stream extraction via `yt-dlp` backend service only.
4. **Multi-device Sync:** Realtime sync through `playback_sessions` on Supabase.
