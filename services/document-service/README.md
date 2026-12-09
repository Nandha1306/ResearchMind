# Document Service (`document-service`)

Document management, file extraction, Cloudinary storage, and embedding queue producer service for the **ResearchMind** platform.

---

## 1. Purpose
The Document Service handles document uploads (PDF and DOCX), Markdown notes (Phase 5), text extraction, Cloudinary asset storage, document metadata persistence, workspace membership verification, and Redis embedding queue job generation.

---

## 2. Responsibilities
- Handling file uploads via Multer (`POST /api/documents/upload`). Only `.pdf` and `.docx` are accepted (Markdown, TXT and legacy `.doc` are not), one file per request, at most 10 MB:
  - wrong extension, or file bytes that do not match the extension → `415`;
  - empty file, or a PDF/DOCX whose text cannot be read → `422`;
  - file larger than 10 MB → `413`;
  - DOCX that expands too much (zip directory checked before parsing: more than 1,000 entries, 50 MB uncompressed, `word/document.xml` over 20 MB, or more than 100:1 expansion above 1 MB) → `413`; DOCX with a non-canonical zip layout (comment, trailing or hidden data, concatenated archives, header mismatch), whose contents do not match its declared sizes, or whose parse exceeds the extraction process's memory (256 MB) or time (20 s) limit → `422`;
  - more than 2,000,000 characters of extracted text → `413`;
  - more than 2 extractions (PDF or DOCX, one shared gate) running and 8 waiting → `503`;
  - PDF whose extraction exceeds the sandbox's time (30 s) or memory limits → `422`;
  - Cloudinary unavailable → `502`.
- Extracting raw text from PDF files using `pdf-parse` and DOCX files using `mammoth`. DOCX parsing runs in a separate child process with heap and time limits, on an archive rebuilt from the validated entries only (`src/utils/docx-extractor.ts`, `src/utils/zip-precheck.ts`), so a decompression bomb cannot block or crash the service. Since Wave 6 (SEC-002-PDF) PDF parsing runs in the same sandbox (`src/utils/extraction-sandbox.ts`; 512 MB heap, 30 s, decoded-buffer limits).
- Uploading original document files to Cloudinary (`image` asset type for PDFs to enable in-app viewing; `raw` for DOCX files).
- Persisting document metadata (`originalName`, `fileType`, `fileSize`, the private storage location, `extractedText`, `embeddingStatus`) in MongoDB. The storage location is never returned to clients; files are streamed through `GET /api/documents/:id/file` after a membership check (SEC-005).
- Owner-only document deletion (SEC-010): only the workspace owner may delete documents.
- Notes (Phase 5, `POST /api/documents/notes`): a Markdown document written by a member, by the AI agent after the user approved it, or saved from a literature review. Stored with `fileType: "note"`, a `noteType` (`note`, `meeting_summary`, `literature_review`, `report_section`) and no file; queued for embedding like an upload. The route accepts JSON bodies up to 320 kB so 50,000 characters of any script fit.
- Serving a document's text to ai-service for the agent's `read_document` tool and the literature review (`GET /internal/documents/:id/text?workspaceId=&maxChars=&offset=`, page by page, shared secret), and answering which documents still exist for retrieval and the session history (`POST /internal/documents/live`).
- Serving the text to embed to the ai-service worker for its current claim only (`GET /internal/documents/:id/embedding-source`, shared secret; SEC-006).
- Deriving `uploadedBy` strictly from verified JWT claims (`req.user.userId`), completely ignoring client-supplied uploader IDs.
- Validating workspace membership (against workspace-service) before upload, listing, retrieval, deletion and re-indexing: malformed workspace id → `400`, not a member → `403`, check could not run → `503`.
- Enqueuing pointer jobs `{ documentId, workspaceId }` into Redis list `researchmind:embedding:jobs` (producer side, no text); the ai-service worker consumes them.
- Migration script for legacy public Cloudinary assets (run by the owner): `src/scripts/migrate-cloudinary-private.ts` (dry run by default; `--apply` migrates). See docs/architecture/security.md, "File delivery".
- Tracking embedding status `pending` → `indexing` → `indexed` / `failed` (with the failure reason in `embeddingError`). A worker must claim a document before processing it; a document is tried at most 3 times. A recovery sweep (every 5 minutes) re-queues documents left `pending`, stuck in `indexing`, or `failed` with attempts remaining. `POST /api/documents/:id/reindex` starts a fresh retry budget (`409` while a worker is indexing it).
- Deleting a document removes its vectors first (via ai-service `DELETE /internal/vectors/...`). If that fails the deletion is rolled back and the request answers `503`; otherwise the Cloudinary asset and the record are removed.
- Internal routes under `/internal` (claim a job, report embedding status, embedding source, live documents, document text), protected by the `X-Internal-Token` header (`INTERNAL_SERVICE_TOKEN`). The gateway never routes `/internal`.
- Hosting interactive Swagger API documentation at `/api-docs/` when `API_DOCS_ENABLED=true` (off by default since Wave 5).

