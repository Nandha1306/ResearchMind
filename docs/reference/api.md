# API reference

This reference was built from the route registrations, mount prefixes, gateway proxy filters, validation schemas and controllers on branch `fix/wave-4`, and kept current through Phase 7 (agent, literature review, team chat; re-checked on `feature/ui-notebook-redesign`). Paths are given **as seen through the API gateway** (`http://localhost:5000`). The frontend calls `${VITE_API_URL}` (default `http://localhost:5000/api`) plus the path after `/api`.

Contents:
1. Conventions (envelope, authentication, errors, body limits)
2. Rate limits
3. Route index
4. Route details: Auth · Workspaces · Documents · Boards · Tasks · AI · Chat
5. SSE protocol of `POST /api/ai/query`; 5a agent SSE; 5b agent approvals; 5c literature review SSE; 5d chat Socket.IO
6. Response object shapes
7. Internal service-to-service routes
8. Health endpoints and Swagger UI
9. Swagger files vs. code
10. Unverified items

---

## 1. Conventions

### 1.1 Gateway routing (`services/api-gateway/src/app.ts`)

| Gateway prefix (`pathFilter`) | Target (env, default) | Gateway auth | Gateway rate limiters |
|---|---|---|---|
| `/api/auth` | `AUTH_SERVICE_URL`, `http://localhost:5001` | **none** | `POST /api/auth/login`, `POST /api/auth/register`, then `auth-api` (60/min per IP) for every auth route (SEC-021) |
| `/api/workspaces` | `WORKSPACE_SERVICE_URL`, `http://localhost:5002` | `authenticate` | general |
| `/api/documents` | `DOCUMENT_SERVICE_URL`, `http://localhost:5003` | `authenticate` | general |
| `/api/tasks` | `TASK_SERVICE_URL`, `http://localhost:5004` | `authenticate` | general |
| `/api/ai` | `AI_SERVICE_URL`, `http://localhost:5006` | `authenticate` | AI-specific, then general |
| `/api/chat` (Phase 7) | `CHAT_SERVICE_URL`, `http://localhost:5007` | `authenticate` | `chat-message` on sending, then general |
| `/socket.io/` WebSocket upgrades only (Phase 7, PR 2) | `CHAT_SERVICE_URL`, `http://localhost:5007` | none at the gateway: `Origin` check, the access cookie becomes a Bearer header, then chat-service checks the token in the Socket.IO handshake (§5d) | none (chat-service limits sockets per user and events per socket) |

- **Paths are forwarded unchanged.** The proxy is mounted at the root, and each service mounts its router under the same `/api/...` prefix.
- **The gateway parses no bodies.** It streams them through.
- **`/internal/*` is never proxied.** No path filter covers it.
- **The gateway checks the bearer token only.** It does **not** check workspace membership. Every service also verifies the token itself.
- **Request id (ISS-044).** Every response from the gateway carries `X-Request-ID`. A client-supplied `X-Request-ID` matching `^[A-Za-z0-9._:-]{1,128}$` is kept; anything else is replaced by a new UUID. The id is forwarded to the upstream service and appears in every service's access log, so one request can be followed across services.
- **Upstream timeout (RT-003).** If an upstream service sends nothing (no response and no data) for `GATEWAY_UPSTREAM_IDLE_TIMEOUT_MS` (default 120 s), the gateway answers **504** `The service took too long to respond. Please try again.` The timer restarts on every chunk of data, so answer streams are not cut. The upstream may still complete the work after the 504.
- **Security headers (SEC-008, SEC-017).** Gateway responses carry helmet's default headers including a `Content-Security-Policy` (`default-src 'self'` …). Swagger UI at `/api-docs` (only when `API_DOCS_ENABLED=true`, SEC-016) works under it. Upstream `X-Powered-By` headers are removed.
- **CORS (SEC-015).** Only the gateway answers CORS. `CORS_ORIGIN` unset: any `http://localhost:<port>` or `http://127.0.0.1:<port>` origin (local development); set: exactly the listed origins. A disallowed origin gets no `Access-Control-Allow-Origin`. `*` or a malformed entry stops the gateway at startup.
- **WebSockets (Phase 7, PR 2).** Upgrades bypass Express (no CORS middleware, path guard or limiters), so `services/api-gateway/src/realtime/chat-socket-proxy.ts` handles the server's `upgrade` event itself: only the exact path `/socket.io/` is proxied (anything else **404**); a present `Origin` must pass the `CORS_ORIGIN` allow-list (otherwise **403**; a request without `Origin` is not a browser and still needs a token); the client headers listed under W6-SEC-03 are removed; when either half of a proxied connection closes the other is closed too, and shutdown closes them all before the server. Plain HTTP requests to `/socket.io/` get the JSON 404.
- **Unknown routes (ISS-041).** Any path that no proxy, `/health` or `/api-docs` handles, and any unknown route inside a service, answers **404** `{ "success": false, "message": "Route not found" }` (JSON; the path is not echoed). It used to be Express's HTML `Cannot GET …` page.

### 1.2 Authentication

- **Access token.** Send `Authorization: Bearer <accessToken>`. Tokens are HS256 JWTs signed with `JWT_ACCESS_SECRET`; the payload is `{ userId }` and the default lifetime is 5 min (`ACCESS_TOKEN_EXPIRES`, SEC-007; it was 15 min before Wave 4). Every verifier pins `algorithms: ["HS256"]`. Since Wave 5 every verifier goes through one shared `verifyAccessToken` (`packages/shared/auth/access-token.ts`, SEC-019/ISS-047), which also requires `userId` to be a 24-character hex string; any other payload (missing, an object, a number, another string) is rejected with the same 401 as an invalid signature. Refresh tokens get the same `userId` check.
- **Gateway `authenticate`** (`services/api-gateway/src/middlewares/auth.middleware.ts`):
  - No `Bearer ` prefix: **401** `Unauthorized`.
  - Verification fails: **401** `Invalid token`.
- **Service-level messages:**
  - Shared `authenticate` (document, task, ai, chat; `packages/shared/auth/authenticate.ts`) and auth-service: **401** `Authentication required`, or `Invalid or expired access token`.
  - workspace-service: **401** `Unauthorized`, or `Invalid or expired token`.
- **Refresh token.** Sent in the JSON body of `/api/auth/refresh` and `/api/auth/logout`, not in a header or cookie.

### 1.3 Workspace membership checks

document, task, ai and chat services call workspace-service with the caller's own bearer token (`packages/shared/auth/workspace-membership.ts`).

| Outcome | Status | Message |
|---|---|---|
| Workspace id is not a 24-hex ObjectId | 400 | `Invalid workspace ID` |
| No `Authorization` header forwarded, or workspace-service answers 401 | 401 | `Authentication required` |
| Not a member | 403 | Route-specific (see each route) |
| Timeout (3 s), network error, non-2xx or malformed reply | **503** | `Workspace access could not be verified right now. Please try again.` |

Task assignees are validated with `GET /api/workspaces/:id`. When that lookup returns 404 or 403, the caller gets **403** `You are not a member of this workspace`.

### 1.4 Response envelope

- Success: `{ "success": true, "data": ..., "message"?: string }`. Some routes add fields; each route lists them.
- Error: `{ "success": false, "message": string }`.
- Zod validation failures (`packages/validation/validation.ts`) also return `"errors": string[]`. `message` is those strings joined with `", "`.
- Unknown body keys are **stripped** by `validate()`.
- There are no machine-readable error codes (product scope, ISS-041/REQ-020). `ResearchMind_readme.md` §13 describes a `{ error: { code } }` envelope as a design only.
- Unknown routes use this envelope too: **404** `Route not found` (ISS-041, §1.1).
- **List paging (ISS-043, additive).** The list routes for documents, boards, tasks and task activities accept optional `limit` and `cursor` query parameters and add `meta: { limit, nextCursor, hasMore }` next to `data`:
  - `limit` defaults to the cap and is clamped to it: documents 500, tasks 500, boards 200, activities 200. A non-integer or `< 1` `limit` returns **400**.
  - `cursor` is the opaque `meta.nextCursor` of the previous page (base64url of `createdAt|_id`). A malformed cursor returns **400** `Invalid cursor`.
  - Order is stable: newest first (`createdAt` desc, `_id` desc) for documents, tasks and activities; oldest first for boards.
  - `hasMore: false` and `nextCursor: null` on the last page. Without `limit`/`cursor` the response shape is unchanged apart from `meta`, and holds everything up to the cap.
  - The frontend follows `nextCursor` for up to 10 pages per list and shows "Showing the first N …" when more exist.

### 1.5 Error statuses produced

Mapped by `packages/shared/errors/error.middleware.ts` unless noted otherwise.

| Status | When | Message |
|---|---|---|
| 400 | Zod validation | joined messages, plus `errors[]` |
| 400 | Malformed JSON body | `Malformed JSON in request body` |
| 400 | Mongoose `CastError` (a malformed ObjectId reaching a query) | `Invalid resource ID` |
| 400 | Mongoose `ValidationError` | Mongoose message |
| 400 | Other multer errors (wrong field name, too many parts) | multer message |
| 401 | See §1.2. Internal routes return `Unauthorized` | — |
| 403 | Not a workspace member | route-specific |
| 404 | Not found, or found but not visible to the caller (route-specific) | route-specific |
| 404 | Unknown route, in any service or at the gateway (`notFoundHandler`, ISS-041) | `Route not found` |
| 409 | Business conflicts (route-specific). Mongo duplicate key `11000` | `A resource with the same unique value already exists` |
| 410 | Internal routes only (document deleted) | — |
| 413 | JSON body > 100 kB (Express `express.json()` default); `POST /api/ai/summarize-meeting` allows 320 kB so 50,000 characters of any script fit (REQ-082) | `Request body is too large` |
| 413 | Upload > 10 MB | `File is too large` |
| 415 / 422 | Upload type or content problems (§4.3) | — |
| 429 | Gateway rate limit (§2) | limiter message |
| 500 | Anything unclassified | `Internal Server Error` |
| 504 | Gateway: the upstream service sent nothing for `GATEWAY_UPSTREAM_IDLE_TIMEOUT_MS` (§1.1) | `The service took too long to respond. Please try again.` |
| 502 | LLM failure on non-streaming AI routes; Cloudinary failure on upload; Voyage or Pinecone failure on `POST /api/ai/search` (RT-011) | `AI service is temporarily unavailable. Please try again.` / `File storage is temporarily unavailable. Please try again later.` / the search route's fixed retrieval message (§4.6) |
| 503 | Gateway cannot reach the upstream service (`handleProxyError`) | `Service temporarily unavailable. Please try again.` |
| 503 | MongoDB unavailable (driver connection errors, buffering timeout) | `Service temporarily unavailable. Please try again later.` |
| 503 | Membership check failed (§1.3); vector cleanup failed on delete; indexing queue unavailable on re-index | route-specific |

---

## 2. Rate limits

Defined in `services/api-gateway/src/middlewares/rate-limit.middleware.ts`.

- **Storage.** Counters live in Redis (`REDIS_URL`) under the prefix `rl:<name>:`.
- **Fail-open.** If Redis errors, requests are **not** limited (`passOnStoreError: true`).
- **Headers.** `RateLimit` and `RateLimit-Policy` (IETF draft-7). Legacy `X-RateLimit-*` headers are off.
- **429 body.** `{ success: false, message }`.

