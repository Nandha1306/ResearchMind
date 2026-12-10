# Free-tier deployment plan

**Status:** plan, not yet deployed (December 2026). **Budget:** $0, and no card on any account.

This is how ResearchMind goes live on free hosting. It covers which host runs which part, why, what each part costs in memory and quota, and what changes in the repository. Free-tier terms change often. Every limit below was checked against the provider's own page on 2026-12-06 ([sources](#sources)); check them again before you create an account.

**Written before chat-service existed.** The measurements and the repository changes below count six services (gateway, auth, workspace, document, task, ai). Phase 7 added a seventh, chat-service (port 5007, HTTP and Socket.IO); the single-process entry, the shared shutdown and the tests of §4 must include it, and its memory has not been measured yet (§9).

---

## 1. The short version

| Part | Host | Free limits that matter |
|---|---|---|
| Frontend (static React build) | **Cloudflare Pages** | Static files only; custom response headers through `_headers` (needed for the CSP) |
| Backend (gateway and the six services, chat included) | **One Render free web service**, all seven in **one Node process** | 512 MB RAM, 0.1 CPU. Sleeps after 15 min without traffic and takes about 1 min to wake. 750 instance-hours a month per workspace |
| Redis (rate limits, embedding queue) | **Render Key Value (free)**, same region as the backend | 25 MB, reached over Render's private network |
| MongoDB | **MongoDB Atlas M0** | 0.5 GB of data, 100 operations per second, no backups |
| Vectors, embeddings, LLM, files | **Pinecone, Voyage AI, Groq, Gemini (backup), Cloudinary**: the free accounts already in use | Their own free quotas, shared by every visitor |

What a visitor will notice: after the backend has been idle for 15 minutes, the first request takes about a minute while it wakes, and the app shows a "waking up the server" message. After that it runs at normal speed.

---

## 2. What the backend needs (measured)

The six services were built (`npm run build -w <service>`), started in production mode (`NODE_ENV=production`) against a disposable MongoDB and Redis, and sent the same warm-up traffic: register, log in, create a workspace, a board and a task, and run one streamed AI query.

| Layout | Memory after warm-up |
|---|---|
| Six separate Node processes (gateway 25 MB; auth, workspace, document, task, ai 88–106 MB each) | **≈ 490 MB** |
| The same six services loaded into **one** Node process | **≈ 122 MB** |

Measured on Windows (private bytes). Linux figures are of the same order. In development every service also runs the TypeScript compiler (`ts-node`) and uses 250–600 MB, so development numbers say nothing about production.

**What follows from this:**

- Six processes on one 512 MB instance leave almost no headroom. Parsing a 10 MB PDF or running a literature review would push the instance over its limit, and the host would kill the whole container.
- Six separate free services would each sleep and wake on their own. A visitor's first actions would wait through several one-minute wake-ups in a row, and each internal service would need a public URL, because free services cannot receive private traffic.
- **One process with all six services** uses about a quarter of the memory, wakes once, and keeps every internal call on `127.0.0.1`. It ran with **no code changes**: every model name is distinct (12 models), every service uses Mongoose's default connection, and every service reads `PORT` when its module loads. A launcher can therefore load them one after another.

Locally (`npm run dev`, Docker Compose) the services keep running as separate processes with separate databases. The single process is a packaging choice for the free tier, not a change to the architecture.

### Trade-offs of the single process

| What changes | Why it is acceptable here | Revisit when |
|---|---|---|
| One MongoDB database and one database user for all services, not one per service (each per-service user is limited to its own database today) | Atlas M0 is one small cluster. Model and collection names do not collide | There is a paid tier, or more than one backend instance |
| A crash in one service restarts all of them | One small instance would restart anyway. The host restarts the process | Uptime matters more than cost |
| One CPU budget (0.1 CPU) for everything: start-up and PDF parsing are slow | Demo traffic is light | Real users |

---

## 3. Why these hosts

