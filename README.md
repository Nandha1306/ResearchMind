# ResearchMind

**An AI research workspace for student project teams.** Upload your papers and reports, write notes, ask questions answered only from your own documents with cited sources, generate a literature review from the papers you pick, turn meeting notes into tasks, track the work on a Kanban board, talk in team chat, and give an AI agent multi-step instructions: it looks things up across the workspace and proposes tasks, notes and chat messages that are made only after you approve them.

[![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)](https://expressjs.com)
[![Socket.IO](https://img.shields.io/badge/Socket.IO-4-010101?logo=socketdotio&logoColor=white)](https://socket.io)
[![MongoDB](https://img.shields.io/badge/MongoDB-7.0-47A248?logo=mongodb&logoColor=white)](https://www.mongodb.com)
[![Redis](https://img.shields.io/badge/Redis-7.4-DC382D?logo=redis&logoColor=white)](https://redis.io)
[![Pinecone](https://img.shields.io/badge/Pinecone-vector%20DB-000000)](https://www.pinecone.io)
[![Voyage AI](https://img.shields.io/badge/Voyage%20AI-embeddings-5A4FCF)](https://www.voyageai.com)
[![LLM](https://img.shields.io/badge/LLM-Groq%20%7C%20xAI-F55036)](https://console.groq.com)

---

## Contents

- [Why ResearchMind](#why-researchmind)
- [Features](#features)
- [Screens](#screens)
- [Architecture](#architecture)
- [How it works](#how-it-works)
- [Engineering highlights](#engineering-highlights)
- [Tech stack](#tech-stack)
- [Data model](#data-model)
- [API overview](#api-overview)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Testing and CI](#testing-and-ci)
- [Project status](#project-status)
- [Further documentation](#further-documentation)

---

## Why ResearchMind

A student team's project knowledge ends up scattered across drives, chat threads and email: papers, reports, meeting notes. Answering a question like *"what did we decide about the sensor choice?"* means someone digs through weeks of history.

ResearchMind puts that material in one workspace per team and makes it searchable by meaning:

1. **Store** the team's PDF and DOCX documents, and Markdown notes written in the app, in a private, shared workspace.
2. **Ask** questions in plain language. Answers come from the team's own documents (retrieval-augmented generation) and are streamed back with their sources.
3. **Review**: pick 2 to 8 uploaded papers and get a literature review, read from the full text of every paper, with a comparison table and references built by the server.
4. **Act**: turn raw meeting notes into a structured summary and import the action items as tasks on a Kanban board.
5. **Talk**: team chat with channels, private groups and direct messages, live in the browser.
6. **Delegate**: give the AI agent an instruction such as *"find the overdue tasks and plan follow-ups"*. It searches, reads and lists what it needs, step by step, and **proposes** tasks, notes or chat messages. Nothing changes until a person approves.

---

## Features

| Area | What it does |
|------|--------------|
| **Accounts** | Register, log in and log out. Short-lived access tokens with rotating refresh tokens and reuse detection. |
| **Team workspaces** | Create a workspace, or join one with an 8-character invite code. The owner can remove and readmit members, and removing a member rotates the invite code and closes their live chat connections. All data is isolated per workspace. |
| **Documents** | Upload PDF or DOCX files (up to 10 MB). Text is extracted, the original is stored privately, and the document is indexed in the background. Indexing status is shown live, with re-index and delete. PDFs open in an in-app viewer. |
| **Notes** | Write Markdown notes in the app (up to 50,000 characters), typed as **Note**, **Meeting summary**, **Literature review** or **Report section**. Notes sit next to uploads, are indexed for search, can be cited in answers, and open in a safe Markdown viewer. The AI agent can propose notes, and a literature review can be saved as one. |
| **AI Q&A (RAG)** | Ask a question across the workspace's documents on the **AI Researcher** page. The answer streams token by token over Server-Sent Events, with source citations, Markdown and LaTeX rendering, a stop button and per-user history. |
| **Meeting summarizer** | Paste meeting notes and get structured JSON back: summary, attendees, decisions, action items, open questions and next meeting. Selected action items can be imported to a board in one idempotent bulk request. |
| **AI agent** | Give one instruction in plain language on the **AI Agent** page. The agent calls tools step by step (search documents, read a document, list documents, tasks, boards, members and chat channels), and the page shows each step live, then the answer. The agent can **propose** new tasks (with assignee, due date, priority and board), new notes, and team chat messages (in a public channel or one of your private groups, with @mentions; posted as you, tagged "via AI Agent"). They appear as approval cards with any warnings and a countdown; you approve all or some of them, or reject them. Approval is single-use and expires after 10 minutes. The agent acts with the user's own permissions and never sees e-mail addresses. When the LLM provider's usage limit is used up (for example Groq's free tier), the run ends with a clear "try again in about N minutes" message (`LLM_RATE_LIMITED`). Each user sees a private history of their own runs. |
| **Literature review** | On the **Literature Review** page, pick 2 to 8 uploaded papers and an optional focus. Each paper is read **in full** (in parts, merged into a paper card; the first 20,000 characters if that fails), the papers are grouped into themes, and a section per theme streams onto the page as it is written. The server adds the introduction, research gaps and conclusion, turns the model's paper ids into `[Author et al., Year]` citations (removing invented ones), and builds the **comparison table** and the references itself. Provider rate limits are waited out ("Waiting about N s"), and a used-up daily quota stops the review with a clear message while keeping the cards already read. An **optional backup provider** (Google Gemini by default) is used only when the server has one configured **and** the user ticks "these papers are public". Save the review as a *Literature review* note, export it as PDF (browser print), copy or download the Markdown. The review keeps running while you use other pages. Each user sees a private history of their own reviews. |
| **Team chat** | The **Team Chat** page: public channels (`#general` first), members-only private groups and 1:1 direct messages, live over Socket.IO (WebSocket only, through the gateway). Markdown messages, edit and delete, emoji reactions, who is typing and who is online, unread badges per conversation and a total unread badge on the sidebar's Team Chat link. **@mentions**: type "@" to pick someone who can see the conversation; they get a highlighted chip, a red "@" badge and a live "mentioned you" notice. |
| **Task management** | Boards, tasks, subtasks, priorities, due dates and assignees (who must be workspace members), plus a per-task activity log. Drag-and-drop Kanban with optimistic updates. |
| **Overview** | The day's page: a one-line summary of indexing, open tasks and questions asked, the latest Q&A answer, tasks due this week (overdue first), the invite code, recently added documents and open tasks per member. |
| **Look and feel** | A research-notebook design: paper and ink, a red margin line, and highlighter colours that each mean one thing (yellow evidence, pink waiting on you, blue in progress, green done). Archivo and Literata fonts, a light (paper) and a dark theme with a toggle that is remembered, and the "Folded R" logo. See [docs/design/notebook-ui.md](docs/design/notebook-ui.md). |

---

## Screens

All pages live in one app shell: a margin-ruled sidebar on the left, a top bar (workspace switcher, theme toggle, account menu) and a workspace panel on the right (members, shortcuts, a quick "Ask ResearchMind" box).

| Page | Route | Status |
|------|-------|--------|
| Sign in, Sign up | `/login`, `/register` | Built |
| Create or join a workspace | `/create-workspace` | Built |
| Overview | `/dashboard` | Built |
| Tasks (Kanban) | `/dashboard/tasks` | Built |
| Documents (uploads and notes) | `/dashboard/documents` | Built |
| Team Chat | `/dashboard/chat` | Built |
| AI Researcher (Q&A) | `/dashboard/ai-researcher` (deep link `/app/workspace/:id/search`) | Built |
| AI Agent | `/dashboard/agent` | Built |
| Literature Review | `/dashboard/literature-review` | Built |
| Meeting Notes | `/dashboard/meeting-notes` | Built |
| Sources, Analytics, Report Drafter, Workspace settings | `/dashboard/sources`, `/dashboard/analytics`, `/dashboard/report-drafter`, `/dashboard/settings` | Placeholder pages ("This page is not built yet") |

Routes are defined in [`frontend/src/routes/AppRouter.tsx`](frontend/src/routes/AppRouter.tsx). The frontend is described in [frontend/README.md](frontend/README.md).

---

## Architecture

ResearchMind is an **npm-workspaces monorepo**: a React single-page app and seven TypeScript/Express services, one of which is the API gateway. Each service owns its own MongoDB database and can only read and write that one database. Data owned by another service is fetched over HTTP.

```mermaid
flowchart LR
    Browser["React SPA<br/>(Vite)"]

    subgraph Edge
        GW["API Gateway :5000<br/>JWT check · rate limits · CORS · path guard<br/>WebSocket proxy /socket.io/"]
    end

    subgraph Services
        AUTH["Auth :5001"]
        WS["Workspace :5002"]
        DOC["Document :5003"]
        TASK["Task :5004"]
        AI["AI :5006<br/>+ embedding worker"]
        CHAT["Chat :5007<br/>REST + Socket.IO"]
    end

    subgraph Data
        MA[("auth DB")]
        MW[("workspace DB")]
        MD[("document DB")]
        MT[("task DB")]
        MAI[("ai DB")]
        MC[("chat DB")]
        R[("Redis<br/>rate limits + job queue")]
    end

    subgraph External
        CLD["Cloudinary<br/>(private files)"]
        VOY["Voyage AI<br/>(embeddings)"]
        PC[("Pinecone<br/>namespace per workspace")]
        LLM["Groq / xAI<br/>(OpenAI-compatible API)"]
        BK["Backup LLM (optional)<br/>Gemini, literature review only"]
    end

    Browser -->|"REST · multipart · SSE · WebSocket"| GW
    GW --> AUTH & WS & DOC & TASK & AI & CHAT
    GW -.-> R

    DOC & TASK & AI & CHAT -->|"membership check"| WS
    WS -->|"internal: user lookup"| AUTH
    WS -->|"internal: unassign tasks"| TASK
    WS -->|"internal: disconnect removed member"| CHAT
    DOC -->|"RPUSH job"| R
    R -->|"BLPOP"| AI
    AI -->|"internal: claim · source · status · live docs"| DOC
    DOC -->|"internal: delete vectors"| AI
    AI -->|"agent tools and approved changes<br/>(user's own token)"| TASK & CHAT

    AUTH --> MA
    WS --> MW
    DOC --> MD
    TASK --> MT
    AI --> MAI
    CHAT --> MC
    DOC --> CLD
    AI --> VOY & PC & LLM
    AI -.-> BK
```

| Service | Port | Responsibility |
|---------|------|----------------|
| `api-gateway` | 5000 | The only public entry point. Verifies the access token, applies Redis-backed rate limits and CORS, rejects non-canonical paths, strips spoofable headers, assigns request IDs and proxies to the services. Also proxies the chat WebSocket (`/socket.io/` only, with an origin check). Optional Swagger UI. |
| `auth-service` | 5001 | Users, password hashing, access and refresh tokens, refresh rotation, login throttling. |
| `workspace-service` | 5002 | Workspaces, invite codes, membership checks and member management. It is the authority every other service asks "is this user a member?". |
| `document-service` | 5003 | Upload validation, sandboxed text extraction, private file storage, notes, document records, the embedding job lifecycle and the recovery sweep. |
| `task-service` | 5004 | Boards, tasks, subtasks, activity log and idempotent bulk import. |
| `ai-service` | 5006 | Embedding worker, retrieval, streamed RAG answers, Q&A history, the meeting summarizer, the AI agent (tool-calling loop, proposals, approvals, run history) and the literature review generator (paper cards, themes, review history). The worker can also run as a separate process (`start:worker`). |
| `chat-service` | 5007 | Channels, private groups, direct messages, message history, edit and delete, reactions, @mentions, unread and mention counts. Live updates over Socket.IO on the same port (typing, presence, new and changed messages, mention notices). |
| `notification-service` | — | Empty placeholder. Not implemented and not started. |

**Two kinds of calls between services:**

- **On behalf of a user:** the service forwards the user's own bearer token. Example: a membership check against workspace-service, or the agent creating approved tasks.
- **Internal:** `/internal/*` routes that require a shared `X-Internal-Token`, which is compared in constant time. The gateway never proxies `/internal/*`, and the internal services bind to `127.0.0.1` by default.

More detail: [docs/architecture/system-architecture.md](docs/architecture/system-architecture.md).

---

## How it works

### 1. Document ingestion and indexing

Upload returns immediately. Indexing happens in the background through a Redis queue, and the browser polls the document's status.

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant G as Gateway
    participant D as Document service
    participant R as Redis queue
    participant W as Embedding worker (AI service)
    participant V as Voyage AI
    participant P as Pinecone

    B->>G: POST /api/documents/upload (file, workspaceId)
    G->>D: proxy (JWT verified, rate limited)
    D->>D: membership check, magic-byte check
    D->>D: extract text in a sandboxed child process
    D->>D: store original privately on Cloudinary
    D->>D: save Document (status: pending)
    D->>R: RPUSH {documentId, workspaceId}
    D-->>B: 201 Created (pending)
    W->>R: BLPOP
    W->>D: claim job (atomic, returns fencing token)
    W->>D: fetch extracted text (valid claim only)
    W->>W: chunk (~400 tokens, 60 overlap)
    W->>V: embed chunks in batches
    W->>P: delete old vectors, upsert new ones (namespace = workspaceId)
    W->>D: report "indexed" (accepted only with the current token)
    B->>G: poll document list until status is final
```

Document status moves through a small state machine. MongoDB holds the state durably, so a lost queue message only delays indexing; the document is never stuck.

```mermaid
stateDiagram-v2
    [*] --> pending: upload
    [*] --> failed: no extractable text
    pending --> indexing: worker claims (attempt +1)
    indexing --> indexed: vectors written
    indexing --> failed: error or timeout
    failed --> indexing: recovery sweep re-queues (max 3 attempts)
    indexing --> indexing: stale claim (>15 min) reclaimed
    indexed --> pending: manual re-index
    failed --> pending: manual re-index
```

### 2. Asking a question (RAG over SSE)

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant A as AI service
    participant WS as Workspace service
    participant V as Voyage AI
    participant P as Pinecone
    participant D as Document service
    participant L as Groq / xAI

    B->>A: POST /api/ai/query {workspaceId, query, topK} (via gateway)
    A->>WS: is this user a member?
    A-->>B: event: start
    A->>V: embed the query
    A->>P: query the workspace namespace (topK 1–10, default 5)
    A->>A: drop low-relevance matches and other embedding models
    A->>D: which of these documents still exist? (fails closed)
    A-->>B: event: sources
    A->>L: streamed chat completion (temperature 0.2)
    loop each token
        L-->>A: delta
        A-->>B: event: token
    end
    A->>A: audit [Source N] citations
    A->>A: save session (only if completed)
    A-->>B: event: done {sessionId, unverifiedCitations}
```

The stream sends a heartbeat every 15 s and has an idle timeout between tokens. If generation fails part-way, the client gets an `error` event with a `partial` flag. If the client disconnects, the LLM request is aborted and nothing is saved.

### 3. Meeting notes to tasks

1. The user pastes notes (10–50,000 characters).
2. `POST /api/ai/summarize-meeting` asks the LLM for JSON output and rejects truncated responses. The output is validated against a zod schema, so the UI only ever receives well-formed data. This endpoint does not stream.
3. The user picks action items and a board. The frontend sends them to `POST /api/tasks/workspaces/:id/tasks/bulk` with an `importKey`. Repeating the same import is a no-op (`replayed: true`), and a different payload under the same key is rejected with `409`.

### 4. The AI agent: tools, proposals and approval

The agent answers one instruction with a **tool-calling loop** (ReAct style) over the OpenAI-compatible API of Groq/xAI. The LLM decides which tool to call next; ai-service runs it and feeds the result back, until the LLM answers.

```mermaid
sequenceDiagram
    actor U as User
    participant AI as ai-service (agent)
    participant L as LLM (Groq / xAI)
    participant S as Task / Document / Workspace / Chat services

    U->>AI: POST /api/ai/agent { instruction } (SSE)
    loop until the LLM answers (max 8 rounds, 15 tool calls, 2 min)
        AI->>L: conversation + tool definitions
        L-->>AI: call a tool (e.g. list_tasks)
        AI->>S: read as the user (their own token)
        S-->>AI: data
        AI-->>U: event: step / step_result
    end
    Note over AI: create_task / create_document / post_channel_message only PROPOSE:<br/>names, boards, channels and dates are resolved, nothing is written
    AI-->>U: event: answer, then approval_required { runId, actions }
    U->>AI: POST /api/ai/agent/runs/:runId/approve
    AI->>S: create the tasks (one idempotent bulk request), notes and chat messages, as the user
    AI-->>U: { status: approved, actions: [ done, … ] }
```

| Tools | |
|-------|---|
| Read (run during the loop) | `search_knowledge_base`, `list_documents`, `read_document`, `list_tasks` (overdue, due soon, status, assignee), `list_boards`, `get_team_members`, `list_channels` |
| Write (proposals only) | `create_task`, `create_document` (a note), `post_channel_message` (a public channel or one of the user's private groups; never a DM) |

**In the app** (`/dashboard/agent`), each tool call appears as it happens: a spinner, then a tick or a cross with a one-line summary and its duration. The answer is rendered as safe Markdown. Proposed changes are listed as cards with checkboxes, warnings (for example "no member matches that name") and the time left. After a decision each card shows *done*, *failed* or *rejected*. The history panel reopens past runs, and a run that is still pending can be approved from there.

**Small provider quotas.** On a free tier (for example Groq's 8,000 tokens a minute), the agent waits as the provider's `retry-after` says, halves the context of a round that is too large, skips searches that repeat an earlier one, and ends the run with `LLM_RATE_LIMITED` and how long to wait when the quota is used up.

**Safety by design:**

- **Your permissions only.** The agent calls the other services with the user's own token, so their usual membership and visibility checks apply.
- **Strict tools.** Only registered tools can run, and every argument is validated with zod.
- **Untrusted tool output.** Tool results are wrapped as untrusted data with a per-run nonce, so text inside a document cannot pose as instructions.
- **Approval before any change.** Approval belongs to the run's own user, is single-use (an atomic status change, so a double click creates nothing twice) and expires after 10 minutes.
- **No guessing.** An assignee name is matched to exactly one member; if it is unclear, the task is proposed unassigned with a warning.
- **Private history.** Each user sees only their own runs, and a run abandoned mid-way is not stored.

### 5. The literature review: read, group, write, verify

`POST /api/ai/generate-review` (SSE) takes 2 to 8 uploaded papers (`REVIEW_MAX_PAPERS`, default 8) and an optional focus.

1. **Read.** Each paper is read in full, in parts; the notes of the parts are merged into one **paper card** (title, authors, year, method, dataset, results, limitations, quotes). If the full read fails, a card is made from the first 20,000 characters. Cards are stored and reused by later reviews of the same paper.
2. **Group.** The cards are grouped into themes.
3. **Write.** One section per theme streams onto the page as it is written, then the introduction, research gaps and conclusion.
4. **Verify.** The server turns paper ids into `[Author et al., Year]` citations and removes ids the model invented, checks quotes against the paper text, and builds the comparison table and references from the cards. Skipped papers and citation problems are reported.

Every LLM call is sized to fit a per-minute token budget (Groq's free tier: 8,000 tokens a minute). A rate limit is waited out (shown as "Waiting about N s"); a used-up daily quota ends the review with `LLM_QUOTA_EXCEEDED` and keeps the cards already made. The optional backup provider (`BACKUP_LLM_*`, Gemini's OpenAI-compatible endpoint by default) is used only with the user's consent per review. The full protocol is in [docs/reference/api.md](docs/reference/api.md) §5c.

### 6. Team chat: REST writes, Socket.IO pushes

Every write (send, edit, delete, react, create or change a channel) is a REST call through the gateway (`/api/chat/...`). After each write, chat-service pushes the change over Socket.IO. The browser connects with WebSocket only, through the gateway's `/socket.io/` proxy, and authenticates with its access token in the handshake.

- **Rooms:** each socket joins its workspace room, the open channel's room and a personal `user:<id>` room. Private groups and direct messages are announced only to their members' personal rooms, and `mention:new` goes only to the person mentioned.
- **Live extras:** who is typing (throttled), who is online (in memory, per workspace), and a catch-up fetch (`after=`) after a reconnect.
- **Token expiry:** when the access token expires the server ends the socket; the client renews the token, reconnects and rejoins its rooms.
- **Removed members:** when the owner removes a member, workspace-service calls chat-service's internal route, which closes that member's sockets at once.
- **Limits:** sending is limited to 30 messages a minute per user at the gateway; messages are at most 4,000 characters and mention at most 20 people. A send carries a `clientMessageId`, so a retry never posts twice.

Presence lives in one chat process (there is no Redis adapter yet). The protocol is in [docs/reference/api.md](docs/reference/api.md) §4.7 and §5d.

---

## Engineering highlights

### Security and multi-tenancy

- **Defense in depth on identity.** The gateway verifies the JWT (HS256 pinned) and every service verifies it again. Bypassing the gateway therefore grants nothing.
- **Workspace isolation at every layer:**
  - Each request is checked live against workspace-service: `400` for a malformed id, `403` for a non-member, `503` if the check cannot run.
  - Each workspace's vectors live in their own Pinecone namespace.
  - Retrieved chunks are re-checked against live document records, so vectors of deleted documents are never shown.
  - Private chat groups and direct messages answer `404` to anyone who is not a member, the workspace owner included.
- **Refresh-token rotation with reuse detection:**
  - Refresh tokens are stored only as SHA-256 hashes, with a TTL index.
  - Both tokens live in httpOnly cookies (`rm_access`, `rm_refresh`), never in `localStorage` or a response body; the gateway refuses cross-site writes.
  - Each refresh atomically claims the presented token and issues a new pair.
  - Reusing a rotated token revokes every session the user has. The exception is a short grace window for concurrent refreshes, where the second request is only rejected.
  - Token lifetime bounds are enforced at startup.
- **Login hardening:**
  - Per-IP gateway limits.
  - A per-account throttle stored in MongoDB.
  - bcrypt comparison against a dummy hash for unknown emails, so response timing does not reveal whether an account exists.
- **Edge hardening at the gateway:**
  - A canonical-path guard rejects `//`, dot segments, encoded slashes and control characters.
  - Client-supplied `X-Internal-Token` and `X-Forwarded-*` headers are stripped.
  - `X-Powered-By` is removed from responses.
  - Helmet headers and a CORS allow-list. A wildcard is refused at startup.
  - Validated `TRUST_PROXY` settings.
  - WebSocket upgrades are accepted only on `/socket.io/` and only from allowed origins.
- **Prompt-injection mitigation.** Retrieved text and agent tool results are wrapped in nonce-tagged blocks, neutralized, and treated as untrusted data in the system prompt.
- **Least-privilege infrastructure:**
  - Each service gets its own MongoDB user with `readWrite` on its own database only.
  - Redis requires a password.
  - Docker ports are bound to `127.0.0.1`.
  - Services refuse to boot with missing, placeholder, short (<32 characters) or known-weak secrets.
- **Log and error redaction.** Credentials in URIs, JWTs, API keys and auth headers are redacted from logs. Clients receive fixed messages for provider errors.

### Reliable background processing

- **Pointer-only jobs.** The queue carries `{documentId, workspaceId}` only, never document text.
- **Atomic claim with a fencing token** (`claimSequence`). A slow or duplicate worker cannot overwrite a newer result. Running a second competing worker process is safe.
- **Recovery sweep.** It runs at startup and every 5 minutes, re-queues stalled or failed documents (up to 3 attempts), defers when the backlog is large, and finishes interrupted deletions. The Redis list's at-most-once delivery is made reliable by durable state in MongoDB.
- **Consistent deletes.** Vectors are deleted before the document record. If vector deletion fails, the delete is rolled back and the client gets `503`.

### Safe document parsing

- File-type check by extension **and** magic bytes.
- PDF and DOCX extraction runs in a **sandboxed child process**. It has no secrets in its environment, heap and memory caps, and a hard timeout with `SIGKILL`.
- DOCX archives are pre-checked for entry count and compression ratio (zip-bomb protection) before parsing.
- A concurrency gate limits extraction to 2 running and 8 queued. Extracted text is capped at 2 million characters.
- Uploaded originals are **private** Cloudinary assets with random IDs. The browser only gets a file through an authenticated streaming endpoint, never a storage URL.

### Streaming and resilience

- SSE with named events, heartbeats, idle and total timeouts, disconnect-driven abort and an explicit `partial` flag. The client treats only a `done` event as a complete answer.
- The gateway's upstream timeout is an **idle** timeout that resets on every chunk, so long streamed answers are not cut off.
- Rate limiters **fail open** if Redis is down, so a cache outage does not take the API offline. Health endpoints report the degraded state.
- Graceful shutdown on `SIGINT`/`SIGTERM` closes WebSockets first, drains HTTP and SSE connections, then closes the worker, MongoDB and Redis in order.

### Frontend session handling

- **Single-flight token refresh.** Concurrent `401`s share one refresh call.
- **Cross-tab coordination** through the Web Locks API and `storage` events. Tabs adopt tokens another tab already rotated instead of triggering reuse detection.
- A network error or `5xx` during refresh keeps the user signed in. Only an explicit rejection signs them out.
- **Hardened Markdown rendering:** no raw HTML, no images, http(s) links only, and KaTeX with `trust: false`. Production builds carry a Content-Security-Policy, and the pdf.js worker is self-hosted.

### Data integrity

- **Idempotent bulk import:** at most 50 tasks, all-or-nothing through a compensating rollback, with a payload hash plus `importKey`.
- **Subtask safety:** parent-chain cycles are rejected and nesting is capped at 20 levels.
- **Cursor pagination** (`limit`, `nextCursor`, `hasMore`) on document, board, task, activity, history and chat message lists.

---

## Tech stack

| Layer | Technologies |
|-------|--------------|
| **Frontend** | React 19, TypeScript, Vite 8, React Router 7, Zustand, TanStack Query, Axios, socket.io-client, Tailwind CSS 4 (notebook design tokens in `src/index.css`), Archivo and Literata (`@fontsource-variable`), lucide-react, react-hook-form + zod, @dnd-kit, react-pdf, react-markdown + remark-gfm + remark-math + rehype-katex |
| **Backend** | Node.js 22, TypeScript, Express 5, Mongoose 9, zod, jsonwebtoken, bcryptjs, multer, pdf-parse, mammoth, ioredis, Socket.IO 4 (chat-service) |
| **Gateway** | http-proxy-middleware (HTTP and WebSocket), express-rate-limit + rate-limit-redis, helmet, swagger-ui-express |
| **AI / RAG** | Voyage AI embeddings (`voyage-3`, 1024-dim), Pinecone, LangChain (text splitter, Voyage client), OpenAI SDK against Groq (`openai/gpt-oss-120b` by default) or xAI (`grok-4.5` by default); optional backup provider for the literature review (any OpenAI-compatible endpoint, Google Gemini by default) |
| **Data** | MongoDB 7.0 (one database per service), Redis 7.4 (rate limits, job queue), Cloudinary (private file storage) |
| **Tooling** | npm workspaces, Docker Compose (infrastructure), Node test runner via `tsx`, ESLint (zero warnings), GitHub Actions |

---

## Data model

Each service owns its own database. No service reads another service's database.

```mermaid
erDiagram
    USER ||--o{ REFRESH_TOKEN : "has sessions"
    WORKSPACE ||--o{ DOCUMENT : contains
    WORKSPACE ||--o{ BOARD : contains
    BOARD ||--o{ TASK : contains
    TASK ||--o{ TASK : "subtasks (parentTaskId)"
    TASK ||--o{ TASK_ACTIVITY : "history"
    WORKSPACE ||--o{ AI_SESSION : "Q&A history"
    WORKSPACE ||--o{ AGENT_RUN : "agent runs"
    WORKSPACE ||--o{ REVIEW_RUN : "literature reviews"
    WORKSPACE ||--o{ PAPER_CARD : "paper cards (one per document and model)"
    WORKSPACE ||--o{ CHANNEL : "chat channels"
    CHANNEL ||--o{ MESSAGE : contains
    CHANNEL ||--o{ CHANNEL_READ : "read position per user"
    DOCUMENT ||--o{ VECTOR : "chunks (Pinecone)"

    USER { string name string email string password_bcrypt }
    REFRESH_TOKEN { string tokenHash date rotatedAt date expiresAt }
    WORKSPACE { string name string ownerId string inviteCode array members }
    DOCUMENT { string originalName string fileType "pdf, docx or note" string noteType string embeddingStatus int embeddingAttempts int claimSequence }
    BOARD { string workspaceId string name }
    TASK { string title string status string priority string assigneeId date dueDate string importKey }
    TASK_ACTIVITY { string taskId string action object payload }
    AI_SESSION { string userId string query string answer array sources string aiModel }
    AGENT_RUN { string userId string instruction string status array steps array actions date expiresAt }
    REVIEW_RUN { string userId array documentIds string focus string status array papers string markdown }
    PAPER_CARD { string documentId string textHash string aiModel string coverage object card }
    CHANNEL { string name string type "public, private or dm" array memberIds date archivedAt }
    MESSAGE { string channelId string authorId string body array mentionIds array reactions string via }
    CHANNEL_READ { string channelId string userId date lastReadAt }
    VECTOR { string id "documentId-chunk-N" string text int chunkIndex }
```

| Database | Collections |
|----------|-------------|
| auth | `users`, `refreshtokens` (TTL), `loginthrottles` (TTL) |
| workspace | `workspaces` (members, invite code, removed members) |
| document | `documents` (uploads and notes: metadata, extracted text or note content, embedding state, soft delete) |
| task | `boards`, `tasks`, `taskactivities` |
| ai | `aisessions` (Q&A history), `agentruns` (agent steps, proposed changes and their approval state), `reviewruns` (literature reviews and their history), `papercards` (stored paper cards, reused across reviews) |
| chat | `channels` (public channels, private groups, direct messages), `messages`, `channelreads` (per-user read positions for unread counts) |
| Pinecone | one namespace per workspace. Vector id `<documentId>-chunk-<n>`, with metadata `documentId`, `workspaceId`, `uploadedBy`, `fileType`, `chunkIndex`, `text`, `embeddingModel` |
| Redis | `rl:*` rate-limit counters, `researchmind:embedding:jobs` list |

The entity fields above are simplified; the Mongoose models in `services/*/src/models/` are the source of truth. Task fields: `status` is `todo | in_progress | done`, and `priority` is `low | medium | high`. Note types: `note | meeting_summary | literature_review | report_section`.

---

## API overview

All routes go through the gateway at `http://localhost:5000/api`. Every route except register, login, refresh and logout needs an access token: the browser sends it in the httpOnly `rm_access` cookie (set by login), API clients may send `Authorization: Bearer <accessToken>` instead.

**Response envelope:**

- Success: `{ "success": true, "data": …, "message"?: … }`
- Error: `{ "success": false, "message": …, "errors"?: [...] }`
- Paged lists also carry `meta: { limit, nextCursor, hasMore }`.

| Area | Endpoints |
|------|-----------|
| **Auth** | `POST /auth/register` · `POST /auth/login` · `POST /auth/refresh` · `POST /auth/logout` · `GET /auth/me` |
| **Workspaces** | `POST /workspaces` · `GET /workspaces` · `POST /workspaces/join` · `GET /workspaces/:id` · `GET /workspaces/:id/membership` · `GET /workspaces/:id/members` · `DELETE /workspaces/:id/members/:userId` · `POST /workspaces/:id/members/:userId/readmit` |
| **Documents** | `POST /documents/upload` · `POST /documents/notes` · `GET /documents/workspace/:workspaceId` · `GET /documents/:id` · `GET /documents/:id/file` · `POST /documents/:id/reindex` · `DELETE /documents/:id` |
| **Boards** | `POST`, `GET /tasks/workspaces/:wid/boards` · `GET`, `PATCH`, `DELETE /tasks/workspaces/:wid/boards/:id` |
| **Tasks** | `POST`, `GET /tasks/workspaces/:wid/tasks` · `POST /tasks/workspaces/:wid/tasks/bulk` · `GET`, `PATCH`, `DELETE /tasks/workspaces/:wid/tasks/:id` · `GET /tasks/workspaces/:wid/tasks/:id/activities` |
| **AI** | `POST /ai/query` (SSE) · `POST /ai/search` · `GET /ai/sessions/workspace/:workspaceId` · `POST /ai/summarize-meeting` |
| **AI agent** | `POST /ai/agent` (SSE) · `GET /ai/agent/runs/workspace/:workspaceId` · `POST /ai/agent/runs/:runId/approve` · `POST /ai/agent/runs/:runId/reject` |
| **Literature review** | `POST /ai/generate-review` (SSE) · `GET /ai/review-options` · `GET /ai/reviews/workspace/:workspaceId` · `GET /ai/reviews/:reviewId` |
| **Chat** (all under `/chat/workspaces/:wid`) | `GET`, `POST /channels` · `PATCH /channels/:channelId` · `POST /channels/:channelId/members` · `DELETE /channels/:channelId/members/:userId` · `POST /channels/:channelId/read` · `POST /dms` · `GET`, `POST /channels/:channelId/messages` · `PATCH`, `DELETE /messages/:messageId` · `POST /messages/:messageId/reactions` |
| **Chat live updates** | Socket.IO at `ws://localhost:5000/socket.io/` (WebSocket transport only, access token in the handshake) |

**Gateway rate limits:**

| Scope | Limit |
|-------|-------|
| Login | 5 failed attempts per 15 min per IP |
| Register | 3 per hour per IP |
| All auth routes | 60 per min per IP |
| AI query and search (shared) | 30 per hour per user |
| Meeting summarizer | 20 per hour per user |
| AI agent runs | 15 per hour per user |
| Literature reviews | 5 per hour per user |
| Sending chat messages | 30 per min per user |
| Everything else | 100 per min per user |

The full reference, including request bodies, status codes, the SSE and Socket.IO protocols and internal routes, is in [docs/reference/api.md](docs/reference/api.md). Swagger UI is served at `http://localhost:5000/api-docs` when the gateway runs with `API_DOCS_ENABLED=true`.

---

## Project structure

```
ResearchMind/
├── frontend/                  React SPA (Vite)
│   ├── public/                Logo ("Folded R"), favicons
│   └── src/
│       ├── api/               Axios client, auth interceptors, per-service API modules
│       ├── components/        agent, auth, brand, chat, dashboard, documents, kanban,
│       │                      layout, review, ui, workspace
│       ├── pages/             Overview, Documents, AI Researcher, AI Agent, Literature Review,
│       │                      Meeting Notes, Kanban, Team Chat, sign-in, sign-up, create workspace
│       ├── hooks/             React Query and page hooks (documents, agent, review, chat, unread)
│       ├── lib/               Token refresh coordinator, session sync, chat socket, theme
│       ├── store/             Zustand stores (auth, workspace, running literature review)
│       ├── utils/             SSE readers, agent/review/chat state reducers, helpers
│       └── index.css          Notebook design tokens and utilities (light and dark)
├── services/
│   ├── api-gateway/           Proxy, JWT check, rate limits, path guard, WebSocket proxy
│   ├── auth-service/          Users, tokens, rotation, login throttle
│   ├── workspace-service/     Workspaces, invite codes, membership
│   ├── document-service/      Upload, sandboxed extraction, notes, queue producer, recovery sweep
│   ├── task-service/          Boards, tasks, activity, bulk import
│   ├── ai-service/            RAG, SSE answers, summarizer, AI agent, literature review, embedding worker
│   ├── chat-service/          Channels, groups, DMs, messages, reactions, mentions, Socket.IO
│   └── notification-service/  Empty placeholder (not implemented)
├── packages/
│   ├── shared/                Auth middleware, membership client, errors, redaction,
│   │                          lifecycle (listen/mongo/redis/shutdown), paging, CORS
│   └── validation/            zod schemas (auth, workspace, task, ai, note, chat) + validate()
├── tests/                     100 test files (unit, integration, timing) + helpers and fixtures
├── docker/mongo/              Per-service MongoDB user provisioning script
├── docker-compose.yml         MongoDB + Redis (loopback only, credentials required)
├── docker-compose.tools.yml   Optional mongo-express
├── scripts/ci/                CI helpers (infra wait, TAP checks, report scan)
├── postman/                   Postman collections
├── .github/workflows/ci.yml   CI pipeline
└── docs/                      Architecture, security, API, env vars, design, deployment plan, ADRs, testing
```

---

## Getting started

### Prerequisites

- **Node.js** `>=22.12 <23` (`.nvmrc`: `22.14.0`) and **npm** `>=10.9 <11`
- **Docker** with Compose v2 (for MongoDB and Redis)
- Accounts and API keys for:
  - **Cloudinary**
  - **Voyage AI**
  - **Pinecone**: create an index with **dimension 1024** and the **cosine** metric
  - **Groq** or **xAI**
  - Optional: a **Google AI Studio** (Gemini) key, for the literature review's backup provider

### 1. Clone and install

```bash
git clone https://github.com/Nandha1306/ResearchMind.git
cd ResearchMind
npm install          # one install covers frontend/, services/* and packages/*
```

### 2. Start MongoDB and Redis

```bash
cp -n .env.example .env   # fill in every value: root, Redis and per-service MongoDB credentials
docker compose up -d
```

There are no default credentials, so Compose refuses to start while any value is empty.

- Each service's MongoDB user (auth, workspace, document, task, ai and chat) is created when the data volume is first initialised.
- Service passwords must be at least 16 characters, using `A-Z a-z 0-9 . _ ~ -` only (for example, `openssl rand -hex 24`).

### 3. Configure the services

Copy each example file and fill it in:

```bash
for d in services/api-gateway services/auth-service services/workspace-service \
         services/document-service services/task-service services/ai-service \
         services/chat-service frontend; do
  cp -n "$d/.env.example" "$d/.env"
done
```

On PowerShell, `Copy-Item` has no no-clobber switch, so check that each `.env` does not already exist before copying (see [docs/onboarding.md](docs/onboarding.md#4-environment-configuration)).

Secrets must be at least 32 characters. Generate them with `openssl rand -hex 48` or `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.

| Variable | Used by | Notes |
|----------|---------|-------|
| `JWT_ACCESS_SECRET` | all seven services | **Required.** Must be the same value everywhere. |
| `JWT_REFRESH_SECRET` | auth | **Required.** Must differ from the access secret. |
| `INTERNAL_SERVICE_TOKEN` | auth, workspace, document, task, ai, chat | **Required.** Must be the same value everywhere. |
| `MONGO_URI` | auth, workspace, document, task, ai, chat | **Required.** Use that service's own user and database from the root `.env`. |
| `REDIS_URL` | gateway, document, ai | `redis://:<REDIS_PASSWORD>@127.0.0.1:6379` |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | document | **Required** for uploads. |
| `VOYAGE_API_KEY` | ai | **Required.** Optional: `VOYAGE_MODEL` (default `voyage-3`), `VOYAGE_EMBEDDING_DIMENSION` (default `1024`). |
| `PINECONE_API_KEY`, `PINECONE_INDEX` | ai | **Required.** The index dimension must match the embedding dimension, or ai-service will not start. |
| `XAI_API_KEY` or `GROQ_API_KEY` | ai | **Required.** A `gsk_` key selects Groq. Optional: `XAI_MODEL`, `XAI_BASE_URL`, `MIN_RELEVANCE_SCORE` (default `0.2`). |
| `BACKUP_LLM_API_KEY`, `BACKUP_LLM_MODEL` | ai | Optional. Both are needed to offer the literature review's backup provider (Gemini by default). On a free tier also set `REVIEW_RUN_TIMEOUT_MS=1800000`. |
| `*_SERVICE_URL` | gateway, workspace, document, task, ai | Service addresses, including `CHAT_SERVICE_URL` (gateway, workspace, ai). The defaults match the ports above. |
| `ACCESS_TOKEN_EXPIRES`, `REFRESH_TOKEN_EXPIRES` | auth | Defaults `5m` (max `15m`) and `7d` (max `30d`). |
| `CORS_ORIGIN`, `TRUST_PROXY`, `API_DOCS_ENABLED` | gateway | Optional. Without `CORS_ORIGIN`, only localhost origins are allowed (for HTTP and the chat WebSocket). |
| `VITE_API_URL` | frontend | Default `http://localhost:5000/api` |

Every variable is described in [docs/reference/environment-variables.md](docs/reference/environment-variables.md).

### 4. Run

```bash
npm run dev            # all seven services + the frontend
npm run dev:services   # backend only (gateway, auth, workspace, doc, task, ai, chat)
npm run dev:chat       # a single service (also: dev:gateway, dev:auth, dev:workspace, dev:doc, dev:task, dev:ai, dev:frontend)
```

Open **http://localhost:5173**, register, then create a workspace or join one with an invite code. The full setup guide, with troubleshooting, is [docs/onboarding.md](docs/onboarding.md).

---

## Testing and CI

The test suite uses **Node's built-in test runner** (`node:test` via `tsx`). It runs against **real, disposable MongoDB and Redis** instances. External providers (Cloudinary, Voyage, Pinecone, the LLM) are always replaced with stubs.

```bash
# Point the tests at DISPOSABLE instances on loopback, on non-default ports (27017 and 6379 are refused)
TEST_MONGO_URI=mongodb://127.0.0.1:27095 TEST_REDIS_URL=redis://127.0.0.1:6395 npm test
# npm test runs the unit + integration suites, then the serialized timing suites
npm run typecheck:tests
npm run lint
```

The **100 test files** cover:

- Gateway security: path guard, CORS, header stripping, rate limits, trust proxy, upstream timeouts
- JWT hardening, refresh rotation and expiry, login throttling and timing
- Workspace isolation and owner permissions
- RAG context isolation and live-document filtering
- The AI agent: the tool loop and its limits, every tool (including the chat tools), prompt-injection handling, provider quota handling, and the approval flow (single use, expiry, ownership, concurrent approvals), with a scripted fake LLM
- Notes: creation, validation, indexing hand-off and client/server rule parity
- The literature review: reading papers in parts with the 20,000-character fallback, stored paper cards, themes, citations checked by the server, the comparison table and references, private history, provider rate limits (waits as `retry-after` says, every request within 8,000 tokens a minute), with a fake LLM; the page's stream reader and state, and the store that keeps a review running while the user is on another page
- Team chat: channels, messages, edit and delete, reactions, members-only groups and DMs, unread and mention counts, @mention rules, and Socket.IO through chat-service and the gateway (rooms, typing, presence, removed members); the client's chat state, socket reconnects and mention helpers
- SSE streaming, disconnects and heartbeats
- The PDF/DOCX extraction sandbox and upload limits
- The embedding job lifecycle
- Log redaction
- Compose security and repository hygiene
- Frontend helper modules: the Q&A, agent and review stream parsers, page state, token refresh and CSP

React components are not tested in a browser, and no test calls a live provider. See [docs/testing.md](docs/testing.md) for the file-by-file map.

**GitHub Actions** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs on pushes and pull requests to `develop` and `main`, with five jobs. The project runs on Node 22 (`.nvmrc`); the pinned actions themselves use the Node 24 runtime.

| Job | Checks |
|-----|--------|
| `static` | Lockfile integrity, typecheck of every service, the frontend and the tests, ESLint at zero warnings with a suppression ratchet, no `.only` tests |
| `build` | Builds all services and the frontend. Verifies the CSP meta tag is present and that the pdf.js worker is not loaded from a CDN. |
| `test` | Runs the unit and timing suites against authenticated MongoDB 7.0 and password-protected Redis 7.4, with minimum test-count floors (at least 794 unit and 57 timing tests) and no unexpected skips |
| `compose-runtime` | Brings up the real Compose stack and verifies its security properties |
| `audit` | `npm audit` on production dependencies |

---

## Project status

**Implemented:** everything described above. Development follows the phases in [ResearchMind_readme.md](ResearchMind_readme.md#16-phase-by-phase-build-plan):

| Phase | What | Status |
|-------|------|--------|
| 1–4 | Foundation, document ingestion, RAG pipeline, meeting summarizer and tasks | Done |
| 5 | AI agent: tool loop, approval-gated tasks, notes and chat messages, AI Agent page | Done |
| 6 | Literature review generator and page, optional backup provider | Done |
| 7 | Team chat: chat-service, Socket.IO through the gateway, private groups, DMs, unread counts, @mentions, agent chat tools | Done |
| UI | Notebook redesign across every screen, light and dark themes, new logo | Done |
| 8 | Notifications and progress dashboard | Not started |
| 9 | Polish and deploy | Partial: CI and a dark theme exist; nothing is deployed |

**Not implemented yet:**

- The report drafter and the onboarding summary. The Sources, Analytics, Report Drafter and Settings pages are placeholders.
- Notifications (`notification-service` is an empty placeholder; chat @mentions are shown in the app only), a caching layer and Redis pub/sub. Chat presence runs in one process (no Socket.IO Redis adapter).
- Password reset, Google sign-in and profile editing. The buttons say "coming soon".
- Uploading Markdown or TXT files. Uploads accept PDF and DOCX; Markdown notes are written in the app.
- Multi-turn conversation memory in Q&A. Each question is answered on its own.
- Workspace roles beyond owner and member, and expiring invite codes.
- Service Dockerfiles and a deployment. Compose runs only the infrastructure (MongoDB and Redis). A $0 hosting plan is written up in [docs/deployment/free-tier-plan.md](docs/deployment/free-tier-plan.md), but nothing is deployed yet.
- Browser end-to-end tests.

The external providers (Cloudinary, Voyage AI, Pinecone, Groq/xAI, Gemini) are exercised only through stubs in the automated tests.

---

## Further documentation

| Topic | Document |
|-------|----------|
| Documentation index | [docs/README.md](docs/README.md) |
| Developer onboarding (setup, env files, running) | [docs/onboarding.md](docs/onboarding.md) |
| Full product design, status and roadmap | [ResearchMind_readme.md](ResearchMind_readme.md) |
| System architecture | [docs/architecture/system-architecture.md](docs/architecture/system-architecture.md) |
| Security model | [docs/architecture/security.md](docs/architecture/security.md) |
| Documents, embeddings and RAG | [docs/architecture/documents-and-ai.md](docs/architecture/documents-and-ai.md) |
| Background jobs | [docs/operations/background-jobs.md](docs/operations/background-jobs.md) |
| API reference (REST, SSE, Socket.IO, internal routes) | [docs/reference/api.md](docs/reference/api.md) |
| Environment variables | [docs/reference/environment-variables.md](docs/reference/environment-variables.md) |
| Testing and CI | [docs/testing.md](docs/testing.md) |
| UI design guide (the notebook) | [docs/design/notebook-ui.md](docs/design/notebook-ui.md) |
| Running the infrastructure (Docker) | [docs/deployment/docker-process.md](docs/deployment/docker-process.md) |
| Free-tier deployment plan (not yet carried out) | [docs/deployment/free-tier-plan.md](docs/deployment/free-tier-plan.md) |
| Frontend | [frontend/README.md](frontend/README.md) |
| Architecture decision records | [docs/adr/](docs/adr/) |