| Limiter | Applies to | Limit | Key | Notes / 429 message |
|---|---|---|---|---|
| `login` | `POST /api/auth/login` | 5 per 15 min | client IP | Only **failed** responses (status ≥ 400) count (`skipSuccessfulRequests`). `Too many sign-in attempts. Please wait 15 minutes and try again.` |
| `register` | `POST /api/auth/register` | 3 per hour | client IP | Every request counts. `Too many accounts created from this network. Please try again later.` |
| `ai-query` | `POST /api/ai/query`, `POST /api/ai/search` (shared counter) | 30 per hour | `user:<userId>` | `You've reached the hourly limit for AI research requests. Please try again later.` |
| `ai-summarize` | `POST /api/ai/summarize-meeting` | 20 per hour | `user:<userId>` | `You've reached the hourly limit for meeting summaries. Please try again later.` |
| `ai-agent` (Phase 5) | `POST /api/ai/agent` | 15 per hour | `user:<userId>` | Own budget: one run makes several LLM calls and searches. `You've reached the hourly limit for AI agent runs. Please try again later.` |
| `ai-review` (Phase 6) | `POST /api/ai/generate-review` | 5 per hour | `user:<userId>` | Own budget: one review reads every selected paper in full and makes about 10–30 LLM calls. `You've reached the hourly limit for literature reviews. Please try again later.` |
| `chat-message` (Phase 7) | `POST /api/chat/workspaces/:workspaceId/channels/:channelId/messages` | 30 per minute | `user:<userId>` | Enough for a fast conversation, too few to flood a channel. `You're sending messages too quickly. Please wait a moment.` |
| `api` (general) | everything under `/api/workspaces`, `/api/documents`, `/api/tasks`, `/api/ai`, `/api/chat` | 100 per minute | `user:<userId>` | Applied after the AI limiters, so AI calls count against both. `Too many requests. Please slow down and try again shortly.` |
| `auth-api` (`authApiRateLimiter`, Wave 5) | every `/api/auth/*` route: refresh, `/me`, logout, and login/register after their own limiters | 60 requests per minute | client IP | SEC-021: refresh, `/me` and logout used to have no limit. `Too many requests. Please slow down and try again shortly.` A `429` on refresh does **not** sign the SPA out; it keeps the session and retries later. |

- **No unlimited auth routes since Wave 5.** `/api/auth/refresh`, `/api/auth/me` and `/api/auth/logout` share the `auth-api` limit (60 requests per minute per IP).
- **Rejected tokens are not counted.** The user-keyed limiters run after gateway `authenticate`, so requests it rejects never reach them.
- **IP keys.** These use Express `req.ip`. By default the gateway trusts no proxy, so `req.ip` is the socket address. Behind a reverse proxy set `TRUST_PROXY` (RT-008) to the number of proxies or their addresses; `true` and over-broad CIDRs (below `/8` IPv4 or `/32` IPv6, for example `0.0.0.0/0`) are refused at startup. **Without `TRUST_PROXY` behind a proxy, every user shares the proxy's address, so the per-IP limits (login, register, `auth-api`) apply to all users together.**

---

## 3. Route index

Key:
- **FE** = called by `frontend/src/api/*.ts`.
- **M** = workspace membership is checked.

| Method | Path | Auth | M | FE | Section |
|---|---|---|---|---|---|
| POST | `/api/auth/register` | — | — | yes | 4.1 |
| POST | `/api/auth/login` | — | — | yes | 4.1 |
| POST | `/api/auth/refresh` | refresh token in body | — | yes | 4.1 |
| GET | `/api/auth/me` | Bearer (auth-service) | — | yes | 4.1 |
| POST | `/api/auth/logout` | Bearer (auth-service) + refresh token in body | — | yes | 4.1 |
| POST | `/api/workspaces` | Bearer | — | yes | 4.2 |
| GET | `/api/workspaces` | Bearer | — | yes | 4.2 |
| POST | `/api/workspaces/join` | Bearer | — | yes | 4.2 |
| GET | `/api/workspaces/:workspaceId/membership` | Bearer | (answers it) | no (used by services) | 4.2 |
| GET | `/api/workspaces/:workspaceId` | Bearer | yes (404) | no (used by task-service) | 4.2 |
| GET | `/api/workspaces/:workspaceId/members` | Bearer | yes (404) | yes | 4.2 |
| DELETE | `/api/workspaces/:workspaceId/members/:userId` | Bearer | **owner only** | yes | 4.2 |
| POST | `/api/workspaces/:workspaceId/members/:userId/readmit` | Bearer | **owner only** | no | 4.2 |
| POST | `/api/documents/upload` | Bearer | yes | yes | 4.3 |
| POST | `/api/documents/notes` (Phase 5) | Bearer | yes | yes | 4.3 |
| GET | `/api/documents/:id/file` | Bearer | yes | yes | 4.3 |
| GET | `/api/documents/workspace/:workspaceId` | Bearer | yes | yes | 4.3 |
| GET | `/api/documents/:id` | Bearer | yes | no | 4.3 |
| DELETE | `/api/documents/:id` | Bearer | **owner only** | yes | 4.3 |
| POST | `/api/documents/:id/reindex` | Bearer | yes | yes | 4.3 |
| POST | `/api/tasks/workspaces/:workspaceId/boards` | Bearer | yes | yes | 4.4 |
| GET | `/api/tasks/workspaces/:workspaceId/boards` | Bearer | yes | yes | 4.4 |
| GET | `/api/tasks/workspaces/:workspaceId/boards/:id` | Bearer | yes | no | 4.4 |
| PATCH | `/api/tasks/workspaces/:workspaceId/boards/:id` | Bearer | yes | no | 4.4 |
| DELETE | `/api/tasks/workspaces/:workspaceId/boards/:id` | Bearer | **owner only** | no | 4.4 |
| POST | `/api/tasks/workspaces/:workspaceId/tasks` | Bearer | yes | yes | 4.5 |
| POST | `/api/tasks/workspaces/:workspaceId/tasks/bulk` | Bearer | yes | yes | 4.5 |
| GET | `/api/tasks/workspaces/:workspaceId/tasks` | Bearer | yes | yes | 4.5 |
| GET | `/api/tasks/workspaces/:workspaceId/tasks/:id` | Bearer | yes | yes | 4.5 |
| GET | `/api/tasks/workspaces/:workspaceId/tasks/:id/activities` | Bearer | yes | yes | 4.5 |
| PATCH | `/api/tasks/workspaces/:workspaceId/tasks/:id` | Bearer | yes | yes | 4.5 |
| DELETE | `/api/tasks/workspaces/:workspaceId/tasks/:id` | Bearer | **owner only** | yes | 4.5 |
| POST | `/api/ai/query` (SSE) | Bearer | yes | yes | 4.6, 5 |
| POST | `/api/ai/search` | Bearer | yes | yes | 4.6 |
| GET | `/api/ai/sessions/workspace/:workspaceId` | Bearer | yes | yes | 4.6 |
| POST | `/api/ai/summarize-meeting` | Bearer | yes | yes | 4.6 |
| POST | `/api/ai/agent` (SSE, Phase 5) | Bearer | yes | yes | 4.6, 5a |
| GET | `/api/ai/agent/runs/workspace/:workspaceId` (Phase 5) | Bearer | yes | yes | 4.6 |
| POST | `/api/ai/agent/runs/:runId/approve` (Phase 5) | Bearer | own run, member | yes | 5b |
| POST | `/api/ai/agent/runs/:runId/reject` (Phase 5) | Bearer | own run, member | yes | 5b |
| POST | `/api/ai/generate-review` (SSE, Phase 6) | Bearer | yes | yes | 4.6, 5c |
| GET | `/api/ai/reviews/workspace/:workspaceId` (Phase 6) | Bearer | yes | yes | 4.6 |
| GET | `/api/ai/reviews/:reviewId` (Phase 6) | Bearer | own review, member | yes | 4.6 |
| GET | `/api/ai/review-options` (Phase 6) | Bearer | — | yes | 4.6 |
| GET | `/api/chat/workspaces/:workspaceId/channels` (Phase 7) | Bearer | yes | yes | 4.7 |
| POST | `/api/chat/workspaces/:workspaceId/channels` (Phase 7) | Bearer | yes | yes | 4.7 |
| PATCH | `/api/chat/workspaces/:workspaceId/channels/:channelId` (Phase 7) | Bearer | creator or owner (public); admin (private group) | yes | 4.7 |
| POST | `/api/chat/workspaces/:workspaceId/channels/:channelId/members` (Phase 7) | Bearer | group member | yes | 4.7 |
| DELETE | `/api/chat/workspaces/:workspaceId/channels/:channelId/members/:userId` (Phase 7) | Bearer | self, or group admin | yes | 4.7 |
| POST | `/api/chat/workspaces/:workspaceId/channels/:channelId/read` (Phase 7) | Bearer | yes | yes | 4.7 |
| POST | `/api/chat/workspaces/:workspaceId/dms` (Phase 7) | Bearer | yes | yes | 4.7 |
| GET | `/api/chat/workspaces/:workspaceId/channels/:channelId/messages` (Phase 7) | Bearer | yes | yes | 4.7 |
| POST | `/api/chat/workspaces/:workspaceId/channels/:channelId/messages` (Phase 7) | Bearer | yes | yes | 4.7 |
| PATCH | `/api/chat/workspaces/:workspaceId/messages/:messageId` (Phase 7) | Bearer | author | yes | 4.7 |
| DELETE | `/api/chat/workspaces/:workspaceId/messages/:messageId` (Phase 7) | Bearer | author; owner (public) or admin (private group) | yes | 4.7 |
| POST | `/api/chat/workspaces/:workspaceId/messages/:messageId/reactions` (Phase 7) | Bearer | yes | yes | 4.7 |

"Bearer" means the token is checked by both the gateway and the service, except where the table says "(auth-service)".

---

## 4. Route details

### 4.1 Auth (`services/auth-service/src/routes/auth.routes.ts`, mounted at `/api/auth`)

**Sessions are httpOnly cookies.** Sign-in, registration and refresh set two cookies, and sign-out clears them. No token ever appears in a request or response body.

| Cookie | Holds | Attributes |
|---|---|---|
| `rm_access` | access token | `HttpOnly; SameSite=Lax; Path=/; Max-Age=<token lifetime>`, plus `Secure` in production |
| `rm_refresh` | refresh token | `HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=<token lifetime>`, plus `Secure` in production |

- Browsers send requests with credentials (`withCredentials` / `credentials: "include"`).
- The gateway turns `rm_access` into `Authorization: Bearer …` for every route, so a Bearer header still works for API clients and wins over the cookie.
- Every state-changing request must come from an allowed origin (`Origin`, or `Referer` when a session cookie is present without `Origin`). Otherwise the answer is **403** `This request did not come from an allowed site.` (CSRF guard).

See [security](../architecture/security.md) §2.

#### POST `/api/auth/register`

- **Body** (`registerSchema`):
  - `name`: string, ≥ 2 chars.
  - `email`: valid email.
  - `password`: string, ≥ 8 chars, with at least one letter and one digit.
- **201:** `{ success, message: "User registered successfully", data: { user: { id, name, email, avatar } } }`, plus `Set-Cookie` for `rm_access` and `rm_refresh` (the new user is signed in).
- **Errors:**
  - 400 validation.
  - 409 `User already exists`.
  - 429.
  - 503.

#### POST `/api/auth/login`

- **Body** (`loginSchema`): `email` (valid email), `password` (non-empty).
- **200:** `{ success, message: "Login successful", data: { user: { id, name, email, avatar } } }`, plus `Set-Cookie` for `rm_access` and `rm_refresh`.
- **Errors:**
  - 400 validation.
  - 401 `Invalid credentials`, for both an unknown email and a wrong password.
  - 429.
  - 503.

#### POST `/api/auth/refresh`

- **Input:** the `rm_refresh` cookie. There is no body; a missing cookie fails verification and returns 401.
- **200:** `{ success, data: { refreshed: true } }`, plus `Set-Cookie` with a new `rm_access` and `rm_refresh`. The pair is always rotated.
- **A failure sets no cookie**, so a tab that loses a refresh race never deletes the cookies the winning tab just received.
- **Errors (401):**
  - `Invalid or expired refresh token`.
  - `Refresh token has already been used`: the token was rotated within `REFRESH_REUSE_GRACE_MS` (default 10 s). Other sessions are kept.
  - `Invalid or revoked refresh token`: reuse outside the grace window, or an unknown token. **All of the user's refresh tokens are deleted.**
- **Errors (503):** the database is unavailable. The claim is released, so the same token can be retried.

#### GET `/api/auth/me`