---

## 3. Folder Structure
```
document-service/
├── src/
│   ├── config/               # Database, Cloudinary, and Redis configurations
│   ├── controllers/          # Route handlers (upload, notes, list, get, file stream, delete, reindex, internal routes)
│   ├── middlewares/          # Upload (Multer) & internal-token middlewares (JWT auth comes from packages/shared)
│   ├── models/               # Document Mongoose schema
│   ├── queues/               # Redis embedding queue producer (addEmbeddingJob)
│   ├── routes/               # Express routes (document.routes.ts, health.routes.ts, internal.routes.ts)
│   ├── scripts/              # User-run scripts (Cloudinary migration, legacy data hygiene)
│   ├── services/             # Core business logic (upload, notes, claims, recovery sweep, delete, file storage, vector cleanup client)
│   ├── types/                # TypeScript interface definitions
│   ├── utils/                # Text extractors and their sandbox, zip pre-check, file-signature check, upload temp folder, serializer, logger
│   ├── app.ts                # Express application definition
│   └── server.ts             # Server entry point
├── package.json
└── tsconfig.json
```

---

## 4. API Endpoints

This table summarises this service's routes. The cross-service reference (request/response shapes, errors) is [docs/reference/api.md](../../docs/reference/api.md); where they differ, that file and the code are correct.

All document endpoints are mounted under `/api/documents` (default port 5003, proxied through API Gateway on port 5000):

| Method | Endpoint | Description | Auth Required | Request Body / Form-Data |
|--------|----------|-------------|---------------|--------------------------|
| `GET`  | `/health` | Service health status | No | None |
| `GET`  | `/api-docs/` | Interactive Swagger API UI (only when `API_DOCS_ENABLED=true`) | No | None |
| `POST` | `/api/documents/upload` | Upload PDF or DOCX file | Yes (`Bearer <token>`) | `multipart/form-data` (`file`, `workspaceId`) |
| `POST` | `/api/documents/notes` | Create a Markdown note (Phase 5) | Yes (`Bearer <token>`) | `{ workspaceId, title, content, noteType? }` |
| `GET`  | `/api/documents/workspace/:workspaceId` | Fetch documents for a workspace | Yes (`Bearer <token>`) | Path: `workspaceId` |
| `GET`  | `/api/documents/:id` | Fetch single document by ID (with its text) | Yes (`Bearer <token>`) | Path: `id` |
| `GET`  | `/api/documents/:id/file` | Stream the stored file (members only; `404` for notes) | Yes (`Bearer <token>`) | Path: `id` |
| `DELETE` | `/api/documents/:id` | Delete document, its vectors and its stored file (`503` if vector removal fails) | Yes (`Bearer <token>`) | Path: `id` |
| `POST` | `/api/documents/:id/reindex` | Re-queue a document for embedding | Yes (`Bearer <token>`) | Path: `id` |
| `PATCH` | `/internal/documents/:id/embedding-status` | Internal: worker reports `indexed` / `failed` | `X-Internal-Token` | JSON |
| `POST` | `/internal/documents/:id/embedding/claim` | Internal: worker claims a document before processing | `X-Internal-Token` | JSON |
| `GET` | `/internal/documents/:id/embedding-source` | Internal: text, uploader and file type for the current claim (SEC-006) | `X-Internal-Token` | Query: `workspaceId`, `claimToken` |
| `POST` | `/internal/documents/live` | Internal: which of up to 200 document ids still exist in a workspace, with their names | `X-Internal-Token` | `{ workspaceId, documentIds }` |
| `GET` | `/internal/documents/:id/text` | Internal: a page of a document's text (default 12,000, cap 50,000 characters) for the agent and the literature review | `X-Internal-Token` | Query: `workspaceId`, `maxChars?`, `offset?` |