### Requirements, in order of importance

1. **No card, no possible charge.** A host that suspends at its limit is fine; a host that bills past it is not.
2. **About 300 MB of RAM or more** for the backend: 122 MB measured, plus room for PDF parsing and long reviews.
3. **Long HTTP streams.** AI answers, the agent and the literature review stream over Server-Sent Events. A review can run for 10–30 minutes, with a heartbeat every 15 s.
4. **WebSockets** for Phase 7 chat.
5. **Redis without a tight command quota.** The embedding worker blocks on `BLPOP` with a 5 s timeout, which comes to about 520,000 commands a month while it is awake. That alone is more than Upstash's free 500,000 commands a month, so Upstash is not used.
6. **Node 22** (`.nvmrc` 22.14.0), or Docker.

### Backend candidates

| Host | Free offer (checked 2026-12-06) | Verdict |
|---|---|---|
| **Render** | 512 MB / 0.1 CPU web service; sleeps after 15 min; 750 h a month; no card required (at a limit, services are suspended for the rest of the month instead of billed); WebSocket messages count as activity; free Key Value (Redis-compatible, 25 MB) reachable privately | **Chosen.** Fits the single process, with headroom |
| Koyeb | One 512 MB / 0.1 vCPU instance. Pricing FAQ: card verification required (amount stated inconsistently) | Fallback, if a card hold is acceptable |
| Hugging Face Spaces (Docker) | Documented as 16 GB / 2 vCPU, sleeps after 48 h. Several 2026 forum reports say free CPU Spaces now need a paid plan | Not relied on: status unclear, and it is a host for ML demos |
| Oracle Cloud Always Free | Generous Arm VMs, but card verification and reports of no capacity | Not chosen: needs a card, and a VM to administer |
| Railway, Northflank, Fly.io, Google Cloud Run | Trial or credit-based, or need a card or a billing account | Not chosen |

**Hosts suggested by the project owner:** add them to the table and score them against the six requirements above.

### Frontend: Cloudflare Pages

- Free, unlimited bandwidth for static files, commercial use allowed.
- `_headers` sends the Content-Security-Policy as a real header (the build only adds a `<meta>` tag, which cannot set `frame-ancestors`).
- `_redirects` sends every path to `index.html` (single-page app).

Vercel Hobby would also work. Its terms limit it to non-commercial use.

**The app and the API must be on the same site.** The session lives in `SameSite=Lax` httpOnly cookies set by the API. `pages.dev` and `onrender.com` are public suffixes, so `researchmind.pages.dev` and `researchmind-api.onrender.com` are two different sites and the browser would not send the cookies with the app's requests. Use one custom domain for both, for example `app.example.com` on Pages and `api.example.com` on Render (same site, cookies sent, `CORS_ORIGIN=https://app.example.com`), or proxy `/api` and `/socket.io` through the Pages host. `AUTH_COOKIE_SAMESITE=none` (with Secure) is a last resort: Safari and other browsers that block third-party cookies refuse it.

### Data: MongoDB Atlas M0

- Free and does not expire, but Atlas may delete *idle* free clusters (see its terms), so the demo needs occasional use.
- 0.5 GB holds the extracted text of a few hundred papers.
- Render's free services have no fixed outbound IP addresses, so Atlas must accept connections from `0.0.0.0/0`. A long random database password and TLS (the Atlas default) are what protect it.

---

## 4. Changes to the repository (one PR)

