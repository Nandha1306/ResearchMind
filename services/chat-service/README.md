# Chat Service (`chat-service`)

Workspace team chat (channels, private groups, direct messages) with live updates over Socket.IO for the **ResearchMind** platform (Phase 7).

---

## 1. Purpose
The Chat Service stores each workspace's channels and messages and pushes every change live to the members who can see it. Public channels are open to every workspace member; private groups and direct messages are visible to their members only, the workspace owner included. Membership is checked live with workspace-service on every request and every socket join, so a member removed from the workspace loses access at once.

---

## 2. Responsibilities
- Channels per workspace (`src/services/channel.service.ts`):
  - `#general` is created on first use (once, also under concurrent first calls) and cannot be renamed or archived;
  - public channels: created by any member, renamed, described or archived by their creator or the workspace owner;
  - private groups (`type: "private"`): created with up to 50 picked workspace members; any group member adds people (at most 100 in a group); only the group's admin (its creator) removes others; anyone may leave; when the admin leaves, the longest-standing member becomes admin; when the last member leaves, the group is archived;
  - direct messages (`type: "dm"`): one per pair, named `dm-<userId>-<userId>` (ids sorted; the unique name index keeps one per pair, also when two requests race); the `dm-` prefix is reserved;
  - at most 50 channels per workspace (archived ones count, direct messages do not); channel names are lowercase words joined by hyphens, 1–80 characters.
- Messages (`src/services/message.service.ts`):
  - Markdown body, 1–4000 characters; `clientMessageId` makes a retried send idempotent per author (`200` with `replayed: true`, nothing posted twice);
  - history paged newest first (`limit` default 50, cap 100, `cursor`), or newer than a cursor (`after=`) to catch up after a reconnect;
  - edit by the author only; delete by the author, in a public channel also the workspace owner, in a private group also its admin (a deleted message keeps its place, its text, reactions and mentions are removed from the database);
  - reactions toggle per user, at most 20 different emojis per message;
  - archived channels are read-only.