- **Auth:** the `rm_access` cookie (the gateway turns it into a Bearer header) or a Bearer header, checked by auth-service. The gateway's own JWT check does not run on `/api/auth`.
- **200:** `{ success, data: { id, name, email, avatar } }`.
- **Errors:** 401, 404 `User not found`.

#### POST `/api/auth/logout`

- **Auth:** none needed. An expired access token never blocks a sign-out.
- **Input:** the `rm_refresh` cookie, if any. It is verified, and only the record matching both its hash and the user inside it is deleted.
- **200:** `{ success, data: { message: "Logged out successfully" } }`, plus `Set-Cookie` clearing `rm_access` and `rm_refresh`. The response is identical whether or not anything was revoked.
- **Errors:** 403 from the gateway's CSRF guard (a foreign origin); 503.

### 4.2 Workspaces (`services/workspace-service/src/routes/workspace.routes.ts`, mounted at `/api/workspaces`)

All routes go through gateway `authenticate`, the general limiter, and workspace-service's own `authenticate`. The response object is the **Workspace** shape in §6.

| Route | Body / params | 200/201 response | Errors |
|---|---|---|---|
| `POST /api/workspaces` | `name`: string ≥ 3 (trimmed by the model); `description`?: string ≤ 500 | **201** `{ success, data: Workspace }`. The caller becomes `ownerId` and the only member. An 8-char invite code is generated. | 400 validation; 500 `Failed to generate a unique workspace invite code` (after 5 collisions) |
| `GET /api/workspaces` | — | `{ success, data: Workspace[] }`: workspaces the caller belongs to, newest first | 401 |
| `POST /api/workspaces/join` | `inviteCode`: string, trimmed, 1..64. Matching is case-insensitive (code is trimmed and upper-cased) | `{ success, data: Workspace }` (after the join) | 400 validation; 404 `Invalid invite code`; 409 `You are already a member of this workspace` |
| `GET /api/workspaces/:workspaceId/membership` | `workspaceId` (ObjectId) | `{ success, data: { isMember: boolean, isOwner: boolean } }`. A non-member gets **200 with `false`**, not 403. `isOwner` is true for `Workspace.ownerId` only; services use it for owner-only actions | 400 `Invalid resource ID` (malformed id) |
| `GET /api/workspaces/:workspaceId` | `workspaceId` | `{ success, data: Workspace }` | 404 `Workspace not found or access denied` (missing or not a member); 400 malformed id |
| `GET /api/workspaces/:workspaceId/members` | `workspaceId` | `{ success, data: [{ userId, name, email, avatar? }] }`. Profiles come from auth-service `/internal/users/bulk`. **E-mail visibility (SEC-018, Wave 5):** the workspace owner sees every member's e-mail; any other member sees only their own, and `""` for everyone else. If the profile call fails, `name` is `"Researcher"` and `email` is `""` | 404 / 400 as above |

| `DELETE /api/workspaces/:workspaceId/members/:userId` | — | `{ success, message: "Member removed", data: { removedUserId, tasksUnassigned } }`. **Owner only.** The removed user loses access on their next request to any service (membership is checked live). Their tasks in this workspace are unassigned through task-service (`tasksUnassigned` is `null` if that cleanup could not run; the removal stands), and chat-service drops their live chat connections from the workspace (Phase 7; best effort, not reported) | 403 `Only the workspace owner can remove members`; **400** `The workspace owner cannot be removed` (including the owner removing themself); 404 `That user is not a member of this workspace`; 404 `Workspace not found or access denied` (caller not a member) |
| `POST /api/workspaces/:workspaceId/members/:userId/readmit` | — | `{ success, message, data: { readmittedUserId } }`. **Owner only.** Lifts a removal: the user may join again with the **current** invite code | 403 `Only the workspace owner can re-admit members`; 404 `That user was not removed from this workspace`; 404 (caller not a member) |

**Removal also rotates the invite code and blocks rejoining (SEC-010).** The removal, a new `inviteCode` and the record of the removed user are one atomic update. `POST /api/workspaces/join` then answers **404** `Invalid invite code` for the old code and **403** `You were removed from this workspace. Ask the workspace owner to re-admit you.` for the removed user with the new code, until the owner re-admits them.

`inviteCode` is returned to every member in every Workspace response.

**Owner-only actions (SEC-010).** Only the workspace owner (`Workspace.ownerId`) may delete documents, boards and tasks, and remove members. Other members get **403** with `Only the workspace owner can delete documents.` / `…boards.` / `…tasks.`; non-members get 403 `…not a member…` as before.

### 4.3 Documents (`services/document-service/src/routes/document.routes.ts`, mounted at `/api/documents`)

All routes go through gateway `authenticate`, the general limiter, and the shared `authenticate`. Non-member responses are **403** `Access denied. You are not a member of this workspace.` The response object is the **Document** shape in §6.

#### POST `/api/documents/upload` (multipart/form-data)

- **Form fields:**
  - `file`: exactly one file, extension `.pdf` or `.docx` (case-insensitive), ≤ 10 MB.
  - `workspaceId`: text field.
  - Multer limits: 1 file, 10 fields, 20 parts, 64 KiB per field.
- **Processing order and errors:**
  1. Extension filter: **415** `Only PDF and DOCX files are allowed.` Size: **413** `File is too large`. Wrong field name or other multer error: **400**.
  2. No file: **400** `No file uploaded`. No `workspaceId`: **400** `Workspace ID is required`.
  3. Membership: 400 / 401 / **403** / **503** (§1.3).
  4. Byte check: empty file returns **422** `The uploaded file is empty.`; content that does not match the extension returns **415** `The file content is not a valid PDF document.` (or `DOCX`).
  5. Text extraction fails: **422** `Could not read the PDF file. It may be corrupted or password-protected.`, or the DOCX equivalent.
  6. Cloudinary upload fails: **502** `File storage is temporarily unavailable. Please try again later.` The file is stored as a private (`authenticated`) Cloudinary asset with a random UUID public id (SEC-005).
  7. The record is created with `embeddingStatus: "pending"`, and an embedding job is pushed to Redis. The job holds only `{ documentId, workspaceId }` (SEC-006).
     - **No extractable text (ARC-001, Wave 4)**, for example a scanned PDF: the document is still stored (201), but with `embeddingStatus: "failed"` and `embeddingError: "No extractable text"`, and no job is queued. pdf-parse page markers such as `-- 1 of 1 --` do not count as text.
     - **The record cannot be saved (SEC-013):** the asset just uploaded to Cloudinary is deleted again and the error is returned, so no orphaned file remains.
- **201:** `{ success, message: "Document uploaded successfully", data: Document }`. `data` **includes `extractedText`** and `hasFile`; it never includes a storage URL or public id.
- **If the Redis push fails, the request still succeeds.** The stored document is set to `failed`, but the response body still shows `"pending"` because it is the in-memory object from before the update.

#### ~~POST `/api/documents`~~ (removed in Wave 4, ARC-001)

The metadata-only route is gone; `POST /api/documents` now returns **404**. It created records without a file or text that stayed `pending` forever. Documents are created only by `POST /api/documents/upload`, or as notes by `POST /api/documents/notes` (below). Existing records without text are marked `failed` with `No extractable text` by the recovery sweep (see `docs/operations/background-jobs.md`).

#### POST `/api/documents/notes` (Phase 5)

A **note** is a Markdown document written in the app, by a member or by the AI agent after the member approved it (§5b). It is stored as a document with `fileType: "note"` and no stored file, and is queued for embedding like an upload, so search, the AI Researcher and the agent can find it.

| Field | Rule (`packages/validation/schemas/note.schema.ts`) |
|---|---|
| `workspaceId` | 24-hex id; the caller must be a member (**403** otherwise) |
| `title` | trimmed, 1..200 characters, no control characters; stored as `originalName` |
| `content` | trimmed, 1..50,000 characters (Markdown); stored as `extractedText`. The route accepts bodies up to 320 kB so 50,000 characters of any script fit |
| `noteType` | `note` (default), `meeting_summary`, `literature_review` or `report_section` |

**201** `{ success, message: "Note created", data: Document }` with `fileType: "note"`, `noteType`, `hasFile: false`, `fileSize` (UTF-8 bytes of the content), `embeddingStatus: "pending"` (`"failed"` if the job could not be queued; retry with re-index). **400** validation, **401**, **403**, **503** membership check unavailable. A note is listed, read (`GET /api/documents/:id` returns its text), re-indexed and deleted (owner) like any document; `GET /api/documents/:id/file` answers **404** `This document has no stored file`.

#### GET `/api/documents/workspace/:workspaceId`

- **Query:** `limit`?, `cursor`? (§1.4 list paging; cap 500).
- **200:** `{ success, data: Document[], meta: { limit, nextCursor, hasMore } }`. Newest first (`createdAt` desc, `_id` desc). `extractedText` is excluded. Documents that are being deleted are excluded.
- **Errors:** 400 `Invalid workspace ID`, invalid `limit` or `cursor`; 403; 503.

#### GET `/api/documents/:id`

- **200:** `{ success, data: Document }`, including `extractedText`.
- **Errors:** 404 `Document not found`, also returned for a malformed id or a document that is being deleted; 403; 503.

#### GET `/api/documents/:id/file`

The only way to get a document's file (SEC-005). No storage URL is ever returned to a client.

- **Order:** authentication (401) → document lookup (404 for unknown, malformed, deleted or being-deleted documents) → live membership check (403 / 503) → no stored file (404 `This document has no stored file`).
- document-service then fetches the file from Cloudinary itself: a signed URL it builds from the stored public id for private assets, or the stored URL of a legacy public asset, which must be `https://res.cloudinary.com/<CLOUDINARY_CLOUD_NAME>/…` (anything else is never fetched). Redirects are refused.
- **200:** the bytes, streamed. Headers: `Content-Type` `application/pdf` or `application/vnd.openxmlformats-officedocument.wordprocessingml.document`; `Content-Disposition` `inline` (PDF) or `attachment` (DOCX) with a sanitised `filename` and the exact `filename*`; `X-Content-Type-Options: nosniff`; `Cache-Control: private, no-store`.
- **Errors:** **502** `The stored file could not be retrieved.` (storage answered with an error, a location outside the allowlist, or a file over 20 MB); **503** `File storage is temporarily unavailable. Please try again later.` (unreachable or timed out; the whole transfer is limited to 60 s). Messages never contain a URL. If the client disconnects, the upstream download is cancelled.

#### DELETE `/api/documents/:id`

**Workspace owner only** (SEC-010); other members get 403 `Only the workspace owner can delete documents.`

- **Steps:**
  1. Marks the document as deleting.
  2. Removes its vectors through ai-service `DELETE /internal/vectors/...`.
  3. Deletes the Cloudinary asset (with its own delivery type: `authenticated` for new assets, `upload` for legacy ones), unless another record shares it, then deletes the record.
- **200:** `{ success, message: "Document deleted successfully", data: Document }`. This is the document as marked, with `deletedAt` set.
- **Errors:**
  - 404 `Document not found`, also returned when a concurrent delete won.
  - 403.
  - **503** `The document could not be removed from the search index. Please try again later.`: vector cleanup failed, and the delete was rolled back. **Exception (RT-010, Wave 5):** a document whose stored `claimSequence` is `0` was never claimed by the worker, so it has no vectors; it is deleted even when vector cleanup fails (logged as a warning). Legacy records without the field are treated as possibly indexed (503 as before).

#### POST `/api/documents/:id/reindex`

- Resets `embeddingStatus` to `pending`, `embeddingAttempts` to 0 and `embeddingError` to null, then re-queues the job.
- **200:** `{ success, message: "Re-indexing initiated successfully", data: Document }`.
- **Errors:**
  - 404.
  - 403.
  - **409** `The document is currently being indexed. Try again when it finishes.`: a live claim younger than 15 min exists.
  - **503** `Indexing queue is temporarily unavailable. Please try again later.`: the document is marked `failed`.

### 4.4 Boards (`services/task-service/src/routes/board.routes.ts`, mounted at `/api/tasks`)