The metadata-only `POST /api/documents` was removed in Wave 4 (ARC-001) and now answers `404`.

---

## 5. Environment Variables

Full list, defaults and examples: [docs/reference/environment-variables.md](../../docs/reference/environment-variables.md).

- **Required:** `MONGODB_URI` or `MONGO_URI` (`MONGODB_URI` is read first), `JWT_ACCESS_SECRET` (same value in every service), `INTERNAL_SERVICE_TOKEN` (same value as ai-service), `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`. The service refuses to start if `JWT_ACCESS_SECRET` or `INTERNAL_SERVICE_TOKEN` is missing, a placeholder, shorter than 32 characters or a known-insecure value. Cloudinary settings are not checked at startup; uploads fail while they are wrong.
- **Optional:** `PORT` (default `5003`), `HOST` (default `127.0.0.1`; set `0.0.0.0` for container or multi-host use), `REDIS_URL` (embedding queue, default `redis://127.0.0.1:6379`; the compose Redis requires a password, so set `redis://:<REDIS_PASSWORD>@127.0.0.1:6379`, otherwise `/health` reports `redis: "down"` and no embedding job is queued), `WORKSPACE_SERVICE_URL` (membership checks, default `http://127.0.0.1:5002`), `AI_SERVICE_URL` (vector removal on delete, default `http://127.0.0.1:5006`), `NODE_ENV` (`development` makes the logger write `debug`), `UPLOAD_TMP_DIR` (upload temp folder, default `<OS temp>/researchmind-uploads`; its own temp files older than 1 h are removed at startup, SEC-024), `API_DOCS_ENABLED` (`true` serves Swagger UI at `/api-docs`; off by default, SEC-016). Since Wave 5 this service sends no CORS headers and no longer reads `CORS_ORIGIN` (the gateway applies it, SEC-015).
- **Legacy data (optional, user-run):** `npx ts-node src/scripts/legacy-data-hygiene.ts` (dry run) reports the unused `workspaces` collection and old files in the legacy `uploads/` folder; see `docs/deployment/docker-process.md` (Legacy data hygiene) for the flags.
- The upload limit is fixed in code at 10 MB (there is no `MAX_FILE_SIZE_MB`). The `winston` logger also writes `error.log` and `combined.log` into the working directory.

---

## 6. Dependencies
- **`express`**: Framework for HTTP routing and middleware.
- **`multer`**: Multipart form data handling for file uploads.
- **`pdf-parse`**: PDF text extraction library.
- **`mammoth`**: DOCX text extraction library.
- **`cloudinary`**: Cloud asset storage SDK.
- **`mongoose`**: MongoDB ODM for document metadata.
- **`ioredis`**: Redis client for queue producer operations.
- **`jsonwebtoken`**: JWT authentication token verification.

---

## 7. Local Development Commands

Run from the repository root: one `npm install` there installs every workspace. The service reads `services/document-service/.env` (create it from `.env.example` only if it does not exist yet: `cp -n services/document-service/.env.example services/document-service/.env`, PowerShell `if (-not (Test-Path services/document-service/.env)) { Copy-Item services/document-service/.env.example services/document-service/.env }`; never copy over an existing `.env`). Status: TESTED = run in the Wave 1–4 audits, UNTESTED = not run.

```bash
npm run dev:doc                     # live reload (nodemon + ts-node), same as `npm run dev -w document-service`  [UNTESTED]
npm run build -w document-service   # compile to services/document-service/dist  [TESTED]
npm start -w document-service       # run the compiled server  [TESTED]
./node_modules/.bin/tsc --noEmit -p services/document-service   # typecheck, as CI does  [TESTED]
curl http://localhost:5003/health             # service health  [UNTESTED]
```

This service has no test script of its own; its tests are in the root `tests/` folder and run with `npm test` (see [Testing](../../docs/testing.md)).

---

## 8. Related Documentation

- [Developer onboarding](../../docs/onboarding.md)
- [Environment variables](../../docs/reference/environment-variables.md)
- [API reference](../../docs/reference/api.md)
- [Testing](../../docs/testing.md)
- [Deployment and operations](../../docs/deployment/docker-process.md)
- [Documents and AI](../../docs/architecture/documents-and-ai.md)
- [Background jobs](../../docs/operations/background-jobs.md)
