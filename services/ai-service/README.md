# AI Service (`ai-service`)

Artificial Intelligence, Document Vector Embedding, RAG LLM Query Engine, and Session Persistence microservice for **ResearchMind**.

---

## 1. Purpose
The AI Service handles document chunking, Voyage AI vector embedding generation, Pinecone multi-tenant vector storage, real-time RAG LLM streaming via Server-Sent Events (SSE), source citation resolution, the meeting summarizer, the AI agent (Phase 5), the literature review generator (Phase 6), and MongoDB persistence of Q&A sessions, agent runs, reviews and paper cards.

---

## 2. Key Responsibilities
- **Background Redis Queue Consumer**: The HTTP server (`npm run dev`) starts the embedding worker in-process; `npm run dev:worker` runs an additional standalone worker (optional — a second consumer on the same queue is safe but not required). The worker consumes pointer jobs (`{ documentId, workspaceId }`) from the Redis list `researchmind:embedding:jobs`, claims the document from document-service before processing, fetches the text for that claim from document-service (`GET /internal/documents/:id/embedding-source`; text in a queue entry is ignored, SEC-006), splits the text into overlapping chunks (LangChain `RecursiveCharacterTextSplitter`, ~400 estimated tokens with 60 overlap), embeds them with Voyage AI (model `VOYAGE_MODEL`, default `voyage-3`, 1024 dimensions by default) and upserts the vectors to Pinecone under `namespace = workspaceId`. It reports `indexed` or `failed` (with a reason) back to document-service, which allows up to 3 attempts per document.
- **Pure Vector Retrieval (`POST /api/ai/search`)**: Embeds the query and returns the raw retrieval results (chunks with similarity scores) from Pinecone. Not streamed.
- **Real-Time RAG Stream (`POST /api/ai/query`)**: Validates workspace membership, retrieves chunks, builds the context with `[Source N]` references and streams the answer as Server-Sent Events: `start` → `sources` → `token` (repeated) → `done` (`sessionId`, `unverifiedCitations`), or `error` (`message`, `partial`) if generation fails. The query is trimmed and must be 1–2000 characters; `topK` is 1–10 (default 5).
- **Session History (`GET /api/ai/sessions/workspace/:workspaceId`)**: Lists the caller's own past Q&A sessions in the workspace (`AISession` Mongoose model; private since Wave 5, SEC-023). Sources of deleted documents are redacted in place.
- **Meeting Summarizer (`POST /api/ai/summarize-meeting`)**: Turns 10–50000 characters of meeting notes into structured JSON (`meeting_date`, `attendees`, `summary`, `decisions`, `action_items`, `open_questions`, `next_meeting`). Not streamed and not stored.
- **AI Agent (`POST /api/ai/agent`, Phase 5; `src/agent/`)**: A tool-calling loop streamed as SSE. Read tools (`search_knowledge_base`, `list_documents`, `read_document`, `list_tasks`, `list_boards`, `get_team_members`, and since Phase 7 `list_channels`) run with the caller's own token; write tools (`create_task`, `create_document`, and since Phase 7 `post_channel_message`) only propose. Proposals are stored on the run (`agentruns`) and performed only after `POST /api/ai/agent/runs/:runId/approve` (single use, `AGENT_APPROVAL_TTL_MS`, 10 min), with the user's token. Bounded by the `AGENT_*` variables. On Groq's free tier a used-up quota ends the run with `LLM_RATE_LIMITED` and the wait time. Details: [docs/reference/api.md](../../docs/reference/api.md) §5a–§5b.
- **Literature Review (`POST /api/ai/generate-review`, Phase 6)**: Reads each selected paper in full through document-service's internal text route (in parts; notes merged into a paper card, with a 20,000-character fallback), stores the cards in `papercards` for reuse, groups the papers into themes, streams one section per theme, and builds the comparison table, citations and references on the server. Reviews are stored per user in `reviewruns`. Limits: the `REVIEW_*` variables. Optional backup AI provider (`BACKUP_LLM_*`, Google Gemini by default) for reviews whose user ticks "these papers are public": calls move there when Groq is busy or fails. Details: [docs/reference/api.md](../../docs/reference/api.md) §5c.
- **Vector cleanup (internal)**: `DELETE /internal/vectors/workspaces/:workspaceId/documents/:documentId`, called by document-service before a document is deleted; protected by the `X-Internal-Token` header (`INTERNAL_SERVICE_TOKEN`).
- **LLM provider**: Groq or xAI through the OpenAI SDK (`src/config/grok.ts`). A key starting with `gsk_` selects Groq (default model `openai/gpt-oss-120b`); any other key selects xAI (default model `grok-4.5`).

---