| # | Change | Notes |
|---|---|---|
| 1 | **Single-process entry** (`deploy/all-in-one`): loads auth, workspace, task, document, ai, then the gateway, setting `PORT` before each. Internal services listen on 127.0.0.1:5001–5006; the gateway on Render's `PORT` on 0.0.0.0 | Leave `HOST` unset: internal services then default to 127.0.0.1 and the gateway to 0.0.0.0 |
| 2 | **One shutdown for all six.** Today each service registers its own SIGTERM handler, and the first to finish calls `process.exit`, cutting off the others' drain | An option in `packages/shared/lifecycle/shutdown.ts` so the launcher exits once, after every service has drained (30 s budget, like ai-service) |
| 3 | **Build and start scripts**: `npm ci`, build the six services and the entry; start = `node <entry>` | Render's native Node runtime; no Docker needed |
| 4 | **`render.yaml` blueprint**: the web service, the free Key Value, health check `/health`, every environment variable with `sync: false` for secrets | Secrets are typed into the Render dashboard, never committed (the repository is public) |
| 5 | **`frontend/public/_headers` and `_redirects`** for Cloudflare Pages: the CSP from `frontend/csp.ts` plus `frame-ancestors 'none'`, and the single-page-app fallback | A test keeps `_headers` in step with `csp.ts` |
| 6 | **Wake-up message** in the frontend: on load, call `GET /health`; if it is slow, show "Waking up the server, about a minute" | Also covers the first login of the day |
| 7 | **Wake the backend after an upload**: nothing to do, because the upload request itself wakes the instance and the embedding worker runs in the same process | Not true with separate services; a reason for the single process |
| 8 | **Tests**: the entry starts all six (health 200 on each), one shutdown drains all, `render.yaml` lists every required variable, `_headers` matches `csp.ts` | CI runs them like the others |
| 9 | **Docs**: this plan becomes "how it is deployed"; README gets the live link; outdated CORS sentence in `docker-process.md` (line 291) fixed | |

---

## 5. Configuration

All values are set in the host dashboards. **New secrets for production. Never reuse development secrets.** Generate each one with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

### Backend (Render web service)

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `INTERNAL_SERVICE_TOKEN` | Three different new secrets (at least 32 characters; services refuse weak ones) |
| `MONGO_URI` | Atlas connection string for one database, e.g. `.../researchmind?retryWrites=true&w=majority` |
| `REDIS_URL` | The internal URL of the Render Key Value instance |
| `CORS_ORIGIN` | The frontend origin on the shared custom domain, e.g. `https://app.example.com` (no path, no `*`; see §3, the app and API must be on one site) |
| `AUTH_COOKIE_SECURE`, `AUTH_COOKIE_SAMESITE` | Leave unset (Secure follows `NODE_ENV=production`, SameSite `lax`) |
| `TRUST_PROXY` | `1` to start with; confirmed during the smoke test (§7) so per-IP rate limits see the real client address |
| `GROQ_API_KEY`, `VOYAGE_API_KEY`, `PINECONE_API_KEY`, `PINECONE_INDEX` | Provider keys |
| `BACKUP_LLM_API_KEY`, `BACKUP_LLM_MODEL` | Gemini backup for the literature review (optional) |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | File storage |
| `REVIEW_RUN_TIMEOUT_MS` | `1800000` (30 min, recommended on free LLM tiers) |