- Unread and mention counts: a read marker per user and channel (`ChannelRead`, `POST …/read`); the channel list carries `unreadCount` and `mentionCount`.
- @mentions: `<@userId>` tokens in the body; the server keeps, as `mentionIds`, only people who can see the channel (never the author), at most 20 per message. Mentioned users get `mention:new` (on send, and on an edit only for those newly mentioned).
- Messages posted by the AI agent after the user approved them (Phase 7, PR 5) carry `clientMessageId: agent:<runId>:<actionId>` and are marked `via: "agent"` (a label derived from the id prefix).
- Live updates over Socket.IO on the same port, path `/socket.io`, WebSocket transport only (`src/realtime/`): the handshake verifies the access token (`auth: { token }`, else an `Authorization: Bearer` header, which the gateway builds from the browser's httpOnly `rm_access` cookie on the upgrade); `workspace:join` and `channel:join` check membership live; one workspace and one channel per socket at a time; typing (passed on at most once per 2 s per socket) and presence (several tabs count once). Sockets only receive: every write goes through the REST routes, which save and then emit. Limits: 10 sockets per user, 30 client events per 10 s per socket, 16 KB per payload, 10 s to complete the handshake; an expired token gets `session:expired` and a disconnect.
- Internal route for workspace-service when the owner removes a member: the member's sockets leave the workspace's rooms (and get `workspace:removed`), and the member is taken out of the workspace's private groups; their direct messages stay.
- Rooms and presence live in memory, so the service runs as a single instance (several would need the Socket.IO Redis adapter).

---

## 3. Folder Structure
```
chat-service/
├── src/
│   ├── config/               # MongoDB connection (db.ts)
│   ├── controllers/          # channel.controller.ts, message.controller.ts
│   ├── middlewares/          # workspace.middleware.ts (live membership check)
│   ├── models/               # Channel, Message, ChannelRead Mongoose schemas
│   ├── realtime/             # events.ts (event names, limits), realtime.ts (Socket.IO server), presence.ts
│   ├── routes/               # chat.routes.ts (/api/chat), internal.routes.ts (/internal)
│   ├── services/             # channel and message logic (visibility, permissions, mentions, unread counts)
│   ├── app.ts                # Express application setup
│   └── server.ts             # Secret checks, MongoDB, HTTP server, Socket.IO, graceful shutdown
├── package.json
└── tsconfig.json
```

Request validation schemas are shared in `packages/validation/schemas/chat.schema.ts`.

---

## 4. API Endpoints

This table summarises this service's routes. The cross-service reference (request/response shapes, errors, the Socket.IO events) is [docs/reference/api.md](../../docs/reference/api.md) §4.7 and §5d; where they differ, that file and the code are correct.

Mounted under `/api/chat` (default port 5007, proxied through API Gateway on port 5000). Every route requires `Authorization: Bearer <accessToken>` and workspace membership (malformed workspace id → `400`, not a member → `403`, check could not run → `503`). A channel or message that is not in the workspace, or a private group or direct message the caller is not in, is `404`.

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET`  | `/health` | Service health check (503 while MongoDB is unavailable) |
| `GET`  | `/api/chat/workspaces/:workspaceId/channels` | Channels the caller can see, with `unreadCount` and `mentionCount` |
| `POST` | `/api/chat/workspaces/:workspaceId/channels` | Create a public channel or a private group |
| `PATCH` | `/api/chat/workspaces/:workspaceId/channels/:channelId` | Rename, describe, archive or restore |
| `POST` | `/api/chat/workspaces/:workspaceId/channels/:channelId/members` | Add people to a private group |
| `DELETE` | `/api/chat/workspaces/:workspaceId/channels/:channelId/members/:userId` | Leave a private group, or remove someone (admin) |
| `POST` | `/api/chat/workspaces/:workspaceId/channels/:channelId/read` | Mark the channel read (`204`) |
| `POST` | `/api/chat/workspaces/:workspaceId/dms` | Open (or reuse) a direct message with another member |
| `GET`  | `/api/chat/workspaces/:workspaceId/channels/:channelId/messages` | Message history (`limit`, `cursor` or `after`) |
| `POST` | `/api/chat/workspaces/:workspaceId/channels/:channelId/messages` | Send a message (`body`, `clientMessageId`); the gateway limits this to 30 per minute per user |
| `PATCH` | `/api/chat/workspaces/:workspaceId/messages/:messageId` | Edit a message (author) |
| `DELETE` | `/api/chat/workspaces/:workspaceId/messages/:messageId` | Delete a message (`204`) |
| `POST` | `/api/chat/workspaces/:workspaceId/messages/:messageId/reactions` | Toggle a reaction |
| `POST` | `/internal/workspaces/:workspaceId/members/:userId/disconnect` | Internal (`X-Internal-Token`, never proxied by the gateway): drop a removed member's sockets and group memberships |

Socket.IO (path `/socket.io`, reached through the gateway's `/socket.io/` WebSocket proxy): client events `workspace:join`, `channel:join`, `channel:leave`, `typing`; server events `message:new`, `message:updated`, `message:deleted`, `reaction:updated`, `channel:created`, `channel:updated`, `channel:activity`, `channel:read`, `channel:removed`, `mention:new`, `typing`, `presence`, `workspace:removed`, `session:expired`.

There is no Swagger file for this service.

---

## 5. Environment Variables

Full list, defaults and examples: [docs/reference/environment-variables.md](../../docs/reference/environment-variables.md).

- **Required:** `MONGODB_URI` or `MONGO_URI` (`MONGODB_URI` is read first; with the compose MongoDB, connect as the chat-service user from the root `.env` `MONGO_CHAT_*` values), `JWT_ACCESS_SECRET` (same value in every service), `INTERNAL_SERVICE_TOKEN` (same value as workspace-service). The service refuses to start if either secret is missing, a placeholder, shorter than 32 characters or a known-insecure value (the variable name is printed, never the value).
- **Optional:** `PORT` (default `5007`), `HOST` (default `127.0.0.1`; set `0.0.0.0` for container or multi-host use), `WORKSPACE_SERVICE_URL` (membership checks and member ids, default `http://127.0.0.1:5002`), `NODE_ENV` (`syncIndexes()` at startup unless `production`).
- The service sends no CORS headers: browsers reach it only through the gateway, which applies `CORS_ORIGIN` to REST calls and to WebSocket origins.
- It does not use Redis.

---

## 6. Dependencies
- **`express`**, **`helmet`**, **`morgan`**: HTTP framework, security headers, access log (shared format with the request id).
- **`socket.io`**: Live updates (WebSocket transport only).
- **`mongoose`**: MongoDB ODM for channels, messages and read markers (`researchmind-chat`).
- **`jsonwebtoken`**: Access-token verification (through the shared verifier in `packages/shared/auth`).
- **`zod`** (via `packages/validation`): Request body validation.

---

## 7. Local Development Commands

Run from the repository root: one `npm install` there installs every workspace. The service reads `services/chat-service/.env` (create it from `.env.example` only if it does not exist yet: `cp -n services/chat-service/.env.example services/chat-service/.env`, PowerShell `if (-not (Test-Path services/chat-service/.env)) { Copy-Item services/chat-service/.env.example services/chat-service/.env }`; never copy over an existing `.env`). Status: CI = run by the CI `static`/`build` jobs, UNTESTED = not run in an audit.

```bash
npm run dev:chat                    # live reload (nodemon + ts-node), same as `npm run dev -w chat-service`  [UNTESTED]
npm run build -w chat-service       # compile to services/chat-service/dist  [CI]
npm start -w chat-service           # run the compiled server  [UNTESTED]
./node_modules/.bin/tsc --noEmit -p services/chat-service   # typecheck, as CI does  [CI]
curl http://localhost:5007/health             # service health  [UNTESTED]
```

`npm run dev` and `npm run dev:services` at the repository root start it together with the other services. This service has no test script of its own; its tests are in the root `tests/` folder (`chat*.integration.test.ts`, `agent-chat-tools.test.ts`, `client-chat*.test.ts`) and run with `npm test` (see [Testing](../../docs/testing.md)).

---

## 8. Related Documentation

- [Developer onboarding](../../docs/onboarding.md)
- [Environment variables](../../docs/reference/environment-variables.md)
- [API reference](../../docs/reference/api.md)
- [Security model](../../docs/architecture/security.md)
- [ADR 0005: chat live updates over Socket.IO through the gateway](../../docs/adr/0005-chat-realtime-socketio-through-gateway.md)
- [Testing](../../docs/testing.md)
- [Deployment and operations](../../docs/deployment/docker-process.md)
