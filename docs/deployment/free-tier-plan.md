# Free-tier deployment

**Status:** the repository side is built (`deploy/all-in-one`, `render.yaml`); not yet deployed (December 2026). **Budget:** $0, and no card on any account.

This is how ResearchMind goes live on free hosting: which host runs which part and why, what each part costs in memory and quota, what is in the repository, and the steps to deploy. Free-tier terms change often. Every limit below was checked against the provider's own page on the date in [Sources](#sources); check them again before you create an account.

---

## 1. The short version

| Part | Host | Free limits that matter |
|---|---|---|
| The whole app: frontend, gateway and the six services | **One Render free web service**, all seven services in **one Node process** (`deploy/all-in-one`), the gateway also serving the built frontend | 512 MB RAM, 0.1 CPU. Sleeps after 15 min without traffic and takes about 1 min to wake. 750 instance-hours a month per workspace |
| Redis (rate limits, embedding queue) | **Render Key Value (free)**, same region, private network only | 25 MB, no persistence |
| MongoDB | **MongoDB Atlas M0** | 0.5 GB of data, 100 operations per second, no backups |
| Vectors, embeddings, LLM, files | **Pinecone, Voyage AI, Groq, Gemini (backup), Cloudinary**: free accounts | Their own free quotas, shared by every visitor |

What a visitor will notice: after 15 minutes without traffic, the first page load takes about a minute while the instance wakes (the browser shows it loading). After that it runs at normal speed.

**Why the frontend is not on a static host.** The session lives in `SameSite=Lax` httpOnly cookies set by the API, so **the app and the API must be on the same site**. `pages.dev` and `onrender.com` are public suffixes, so `researchmind.pages.dev` and `researchmind.onrender.com` would be two sites and the browser would not send the cookies. Serving the built app from the gateway puts both on one origin: no CORS to configure, no custom domain to buy, and no change to the security code. The cost is that the page itself sleeps with the instance (no "waking up" message is possible). A custom domain (`app.` and `api.` of one domain) or a proxy for `/api` and `/socket.io` on a static host are the alternatives if that matters later.

---

## 2. What the backend needs (measured)

The services were built (`npm run build:deploy`), started in production mode (`NODE_ENV=production`) against a disposable MongoDB database and Redis database, and sent warm-up traffic: the page, register, `/me`, refresh, create a workspace, list members, create a board and a task, open `#general`, connect the chat socket through the gateway and receive a message live, upload a PDF, ask one streamed AI question.

| Layout | Memory |
|---|---|
| Six separate Node processes, before chat-service (gateway 25 MB; auth, workspace, document, task, ai 88–106 MB each) | **≈ 490 MB** after warm-up |
| **All seven in one process** (2026-12-11), idle after start-up | **118 MB** (working set 101 MB) |
| All seven in one process, after the warm-up | **135 MB** (peak working set 137 MB) |
| PDF text extraction (a child process per upload): a 300-page, 800 KB paper | **118 MB** in the child, while the main process stayed at 136 MB |

Measured on Windows (private bytes). Linux figures are of the same order. Start-up took 16.5 s on a laptop; on 0.1 CPU expect a minute or more. In development every service also runs the TypeScript compiler and uses 250–600 MB, so development numbers say nothing about production.

**What follows from this:**

- **One process** uses about a quarter of the memory of separate processes, wakes once, and keeps every internal call on `127.0.0.1`. Separate free services would each sleep and wake on their own, and each internal service would need a public URL.
- The services run unchanged: every model name is distinct (15 models), every service uses Mongoose's default connection, and every service reads `PORT` when its module loads.
- **PDF extraction is the memory risk.** Each extraction runs in a child process with a V8 heap limit of 512 MB (DOCX: 256 MB), at most 2 at once (`services/document-service/src/utils/extraction-sandbox.ts`). An ordinary paper needs about 120 MB, but an unusually heavy PDF could take a child near its limit, and the main process plus such a child can exceed the instance's 512 MB. Render then restarts the whole app. Accepted for a demo; if it happens, lower the extraction heap limit and concurrency for this deployment.

### Trade-offs of the single process