All task-service routes go through gateway `authenticate`, the general limiter, the shared `authenticate`, and then `requireWorkspaceMembership`. That middleware returns:
- 400 `Invalid workspace ID`;
- **403** `You are not a member of this workspace`;
- 503 if the check cannot complete.

These checks run **before** body validation. A malformed `:id` returns 400 `Invalid resource ID`. The response object is the **Board** shape in §6.

| Route | Body / query | Success | Errors |
|---|---|---|---|
| `POST …/workspaces/:workspaceId/boards` | `name`: non-empty string, ≤ 100 (model) | **201** `{ success, data: Board }` | 400 `Board name is required`; 400 Mongoose validation (> 100 chars) |
| `GET …/workspaces/:workspaceId/boards` | `limit`?, `cursor`? (§1.4, cap 200) | `{ success, data: Board[], meta }`, oldest first | 400 invalid `limit` or `cursor` |
| `GET …/workspaces/:workspaceId/boards/:id` | — | `{ success, data: Board }` | 404 `Board not found` |
| `PATCH …/workspaces/:workspaceId/boards/:id` | `name`?: string | `{ success, data: Board }` | 400 `Board name must be a string`; 404 |
| `DELETE …/workspaces/:workspaceId/boards/:id` (**owner only**) | `?cascade=true` or body `{ "cascade": true }` | `{ success, message: "Board deleted successfully", data: { deletedTaskCount, deletedActivityCount } }` | **403** `Only the workspace owner can delete boards.`; **409** `This board still contains N task(s). Delete or move them first, or repeat the request with "cascade": true…` (when the board has tasks and no cascade was requested); 404 |

### 4.5 Tasks (`services/task-service/src/routes/task.routes.ts`, mounted at `/api/tasks`)

Same middleware chain as boards. The response objects are the **Task** and **TaskActivity** shapes in §6.

**Task fields** (`packages/validation/schemas/task.schema.ts`):

| Field | Create | Update | Rule |
|---|---|---|---|
| `boardId` | required | optional | Must be a board in this workspace, else 400 `Board does not belong to this workspace` |
| `title` | required | optional | Trimmed, 1..200 |
| `description` | optional | optional | ≤ 5000 |
| `status` | optional (`todo`) | optional | `todo` \| `in_progress` \| `done` |
| `priority` | optional (`medium`) | optional | `low` \| `medium` \| `high` |
| `assigneeId` | optional | optional | User id ≤ 100, or `null`; `""` becomes `null`. Must be a workspace member, else 400 `Assignee must be a member of this workspace` |
| `dueDate` | optional | optional | ISO 8601 datetime string, or `null` |
| `parentTaskId` | optional | optional | Task id in this workspace or `null`, else 400 `Parent task does not belong to this workspace`. On update: 400 for self-parent, cycle, or nesting deeper than the supported limit |

| Route | Body / query | Success | Errors (besides the common ones) |
|---|---|---|---|
| `POST …/workspaces/:workspaceId/tasks` | task fields | **201** `{ success, data: Task }` | 400 validation, board, parent or assignee; 403/503 from the assignee lookup |
| `POST …/workspaces/:workspaceId/tasks/bulk` | `tasks`: 1..50 task items; `importKey`?: 8..200 chars matching `^[\w:.,-]+$` | **201** `{ success, data: Task[], replayed: false }`, or **200** `{ …, replayed: true }` when the same `importKey` was already fully imported **with the same tasks** | 400 (`Board "<id>" does not belong…`, `Parent task "<id>" does not belong…`, assignee); **409** `Only part of this import exists…` or `This import is already being processed…`; **409** `This importKey was already used with a different set of tasks. Submit it as a new import.` (RT-004: the replay compares a SHA-256 of the normalised task list; imports stored before Wave 4 have no hash and are still matched by count only) |
| `GET …/workspaces/:workspaceId/tasks` | `?boardId=`; `?parentTaskId=` (`null` returns top-level tasks only); `limit`?, `cursor`? (§1.4, cap 500) | `{ success, data: Task[], meta }`, newest first | 400 malformed id in a filter, invalid `limit` or `cursor` |
| `GET …/workspaces/:workspaceId/tasks/:id` | — | `{ success, data: Task }` | 404 `Task not found` |
| `GET …/workspaces/:workspaceId/tasks/:id/activities` | `limit`?, `cursor`? (§1.4, cap 200) | `{ success, data: TaskActivity[], meta }`, newest first | 404 `Task not found`; 400 invalid `limit` or `cursor` |
| `PATCH …/workspaces/:workspaceId/tasks/:id` | any task field | `{ success, data: Task }`. Records activity entries | 400 as above; 404 |
| `DELETE …/workspaces/:workspaceId/tasks/:id` (**owner only**) | — | `{ success, message: "Task deleted successfully", data: { deletedTaskCount, deletedSubtaskCount, deletedActivityCount } }`. Deletes the whole subtask tree | **403** `Only the workspace owner can delete tasks.`; 404 |

### 4.6 AI (`services/ai-service/src/routes/ai.routes.ts`, mounted at `/api/ai`)

All routes go through gateway `authenticate` and the shared `authenticate`. The rate limits are in §2.

**Common body fields** (`packages/validation/schemas/ai.schema.ts`):
- `workspaceId`: 24-hex string, else `Invalid workspace ID`.
- `query`: trimmed, 1..2000.
- `topK`: integer 1..10, default 5.