The internal service URLs are not needed: their defaults (`http://localhost:5001` … `5007`, or `http://127.0.0.1:…` in the services' own defaults) are what the single process uses.

**Pinecone:** use a separate index for production if the free plan allows another one; otherwise the same index works, because every workspace has its own namespace.

### Frontend (Cloudflare Pages)

| Setting | Value |
|---|---|
| Build command | `npm ci && npm run build -w frontend` |
| Output directory | `frontend/dist` |
| `VITE_API_URL` | `https://<render-service>.onrender.com/api` (read at build time; it also sets the CSP's `connect-src`) |
| `NODE_VERSION` | `22.14.0` |

---

## 6. Rollout steps

| Step | Who | What |
|---|---|---|
| 1 | Claude | The PR in §4, with tests; CI green |
| 2 | Owner | Create the accounts (no card): Render, Cloudflare, MongoDB Atlas. Create the Atlas M0 cluster in the region closest to the Render region, a database user with a long random password, and network access `0.0.0.0/0` |
| 3 | Owner | Render: "New Blueprint" from the repository (`render.yaml`), type the secret values into the dashboard |
| 4 | Owner | Cloudflare Pages: connect the repository, set the build settings and `VITE_API_URL` |
| 5 | Owner | Set `CORS_ORIGIN` on Render to the Pages URL; redeploy |
| 6 | Both | Smoke test (§7) |
| 7 | Claude | README: live link, the demo's limits, the architecture note |

---

## 7. Smoke test on the live site

- [ ] First visit after idle: the wake-up message shows, then the app loads (about a minute).
- [ ] Register, log in, refresh the page (token refresh), log out.
- [ ] Create a workspace; invite a second account with the invite code.
- [ ] Upload a PDF; it reaches *indexed* (embedding worker, Voyage, Pinecone). Open it in the viewer (Cloudinary).
- [ ] Ask a question: the answer streams token by token (not all at once at the end) and cites `[Source N]`.
- [ ] Run the agent: propose tasks and a note, approve, both appear.
- [ ] Run a literature review of 3–4 papers to the end (10+ minutes): the stream survives behind Render's proxy.
- [ ] Browser console: no CSP violations. Response headers include the CSP and `frame-ancestors 'none'`.
- [ ] A request from another origin is refused by CORS.
- [ ] Rate limits count per client: log in wrongly 5 times from one network, then log in from another network (mobile data). The second must not be blocked. If it is, adjust `TRUST_PROXY`.
- [ ] Memory in the Render dashboard stays well under 512 MB during the review.

---

## 8. Running it

- **Quota sharing.** All visitors share the Groq, Gemini, Voyage and Pinecone free quotas. The gateway's limits are the protection: register 3 an hour per IP, AI questions 30 an hour per user, agent 15, reviews 5. When a provider's daily limit is reached, users see "try again later"; nothing is billed.
- **Sleeping.** Normal and free. Keeping the instance awake with a scheduled ping would use about 720 of the 750 monthly hours. It is possible, but not planned.
- **Data.** Atlas M0 has no backups. Treat the live site as a demo: do not store anything there that cannot be lost.
- **Privacy.** Document text goes to Voyage (embeddings) and Groq (answers, agent, reviews); paper text goes to Gemini only for a literature review whose user ticked "these papers are public". The README should say so next to the live link.
- **Secrets.** In the Render and Cloudflare dashboards only. If one leaks, rotate it there. Rotating the JWT secrets logs everyone out.

---

## 9. Phase 7 and later

- **Chat (Phase 7)** runs as a seventh service in the same process. Render supports WebSockets, and WebSocket messages keep the instance awake. As implemented, chat-service keeps Socket.IO rooms and presence in memory (no Redis adapter), so it must run as one instance, which the single process is; the Socket.IO Redis adapter on the free Key Value would only be needed for several instances. Its memory is still to be measured the same way as above.
- **Notifications (Phase 8)**: email needs a provider with a free tier (Render blocks outbound SMTP ports 25, 465 and 587, so an HTTP email API such as Resend). The in-app bell uses the Phase 7 WebSocket.
- **Outgrowing the free tier:** the same single process runs on any paid instance. Splitting back into separate services, with one database per service again, only needs the existing per-service start commands.

---

## Sources

Checked on 2026-12-06.

- Render free instances: <https://render.com/docs/free>
- Render compute plans: <https://render.com/docs/compute-plans>
- MongoDB Atlas free cluster limits: <https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/>
- Upstash Redis pricing (500K commands a month free): <https://upstash.com/docs/redis/overall/pricing>
- Koyeb pricing FAQ: <https://www.koyeb.com/docs/faqs/pricing>
- Hugging Face Spaces: <https://huggingface.co/docs/hub/en/spaces-overview>
- Oracle Cloud Free Tier: <https://www.oracle.com/cloud/free/faq/>
- Cloudflare Pages vs Vercel free plans (comparison): <https://freetier.co/compare/cloudflare-pages-vs-vercel>