## 3. Architecture & Data Flow

```
REDIS QUEUE → WORKER → VOYAGE AI (voyage-3 by default, 1024 dims) → PINECONE (namespace: workspaceId)
                                                      ↓
POST /api/ai/query → JWT Auth → Membership Check → Vector Search → Context Builder → Groq/xAI LLM → SSE Stream → MongoDB AISession
POST /api/ai/agent → Membership Check → LLM ⇄ tools (user's token: documents, tasks, members, chat) → SSE → MongoDB AgentRun → approve → writes
POST /api/ai/generate-review → Membership Check → paper text (internal) → cards (PaperCard) → themes → sections (SSE) → table/references → MongoDB ReviewRun
```

---

## 4. API Endpoints

This table summarises this service's routes. The cross-service reference (request/response shapes, errors) is [docs/reference/api.md](../../docs/reference/api.md); where they differ, that file and the code are correct.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/health` | No | Liveness: 503 only when MongoDB is down; Redis down alone is `200` `status: "degraded"` (ARC-008) |
| `GET` | `/health/ready` | No | Strict readiness: 503 unless MongoDB and Redis are up |
| `POST` | `/api/ai/search` | JWT + membership | Raw vector retrieval results (`{ workspaceId, query, topK? }`); a provider failure is `502` with a fixed message (RT-011) |
| `POST` | `/api/ai/query` | JWT + membership | RAG answer streamed as `text/event-stream` (`{ workspaceId, query, topK?, sessionId? }`) |
| `GET` | `/api/ai/sessions/workspace/:workspaceId` | JWT + membership | The caller's **own** past Q&A sessions in the workspace, paged (`limit` default 20, cap 100, `cursor`; SEC-023) |
| `POST` | `/api/ai/summarize-meeting` | JWT + membership | Structured meeting summary JSON (`{ workspaceId, text }`; up to 50,000 characters of any script, body limit 320 kB, REQ-082) |
| `POST` | `/api/ai/agent` | JWT + membership | AI agent run streamed as `text/event-stream` (Phase 5; `{ workspaceId, instruction }`) |
| `GET` | `/api/ai/agent/runs/workspace/:workspaceId` | JWT + membership | The caller's own agent runs, paged |
| `POST` | `/api/ai/agent/runs/:runId/approve`, `/reject` | JWT, own run + membership | Perform or discard a run's proposed tasks, notes and chat messages (single use, 10-minute expiry) |
| `POST` | `/api/ai/generate-review` | JWT + membership | Literature review streamed as `text/event-stream` (Phase 6; `{ workspaceId, documentIds, focus?, allowBackupProvider? }`): each paper read in full in parts (20,000-character fallback), stored paper cards reused, themes, sections, comparison table, citations and references |
| `GET` | `/api/ai/reviews/workspace/:workspaceId` | JWT + membership | The caller's own reviews, paged, without the review text |
| `GET` | `/api/ai/reviews/:reviewId` | JWT, own review + membership | One review in full |
| `GET` | `/api/ai/review-options` | JWT | Whether the review form may offer the backup AI provider (its display name only) |
| `DELETE` | `/internal/vectors/workspaces/:workspaceId/documents/:documentId` | `X-Internal-Token` | Remove a document's vectors (called by document-service) |

Membership is checked against workspace-service: malformed workspace id → `400`, not a member → `403`, check could not run → `503`.

---

## 5. Environment Variables

Full list, defaults and examples: [docs/reference/environment-variables.md](../../docs/reference/environment-variables.md).