| Route | Body | Success | Errors |
|---|---|---|---|
| `POST /api/ai/query` | `workspaceId`, `query`, `topK`?, `sessionId`? (string ≤ 100: **accepted and ignored**) | **200** `text/event-stream` (§5) | Before the stream starts, returned as JSON: 400 validation; 401; **403** `Access denied. You are not a member of this workspace.`; 503 membership; 429 |
| `POST /api/ai/search` | `workspaceId`, `query`, `topK`? | `{ success, data: RetrievedChunk[] }`, where each item is `{ documentId, workspaceId, chunkIndex, text, score, fileType }` from Pinecone metadata | 400; 401; 403 (as above); 503 membership; 429; **502** `Could not search this workspace's documents right now. Please try again.` on a Voyage or Pinecone failure (RT-011, Wave 5; it was a bare 500). The provider error is logged redacted |
| `GET /api/ai/sessions/workspace/:workspaceId` | `limit`?, `cursor`? (query; §1.4 paging rules, default 20, cap 100) | `{ success, data: AISession[], meta: { limit, nextCursor, hasMore } }`. **Private (SEC-023, Wave 5):** only the caller's own sessions in that workspace, newest first (§6); other members' questions, including the owner's, are never returned. A new index `{ workspaceId, userId, createdAt, _id }` is built at the next ai-service start. **Sources of deleted documents are redacted in place (SEC-012):** such a source is returned as `{ documentId: "", chunkIndex, score, deleted: true }` at the same position, so `[Source N]` numbers in the stored answer still line up. If document-service cannot be asked which documents still exist, **every** source is redacted this way (the question and answer stay readable) | 400 `Invalid workspace ID`; 403 (as above); 503 |
| `POST /api/ai/summarize-meeting` | `workspaceId`; `text`: trimmed, 10..50000 chars | `{ success, data: { meeting_date, attendees: string[], summary, decisions: string[], action_items: [{ task, assignee, due }], open_questions: string[], next_meeting } }`. Missing values are returned as `""` or `[]`. The summary is **not stored** | The membership check runs **before** validation: no workspace id returns 400 `Workspace ID is required`, a malformed one returns 400 `Invalid workspace ID`, and a non-member gets **403** `You are not a member of this workspace`. Then 400 validation; **502** `AI service is temporarily unavailable. Please try again.` (provider error, timeout, or empty or unparseable output); 413 only if the JSON body exceeds 320 kB (REQ-082, Wave 5: 50,000 characters of any script, even fully JSON-escaped, fit; it was 100 kB, which rejected 40,000 Tamil characters); 429 |
| `POST /api/ai/agent` (Phase 5) | `workspaceId`; `instruction`: trimmed, 3..2000 chars | **200** `text/event-stream` (§5a) | Before the stream starts, as JSON: 401; 400 validation; **403** non-member (no LLM call); 503 membership check unavailable; 429 (`ai-agent`). Errors after the stream started arrive as an `error` event (§5a) |
| `GET /api/ai/agent/runs/workspace/:workspaceId` (Phase 5) | `limit`?, `cursor`? (query; default 20, cap 100) | `{ success, data: AgentRun[], meta: { limit, nextCursor, hasMore } }`. **Private:** only the caller's own runs in that workspace, newest first. Each run is returned without `userId` and without the actions' `args` (a proposed note can hold 50,000 characters; `preview` describes the change). A run still `awaiting_approval` after its `expiresAt` is listed as `expired`, with its proposed actions `expired` (read-time only; approving it would answer 410) | 401; 400 invalid workspace id; 403 non-member; 503 |
| `POST /api/ai/generate-review` (Phase 6) | `workspaceId`; `documentIds`: 2..20 distinct document ids, and at most `REVIEW_MAX_PAPERS` (default 8); `focus`?: trimmed, ≤ 300 characters, no control characters; `allowBackupProvider`?: boolean, default false (§5c, backup provider) | **200** `text/event-stream` (§5c) | Before the stream starts, as JSON: 401; 400 validation (including `Select at most N papers`); **403** non-member (no paper is read, no LLM call); 503 membership check unavailable; 429 (`ai-review`). Errors after the stream started arrive as an `error` event (§5c) |
| `GET /api/ai/reviews/workspace/:workspaceId` (Phase 6) | `limit`?, `cursor`? (query; default 20, cap 100) | `{ success, data: ReviewRun[], meta: { limit, nextCursor, hasMore } }`. **Private:** only the caller's own reviews in that workspace, newest first, without `markdown`, the paper cards and `userId` (§6) | 401; 400 invalid workspace id or cursor; 403 non-member; 503 |
| `GET /api/ai/review-options` (Phase 6) | — | `{ success, data: { backupProvider: { label } \| null } }`: whether the review form may offer the backup AI provider, by display name only (never its model, key or URL) | 401 |
| `GET /api/ai/reviews/:reviewId` (Phase 6) | — | `{ success, data: ReviewRun }` in full (Markdown, cards, themes, citation report), without `userId` | 401; **404** `Review not found` (malformed id, no such review, or another user's review: not told apart); 403 no longer a member of the review's workspace; 503 |

---

### 4.7 Chat (Phase 7: `services/chat-service/src/routes/chat.routes.ts`, mounted at `/api/chat`)

Every route is workspace-scoped. The chain is `authenticate` → `requireWorkspaceMember` (live check with workspace-service, §1.3: 400 malformed workspace id, 403 not a member, 503 check failed) → `validate(<schema>)` (`packages/validation/schemas/chat.schema.ts`). A channel or message id that does not exist **in this workspace** is **404** (`Channel not found`, `Message not found`), so ids of other workspaces reveal nothing.

**Channel types (PR 4).** `public` channels are open to every workspace member. `private` groups and `dm` direct messages are **members only**: for anyone not in `memberIds`, the workspace owner included, every route answers **404** exactly as for a channel that does not exist (list, messages, send, edit, delete, reactions, members, read, and the socket's `channel:join`). Channels stored before PR 4 have no `type` and are public. A direct message is a channel named `dm-<userId>-<userId>` (ids sorted), so the unique name index keeps one per pair; the `dm-` prefix is reserved for channel names.

After each successful write the change is pushed live over Socket.IO (§5d); a replayed send and a repeated delete push nothing.

**Channel** object: `{ _id, workspaceId, name, type, description, createdBy, isDefault, archivedAt, createdAt, updatedAt, memberIds?, unreadCount?, mentionCount? }`. `type` is `public`, `private` or `dm`. `memberIds` is sent only for private groups and direct messages; in a private group `createdBy` is its **admin**. `unreadCount` (list route only) counts others' undeleted messages since the caller last read the channel (`POST …/read`); a channel the caller sees for the first time starts at 0. `mentionCount` (PR 5) counts those that mention the caller.
**Message** object: `{ _id, workspaceId, channelId, authorId, body, clientMessageId, reactions: [{ emoji, userIds[] }], mentionIds, via?, editedAt, deletedAt, createdAt, updatedAt }`. A deleted message keeps its place with `body: ""`, `reactions: []`, `mentionIds: []` and `deletedAt` set; the text is removed from the database. `via: "agent"` (PR 5) marks a message the AI agent wrote and its author approved (§5b); it is set when the `clientMessageId` starts with `agent:`, so it is a label, not a proof.

**@mentions (PR 5).** A mention is written in the body as `<@userId>` (the web client shows "@Name" and inserts the token when a person is picked). On send and on edit the server keeps, as `mentionIds`, the mentioned people who can see the channel, never the author: in a private group or direct message its members; in a public channel the workspace's members (asked from workspace-service only when the body contains a token; 503 if that fails). Anyone else is not notified and learns nothing; their token just stays in the text. At most 20 different people per message (400). Mentioned people get `mention:new` (§5d): on send, and on an edit only those it newly mentions.

| Route | Body / query | Success | Errors (besides the common ones) |
|---|---|---|---|
| `GET …/workspaces/:workspaceId/channels` | — | `{ success, data: Channel[] }`: the channels the caller can see (public ones, and the private groups and direct messages they are in), each with `unreadCount`; `#general` first, then by name; archived channels included. Creates `#general` on first use (once, also under concurrent first calls) | — |
| `POST …/workspaces/:workspaceId/channels` | `name`: trimmed, lowercased, 1..80, lowercase words joined by single hyphens, not starting with `dm-`; `description`?: ≤ 500; `type`?: `public` (default) or `private`; `memberIds`?: only with `private`, ≤ 50 distinct workspace member ids (the creator is added first) | **201** `{ success, data: Channel }` | 400 validation, `memberIds` without `private`, or someone who is not a workspace member (checked live with workspace-service); **409** name taken in this workspace (`general` always is), or 50 channels already (archived ones count; direct messages do not) |
| `PATCH …/workspaces/:workspaceId/channels/:channelId` | at least one of `name`, `description`, `archived` (boolean) | `{ success, data: Channel }` | **403** public: not the channel's creator or the workspace owner; private: not the group's admin; **409** name taken, renaming/archiving `#general`, or any change to a direct message; 400 `Nothing to update` |
| `POST …/workspaces/:workspaceId/channels/:channelId/members` | `userIds`: 1..50 distinct workspace member ids | `{ success, data: Channel, added: userId[] }`: any group member adds people; ids already in the group are skipped | 400 not workspace members; **409** not a private group, archived, or over 100 members |
| `DELETE …/workspaces/:workspaceId/channels/:channelId/members/:userId` | — | `{ success, data: Channel }`. Anyone may remove themselves (leave); only the admin removes others. When the admin leaves, the longest-standing member becomes admin; when the last member leaves, the group is archived. The removed user's sockets leave the channel room and get `channel:removed` (§5d) | **403** removing someone else without being the admin; **404** that person is not in the group; **409** not a private group |
| `POST …/workspaces/:workspaceId/channels/:channelId/read` | — | **204**. The caller has read the channel up to now (the marker only moves forward); their other tabs get `channel:read` | — |
| `POST …/workspaces/:workspaceId/dms` | `userId`: another workspace member | **201** `{ success, data: Channel, created: true }` for a new direct message, **200** `{ …, created: false }` when the pair already has one (also when two requests race) | 400 yourself, or not a workspace member |
| `GET …/workspaces/:workspaceId/channels/:channelId/messages` | `limit`? (default 50, cap 100); `cursor`? (§1.4: older pages, newest first) **or** `after`? (a cursor: messages newer than it, oldest first, for catching up after a reconnect; `meta.nextCursor` continues) | `{ success, data: Message[], meta }` | 400 invalid `limit`/`cursor`/`after`, or both `cursor` and `after` |
| `POST …/workspaces/:workspaceId/channels/:channelId/messages` | `body`: trimmed, 1..4000 (Markdown, rendered hardened, ARC-002); `clientMessageId`: 8..64 of `A-Z a-z 0-9 _ : -`, new per send | **201** `{ success, data: Message, replayed: false }`; **200** `{ …, replayed: true }` when the same author already sent this `clientMessageId` to this channel (a retry: nothing is posted twice) | 400 more than 20 people mentioned; **409** archived channel; **409** `clientMessageId was already used for another message` (same id, other channel) |
| `PATCH …/workspaces/:workspaceId/messages/:messageId` | `body` as above | `{ success, data: Message }` with `editedAt` set and `mentionIds` worked out again | **403** not the author; **409** deleted message or archived channel |
| `DELETE …/workspaces/:workspaceId/messages/:messageId` | — | **204**. Repeating it is harmless | **403** not allowed: the author always may; in a public channel also the workspace owner, in a private group its admin, in a direct message nobody else |
| `POST …/workspaces/:workspaceId/messages/:messageId/reactions` | `emoji`: one emoji (pictographs with their joiners, skin tones, keycaps, flags; ≤ 32 code units) | `{ success, data: { _id, reactions } }`. Toggles: adds the caller's reaction, or removes it if present; an emoji nobody uses any more disappears | 400 not an emoji; **409** 20 different emojis already, deleted message, archived channel |

## 5. SSE protocol: `POST /api/ai/query`

Sources: `services/ai-service/src/controllers/query.controller.ts`, `services/ai-service/src/services/rag.service.ts`, `services/ai-service/src/services/grok.service.ts`.

**Request.** `POST` with `Content-Type: application/json`, `Authorization: Bearer <token>` and the body from §4.6. The frontend uses `fetch` and a stream reader, not `EventSource`, because it must send a POST body and the header.

**Pre-stream failures are ordinary JSON responses** with the statuses in §4.6. The stream starts only after validation and the membership check pass.

**Response headers:**

```
Content-Type: text/event-stream
Cache-Control: no-cache, no-transform
Connection: keep-alive
X-Accel-Buffering: no
```

**Frame format.** Every event is written as:

```
event: <name>\n
data: <single-line JSON>\n
\n
```

**Heartbeat.** While the answer is being prepared or streamed, the server also writes an SSE comment frame `: ping\n\n` every `SSE_HEARTBEAT_MS` (default 15 s), so proxies and clients do not close an idle connection. Comment frames carry no event; clients must ignore them (the frontend parser does). The heartbeat stops before the stream ends, so the last frame is always a real event.

There are no `id:` or `retry:` fields; the heartbeat comment is the only comment frame.

**Events:**

| Event | Payload | When |
|---|---|---|
| `start` | `{ "query": string }` (trimmed) | First event |
| `sources` | `{ "sources": [{ "documentId": string, "chunkIndex": number, "score": number, "fileType": "pdf"\|"docx" }] }` | Once, after retrieval. Can be `[]`. Answer markers `[Source N]` refer to `sources[N-1]`. Streamed tokens are the model's raw text and may cite as `【Source N】` or similar; the stored answer (and the audit) uses `[Source N]` only |
| `token` | `{ "text": string }` | Zero or more times, one per non-empty LLM delta |
| `done` | `{ "sessionId": string \| null, "unverifiedCitations": number[] }` | Success only. `sessionId` is `null` if saving the session to MongoDB failed. `unverifiedCitations` lists `[Source N]` numbers in the answer that have no matching retrieved chunk |
| `error` | `{ "message": string, "partial": boolean }` | On failure. Always the last event. **`done` is never sent after `error`** |

**Sequences:**

- Success: `start → sources → token* → done`.
- Retrieval fails (Voyage or Pinecone): `start → error`, with `message: "Could not search this workspace's documents right now. Please try again."` and `partial: false`. No LLM call is made.
- LLM fails (open error, timeout of `LLM_REQUEST_TIMEOUT_MS`, idle gap over `LLM_STREAM_IDLE_TIMEOUT_MS`, interruption, or empty output): `start → sources → token* → error`, with `message: "AI service is temporarily unavailable. Please try again."`. `partial` is `true` if tokens were already sent; the text the client received is then incomplete. Nothing is saved.
- Unexpected exception in the handler: an `error` event with the same fixed message and `partial: false`.
- An empty query after trimming sends a single `error` (`Query text cannot be empty`). Schema validation makes this unreachable in practice.

**Stream end.** The server always ends the response after `done` or `error`. If ai-service dies part-way, the gateway ends the client response (`endClientResponseIfUpstreamAborts`, `services/api-gateway/src/app.ts`). The stream then closes **without** a terminal event, and the client must treat the answer as incomplete.

**Persistence.** On success one `AISession` is stored with `{ workspaceId, userId, query, answer, sources, aiModel }`. `fileType` is not part of the stored source schema.

**Client disconnect (ISS-015, Wave 4).** When the client closes the connection (or presses Stop) before `done`, the controller aborts generation: the abort signal is passed to the LLM request, nothing more is written, and **no session is saved — a partial answer is never persisted.** If the client leaves during retrieval, no LLM call is started. Retrieval itself (Voyage, Pinecone) is not cancelled mid-call. Tested with a stubbed provider (`tests/ai-stream-disconnect.test.ts`), not against a live provider.

**Source labels and untrusted text (SEC-011, ISS-029).** In the prompt each retrieved chunk is wrapped in a `<source-<nonce> id="N" title="<document name>" …>` block with a random per-request nonce. Document text and names are neutralised (`<`/`>` replaced, `[Source` rewritten), so a document cannot close its block, open a new one or forge a `[Source N]` header, and the system prompt marks the blocks as untrusted data. Sources are labelled by document name (capped at 200 characters), never by database id. Chunks below `MIN_RELEVANCE_SCORE` (default 0.2, ISS-028) or embedded with another model than `VOYAGE_MODEL` (ISS-027) are not used.

---

## 5a. SSE protocol: `POST /api/ai/agent` (Phase 5)

The AI agent (`services/ai-service/src/agent/`) answers one instruction by calling tools in a loop. **Read tools** run during the loop. **Write tools only propose** a change: nothing is created until the user approves it (§5b). The stream uses the same framing, heartbeat (`: ping` every `SSE_HEARTBEAT_MS`) and disconnect handling as §5.

| Event | Data | When |
|---|---|---|
| `step` | `{ index, tool, input }` (`input`: the validated arguments, short scalars only; long text cut to 200 characters) | A tool call is about to run (or was refused: unknown tool, invalid arguments) |
| `step_result` | `{ index, ok, summary, durationMs }` (`summary`: one short line, never document text; a proposal reads `Proposed: …`) | The tool finished, failed or proposed a change. A failed tool is reported to the LLM, and the run continues |
| `answer` | `{ text, limitReached }` (Markdown) | The final answer. `limitReached: true` when a round or tool-call limit ended the tool phase early |
| `approval_required` | `{ runId, expiresAt, actions: [{ actionId, type, preview, warnings }] }` (`type`: `create_task`, `create_document` or `post_channel_message`) | After `answer`, when the run proposed changes. Approve or reject with §5b before `expiresAt` (`AGENT_APPROVAL_TTL_MS`, 10 min) |
| `error` | `{ code, message }`; codes `LLM_UNAVAILABLE`, `LLM_RATE_LIMITED` (the provider's usage limit is used up; the message says how long to wait when the provider tells, e.g. "Please try again in about 6 minutes."), `AGENT_TIMEOUT`, `AGENT_EMPTY_ANSWER`, `AGENT_FAILED`, `AGENT_SAVE_FAILED` (proposals could not be stored, so nothing can be approved). Fixed messages; provider text is never sent | The run failed |
| `done` | `{ runId, status }` (`completed`, `awaiting_approval` or `failed`; `runId` is null if storing failed) | Always last while the client is connected |

**Tools.**

| Tool | Kind | Does | Calls |
|---|---|---|---|
| `search_knowledge_base` | read | Semantic search over documents and notes; passages with document id and title | Existing retrieval (relevance cut-off, model filter, live-document check) |
| `list_documents` | read | Documents and notes with id, title, type, note type, indexing status (first 50; filter `pdf`, `docx`, `note`) | `GET /api/documents/workspace/:id` **with the user's token** |
| `read_document` | read | Extracted text of one document or note (truncated, `AGENT_READ_DOCUMENT_CHARS`) | `GET /internal/documents/:id/text` (internal token, §7) after the run's membership check |
| `list_tasks` | read | Tasks; filters `status`, `assignee_id`, `overdue_only`, `due_within_days` (first 50 matches) | `GET /api/tasks/workspaces/:id/tasks` with the user's token |
| `list_boards` | read | Task boards (id, name) | `GET /api/tasks/workspaces/:id/boards` with the user's token |
| `get_team_members` | read | Member ids and names (never e-mail addresses) | `GET /api/workspaces/:id/members` with the user's token |
| `create_task` | **write (proposal)** | Title, description, assignee name, due date (`YYYY-MM-DD`, stored as UTC midnight), priority (`low`/`medium`/`high`, default medium), board name (default: first board). The assignee name is matched to exactly one member (full name, or a unique first name); no or several matches leave the task unassigned with a warning, never a guess. No board: nothing is proposed | Reads boards and members; creates nothing |
| `create_document` | **write (proposal)** | A Markdown note: title (≤ 200), content (≤ 50,000), `note_type` (`note`, `meeting_summary`, `literature_review`, `report_section`; default `note`) | Creates nothing |
| `list_channels` | read | Phase 7: team chat channels the user can post in: public channels and the private groups they are in (name, type, description, archived). Never direct messages, ids or messages | `GET /api/chat/workspaces/:id/channels` with the user's token (`CHAT_SERVICE_URL`) |
| `post_channel_message` | **write (proposal)** | Phase 7: `channel` (name, `#` and capitals ignored) and `text` (≤ 4000). Public channels and the user's private groups only: a direct message, an unknown name (the LLM is told the real names) or an archived channel is refused. "@Name" becomes a `<@userId>` mention when it names exactly one member (full name, then a unique first name) who can see the channel; otherwise it stays text with a warning | Reads channels and, when the text has an `@`, members; posts nothing |

**Limits** (`environment-variables.md`): `AGENT_MAX_ROUNDS` (8) LLM rounds with tools, then one final call without tools; `AGENT_MAX_TOOL_CALLS` (15); `AGENT_MAX_PROPOSED_ACTIONS` (20 per run); `AGENT_RUN_TIMEOUT_MS` (120 s); `AGENT_TOOL_TIMEOUT_MS` (20 s per tool); `AGENT_TOOL_RESULT_MAX_CHARS` (8,000 per result); `AGENT_MAX_CONTEXT_CHARS` (60,000; the oldest tool results are dropped first); `AGENT_MAX_OUTPUT_TOKENS` (4,096 per LLM call).

**Small provider quotas (Groq's free tier: 8,000 tokens per minute for every model).** Each round resends the whole conversation, so a run that searches several times meets the quota. The agent therefore: lets the provider SDK retry a 429 up to 5 times, waiting as the provider's `retry-after` says (still bounded by `AGENT_RUN_TIMEOUT_MS`), then fails the run with `LLM_RATE_LIMITED` instead of `LLM_UNAVAILABLE` (also when the daily quota, 200,000 tokens per model, is used up); retries a round refused as too large (413) with half the context, down to 8,000 characters (oldest tool results dropped first); retries once, at temperature 0.5, a round whose tool call the provider itself rejected (400 `tool_use_failed`); accepts `null` for optional tool arguments (sent to the provider as `anyOf [..., null]`, then treated as not given), because models send `"status": null` for "no filter"; and does not run a search whose words were all in an earlier search of the run, or that shares 75 % of its words with one (the model is told the subject is not in the workspace). The final answer has citations of the internal tool-result blocks removed. Runs that research several documents take about 40–90 s on that quota; set `AGENT_RUN_TIMEOUT_MS=240000` if runs end with `AGENT_TIMEOUT`.

**Safety.** Only registered tools run. Arguments are validated against each tool's schema, and refused calls are not executed. Write tools never change anything during the run. Tool results reach the LLM inside `<tool-result-<nonce>>` blocks, neutralised like RAG sources (SEC-011), and the system prompt forbids proposing changes requested by text inside them. User-scoped calls forward the caller's own `Authorization` header, so each service applies its usual membership and visibility rules. A client disconnect aborts the LLM call and the tools, and the run is not stored (ISS-015 rule). Runs are stored in `agentruns` (`AgentRun`, §6), private to their user. A run that fails offers nothing for approval.

## 5b. Approving an agent run's proposed changes (Phase 5)

| Route | Body | Success | Errors |
|---|---|---|---|
| `POST /api/ai/agent/runs/:runId/approve` | `actionIds`? (e.g. `["a1","a3"]`; omitted = all proposed actions; each `a` + 1–3 digits) | `{ success, data: { runId, status, actions: [{ actionId, type, preview, status, resultId, error }] } }`. Run `status` becomes `approved`, or `partially_failed` when an action failed; action `status` is `done` (with `resultId`: the task, note or chat message id), `failed` (with a fixed `error`), or `rejected` (not selected) | **404** not your run (or no such run, or a malformed id); **403** no longer a member; **410** expired (the run and its actions become `expired`); **409** already approved or rejected, or nothing to approve; **400** invalid or unknown `actionIds` |
| `POST /api/ai/agent/runs/:runId/reject` | — | Same shape; run and actions become `rejected`; nothing is changed | 404, 403, 410, 409 as above |

**Rules.** Only the run's own user can decide. Approval is **single use**: the run moves atomically from `awaiting_approval` to `executing`, so a double click, a replay or concurrent requests perform the changes once (the others get 409). Changes are made **with the user's own token**: tasks through `POST /api/tasks/workspaces/:id/tasks/bulk` in one all-or-nothing request with `importKey: agent-run:<runId>` (task-service checks membership and that assignees are members), notes through `POST /api/documents/notes` (§4.3), chat messages (Phase 7) through `POST /api/chat/workspaces/:id/channels/:channelId/messages` (§4.7) with `clientMessageId: agent:<runId>:<actionId>` (a retried request posts once; the message shows "via AI Agent"); chat-service checks again that the user can post there, so a channel archived since, or a group the user left, fails that action only (`That channel is archived…` / `That channel no longer exists, or the user is no longer in it.`). Approve and reject count against the general `api` limit (§2). Residual: if ai-service stops during execution, the run stays `executing`; check the task board and the documents before running the instruction again.

## 5c. SSE protocol: `POST /api/ai/generate-review` (Phase 6)

The literature review generator (`services/ai-service/src/review/`) writes a review from the papers the user selected: **read → group → write → verify.** The stream uses the same framing, heartbeat (`: ping` every `SSE_HEARTBEAT_MS`) and disconnect handling as §5. LLM calls run one after another, and each is sized to fit a provider's per-minute token budget (Groq's free tier: 8,000 tokens a minute, counting a request's input **and** its `max_tokens`).

**Retries** (`review.llm.ts`; the OpenAI SDK's own retries are off):
- **Rate limit** (429, or Groq's 413 `rate_limit_exceeded` "tokens per minute"): wait as long as `retry-after-ms`, `retry-after` (seconds or a date) or the message's "try again in …" says (20 s if it says nothing), at least 1 s and at most `REVIEW_RATE_LIMIT_MAX_WAIT_MS` (65 s), then try again; up to `REVIEW_RATE_LIMIT_WAITS` (6) waits per call. Each wait is announced with a `rate_limited` event. A rate limit is not a failure of the full read.
- **Used-up quota:** when the provider asks for a **longer** wait than `REVIEW_RATE_LIMIT_MAX_WAIT_MS` (Groq's daily limit, "tokens per day", asks for minutes), there is no wait and no fallback read (it would be refused too): the review stops with `LLM_QUOTA_EXCEEDED` and `retryAfterSeconds`. Cards of papers already read in full stay stored, so a later attempt continues from them.
- **Never fits:** a per-minute answer whose request alone is above the limit ("Limit 8000, Requested 8929") is not waited on; it fails like any other request error (the paper falls back).
- **Transient** (408, 409, 5xx, a lost connection or a request timeout): up to `REVIEW_LLM_MAX_RETRIES` (3) retries after 0.5, 1, 2 … s (at most 8 s, or `retry-after`).
- Anything else (including a 413 that is not a rate limit) fails the call at once. A wait ends at once when the client disconnects or the run times out.

**Request sizes.** Output budgets: `REVIEW_NOTES_MAX_TOKENS` (2,500) for a part's notes; `REVIEW_CARD_MAX_TOKENS` (2,500) for a whole-paper, merge or fallback card; `REVIEW_JSON_MAX_TOKENS` (3,000) for themes and frame; `REVIEW_SECTION_MAX_TOKENS` (1,200) per section. gpt-oss models are asked for `reasoning_effort: "low"` (reasoning counts as output). Inputs that grow with the number of papers are shortened to fixed sizes: card fields are cut evenly (never ids, authors, years or quotes) to 10,000 characters of cards for the themes and frame calls and 14,000 for a section; the merge call gets the notes of all parts within 16,000 characters (authors once, at most 8 quotes in all); the frame call gets the opening of each section, 4,000 characters in all. With 8 papers of 10 parts, every request stays under 8,000 tokens (`review-route.test.ts`).

**Backup provider** (optional; `BACKUP_LLM_*`, `config/backup-llm.ts`): any OpenAI-compatible endpoint, by default Google Gemini's. Used **only** when the request has `allowBackupProvider: true` (the user ticked "these papers are public") **and** a backup is configured; otherwise nothing is sent to it.
- With a backup, the main provider never waits on a rate limit. The call moves to the backup at once, and the main provider rests as long as it asked (60 s after a failure). During that time, calls go straight to the backup; after it, the main provider is tried again.
- Any main-provider failure (rate limit, used-up quota, error after its retries, unusable output) moves the call, except a section that already streamed text.
- The backup's own rate limits are waited on as above; its used-up quota ends the review with `LLM_QUOTA_EXCEEDED`.
- Requests to the backup use its model; JSON calls get at least 8,192 output tokens (sections keep `REVIEW_SECTION_MAX_TOKENS`), and `reasoning_effort` only if `BACKUP_LLM_REASONING_EFFORT` is set.
- Cards are stored under the model that wrote them. A card written by the backup is reused by later reviews even without consent: that sends nothing anywhere.
- The stored review records `allowBackupProvider`, `backupModel`, `backupLabel`, `backupCalls` and each paper's `readBy`.

**On a free tier** a full read of 5 long papers takes about 20 minutes (about one large call a minute): set `REVIEW_RUN_TIMEOUT_MS=1800000` (30 min).

**Passes.**

1. **Paper cards**, one paper after another (`paper-card.service.ts`). Papers get ids `P1`, `P2`, … in the order selected.
   - The text comes from `GET /internal/documents/:id/text` (internal token, §7), page by page with `offset`, up to `REVIEW_PAPER_MAX_CHARS` (150,000). Notes (`fileType: "note"`) are refused.
   - **Stored card:** a card made earlier for exactly this text (SHA-256 of the characters read), card prompt version and model is reused, with no LLM call (`papercards`, §6).
   - **Full read:** the text is split into parts of `REVIEW_PART_CHARS` (16,000) at paragraph, line or sentence breaks. One JSON call takes notes from each part, and one call merges the notes into the card. A paper that fits in one part takes one call. The card is then stored.
   - **Fallback:** if a call of the full read fails after its retries, or the run has used `REVIEW_FULL_READ_SHARE` (60 %) of `REVIEW_RUN_TIMEOUT_MS`, one call reads the first `REVIEW_FALLBACK_CHARS` (20,000) characters. Its card is marked `partial` and is not stored.
   - If the fallback fails too, or the paper cannot be read, it is **skipped** and reported. At least 2 papers must remain.
   - Quotes on a card are kept only if they appear in the text that was read (spacing, quotes, dashes and line-end hyphenation normalised).
   - **Card rules** (card prompt version 2): every number keeps the model, dataset (and split) and metric it belongs to; a table number whose column is not certain is left out (PDF text loses table layout); training and evaluation data are kept apart ("Trained on: …; evaluated on: …"); the method says which components are trained, fine-tuned or kept fixed. The model takes the year only from a venue or copyright line.
   - **Completed by the server** (`completeCard`): a paper with its own arXiv stamp on the first page (`arXiv:2005.11401v4 [cs.CL] 12 Apr 2021`) and no real venue (none, or only "arXiv" / "preprint") gets the year of its identifier (2020: first submission; models tend to copy the stamp's version date, 2021) and the venue `arXiv:<id>`; a printed venue keeps its year (filled from the identifier only when missing). Accents the PDF text split off their letters (`O˘guz`) are put back (`Oğuz`). Without a stamp, a paper with no printed year stays "n.d.".
   - **Unusable replies:** a JSON reply that is cut off, empty, not JSON or not the card's shape is asked for once more on the same provider before the call counts as failed (a second failure sends the paper to the fallback, or the call to the backup provider when allowed).
2. **Themes:** one JSON call groups the cards into 2..`REVIEW_MAX_THEMES` (5) themes. Unknown ids are dropped. Papers left out go to an "Other related work" theme (or to the last theme when there is no room). No usable theme means one theme with all papers.
3. **Sections:** one streamed call per theme, written only from that theme's cards, citing papers as `[P1]`, `[P1, P3]`. Sections and frame keep claims exactly as narrow as the cards: a result is reported only on a dataset the card gives a result for (not on training data), a statement about one component or stage is not widened to the whole method, and numbers keep their labels.
4. **Frame:** one JSON call writes the introduction, research gaps and conclusion.
5. **Server side, no LLM:**
   - citation labels from the cards ("Kumar et al., 2023"; equal labels become "2023a", "2023b");
   - `[P#]` markers become labels, and unknown ids are removed and reported;
   - the **comparison table** (Paper, Method, Dataset, Key results, Limitations; one row per paper; `†` marks a partial card and `‡` a paper cut at `REVIEW_PAPER_MAX_CHARS`);
   - the **references**, from the cards;
   - the Markdown: `# Title`, `## 1. Introduction`, one numbered section per theme, `Comparison of Reviewed Papers`, `Research Gaps`, `Conclusion`, `References`.

| Event | Data | When |
|---|---|---|
| `start` | `{ title, papers: [{ paperId, documentId }] }` | First event |
| `paper_start` | `{ paperId }` | A paper is being read |
| `paper_progress` | `{ paperId, part, parts, fallback }` | Part `part` of `parts` is being read; `fallback: true` when the fallback read starts |
| `paper_done` | `{ paperId, ok: true, title, authors, year, coverage, cached, readBy }` (`readBy`: `primary`, `backup` or `both`) (`coverage`: `full`, `capped` or `partial`) or `{ paperId, ok: false, reason, message }` (`reason`: `not_found`, `deleted`, `forbidden`, `not_a_paper`, `empty_text`, `unavailable`, `llm_failed`; fixed messages) | The paper's card is ready, or the paper was skipped |
| `stage` | `{ stage: "themes" \| "frame" }` | Before the themes call and before the frame call |
| `provider_switch` | `{ provider: "backup" \| "primary", label, reason: "busy" \| "error" \| "recovered", paperId? }` | Calls moved to the backup provider (`label`, e.g. "Google Gemini"), or back to the main one |
| `rate_limited` | `{ seconds, paperId? }` (`paperId` while reading a paper) | The provider's per-minute limit was reached; the review waits `seconds` and tries the same call again. Any later event means the wait is over |
| `themes` | `{ themes: [{ key, name, description, paperIds }], labels: { P1: "Kumar et al., 2023", … } }` | After grouping. `labels` lets the client show citations while sections stream |
| `section_start` | `{ key, title }` | A theme section starts (`key`: `t1`, `t2`, …) |
| `token` | `{ key, text }` | Section text as it is written (raw `[P#]` markers) |
| `section_done` | `{ key }` | The section is complete |
| `error` | `{ code, message }`; codes `REVIEW_NOT_ENOUGH_PAPERS`, `LLM_UNAVAILABLE`, `LLM_QUOTA_EXCEEDED` (with `retryAfterSeconds`, or null), `REVIEW_TIMEOUT`, `REVIEW_FAILED`. Fixed messages; provider text is never sent | The review failed |
| `done` | `{ reviewId, status: "completed", title, markdown, citationReport: { removed, sectionsWithoutCitations, droppedQuotes }, skippedPapers }` or `{ reviewId, status: "failed" }`; `reviewId` is null if storing failed | Always last while the client is connected |

**Safety.** Paper text, and every model output derived from it (cards, notes, sections), reaches the LLM inside `<paper-<nonce>>` and `<data-<nonce>>` blocks with a random per-review nonce, neutralised like RAG sources (SEC-011); the prompts mark them as untrusted data. The model never writes citations or references directly: it can only cite ids, which the server checks. A client disconnect stops the run (the LLM call is aborted) and nothing is stored (ISS-015 rule). Reviews are stored in `reviewruns` (`ReviewRun`, §6), private to their user; a failed review is stored with its error code and no Markdown.

**Limits** (`environment-variables.md`): `REVIEW_MAX_PAPERS` (8), `REVIEW_PAPER_MAX_CHARS` (150,000), `REVIEW_PART_CHARS` (16,000), `REVIEW_FALLBACK_CHARS` (20,000), `REVIEW_MAX_THEMES` (5), `REVIEW_NOTES_MAX_TOKENS` (2,500), `REVIEW_CARD_MAX_TOKENS` (2,500), `REVIEW_JSON_MAX_TOKENS` (3,000), `REVIEW_SECTION_MAX_TOKENS` (1,200), `REVIEW_RUN_TIMEOUT_MS` (10 min; 30 min recommended on a free tier), `REVIEW_LLM_MAX_RETRIES` (3), `REVIEW_RATE_LIMIT_WAITS` (6), `REVIEW_RATE_LIMIT_MAX_WAIT_MS` (65 s), `REVIEW_FULL_READ_SHARE` (60 %).

---

## 5d. Socket.IO protocol: chat live updates (Phase 7, PR 2; private channels PR 4)

`services/chat-service/src/realtime/` (`events.ts` names every event). Clients connect to the **gateway** with path `/socket.io` and **`transports: ["websocket"]`** (long-polling is disabled on the server). The socket only **receives** changes: every write goes through the REST routes of §4.7, which save and then push.

**Handshake.** The browser sends the `rm_access` session cookie with the upgrade. When the `Origin` is present and allowed, the gateway passes it on as `Authorization: Bearer …` (cookies are never forwarded). API clients and tests may send `auth: { token: <access token> }` instead, which wins. Refused with a `connect_error` whose message is `Authentication required` (no token), `Invalid or expired access token` (bad signature, expired, no `exp`, or no valid `userId`), or `Too many open connections. Close a tab and try again.` (10 sockets per user). When the token expires the server emits `session:expired` and disconnects (`io server disconnect`); the client renews the session (new cookies), reconnects and catches up with `GET …/messages?after=<cursor>` (§4.7).

**Client → server.** Each takes a payload and an acknowledgement callback; the ack is `{ ok: true, data? }` or `{ ok: false, status, error }`.

| Event | Payload | Success `data` | Refusals |
|---|---|---|---|
| `workspace:join` | `{ workspaceId }` | `{ workspaceId, online: userId[] }`. Membership is checked live (§1.3). A socket is in one workspace at a time: joining another leaves the previous one and its channel | 400 malformed payload (unknown keys too); 403 not a member; 503 check failed; 409 superseded by a later join |
| `channel:join` | `{ channelId }` | `{ channelId }`. Membership is checked again; the channel is looked up in the joined workspace, and a private group or direct message the user is not in is not found. One channel at a time per socket; archived channels can be joined (read-only) | 400; 409 `Join a workspace first`; 403; **404** `Channel not found` (also another workspace's channel); 503 |
| `channel:leave` | — | — | — |
| `typing` | `{ channelId }` (no ack) | Passed on to the others in that channel at most once per 2 s per socket; ignored unless the socket is in that channel | — |

Every socket may send **30 client events per 10 s**; beyond that the ack is `{ ok: false, status: 429, error: "Too many requests. Please slow down." }` and `typing` is dropped. A payload over **16 KB** closes the connection. A socket that has not completed the handshake within 10 s is closed.

**Server → client.**

| Event | Room | Payload | Sent when |
|---|---|---|---|
| `message:new` | channel | `{ message }` | a message was posted (not for a replayed `clientMessageId`) |
| `message:updated` | channel | `{ message }` | edited |
| `message:deleted` | channel | `{ message }` (`body: ""`, `deletedAt` set) | deleted for the first time |
| `reaction:updated` | channel | `{ _id, channelId, reactions }` | a reaction was toggled |
| `channel:created` / `channel:updated` | the channel's **audience** | `{ channel }` | created; renamed, described, archived or restored; members added or removed |
| `channel:activity` | the channel's audience | `{ workspaceId, channelId, messageId, authorId, createdAt, mentionIds }` | a message was posted (for unread and mention badges; the text itself goes only to the channel room) |
| `mention:new` | the mentioned users' sockets | `{ workspaceId, channelId, messageId, authorId, createdAt }` (never the text) | PR 5: a message mentions them, or an edit newly does |
| `channel:read` | that user's sockets | `{ workspaceId, channelId, lastReadAt }` | the user marked the channel read in one tab: the others clear the badge |
| `channel:removed` | that user's sockets | `{ workspaceId, channelId }` | they left or were removed from a private group; their sockets have already left its room |
| `typing` | channel, not the sender | `{ channelId, userId }` | see above |
| `presence` | workspace | `{ workspaceId, userId, online }` | a user's first socket joins the workspace, or their last one leaves or disconnects (several tabs count once) |
| `workspace:removed` | that user's sockets | `{ workspaceId }` | the owner removed them; the sockets have already left the workspace and channel rooms |
| `session:expired` | that socket | — | the access token expired; the server disconnects next |

**Audience and rooms.** Every socket also joins `user:<userId>` on connection. A public channel's audience is the `workspace:<id>` room; a private group's or direct message's audience is the `user:<id>` rooms of its members, so nobody else (the workspace owner included) learns that it exists.

**Removed members.** workspace-service calls `POST /internal/workspaces/:workspaceId/members/:userId/disconnect` on chat-service (§7) after a removal. If that call fails, the member still cannot rejoin (every join re-checks membership) but an already joined socket keeps receiving until it reconnects or its token expires.

**The client.** The Team Chat page (`frontend/src/lib/chat-socket.ts`, PR 3) follows this protocol: after every (re)connection it joins `workspace:join` and `channel:join` again (rooms do not survive a reconnect), then fetches the newest page and `after=<cursor of its newest message>` to catch up. A refused token or `session:expired` renews the token through the shared refresh coordinator and connects again, at most twice in a row without success.

**One process.** Rooms and presence live in memory, so chat-service runs as a single instance (as in the free-tier plan). Several instances would need the Socket.IO Redis adapter.

## 6. Response object shapes

These are raw Mongoose documents serialised to JSON, so they include `_id`, `createdAt`, `updatedAt` and `__v`.

| Shape | Fields |
|---|---|
| Workspace | `_id, name, description` (default `""`), `ownerId, inviteCode, members: string[]` |
| Document | `_id, workspaceId, uploadedBy, originalName, fileType` (`pdf`\|`docx`\|`note`), `noteType` (notes only: `note`\|`meeting_summary`\|`literature_review`\|`report_section`; null for uploads), `fileSize, hasFile` (boolean: a file can be fetched from `GET /api/documents/:id/file`), `extractedText` (omitted in the list route), `embeddingStatus` (`pending`\|`indexing`\|`indexed`\|`failed`), `embeddingAttempts, claimSequence, indexingStartedAt, embeddingError, deletedAt` |
| Board | `_id, workspaceId, name` |
| Task | `_id, workspaceId, boardId, title, description, status, priority, assigneeId, dueDate, parentTaskId, createdBy`; `importKey`, `importIndex` only on bulk-imported tasks |
| TaskActivity | `_id, workspaceId, taskId, userId, action` (`created`, `status_changed`, `assigned`, `unassigned`, `due_date_set`, `due_date_changed`, `due_date_removed`, `priority_changed`, `title_changed`, `description_changed`, `board_changed`, `comment`), `payload` (object) |
| AISession | `_id, workspaceId, userId, query, answer, sources: [{ documentId, chunkIndex, score }], aiModel` |
| AgentRun (Phase 5) | `_id, workspaceId, userId, instruction, answer, status` (`completed`, `failed`, `awaiting_approval`, `executing`, `approved`, `partially_failed`, `rejected`, `expired`), `errorCode, steps: [{ index, tool, input, ok, summary, durationMs }], actions: [{ actionId, type, args, preview, warnings, status, resultId, error }], expiresAt, decidedAt, rounds, aiModel, durationMs` |
| ReviewRun (Phase 6) | `_id, workspaceId, userId, title, focus, documentIds, status` (`completed`, `failed`), `errorCode, papers: [{ paperId, documentId, fileTitle, label, coverage, cached, readBy, card }], skippedPapers: [{ documentId, title, reason, message }], themes: [{ name, description, paperIds }], markdown, citationReport: { removed, sectionsWithoutCitations, droppedQuotes }, llmCalls, aiModel, allowBackupProvider, backupModel, backupLabel, backupCalls, durationMs`. A `card` is `{ title, authors, year, venue, problem, method, dataset, results, advantages, limitations, quotes }` |
| PaperCard (Phase 6, server only) | `workspaceId, documentId, textHash` (SHA-256 of the text read), `readChars, totalChars, promptVersion, aiModel, coverage` (`full`, `capped`), `card, llmCalls, lastUsedAt`. Unique on `{ workspaceId, documentId, textHash, readChars, promptVersion, aiModel }`; removed 90 days after its last use (TTL index). Never returned by a route |
| User (auth responses) | `id, name, email, avatar` (default `""`). The password is never returned |

---

## 7. Internal service-to-service routes

These routes are mounted at `/internal` on each service. They are **not proxied by the gateway**, because no `pathFilter` matches `/internal`.

**Authentication.** Callers send the header `X-Internal-Token: <INTERNAL_SERVICE_TOKEN>`. The token is compared using SHA-256 and `timingSafeEqual`. Every rejection is **401** `Unauthorized`. A user's JWT is not accepted.

**Exposure.** Services listen on their own ports. Since Wave 4 (SEC-004) the internal services bind to `127.0.0.1` by default (`HOST`), so they are not reachable from other machines unless `HOST=0.0.0.0` is set; the token remains the protection for anyone who can reach those ports.

| Method | Path (service) | Middleware | Called by | Body | Success | Errors |
|---|---|---|---|---|---|---|
| POST | `/internal/users/bulk` (auth-service :5001) | shared `requireInternalServiceToken`; rejects when the token is unusable per §1 of `environment-variables.md` | workspace-service (member list) | `{ userIds: string[] }` | `{ success, data: [{ userId, name, email, avatar }] }` | 400 `userIds must be an array of strings`; 400 `Invalid resource ID` (an id that is not an ObjectId) |
| PATCH | `/internal/documents/:id/embedding-status` (document-service :5003) | document-service's own copy; rejects only a **missing** token (a weak token already prevents startup) | ai-service worker | `{ status: "pending"\|"indexing"\|"indexed"\|"failed", error?: string, claimToken?: integer }`. `error` is stored, trimmed to 500 chars, when the status is `failed` | `{ success, data: { documentId, embeddingStatus } }` | 400 `Invalid embedding status`; 404 `Document not found`; **410** `Document has been deleted`; **409** `Embedding claim is no longer current` (`claimToken` given but stale) |
| POST | `/internal/documents/:id/embedding/claim` (document-service :5003) | as above | ai-service worker | — | `{ success, data: { documentId, workspaceId, embeddingAttempts, claimToken } }` | `{ success: false, message: "Document not claimable: <reason>", reason }`: 404 `not-found`, 410 `deleted`, 409 `already-indexed` \| `in-progress` \| `retry-limit` (maximum 3 attempts) |
| GET | `/internal/documents/:id/embedding-source?workspaceId=&claimToken=` (document-service :5003) | shared `requireInternalServiceToken` | ai-service worker (SEC-006: jobs are pointers; the text is fetched here) | — | `{ success, data: { documentId, workspaceId, uploadedBy, fileType, extractedText } }`, `Cache-Control: no-store`. Only for the **current** claim | 400 malformed parameters; 404 `not-found`; 410 `deleted`; **403** `workspace-mismatch` (the job names another workspace); **409** `claim-not-current` |
| POST | `/internal/documents/live` (document-service :5003) | shared `requireInternalServiceToken` | ai-service retrieval (query and search), once per request | `{ workspaceId, documentIds: string[] (≤ 200) }` | `{ success, data: { liveDocumentIds, liveDocuments } }`: `liveDocumentIds` are the ids that exist, are not deleted and belong to `workspaceId` (one batched query; unchanged). `liveDocuments: [{ id, name }]` was **added** in Wave 4 (ISS-029) with each document's original file name, used to label sources in the prompt. ai-service accepts responses with or without `liveDocuments`, so the two services can be deployed in either order. `Cache-Control: no-store`. Retrieval drops every other match; the session history uses the same route to redact sources of deleted documents | 400 malformed body |
| GET | `/internal/documents/:id/text?workspaceId=&maxChars=&offset=` (document-service :5003, Phase 5; `offset` Phase 6) | shared `requireInternalServiceToken` | ai-service agent (`read_document`) and literature review (§5c), after the membership check | — | `{ success, data: { documentId, title, fileType, embeddingStatus, totalChars, offset, truncated, text } }`: at most `maxChars` characters (default 12,000, capped at 50,000) starting at `offset` (default 0), so long text is read page by page; `truncated` means text remains after this page. `Cache-Control: no-store` | 400 invalid `workspaceId` or `offset` (not a non-negative integer, or repeated); **404** missing or malformed id; **410** deleted; **403** other workspace (no text in any refusal). The public `/api/documents` routes never return `extractedText` |
| POST | `/internal/workspaces/:workspaceId/members/:userId/unassign` (task-service :5004) | shared `requireInternalServiceToken` | workspace-service, after a member removal | — | `{ success, data: { unassigned: number } }`: that user's tasks in the workspace get `assigneeId: null` | 400 malformed ids |
| POST | `/internal/workspaces/:workspaceId/members/:userId/disconnect` (chat-service :5007, Phase 7) | shared `requireInternalServiceToken` | workspace-service, after a member removal (3 s timeout; a failure is logged and the removal stands) | — | `{ success, data: { sockets: number, groups: number } }`: that user leaves the workspace's private groups (as in `DELETE …/members/:userId`; their direct messages stay, so the other person keeps the history), then their sockets leave the workspace's rooms and receive `workspace:removed` (§5d) | 400 malformed ids |
| DELETE | `/internal/vectors/workspaces/:workspaceId/documents/:documentId` (ai-service :5006) | shared `requireInternalServiceToken` | document-service (delete, recovery sweep) | — | `{ success, data: { workspaceId, documentId, vectorsDeleted: true } }`. Idempotent | 400 `Invalid workspace or document id`; 500 on a Pinecone failure |

The document-service middleware is `services/document-service/src/middlewares/internal-auth.middleware.ts`. The shared one is `packages/shared/auth/internal-auth.middleware.ts`.

---

## 8. Health endpoints and Swagger UI

Health endpoints are not under `/api`. The gateway's `/health` reports only on the gateway itself.

| Service | Path | Checks | Response |
|---|---|---|---|
| api-gateway :5000 | `GET /health` | rate-limit Redis connection state (no command is sent) | Always 200 (ISS-044, additive): `{ success: true, service: "api-gateway", status: "healthy"\|"degraded", dependencies: { rateLimitStore: "up"\|"down" } }`. `degraded` means rate limiting currently fails open; requests are still served. Upstream services are not checked |
| auth-service :5001 | `GET /health` | MongoDB | 200 or 503 `{ success, service, status: "healthy"\|"unhealthy", uptime, dependencies: { mongo: "up"\|"down" } }` |
| workspace-service :5002 | `GET /health` | MongoDB | as above |
| document-service :5003 | `GET /health` | MongoDB, Redis | as above, plus `dependencies.redis` |
| task-service :5004 | `GET /health` | MongoDB | as above |
| ai-service :5006 | `GET /health` | MongoDB, Redis | ARC-008 (Wave 5): 503 only when MongoDB is down. Redis down alone: **200** with `status: "degraded"` and `dependencies.redis: "down"` (the HTTP API works; only indexing waits) |
| ai-service :5006 | `GET /health/ready` | MongoDB, Redis | Strict readiness: 503 unless both are up. Use it for monitors that must notice a stalled embedding queue |
| ai-service worker | — | — | The standalone worker has no HTTP endpoint |
| chat-service :5007 (Phase 7) | `GET /health` | MongoDB | as auth-service |

Swagger UI (`swagger-ui-express`) can be served at `GET /api-docs` on the **gateway**, **document-service** and **task-service**, but since Wave 5 **only when `API_DOCS_ENABLED=true`** (SEC-016); otherwise `/api-docs` is the JSON 404. ai-service ships `src/swagger.json` but does **not** mount `/api-docs`. auth-service, workspace-service and chat-service have no Swagger file.

---

## 9. Swagger files vs. code

These files exist: `services/api-gateway/src/swagger.json`, `services/document-service/src/swagger.json`, `services/task-service/src/swagger.json` and `services/ai-service/src/swagger.json`. None were changed. **They do not match the code.** The main mismatches:

1. **Missing routes:**
   - Gateway file: `GET /api/workspaces/{workspaceId}`, `GET /api/workspaces/{workspaceId}/members`, `DELETE /api/documents/{id}`, `POST /api/documents/{id}/reindex`, `GET /api/ai/sessions/workspace/{workspaceId}`.
   - document-service file: `DELETE /api/documents/{id}` and `POST /api/documents/{id}/reindex`.
   - ai-service file: the sessions route.
   - Gateway and ai-service files: none of the Phase 5–7 routes (`/api/ai/agent*`, `/api/ai/generate-review`, `/api/ai/reviews*`, `/api/ai/review-options`, `/api/documents/notes`, `/api/chat/*`) or the `/socket.io/` upgrade.
   - No file describes the `/internal/*` routes.
2. **`POST /api/auth/logout`** has no `security` entry in the gateway file. The code requires a bearer token.
3. **`CreateDocumentDto`** belonged to `POST /api/documents`, which was removed in Wave 4 (ARC-001); the route was also removed from the gateway and document-service Swagger files.
4. **`BulkCreateTasksDto`** has no `importKey`, and its 200 replay response with `replayed` is not documented.
5. **`POST /api/ai/query`** reuses `SemanticSearchDto`. The SSE example's `done` payload lacks `unverifiedCitations`, and the `error` event payload (`message`, `partial`) is not described.
6. **Error statuses are largely missing:**
   - 403 and 503 for membership-checked document and AI routes.
   - 409 (`register`, `join`, board delete, re-index, bulk import).
   - 413, 415 and 422 for uploads; 502 for upload and meeting summary; 429 everywhere.
   - `summarize-meeting` lists 500 where the code returns 502.
7. **`DocumentResponse`** omits `embeddingAttempts`, `claimSequence`, `indexingStartedAt`, `embeddingError` and `deletedAt`.

---

## 10. Unverified items

- **Client disconnect during SSE.** Verified with a stubbed provider only (ai-service: `tests/ai-stream-disconnect.test.ts`; through the gateway: the ARC-012 guard in `tests/ai-validation-and-stream.test.ts`), not against a live provider.
- **Rate-limit headers on 429.** Exact headers beyond `RateLimit` / `RateLimit-Policy`, such as `Retry-After`. Not checked against the installed `express-rate-limit` version.
- **Mongoose subdocument `_id`.** Whether each element of `AISession.sources` carries its own `_id` (the Mongoose default for array subdocuments). This was not confirmed by running the code.
- **Runtime confirmation.** Every status code above was traced from source. None were confirmed by running the services.