| What changes | Why it is acceptable here | Revisit when |
|---|---|---|
| One MongoDB database and one database user for all services, not one per service (each per-service user is limited to its own database locally) | Atlas M0 is one small cluster. Model and collection names do not collide | There is a paid tier, or more than one backend instance |
| A crash in one service restarts all of them | One small instance would restart anyway. The host restarts the process | Uptime matters more than cost |
| One CPU budget (0.1 CPU) for everything: start-up and PDF parsing are slow | Demo traffic is light | Real users |
| Chat rooms and presence stay in memory | The single process is one chat instance, which is what chat-service needs today | More than one instance (Socket.IO Redis adapter) |

Locally (`npm run dev`, Docker Compose) the services keep running as separate processes with separate databases. The single process is a packaging choice for the free tier, not a change to the architecture.

---

## 3. Why these hosts

### Requirements, in order of importance

1. **No card, no possible charge.** A host that suspends at its limit is fine; a host that bills past it is not.
2. **About 300 MB of RAM or more**: 135 MB measured, plus room for PDF extraction and long reviews.
3. **Long HTTP streams.** AI answers, the agent and the literature review stream over Server-Sent Events. A review can run for 10–30 minutes, with a heartbeat every 15 s.
4. **WebSockets** for chat.
5. **Redis without a tight command quota.** The embedding worker blocks on `BLPOP` with a 5 s timeout, which comes to about 520,000 commands a month while it is awake. That alone is more than Upstash's free 500,000 commands a month, so Upstash is not used.
6. **Node 22** (`.nvmrc` 22.14.0), or Docker.
7. **The app and the API on one site** (httpOnly-cookie sessions, §1).

### Backend candidates

| Host | Free offer | Verdict |
|---|---|---|
| **Render** | 512 MB / 0.1 CPU web service; sleeps after 15 min; 750 h a month; no card required (at a limit, services are suspended for the rest of the month instead of billed); WebSocket messages count as activity; free Key Value (Redis-compatible, 25 MB) reachable privately | **Chosen.** Fits the single process and the frontend, with headroom |
| Koyeb | One 512 MB / 0.1 vCPU instance. Pricing FAQ: card verification required (amount stated inconsistently) | Fallback, if a card hold is acceptable |
| InstaBox (suggested by the project owner, checked 2026-12-07) | One Linux VM, 4 vCPU / 8 GiB, Docker, public HTTPS port URLs. Pauses after 30 min idle; each run is capped at 120–480 min, then a forced pause with a cooldown. Built as an AI-agent sandbox; WebSockets, long SSE streams and the card requirement are not documented | Not chosen as the host: the forced pause takes the site down, and requirements 3 and 4 are unconfirmed. Useful as a free machine to try the full Docker stack |
| Hugging Face Spaces (Docker) | Documented as 16 GB / 2 vCPU, sleeps after 48 h. Several 2026 forum reports say free CPU Spaces now need a paid plan | Not relied on: status unclear, and it is a host for ML demos |
| Oracle Cloud Always Free | Generous Arm VMs, but card verification and reports of no capacity | Not chosen: needs a card, and a VM to administer |
| Railway, Northflank, Fly.io, Google Cloud Run | Trial or credit-based, or need a card or a billing account | Not chosen |

### Data: MongoDB Atlas M0

- Free and does not expire, but Atlas **pauses a free cluster after 30 days without connections**, so the demo needs occasional use.
- 0.5 GB holds the extracted text of a few hundred papers.
- Render's free services have no fixed outbound IP addresses, so Atlas must accept connections from `0.0.0.0/0`. A long random database password and TLS (the Atlas default) are what protect it.

### Pinecone index type

Create the index as a **standard serverless index with dense vectors**: dimension **1024** (`VOYAGE_EMBEDDING_DIMENSION`), the same metric as the development index, **no integrated embedding model and no document schema**. ResearchMind upserts and queries vectors itself. An index with a document schema accepts reads only through Pinecone's documents API, so every search fails with `This index has a document schema, so reads must go through the documents API`. The start-up check only compares the dimension and does not catch this.

---

## 4. What is in the repository