- **Required (refuses to start without them):** `MONGODB_URI` or `MONGO_URI` (`MONGODB_URI` is read first), `JWT_ACCESS_SECRET` (same value in every service), `INTERNAL_SERVICE_TOKEN` (same value as document-service), `VOYAGE_API_KEY`, `PINECONE_API_KEY`, `PINECONE_INDEX`, and `XAI_API_KEY` (a Groq `gsk_...` key or an xAI key; `GROQ_API_KEY` is accepted instead). The two secrets must be at least 32 characters and not placeholders or known-insecure values.
- **Embedding model:** `VOYAGE_MODEL` (default `voyage-3`) and `VOYAGE_EMBEDDING_DIMENSION` (default `1024`) must match the Pinecone index. At startup the service (and the worker) exits if the index is missing, its dimension differs, or Pinecone rejects `PINECONE_API_KEY` (401, RT-006); if Pinecone cannot be reached it logs a warning and continues. Changing the model requires re-indexing every document: retrieval ignores vectors labelled with another model (ISS-027).
- **Wave 4 settings:** `HOST` (default `127.0.0.1`), `MIN_RELEVANCE_SCORE` (default `0.2`, `0`..`1`; chunks below it are not used as sources, ISS-028). A client that leaves an answer stream stops generation and nothing is saved (ISS-015); the meeting summary asks the provider for JSON mode and retries once without it on a 400 (ISS-030).
- **Optional:** `PORT` (default `5006`), `REDIS_URL` (embedding queue, default `redis://127.0.0.1:6379`; the compose Redis requires a password, so set `redis://:<REDIS_PASSWORD>@127.0.0.1:6379`, otherwise `/health` reports `status: "degraded"`, `/health/ready` answers 503 and the worker consumes no jobs), `DOCUMENT_SERVICE_URL` (worker claim/status, live-document check, agent and review text, default `http://localhost:5003`), `WORKSPACE_SERVICE_URL` (membership checks; agent `get_team_members`), `TASK_SERVICE_URL` (agent task tools and approved tasks, default `http://127.0.0.1:5004`), `CHAT_SERVICE_URL` (agent chat tools and approved messages, Phase 7, default `http://127.0.0.1:5007`), `XAI_MODEL`, `XAI_BASE_URL`, `LLM_REQUEST_TIMEOUT_MS` (default `60000`), `LLM_STREAM_IDLE_TIMEOUT_MS` (default `30000`), and the provider time limits `VOYAGE_DOCUMENT_TIMEOUT_MS` (30000), `VOYAGE_QUERY_TIMEOUT_MS` (15000), `PINECONE_TIMEOUT_MS` (20000), `DOCUMENT_SOURCE_TIMEOUT_MS` (30000), `EMBEDDING_JOB_TIMEOUT_MS` (600000, job watchdog) and `SSE_HEARTBEAT_MS` (15000); the agent limits `AGENT_*` and the review limits `REVIEW_*`; the optional review backup provider `BACKUP_LLM_API_KEY`, `BACKUP_LLM_MODEL`, `BACKUP_LLM_BASE_URL`, `BACKUP_LLM_LABEL`, `BACKUP_LLM_REASONING_EFFORT`. Invalid values fall back to these defaults with a warning (ISS-037, ARC-013). Deploy ai-service before document-service when upgrading to pointer jobs.
- The standalone worker (`src/worker.ts`) reads the same `.env`; it needs `INTERNAL_SERVICE_TOKEN`, Redis, document-service and the Voyage/Pinecone settings, but not MongoDB or `JWT_ACCESS_SECRET`.

---

## 6. Local Development Commands

Run from the repository root: one `npm install` there installs every workspace. The service reads `services/ai-service/.env` (create it from `.env.example` only if it does not exist yet: `cp -n services/ai-service/.env.example services/ai-service/.env`, PowerShell `if (-not (Test-Path services/ai-service/.env)) { Copy-Item services/ai-service/.env.example services/ai-service/.env }`; never copy over an existing `.env`). Status: TESTED = run in the Wave 1–4 audits, UNTESTED = not run.

```bash
npm run dev:ai                        # HTTP server + in-process worker, live reload; same as `npm run dev -w ai-service`  [UNTESTED]
npm run dev:worker -w ai-service      # optional extra standalone worker, live reload  [UNTESTED]
npm run build -w ai-service           # compile to services/ai-service/dist  [TESTED]
npm start -w ai-service               # run the compiled HTTP server + worker  [TESTED, with dummy provider keys]
npm run start:worker -w ai-service    # run the compiled standalone worker  [UNTESTED]
./node_modules/.bin/tsc --noEmit -p services/ai-service   # typecheck, as CI does  [TESTED]
curl http://localhost:5006/health     # MongoDB + Redis health  [UNTESTED]

# Live-provider utilities (need real Pinecone keys)
npm run test:pinecone -w ai-service   # upserts, then deletes, a test vector in namespace "researchmind-test-workspace"  [UNTESTED]
npm run verify:vectors -w ai-service -- <documentId> <workspaceId>   # prints index stats and the workspace namespace's record count only (documentId is not used)  [UNTESTED]
```

`test:pinecone` is not part of the automated test suite. The service's automated tests are in the root `tests/` folder and run with `npm test` (see [Testing](../../docs/testing.md)); they stub Voyage, Pinecone and the LLM. Graceful shutdown waits up to 30 s so an embedding job in progress can finish.

---

## 7. Related Documentation

- [Developer onboarding](../../docs/onboarding.md)
- [Environment variables](../../docs/reference/environment-variables.md)
- [API reference](../../docs/reference/api.md)
- [Documents and AI](../../docs/architecture/documents-and-ai.md)
- [Background jobs](../../docs/operations/background-jobs.md)
- [Testing](../../docs/testing.md)
- [Deployment and operations](../../docs/deployment/docker-process.md)
