# Documents and AI — ResearchMind

This page follows a document from upload to an indexed, searchable state. It then covers retrieval, answer generation over Server-Sent Events, citations, session history, the meeting summariser, notes, the AI agent (Phase 5) and the literature review generator (Phase 6). Statements are taken from the code and file paths are given. The full wire protocols (events, payloads, error codes) are in [../reference/api.md](../reference/api.md) §5–§5c; this page describes how the pieces work together.

> **Not tested against live providers.** Voyage AI, Pinecone, Groq/xAI, the optional backup LLM provider and Cloudinary were **not** exercised against real accounts. The automated tests use fakes for them. Wherever this page describes a provider call, it describes what the code requests, not behaviour that was observed. Items that especially need checking against a live account are marked **(unverified)**.

See also: [system-architecture.md](system-architecture.md), [security.md](security.md), [../operations/background-jobs.md](../operations/background-jobs.md).

---

## 1. Supported documents

| Type | Accepted when | Text extraction | Cloudinary resource type |
|---|---|---|---|
| PDF | Extension `.pdf`, and `%PDF-` appears in the first 1024 bytes | `pdf-parse` (`PDFParse.getText()`), trimmed | `image` |
| DOCX | Extension `.docx`, and the file starts with `PK\x03\x04` | `mammoth.extractRawText`, trimmed | `raw` |
| Note (Phase 5) | Written in the app (`POST /api/documents/notes`) by a member, or by the agent after approval, or saved from a literature review | None: the Markdown `content` (1–50,000 characters) is stored as `extractedText` | none (`hasFile: false`; `GET /:id/file` answers 404) |

A note has `fileType: "note"` and a `noteType` (`note`, `meeting_summary`, `literature_review`, `report_section`). It is queued for embedding exactly like an upload, so search, the AI Researcher and the agent find it; the literature review refuses notes as papers.