| Part | What it does |
|---|---|
| `deploy/all-in-one/src/launcher.ts`, `main.ts` | Loads auth, workspace, document, task, ai and chat one after another, each with its own `PORT` on `127.0.0.1` (5001–5007), waits until all of them listen, then loads the gateway on the public `PORT`, so Render's health check passes only when the whole app can answer. Sets every `*_SERVICE_URL` to `127.0.0.1`, `FRONTEND_DIST_DIR` to `frontend/dist`, and, when `CORS_ORIGIN` is unset, `CORS_ORIGIN` to the origin of `RENDER_EXTERNAL_URL` (the gateway's cross-site write check accepts state-changing requests only from listed origins, the app's own included). Refuses to start with `HOST` set or with a service not built |
| Shared shutdown (`packages/shared/lifecycle/shutdown.ts`) | A coordinator the launcher installs before any service loads. Every service registers with it instead of wiring its own signal handlers. On SIGTERM every service stops taking requests first; only when all have stopped does any service close its connections (the MongoDB connection is shared); the process exits once, `1` if any service failed. Limit 45 s; Render waits 60 s (`maxShutdownDelaySeconds`) |
| Gateway serves the frontend (`services/api-gateway/src/frontend/static-frontend.ts`) | Only when `FRONTEND_DIST_DIR` is set. The CSP header is taken from the build's meta tag plus `frame-ancestors 'none'`; page routes get `index.html`; hashed `/assets` are cached for a year; `/api`, `/socket.io`, `/health` and `/api-docs` keep their JSON answers |
| `npm run build:deploy`, `npm run start:deploy` | Build the seven services and the launcher; run the launcher |
| `render.yaml` | The web service (Node, free, Singapore, health check `/health`, deploys only when CI passed) and the free Key Value (private, `noeviction` so queued embedding jobs are never dropped). Non-secret settings are in the file; every secret is `sync: false` |
| Tests | `tests/shutdown-coordinator.test.ts`, `tests/all-in-one-launcher.test.ts`, `tests/gateway-frontend.test.ts`, `tests/render-blueprint.test.ts` (see [testing.md](../testing.md)). CI typechecks and builds the launcher |

---

## 5. Configuration

### In `render.yaml` (not secret)

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` (Render sets it at runtime only, so the build still installs dev dependencies) |
| `REDIS_URL` | The Key Value's internal connection string (`fromService`) |
| `VOYAGE_MODEL`, `VOYAGE_EMBEDDING_DIMENSION` | `voyage-3`, `1024`: must match the Pinecone index |
| `PINECONE_INDEX` | `researchmind-prod` |
| `BACKUP_LLM_MODEL` | `gemini-3.5-flash-lite` |
| `REVIEW_RUN_TIMEOUT_MS` | `1800000` (30 min, for free LLM tiers) |
| `TRUST_PROXY` | `1`, confirmed in the smoke test (§7) |
| Build command | `npm ci --include=dev && npm run build:deploy && VITE_API_URL=/api npm run build -w frontend` (`/api` is relative: the app calls its own origin) |

Node comes from `.nvmrc` (22.14.0). `CORS_ORIGIN` and the internal service URLs are set by the launcher; leave `HOST`, `PORT` and `AUTH_COOKIE_*` unset.

### In the Render dashboard (secrets, `sync: false`)

Render asks for these when the Blueprint is first created; later changes are made under the service's **Environment** tab. **New secrets for production; never reuse development ones.** Generate each secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

| Variable | Value |
|---|---|
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `INTERNAL_SERVICE_TOKEN` | Three different new secrets |
| `MONGO_URI` | Atlas connection string with the database name: `mongodb+srv://<user>:<password>@<cluster>.mongodb.net/researchmind?retryWrites=true&w=majority` |
| `GROQ_API_KEY`, `VOYAGE_API_KEY`, `PINECONE_API_KEY` | Provider keys |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | File storage |
| `BACKUP_LLM_API_KEY` | Gemini key for the literature review's backup (optional) |

---

## 6. Rollout steps

| Step | Who | What |
|---|---|---|
| 1 | Claude | The repository changes in §4, with tests |
| 2 | Owner | Accounts (no card): Render, MongoDB Atlas. Atlas M0 cluster in Singapore (AWS), a database user with a generated password, network access `0.0.0.0/0`. A standard Pinecone index (§3). New provider keys |
| 3 | Owner | Merge the PR into `develop`; CI green |
| 4 | Owner | Render: **New → Blueprint**, pick the repository and branch, type the secrets (§5). Render creates the web service and the Key Value |
| 5 | Owner | Watch the deploy log until `[all-in-one] internal services are listening` and `API Gateway running`, then open `https://<service>.onrender.com` |
| 6 | Both | Smoke test (§7) |
| 7 | Claude | README: live link, the demo's limits, the privacy note |

