# Frontend Application (`frontend`)

React + Vite single-page web application for the **ResearchMind** platform.

---

## 1. Purpose
The frontend client provides the user interface for researchers to log in, register, create and join workspaces, upload and view documents and write notes, ask questions over them (AI Q&A), run the AI agent and approve its proposed changes, generate literature reviews, summarize meeting notes, manage tasks on a Kanban board, and talk in real-time team chat.

**Look and feel.** The UI is a research notebook: tracing paper, sheets, blue-black ink, a red margin line, and highlighter colours with one meaning each (yellow evidence and "you are here", pink waiting on you, blue in progress, green done). Archivo (condensed for headings) and Literata (reading text) are bundled with `@fontsource-variable`. Light ("paper") is the default; dark is the same notebook at night, chosen with the moon/sun button and remembered in `localStorage` (`lib/theme.ts`, applied before the first render). Every colour, control and type style is a token or utility in `src/index.css`; see [docs/design/notebook-ui.md](../docs/design/notebook-ui.md) before adding UI.

---

## 2. Responsibilities
- User authentication UI (Register, Login). The page never sees a token: auth-service keeps the access and refresh tokens in httpOnly cookies, and the Zustand store persists only `{ user, isAuthenticated }` (an older store that held tokens is dropped on load, so users sign in once after the upgrade). axios, the SSE streams (`fetch` with `credentials: "include"`) and the chat socket (`withCredentials`) send the cookies. On a `401` the interceptor calls `POST /api/auth/refresh` (no body) once for all callers (`lib/token-refresh.ts`, serialised across tabs with Web Locks) and retries; sign-out calls `POST /api/auth/logout`, which clears the cookies.
- Workspace management (Create workspace, Join via invite code, Workspace switcher).
- Documents page: upload (PDF/DOCX only; the server rejects files over 10 MB), embedding status, in-app PDF viewer (`react-pdf`), delete and re-index. Since Wave 5 the pdf.js worker is bundled from react-pdf's exact `pdfjs-dist` (Vite alias in `vite.config.ts`, helper `pdf-worker.ts`; no CDN), and the Documents, Q&A, Meeting Notes, Kanban, Agent, Team Chat and Literature Review pages and the PDF viewer are lazy-loaded chunks (ARC-011; `tests/frontend-bundle.test.ts` keeps every chunk under 500 kB).
- Client-side form rules mirror the server (ISS-039): name at least 2 characters and a password with a letter and a digit on registration, meeting notes 10..50,000 characters, workspace name 3..100 characters.
- AI Q&A page (`/dashboard/ai-researcher`): streams answers from `POST /api/ai/query` with `fetch` and reads the SSE events. The history panel shows only the signed-in member's own questions (SEC-023).
- AI Agent page (`/dashboard/agent`, Phase 5): runs an instruction through `POST /api/ai/agent` and shows each tool step live, the answer (hardened Markdown) and the changes the agent proposed. The user approves all or some of them, or rejects them, before they expire (10 minutes). The history panel lists only the signed-in member's own runs, and a pending run can be approved from it. Stream parsing and page state are pure functions in `utils/agent-stream.ts`; the instruction rule (3..2,000 characters) mirrors the server.
- Literature Review page (`/dashboard/literature-review`, Phase 6): pick 2..8 uploaded papers (PDF, DOCX; never notes) in order and an optional focus, then `POST /api/ai/generate-review` streams each paper's progress (parts, fallback, reused cards, skipped papers) and the theme sections as they are written, with `[P#]` shown as the citation labels the server will use. The finished review is the server's Markdown, rendered without LaTeX (`MathMarkdown math={false}`: escaped brackets and `$` stay text) with the same hardening as AI answers. Save as a *Literature review* note, export PDF (the browser print dialog; `html.rm-print-review` makes the print stylesheet show only the review), copy or download the Markdown. The history panel lists only the signed-in member's own reviews. The review keeps running when the member opens another page: it lives in `store/review-run.store.ts` (zustand, not persisted; pure core in `store/review-run.core.ts`), and ends only on `done`, Stop, a workspace change or sign-out. While it runs, the sidebar shows a pulsing dot next to Literature Review (a green dot once it is ready and not yet seen), stored reviews cannot be opened, and a reload or closed tab asks for confirmation. The provider's per-minute limit shows as "Waiting about N s …" (`rate_limited` event). When the server has a backup AI provider (`GET /api/ai/review-options`), the form offers an unticked "These papers are public" checkbox. Ticking it sends `allowBackupProvider: true`; the status line then shows "· using Google Gemini" while the backup writes, and each paper it read is marked. Stream parsing and page state are pure functions in `utils/review-stream.ts` (on the shared SSE reader `utils/sse-reader.ts`, also used by the agent); the request rules mirror the server.
- Notes (Phase 5): "New note" on the Documents page (Markdown, four note types) and a read-only note viewer.
- Meeting Notes page (`/dashboard/meeting-notes`): structured summary and "create tasks from action items" (bulk task creation).
- Kanban board (`/dashboard/tasks`) with drag and drop (`@dnd-kit`), task detail modal with subtasks and activity.
- Team Chat page (`/dashboard/chat`, Phase 7): the workspace's channels (`#general` first, archived ones folded away), private groups and 1:1 direct messages in their own sidebar sections, each with an unread badge (PR 4: a new direct message picks a member; a new channel can be private with picked members; a group's Members panel adds people, lets its admin remove them and anyone leave; a direct message's header shows whether the other person is online), @mentions (PR 5: "@" opens a picker of the people who can see the conversation; a picked name is sent as a `<@userId>` token and shown as a chip, highlighted when it is you; a pink "@" tag and a "mentioned you" notice with Open; `utils/chat-mentions.ts`, `components/chat/MentionTextarea.tsx`), messages the AI agent posted after approval tagged "via AI Agent", a total unread badge on the main sidebar's Team Chat link (a pink tag when someone mentioned you, a plain count otherwise; live while Team Chat is open, otherwise refreshed every 30 s and when the tab regains focus, `hooks/useChatUnread.ts`), messages with hardened Markdown that keeps line breaks, edit and delete (the author; the owner deletes too), emoji reactions, create, rename, describe, archive and restore channels (the creator or the owner; never `#general`; a private group's admin only), who is typing and who is online. Writes go through `api/chat.api.ts`; live changes come over Socket.IO (`lib/chat-socket.ts`: WebSocket only, through the gateway). A send shows at once as "Sending…" and carries a `clientMessageId`, so Retry never posts it twice. When the access token expires the server ends the socket; the client renews the token, reconnects, joins its rooms again and fetches what it missed (`after=`). Page state is a pure reducer in `utils/chat-state.ts`; helpers in `utils/chat.ts`; the name and length rules mirror the server (`lib/validations/chat.schema.ts`).
- Placeholder pages only (not yet implemented): Sources, Analytics, Report Drafter, Settings. There is no password reset or Google sign-in, and the sign-in page does not offer them.
- Global state management using Zustand and server-state caching with React Query (`@tanstack/react-query`).
- API requests dispatched to the API Gateway via `axios`.

---

## 3. Folder Structure
```
frontend/
├── src/
│   ├── api/                  # Axios client, auth interceptors & API methods
│   ├── components/           # UI components (agent, auth, brand, chat, dashboard, documents, kanban, layout, review, ui, workspace)
│   ├── hooks/                # React Query hooks (documents, AI query, ...)
│   ├── layouts/              # Layout components
│   ├── lib/                  # Query client, session, token-refresh, theme and chat-socket helpers
│   ├── pages/                # Login, Register, Overview, Documents, Kanban, Semantic Search, Meeting Summarizer, Agent, Literature Review, Team Chat, Create Workspace
│   ├── routes/               # AppRouter.tsx (routes), ProtectedRoute.tsx
│   ├── store/                # Zustand stores (auth.store.ts, workspace.store.ts, review-run.store.ts)
│   ├── types/                # TypeScript types
│   ├── utils/                # Helpers
│   ├── App.tsx               # Root component (React Query provider + router)
│   └── main.tsx              # React DOM entry point
├── public/                   # Static assets: logo.svg (the notebook logo: a cream R on an ink page with a yellow folded corner; also the tab icon), logo-512.png, favicon-32.png, apple-touch-icon.png
├── index.html                # HTML template
├── package.json
└── vite.config.ts            # Vite configuration
```

---

## 4. API Integration (Backend Gateway)
*The frontend does not expose backend HTTP endpoints. It consumes APIs proxied through the API Gateway (port 5000):*

- Auth: `POST /api/auth/login`, `POST /api/auth/register`, `POST /api/auth/refresh`, `POST /api/auth/logout`, `GET /api/auth/me`
- Workspaces: `POST /api/workspaces`, `GET /api/workspaces`, `POST /api/workspaces/join`, `GET /api/workspaces/:workspaceId/members`
- Documents: `GET /api/documents/workspace/:workspaceId`, `GET /api/documents/:id`, `GET /api/documents/:id/file`, `POST /api/documents/upload`, `POST /api/documents/notes`, `DELETE /api/documents/:id`, `POST /api/documents/:id/reindex`
- AI: `POST /api/ai/query` (SSE), `POST /api/ai/search`, `GET /api/ai/sessions/workspace/:workspaceId`, `POST /api/ai/summarize-meeting`
- AI agent: `POST /api/ai/agent` (SSE), `GET /api/ai/agent/runs/workspace/:workspaceId`, `POST /api/ai/agent/runs/:runId/approve`, `POST /api/ai/agent/runs/:runId/reject`
- Literature review: `POST /api/ai/generate-review` (SSE), `GET /api/ai/review-options`, `GET /api/ai/reviews/workspace/:workspaceId`, `GET /api/ai/reviews/:reviewId`
- Tasks: boards and tasks under `/api/tasks/workspaces/:workspaceId/...`, including `POST .../tasks/bulk`
- Chat: channels, direct messages, messages, reactions and read markers under `/api/chat/workspaces/:workspaceId/...`; live events over Socket.IO at `/socket.io/` on the gateway (WebSocket only, access token in the handshake). See the [API reference](../docs/reference/api.md).

---

## 5. Environment Variables

| Variable | Description | Example / Default | Required |
|----------|-------------|-------------------|----------|
| `VITE_API_URL` | Base URL of the API Gateway **including the `/api` suffix** | default `http://localhost:5000/api` | No |

---

## 6. Dependencies
- **`react` & `react-dom`**: UI rendering library (React 19).
- **`react-pdf`**: In-app PDF viewer.
- **`@dnd-kit/core` / `@dnd-kit/sortable`**: Kanban drag and drop.
- **`vite`**: Lightning-fast build tool and dev server.
- **`react-router-dom`**: Client-side routing.
- **`@tanstack/react-query`**: Async data fetching and caching.
- **`zustand`**: Lightweight global state management.
- **`axios`**: HTTP request client.
- **`tailwindcss`** (v4): Utility-first CSS; the notebook tokens and utilities live in `src/index.css`.
- **`@fontsource-variable/archivo` / `@fontsource-variable/literata`**: self-hosted fonts (no font CDN, so the CSP stays strict).
- **`radix-ui`**: accessible dialog, dropdown and popover primitives.
- **`react-hook-form` + `zod`**: forms whose rules mirror the server.
- **`react-markdown`, `remark-gfm`, `remark-math`, `rehype-katex`, `katex`**: AI answers, notes and reviews as Markdown with maths.
- **`socket.io-client`**: Team Chat live updates.
- **`lucide-react`**: icons.

---

## 7. Local Development Commands

Run from the repository root: one `npm install` there installs every workspace. Status: TESTED = run in the Wave 1–4 audits, UNTESTED = not run.

```bash
npm run dev:frontend       # Vite dev server on http://localhost:5173; same as `npm run dev -w frontend`  [UNTESTED]
npm run build -w frontend  # tsc -b && vite build -> frontend/dist (also run in CI)  [TESTED]
npm run preview -w frontend   # serve the production build locally  [UNTESTED]
npm run lint -w frontend   # ESLint with --max-warnings 0; a CI gate  [TESTED]
```

`VITE_API_URL` is read at build time, so rebuild after changing it. The backend (at least the gateway, auth- and workspace-service) must be running for the app to work; see [onboarding](../docs/onboarding.md).

Testing: React pages and components have no automated tests and there are no browser end-to-end tests. Framework-free modules (`src/lib/token-refresh.ts`, `src/api/auth-interceptors.ts`, `src/utils/ai-stream.ts` and other helpers) are tested from the root `tests/client-*.test.ts` files with `npm test`; see [Testing](../docs/testing.md).

---

## 8. Related Documentation

- [Developer onboarding](../docs/onboarding.md)
- [Environment variables](../docs/reference/environment-variables.md)
- [API reference](../docs/reference/api.md)
- [Security model](../docs/architecture/security.md) (token storage and refresh)
- [Testing](../docs/testing.md)