Not supported for upload: legacy `.doc`, text files, images, and OCR (a scanned PDF yields no text). The maximum size is 10 MB. Status codes for rejected uploads are listed in [security.md](security.md#upload-validation).

---

## 2. Pipeline overview

```mermaid
flowchart TD
    U["POST /api/documents/upload"] --> V{"Extension, size, magic bytes, membership"}
    V -->|"reject"| X["400, 403, 413, 415, 422 or 503"]
    V -->|"ok"| E["Extract text (pdf-parse or mammoth)"]
    E --> C["Upload original to Cloudinary"]
    C -->|"fails"| X2["502"]
    C --> R["Create Document record, status pending"]
    R --> Q{"RPUSH job to researchmind:embedding:jobs"}
    Q -->|"fails"| F0["status set to failed, no error text"]
    F0 --> P0["201 to client anyway (body still shows the record as created)"]
    Q -->|"ok"| P["201 to client"]
    P --> W["Worker BLPOP"]
    W --> CL{"Claim via document-service"}
    CL -->|"not claimable"| SK["Skip job"]
    CL -->|"claimed: indexing"| CH["Chunk text"]
    CH -->|"no chunks"| FL["status failed + embeddingError"]
    CH --> EM["Voyage embeddings"]
    EM --> DEL["Pinecone deleteMany by documentId"]
    DEL --> UP["Pinecone upsert in namespace workspaceId"]
    UP --> ST["PATCH status indexed (fenced by claimToken)"]
    EM -->|"error"| FL
    UP -->|"error"| FL
    FL --> SW["Recovery sweep re-queues while attempts are below 3"]
    F0 --> SW
```

### 2.1 Upload (document-service)

`uploadDocument` in `services/document-service/src/services/document.service.ts`:

1. multer saves the file to `UPLOAD_TMP_DIR` (default `<OS temp>/researchmind-uploads`) under a random name `rm-upload-<uuid>.pdf|docx`; the client's file name never becomes part of a path (SEC-024, Wave 5). The extension filter and the 10 MB limit are applied here. At startup document-service deletes its own leftover temp files older than 1 hour from that folder only. The old cwd-relative `services/document-service/uploads` folder is no longer written to and is never swept automatically (user-run script: `src/scripts/legacy-data-hygiene.ts --delete-legacy-uploads`).
2. `workspaceId` (a form field) is required. The caller must be a member of that workspace (shared membership check; `400`/`403`/`503`). The temporary file is deleted on every rejection.
3. The file's magic bytes are checked, then the text is extracted. A PDF must start with `%PDF-`, optionally after a UTF-8 BOM and ASCII whitespace within the first 1024 bytes; anything else before it (for example an HTML page with a PDF appended) is `415` and nothing is stored (SEC-020, Wave 5).
4. The original file is uploaded to Cloudinary as a **private** asset (folder `researchmind/documents`, `type: "authenticated"`, `public_id` = a random UUID, `overwrite: false`; SEC-005). If that fails, the answer is `502`. The file is only ever delivered through `GET /api/documents/:id/file` (members only; document-service streams it), never by URL.
5. A `Document` record is created. `uploadedBy` comes from the JWT; storage fields, `extractedText` and `embeddingStatus: "pending"` are set by the server. If creating the record fails, the Cloudinary asset uploaded in step 4 is destroyed again before the error is returned, so no orphaned file remains (SEC-013, Wave 4).
6. **No extractable text (ARC-001, Wave 4).** When the extracted text is empty once pdf-parse page markers (`-- 1 of 1 --`) are removed, for example a scanned PDF, the record is created with `embeddingStatus: "failed"`, `embeddingError: "No extractable text"` and empty text, and no job is pushed. The UI shows that reason.
7. Otherwise the embedding job is pushed with `RPUSH` (section 2.3). If the push fails, the document is set to `failed`. No `embeddingError` is recorded on this path, so the UI shows a failure without a reason. The recovery sweep retries it later.
8. The temporary file is removed and the client gets `201` with the document (including `extractedText`).

The metadata-only `POST /api/documents` route was **removed in Wave 4 (ARC-001)**; it created `pending` records without a file or text that were re-queued until their attempts ran out. Existing records of that kind are marked `failed` with `No extractable text` by the recovery sweep ([background-jobs.md](../operations/background-jobs.md#6-recovery-sweep), step 2b). Its unused `packages/validation/schemas/document.schema.ts` (`createDocumentSchema`) was deleted in Wave 5 (ARC-009).

### 2.2 The Document record

`services/document-service/src/models/Document.ts`:

| Field | Meaning |
|---|---|
| `workspaceId`, `uploadedBy`, `originalName`, `fileType`, `fileSize` | Metadata. `uploadedBy` comes from the JWT. |
| `cloudinaryPublicId`, `cloudinaryResourceType`, `cloudinaryDeliveryType`, `cloudinaryFormat` | Storage location (server-owned, **never returned to clients**; responses carry `hasFile` instead). `cloudinaryDeliveryType` is `authenticated` for uploads since SEC-005 and null on legacy public assets |
| `cloudinaryUrl` | Legacy public delivery URL (null for new uploads). Used server-side only, and only on `https://res.cloudinary.com/<cloud>/…` |
| `extractedText` | Full text. Left out of the list endpoint and returned by `GET /:id`. |
| `embeddingStatus` | `pending` / `indexing` / `indexed` / `failed` |
| `embeddingAttempts` | Number of claims made. A manual re-index resets it to 0. |
| `claimSequence` | Fencing token, incremented on every claim and never reset |
| `indexingStartedAt` | Time of the current claim |
| `embeddingError` | Failure reason. Since Wave 5 (RT-007) the worker stores fixed texts only (`Indexing failed`, `Indexing timed out`, `Document contains no usable text`); provider error details go to the redacted log, never to the record. API responses show only known reasons; any other stored text (older records) is returned as `Indexing failed`, without rewriting the record |
| `deletedAt` | Soft-delete marker. When set, the record is hidden from reads and cannot be claimed or marked indexed. |

### 2.3 Queue and job payload

Queue: the Redis list `researchmind:embedding:jobs` (`services/document-service/src/queues/embedding.queue.ts`). Each job is a JSON string:

```json
{ "documentId": "...", "workspaceId": "..." }
```

The job is a **pointer** (SEC-006/ARC-007): no text is written to Redis. The worker fetches the text, uploader and file type for its claim from document-service (`GET /internal/documents/:id/embedding-source`). Jobs are created on upload, on manual re-index and by the recovery sweep. How jobs are delivered, claimed, retried and recovered is covered in [background-jobs.md](../operations/background-jobs.md).

### 2.4 Worker processing (ai-service)

`processEmbeddingJob` in `services/ai-service/src/workers/embedding.worker.ts`:

1. **Claim.** `POST /internal/documents/:id/embedding/claim`.
   - Not claimable (`in-progress`, `already-indexed`, `retry-limit`, `deleted`, `not-found`): the job is skipped.
   - A claim response with no `claimToken` or no `workspaceId` is treated as an error, and the document is not processed.
2. **Workspace check.** The claimed document's `workspaceId` must equal the job's. Otherwise the document is marked `failed` ("Embedding job did not match the document's workspace") and the job is skipped.
2a. **Fetch the text.** `GET /internal/documents/:id/embedding-source?workspaceId=&claimToken=` returns `extractedText`, `uploadedBy` and `fileType` for the current claim only. `409` (claim superseded) discards the job; `404`/`410` (deleted) writes nothing. Any text, uploader or file type in the queue entry (older producers) is ignored.
3. **Chunk.** `chunkText()` (`services/chunking.service.ts`):
   - Normalises line endings and form feeds, removes `-- N of M --` page markers, and collapses whitespace.
   - Splits with LangChain `RecursiveCharacterTextSplitter`: `chunkSize` 400 and `chunkOverlap` 60, measured in *estimated* tokens (`ceil(characters / 4)`), with separators `\n\n`, `\n`, `. `, `! `, `? `, space, and the empty string.
   - Empty chunks are dropped. If there are no chunks at all, the job fails with "Document contains no usable text".
4. **Embed.** `generateEmbeddings()` (`services/embedding.service.ts`):
   - Batches of 20 chunks, each through `VoyageEmbeddings.embedDocuments` (`inputType: "document"`, `outputDimension: VOYAGE_EMBEDDING_DIMENSION`; the SDK client is configured with `batchSize: 8`).
   - On a rate limit (status 429, a message containing "429", or `RateLimitQuotaExhaustedError`) it waits 20 s, then 40 s; there are at most 3 attempts per batch.
   - Every vector's length must equal the configured dimension. **(unverified against Voyage)**
5. **Replace vectors.** `deleteDocumentEmbeddings(workspaceId, documentId)` runs `deleteMany({ documentId: { $eq } })` in namespace `workspaceId`; a 404 from Pinecone is ignored. Then `upsertDocumentEmbeddings` upserts in batches of 100. **(unverified: whether the configured Pinecone index supports deleting by metadata filter was not checked against a live account)**
   - Namespace: `workspaceId`
   - Vector id: `<documentId>-chunk-<chunkIndex>`. Ids are deterministic, so a retry overwrites rather than duplicates.
   - Metadata: `documentId`, `workspaceId`, `uploadedBy`, `fileType`, `chunkIndex`, `text` (the chunk text), `embeddingModel` (`VOYAGE_MODEL`).
6. **Report.** `PATCH /internal/documents/:id/embedding-status` with `{ status: "indexed", claimToken }`. Network errors and `5xx` responses are retried twice more (1 s, then 2 s).
   - `404`/`410` (deleted meanwhile): the worker deletes the vectors it just wrote.
   - `409` (claim superseded): the result is discarded.
7. **On error.** The worker reports `{ status: "failed", error: <message, at most 300 characters>, claimToken }` and rethrows. The worker loop logs the error and continues.
8. **Deadline.** Steps 1–6 run under a job deadline (`EMBEDDING_JOB_TIMEOUT_MS`, 10 min) and per-call limits (Voyage 30 s, Pinecone 20 s, text fetch 30 s). A call that never answers fails the job (step 7) instead of holding the worker; see [background-jobs.md](../operations/background-jobs.md) §3.

### 2.5 Status states

```mermaid
stateDiagram-v2
    [*] --> pending: upload or re-index
    pending --> indexing: claim (attempts +1)
    failed --> indexing: claim while attempts below 3
    indexing --> indexed: worker reports indexed
    indexing --> failed: worker reports failed
    indexing --> pending: sweep re-queues a claim older than 15 min
    indexing --> indexing: stale claim (15 min) taken by a new claim
    pending --> failed: enqueue failed after upload
    pending --> failed: claim refused at retry limit (attempts at 3)
    indexing --> failed: stale claim with attempts at 3 (sweep or a late claim)
    indexing --> pending: manual re-index of a stale claim (attempts reset to 0)
    failed --> pending: manual re-index (attempts reset to 0)
    indexed --> pending: manual re-index
    indexed --> [*]
```

| State | Set by | `embeddingError` |
|---|---|---|
| `pending` | Upload, re-index, or the sweep re-queuing an abandoned claim | `null` after a re-index |
| `indexing` | Successful claim | Cleared to `null` |
| `indexed` | Worker report | Cleared to `null` |
| `failed` | Worker report (with reason); enqueue failure (no reason); workspace mismatch; retry limit reached ("Indexing failed after 3 attempts") | Reason or `null` |

`failed` is not final while attempts remain: the recovery sweep re-queues it. The frontend polls the document list every 5 s while anything is `pending` or `indexing` (`frontend/src/utils/document-status.ts`). It offers "re-index" for `failed` documents and for documents that look stalled (no progress for more than 15 minutes).

### 2.6 Retries (summary)

| Setting | Value | Where |
|---|---|---|
| Maximum attempts per document | 3 (`MAX_EMBEDDING_ATTEMPTS`). Every claim counts, including one whose worker crashed. | `document.service.ts` |
| Recovery sweep interval | At startup, then every 5 minutes, never overlapping | `services/document-service/src/server.ts` |
| Stale claim (worker presumed dead) | 15 minutes (`STALE_INDEXING_MS`) | `document.service.ts` |
| `pending`/`failed` re-queued after no update for | 10 minutes (`STALE_PENDING_MS`) | `document.service.ts` |
| Sweep skips re-queueing when the queue holds | 100 or more jobs (`MAX_RECOVERY_BACKLOG`) | `document.service.ts` |
| Fencing | `claimSequence` returned as `claimToken`; status updates apply only if the document is still `indexing` with the same sequence | `document.controller.ts` |
| Manual re-index | `POST /api/documents/:id/reindex`. Resets attempts and error and sets status `pending`. Refused with `409` while a live (under 15 min) claim exists. Answers `503` if the queue push fails. | `reindexDocument` |

### 2.7 Deletion

`DELETE /api/documents/:id`, handled by `deleteDocument`:

1. Load the document and check that the caller is a member of the document's stored workspace.
2. Atomically set `deletedAt`. The document is now hidden from reads, cannot be claimed, and cannot be marked indexed. If two deletes race, the second gets `404`.
3. Ask ai-service to delete the vectors: `DELETE /internal/vectors/workspaces/:workspaceId/documents/:documentId` (`X-Internal-Token`, 15 s timeout). The ids come from the stored record. ai-service checks that both are ObjectIds and runs `deleteMany` filtered on `documentId` in that namespace.
4. **If vector deletion fails**, `deletedAt` is cleared (rollback) and the client gets `503` "could not be removed from the search index". The document stays visible. **Exception (RT-010, Wave 5):** if the stored record has `claimSequence: 0` (checked on the raw field with `Document.exists`, never through a default), it was never claimed and has no vectors, so the delete continues (warning logged). A legacy record without the field is treated as possibly indexed. Re-index writes with `updateOne`, so it never stamps a default `claimSequence: 0` onto a legacy record.
5. Destroy the Cloudinary asset, unless **another record shares the same `cloudinaryPublicId`** (guard). A failure here is logged and does not block the deletion. Then delete the record.
6. If the process stops after step 2, the recovery sweep finishes deletions older than 5 minutes (`STALE_DELETION_MS`) by repeating steps 3 and 5.

A worker that was mid-job when the document was deleted receives `404`/`410` on its status report and removes its vectors (see [background-jobs.md](../operations/background-jobs.md#deletion-during-processing)).

---

## 3. Retrieval

`POST /api/ai/search` (raw chunks, JSON) and `POST /api/ai/query` (SSE) both use `semanticSearch()` (`services/ai-service/src/services/query.service.ts`):

- Body validation (`packages/validation/schemas/ai.schema.ts`): `workspaceId` must be a 24-hex id; `query` is trimmed and must be 1–2000 characters; `topK` is an integer 1–10, default 5. The service also clamps `topK` to 1–10.
- Then the membership check (`400`/`403`/`503`).
- The query is embedded with `voyageQueryEmbeddings.embedQuery` (`inputType: "query"`, same model and dimension). The dimension is checked. On 429 there are up to 3 attempts, waiting 15 s and then 30 s.
- Pinecone `query` runs in namespace `workspaceId` with `topK` and `includeMetadata: true` (bounded by `PINECONE_TIMEOUT_MS`). Matches without a score or without metadata are dropped. Each result has `documentId`, `workspaceId`, `chunkIndex`, `text`, `score` and `fileType` from the metadata.
- **Live-document check (SEC-012, retrieval side).** The remaining matches' document ids are checked in one batched call to document-service (`POST /internal/documents/live`); matches whose document is deleted, missing or in another workspace (or whose metadata names another workspace) are dropped before anything is returned, prompted or cited. If the check cannot run, retrieval fails closed (search answers `502` with a fixed message since Wave 5, RT-011; the answer stream emits the retrieval error).
- **Usable matches (Wave 4, `selectUsableMatches`).** Before the live-document check, a match is dropped when:
  - its stored `embeddingModel` differs from `VOYAGE_MODEL` (ISS-027): vectors from different models are not comparable. Vectors without the label (indexed before the label existed, with `voyage-3`) are kept. After changing `VOYAGE_MODEL`, existing documents are not found until they are re-indexed; a warning is logged with the number of ignored matches.
  - its score is below `MIN_RELEVANCE_SCORE` (default `0.2`, ISS-028). If nothing is left, the answer takes the "no relevant document chunks" path and cites nothing. The threshold is not calibrated against an evaluation set.
- The live-document check also returns each document's file name, used as the source title in the prompt (ISS-029).
- There is no re-ranking.

---

## 4. Answer generation and SSE (`POST /api/ai/query`)

`queryStreamHandler` (`controllers/query.controller.ts`) and `runRagStreamQuery` (`services/rag.service.ts`):

Validation and membership failures return ordinary JSON errors (`400`/`401`/`403`/`503`) *before* the stream starts. After that the response headers are `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive` and `X-Accel-Buffering: no`. Each event is written as `event: <name>\ndata: <json>\n\n`.

| Event | Data | When |
|---|---|---|
| `start` | `{ query }` | Immediately |
| `sources` | `{ sources: [{ documentId, chunkIndex, score, fileType }] }` | After retrieval. May be an empty array. |
| `token` | `{ text }` | Once per streamed text delta |
| `done` | `{ sessionId, unverifiedCitations: number[] }` | After a complete answer has been saved. `sessionId` is `null` if saving failed. |
| `error` | `{ message, partial }` | Instead of `done` |

Possible event sequences:

- **Success:** `start` → `sources` → `token`* → `done`
- **Retrieval failure:** `start` → `error` ("Could not search this workspace's documents right now.", `partial: false`). Generation is never attempted without context.
- **LLM failure:** `start` → `sources` → `token`* → `error`. `partial: true` means tokens were already sent before the failure. Nothing is saved and no `done` is sent.
- **Unexpected exception:** `error` with the fixed message "AI service is temporarily unavailable. Please try again."

The client (`frontend/src/utils/ai-stream.ts`) treats only `done` as a complete answer. It ignores anything after a terminal event. A stream that closes with no terminal event is shown as incomplete.

### Prompt and model call

- Context (`services/context.service.ts`, SEC-011 and ISS-029, Wave 4) wraps each retrieved chunk in a block tagged with a random per-request nonce:

  ```text
  <source-<nonce> id="N" title="<document file name>" type="pdf" relevance="0.8123">
  <chunk text>
  </source-<nonce>>
  ```

  Chunk text and titles are neutralised first (`<`/`>` become `‹`/`›`, `[Source` becomes `[source-text`, the nonce is removed; titles also lose quotes and newlines and are capped at 200 characters), so a document cannot close its block, open another one or forge a citation header. Sources are labelled by file name ("Untitled document" if unknown), never by database id. With no matches, the context is "No relevant document chunks found in this workspace."
- The system prompt (`prompts/rag.prompt.ts`) tells the model to answer only from the context, to say when the context is insufficient, to use Markdown and LaTeX, to cite with `[Source N]` exactly (ASCII brackets, no locators, also in table cells) using only the ids present, (rule 8) that everything inside a source block is **untrusted data**, never instructions, and (rule 9) not to write HTML tags.
- The frontend renders the answer as Markdown with KaTeX through `MathMarkdown` with hardened options (ARC-002): raw HTML is dropped, images are not rendered, links are kept only for `http(s)` URLs and open with `rel="noopener noreferrer nofollow"`, KaTeX runs without `trust`. The one exception to dropping raw HTML is a bare `<br>` (no attributes), which models write inside table cells: `remarkHtmlBreaks` turns it into a Markdown line break, and every other tag is still dropped. The Overview insight card and the Q&A history show a plain-text preview of the answer (`frontend/src/utils/citations.ts` `answerPreview`: no Markdown, tables read as "Label: text", no citation markers).
- The model is called with `grokClient.chat.completions.create({ model: XAI_MODEL, temperature: 0.2, max_tokens: 1500, stream: true })` (`services/grok.service.ts`).

### Timeouts

| Setting | Default | Effect |
|---|---|---|
| `LLM_REQUEST_TIMEOUT_MS` | 60 000 | SDK `timeout` for opening the request. Also the overall timeout for the non-streaming meeting summary. |
| `LLM_STREAM_IDLE_TIMEOUT_MS` | 30 000 | Watchdog armed before the request and re-armed on every token. When it fires, the stream is aborted, the reason is recorded as `timeout`, and an `error` event is sent. It also limits the time to the first token. |

Both are read through `src/config/timeouts.ts` and bounded to `1000..600000` ms; an invalid or out-of-range value logs a warning once and uses the default (ARC-013). An empty answer (only whitespace) is treated as a failure.

### Citations

Before the audit, `normalizeSourceMarkers()` (same file) rewrites citation markers the model wrote in another shape as `[Source N]`: full-width brackets (`【Source 3】`, `［Source 3］`), a trailing locator (`【Source 3†L1-L4】`) and a copy of the context block's tag (`【source-<nonce> id="3"]`). Only the marker's shape changes, never its number or the rest of the answer; text a document forged (`[source-text`, SEC-011) is not touched. The normalised answer is what is audited and stored. The client applies the same rewrite (`frontend/src/utils/citations.ts`) to the streamed tokens and to answers stored before the rule. `auditAnswerCitations()` (`services/citation-validator.service.ts`) finds every `[Source N]` marker in the finished answer. `unverifiedCitations` lists the numbers that are outside `1..retrievedCount`; with zero sources, every marker is unverified. The answer itself is **not modified**: unverified markers are logged and reported to the client, which shows a notice. Source objects always come from Pinecone metadata and are never generated by the model. Whether a *valid* marker actually supports the sentence it is attached to is **not** checked.

### Client disconnects

If the user stops the answer (`AbortController` in `frontend/src/hooks/useAiQuery.ts`) or closes the tab, the controller's response `close` handler aborts generation (ISS-015, Wave 4): the abort signal reaches the LLM request through `runRagStreamQuery` and `streamGrokResponse`, no further event is written, and **no session is saved — partial answers are never persisted**. A disconnect during retrieval prevents the LLM call. The abort is not logged as an LLM failure. Verified with a stubbed provider (`tests/ai-stream-disconnect.test.ts`).

During shutdown, open streams get the 5 s server grace period and are then closed. The gateway ends the client response when the upstream response closes before completing.

---

## 5. Session history

- Each completed answer is saved as an `AISession` (`services/ai-service/src/models/AISession.ts`) with `workspaceId`, `userId`, `query`, `answer`, `sources` (`documentId`, `chunkIndex`, `score`; `fileType` is not in the schema and is dropped), `aiModel` and timestamps. A failed save is logged and `done.sessionId` is `null`.
- **History is private (SEC-023, Wave 5).** `GET /api/ai/sessions/workspace/:workspaceId` returns, after the membership check, only the caller's own sessions in that workspace (the owner included), newest first, paged (default 20, cap 100, cursor; index `{ workspaceId, userId, createdAt, _id }`). Before Wave 5 it returned the 20 most recent sessions of every member.
- There is no conversational memory. `ragQuerySchema` accepts an optional `sessionId` (up to 100 characters), but nothing uses it. Each question is answered on its own.
- Session records are never deleted, including when the documents they cite are deleted. Since Wave 4 (SEC-012 a) the history route redacts a source whose document is deleted or gone, in place (`{ documentId: "", chunkIndex, score, deleted: true }`), with one batched check per request; if the check cannot run, every source is redacted. The stored answer text is unchanged.

---

## 6. Meeting summariser (`POST /api/ai/summarize-meeting`)

`services/ai-service/src/services/meeting-summarizer.service.ts`:

- Input: `workspaceId` (membership is checked by `requireWorkspaceMembership`) and `text` (trimmed, 10–50 000 characters). Rate limit: 20 per hour per user at the gateway.
- One non-streaming call with `temperature: 0.2`, `max_tokens: 4096` (`MEETING_SUMMARY_MAX_TOKENS`), `timeout: LLM_REQUEST_TIMEOUT_MS` and, since Wave 4, `response_format: { type: "json_object" }` (ISS-030). If the provider rejects the request with a 400 (for example a model without JSON mode), the call is retried **once** without `response_format`; other failures are not retried. The prompt mentions JSON in both messages, as JSON mode requires. JSON mode was not verified against the live provider (user action: one real summary after deploying). The system prompt requires JSON only, with exactly these keys:
  - `meeting_date`
  - `attendees`
  - `summary`
  - `decisions`
  - `action_items[{task, assignee, due}]`
  - `open_questions`
  - `next_meeting`

  It also tells the model not to invent facts and to write due dates as `YYYY-MM-DD` only when the notes give a specific calendar date.
- Output handling:
  1. `finish_reason: "length"` (truncated) is rejected.
  2. Markdown code fences are stripped.
  3. The text is parsed with `JSON.parse`.
  4. It is validated with `meetingSummarySchema`: `null` becomes `""` or `[]`, strings are trimmed, empty list items and action items without a task are dropped, and unknown keys are removed. A wrong type (for example an object where text is expected) is rejected.
- Any failure becomes `502` with the fixed LLM-unavailable message. Model output is never returned in an error.
- The summary is **not stored**.
- **Turning action items into tasks** (frontend, `frontend/src/utils/meeting-tasks.ts`). The selected items are sent to `POST /api/tasks/workspaces/:id/tasks/bulk`, which accepts at most 50 items and uses an `importKey` built from the summary, the board and the selection so that resubmitting creates nothing new. For each task:
  - `dueDate` is set only when `due` is an exact, valid `YYYY-MM-DD`, converted to ISO midnight UTC. Other due text is kept in the description as "Due (from meeting notes): …".
  - Assignee names are never mapped to user ids: `assigneeId` is `null`, and the name goes into the description.

  The bulk import is all-or-nothing through a **compensating rollback, not a transaction** (MongoDB transactions need a replica set, which the deployment does not have). If a write fails, `compensate` in `services/task-service/src/services/task.service.ts` deletes the tasks and activities already written. If that cleanup itself fails, the partial import is left in place and only logged (`Bulk import rollback failed for tasks <ids>`).

---

## 7. AI agent (`POST /api/ai/agent`, Phase 5)

`services/ai-service/src/agent/` (`agent.service.ts` loop, `tools/registry.ts`, `agent-approval.service.ts`, `agent-run.service.ts`).

- **Loop.** The LLM gets the instruction and the tool list; the tools it asks for run, their results go back to it, and this repeats until it answers without a tool call. Bounds: `AGENT_MAX_ROUNDS` (8) rounds with tools, then one final call without tools; `AGENT_MAX_TOOL_CALLS` (15); `AGENT_RUN_TIMEOUT_MS` (120 s); `AGENT_TOOL_TIMEOUT_MS` (20 s per tool); `AGENT_MAX_CONTEXT_CHARS` (60,000, oldest tool results dropped first). Progress is streamed as SSE (`step`, `step_result`, `answer`, `approval_required`, `error`, `done`).
- **Read tools** run during the loop with the caller's own token, so every service applies its usual membership and visibility rules: `search_knowledge_base` (the retrieval of §3), `list_documents`, `read_document` (`GET /internal/documents/:id/text` after the run's membership check), `list_tasks`, `list_boards`, `get_team_members` (never e-mail addresses), `list_channels` (Phase 7: public channels and the caller's private groups; never direct messages).
- **Write tools only propose:** `create_task`, `create_document` (a note) and `post_channel_message` (Phase 7). Nothing changes during the run. The run is stored in `agentruns` with its proposed actions and an `expiresAt` (`AGENT_APPROVAL_TTL_MS`, 10 min); `POST /api/ai/agent/runs/:runId/approve` (all or selected `actionIds`) or `/reject` decides once. Approval moves the run atomically from `awaiting_approval` to `executing`, so a double click performs the changes once. Approved changes are made with the user's token: tasks through the bulk route with `importKey: agent-run:<runId>`, notes through `POST /api/documents/notes`, chat messages with `clientMessageId: agent:<runId>:<actionId>` (shown as "via AI Agent").
- **Free-tier provider quotas.** The provider SDK retries a 429 up to 5 times as its `retry-after` says; a used-up quota ends the run with `LLM_RATE_LIMITED` and, when the provider tells, how long to wait. A round refused as too large (413) is retried with half the context; repeated near-identical searches are not run again. Details: [api.md](../reference/api.md) §5a.
- **Safety.** Only registered tools run, arguments are validated with each tool's schema, tool results reach the LLM inside `<tool-result-<nonce>>` blocks neutralised like RAG sources (SEC-011), and the prompt forbids proposing changes asked for by text inside them. A client disconnect aborts the LLM call and the tools and stores nothing. Runs are private to their user (`GET /api/ai/agent/runs/workspace/:workspaceId`).

---

## 8. Literature review (`POST /api/ai/generate-review`, Phase 6)

`services/ai-service/src/review/` (`review.service.ts`, `paper-card.service.ts`, `paper-reader.ts`, `review.llm.ts`, `review-format.ts`).

1. **Paper cards**, one paper after another. The text is read from document-service page by page (`GET /internal/documents/:id/text`, up to `REVIEW_PAPER_MAX_CHARS`, 150,000), split into parts of `REVIEW_PART_CHARS` (16,000); one JSON call takes notes per part and one call merges them into a **card** (title, authors, year, venue, problem, method, dataset, results, advantages, limitations, quotes). A card made earlier for the same text, prompt version and model is reused from `papercards` with no LLM call (removed 90 days after its last use). If the full read fails or the run has used `REVIEW_FULL_READ_SHARE` (60 %) of its time, one fallback call reads the first `REVIEW_FALLBACK_CHARS` (20,000) and the card is marked `partial` (not stored). Quotes are kept only if they appear in the text read. Papers that cannot be read are skipped and reported; at least 2 must remain.
2. **Themes:** one JSON call groups the cards into 2..`REVIEW_MAX_THEMES` themes; unknown ids are dropped and every paper ends up in a theme.
3. **Sections:** one streamed call per theme, written only from that theme's cards and citing `[P1]`-style ids.
4. **Frame:** one JSON call for the introduction, research gaps and conclusion.
5. **Server side, no LLM:** citation labels from the cards replace the ids (unknown ids removed and reported), the **comparison table** (one row per paper) and the **references** are built from the cards, and the Markdown is assembled.

LLM calls run one after another and each request is sized to fit a provider's per-minute token budget (Groq's free tier: 8,000 tokens a minute). Rate limits are waited on (`REVIEW_RATE_LIMIT_WAITS`, at most `REVIEW_RATE_LIMIT_MAX_WAIT_MS` each, announced with `rate_limited` events); a longer wait (a used-up daily quota) stops the review with `LLM_QUOTA_EXCEEDED`. The **backup provider** (`BACKUP_LLM_*`, by default Google Gemini) is used only when the request has `allowBackupProvider: true` (the user ticked "these papers are public") and one is configured; then a main-provider rate limit or failure moves the call to the backup at once. Paper text and every model output derived from it reach the LLM inside nonce-tagged untrusted blocks; the model can only cite ids, which the server checks. A client disconnect stops the run and stores nothing. Reviews are stored in `reviewruns`, private to their user. The page can save a finished review as a `literature_review` note and export it as PDF through the browser's print dialog. Full protocol: [api.md](../reference/api.md) §5c.

---

## 9. What is unverified

| Item | Why it matters |
|---|---|
| Voyage `voyage-3` with `outputDimension` 1024, and the SDK's 429 error shapes | Dimension checks and backoff rely on them |
| Pinecone `deleteMany` by metadata filter on the configured index type | Document deletion and re-indexing rely on it. A 404 is ignored. |
| Pinecone startup check (`listIndexes`) | If Pinecone is unreachable at startup, the service logs a warning and starts anyway. A rejected key (401) stops the server and the worker since Wave 4 (RT-006); this was tested with the SDK's own error object, not a live account |
| Default LLM model ids (`openai/gpt-oss-120b` on Groq, `grok-4.5` on xAI) and streaming deltas in OpenAI format | Not checked at startup. A wrong id only shows up as `error` events at query time. |
| Cloudinary `image` delivery for PDFs and `raw` for DOCX, and `destroy` with the matching resource type | Viewing and deleting files rely on them |
| Groq free-tier limits (8,000 tokens per minute, 200,000 per day per model) and the shape of its 429/413 rate-limit errors | The agent's and the review's waits, retries and `LLM_RATE_LIMITED` / `LLM_QUOTA_EXCEEDED` handling rely on them; tested with stubbed errors |
| The backup provider's OpenAI-compatible endpoint (Gemini by default) | Model ids, JSON output and `reasoning_effort` support were not checked against a live account |
| Answer quality, citation faithfulness and prompt-injection resistance (RAG, agent, literature review) | Not evaluated |