---

## 7. Smoke test on the live site

- [ ] First visit after idle: the page loads after about a minute.
- [ ] Response headers of the page: the CSP with `frame-ancestors 'none'`. Browser console: no CSP violations.
- [ ] Register, log in, refresh the page (session renewal), log out.
- [ ] Create a workspace; a second account joins with the invite code.
- [ ] Upload a PDF; it reaches *indexed* (embedding worker, Voyage, Pinecone). Open it in the viewer (Cloudinary).
- [ ] Ask a question: the answer streams token by token and cites `[Source N]`.
- [ ] Run the agent: propose tasks and a note, approve, both appear.
- [ ] Team Chat: a message reaches a second browser at once.
- [ ] Run a literature review of 3–4 papers to the end (10+ minutes): the stream survives behind Render's proxy.
- [ ] Rate limits count per client: log in wrongly 5 times from one network, then log in from another network (mobile data). The second must not be blocked. If it is, adjust `TRUST_PROXY`.
- [ ] Memory in the Render dashboard stays well under 512 MB during the upload and the review.

---

## 8. Running it

- **Quota sharing.** All visitors share the Groq, Gemini, Voyage and Pinecone free quotas. The gateway's limits are the protection: register 3 an hour per IP, AI questions 30 an hour per user, agent 15, reviews 5. When a provider's daily limit is reached, users see "try again later"; nothing is billed.
- **Sleeping.** Normal and free. Keeping the instance awake with a scheduled ping would use about 720 of the 750 monthly hours. It is possible, but not planned.
- **Data.** Atlas M0 has no backups, and the free Key Value keeps nothing across restarts (a queued embedding job lost there is re-queued by document-service's recovery sweep). Treat the live site as a demo: do not store anything there that cannot be lost.
- **Privacy.** Document text goes to Voyage (embeddings) and Groq (answers, agent, reviews); paper text goes to Gemini only for a literature review whose user ticked "these papers are public". The README should say so next to the live link.
- **Secrets.** In the Render dashboard only. If one leaks, rotate it there. Rotating the JWT secrets logs everyone out.

---

## 9. Later

- **Notifications (Phase 8)**: email needs a provider with a free tier (Render blocks outbound SMTP ports 25, 465 and 587, so an HTTP email API such as Resend). The in-app bell uses the chat WebSocket.
- **Outgrowing the free tier:** the same single process runs on any paid instance with no change. Several instances need chat's Socket.IO Redis adapter and shared presence first. Splitting back into separate services, with one database per service again, only needs the existing per-service start commands.

---

## Sources

Checked on 2026-12-06 unless noted.

- Render free instances: <https://render.com/docs/free>
- Render compute plans: <https://render.com/docs/compute-plans>
- Render Blueprint specification (field names, `maxShutdownDelaySeconds`, Key Value, `fromService`; 2026-12-11): <https://render.com/docs/blueprint-spec>
- Render environment variables (`RENDER_EXTERNAL_URL`, `NODE_ENV` at runtime only; 2026-12-11): <https://render.com/docs/environment-variables>
- Render Node version (`.nvmrc`; 2026-12-11): <https://render.com/docs/node-version>
- Render deploys (SIGTERM, shutdown delay; 2026-12-11): <https://render.com/docs/deploys>
- MongoDB Atlas free cluster limits (pause after 30 days without connections; 2026-12-07): <https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/>
- Upstash Redis pricing (500K commands a month free): <https://upstash.com/docs/redis/overall/pricing>
- Koyeb pricing FAQ: <https://www.koyeb.com/docs/faqs/pricing>
- InstaBox pricing, limits and idle pause (2026-12-07): <https://instabox.sh/docs/account/pricing>, <https://instabox.sh/docs/limits.md>, <https://instabox.sh/docs/idle-suspend.md>
- Hugging Face Spaces: <https://huggingface.co/docs/hub/en/spaces-overview>
- Oracle Cloud Free Tier: <https://www.oracle.com/cloud/free/faq/>
