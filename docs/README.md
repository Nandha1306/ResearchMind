# ResearchMind Documentation Index

A reading order from project scope down to operations. Every document below
describes the code as it is in this repository. Where something is planned but
not built, or built but not verified against live external providers, the
document says so.

---

## 1. Scope and status

- **[README](../README.md)** — everything at a glance: features, screens,
  architecture (all seven services), how it works, tech stack, data model,
  API overview, getting started and project status.
- **[Project design README](../ResearchMind_readme.md)** — the full product
  design, the *Current Implementation Status* section (what exists, what is
  roadmap), and the phase-by-phase roadmap (phases 1 to 7 done, 8 not started,
  9 partial).
- **[Implemented system record](../implemented.md)** — a dated deep analysis
  of the code (2026-11-02) with an update listing what Phases 5 to 7 and the
  notebook UI redesign added since.

## 2. Setting up and running

- **[Developer onboarding](onboarding.md)** — prerequisites, installation,
  per-service `.env` files (seven services and the frontend), local
  MongoDB/Redis, starting services, the worker and the frontend.
- **[Environment variable reference](reference/environment-variables.md)** —
  every variable the code reads, per service, with defaults and failure
  behaviour.
- **[Testing and CI](testing.md)** — unit and integration tests, typecheck,
  lint, build, and what CI runs.
- **[Deployment and operations](deployment/docker-process.md)** — what exists
  for running the system (Docker Compose infrastructure only) and what does not.
- **[Free-tier deployment plan](deployment/free-tier-plan.md)** — how the live
  demo will be hosted for $0: hosts, measured memory, configuration, rollout
  and smoke test. A plan only: nothing is deployed yet.

## 3. How it works

- **[System architecture](architecture/system-architecture.md)** — services,
  data stores, request flows and diagrams.
- **[Security model](architecture/security.md)** — authentication, refresh-token
  rotation, workspace authorization, upload validation, and known limitations.
- **[Documents and AI (RAG) pipeline](architecture/documents-and-ai.md)** —
  upload, extraction, embedding, retrieval, streaming answers, meeting
  summaries, the AI agent and the literature review.
- **[Background jobs](operations/background-jobs.md)** — the embedding worker,
  job states, retries, recovery and troubleshooting.
- **[API reference](reference/api.md)** — public routes through the API gateway
  (including chat), the SSE protocols (Q&A, agent, literature review), the
  Socket.IO protocol for chat live updates, and internal service-to-service
  routes.
- **[UI design: the notebook](design/notebook-ui.md)** — the frontend's look:
  colour tokens for the light and dark themes, the highlighter colours and
  what each means, type, controls and page layout.

## 4. Per-service notes

Ports are the defaults used when `PORT` is not set.

| Service | Default port | README |
|---|---|---|
| API gateway | 5000 | [services/api-gateway](../services/api-gateway/README.md) |
| Auth service | 5001 | [services/auth-service](../services/auth-service/README.md) |
| Workspace service | 5002 | [services/workspace-service](../services/workspace-service/README.md) |
| Document service | 5003 | [services/document-service](../services/document-service/README.md) |
| Task service | 5004 | [services/task-service](../services/task-service/README.md) |
| AI service (HTTP + in-process embedding worker; Q&A, summarizer, agent, literature review) | 5006 | [services/ai-service](../services/ai-service/README.md) |
| Chat service (REST + Socket.IO) | 5007 | [services/chat-service/README.md](../services/chat-service/README.md) |
| Notification service | — (stub, not runnable) | [services/notification-service](../services/notification-service/README.md) |
| Frontend (Vite dev server) | 5173 | [frontend](../frontend/README.md) |
| Shared packages | — | [packages/shared](../packages/shared/README.md) |
| UI design guide | — | [design/notebook-ui.md](design/notebook-ui.md) |

## 5. Decision records (historical)

ADRs record why a decision was made at the time. Each has a status note where
the implementation has since changed.

- [ADR 0001: API gateway JWT authentication](adr/0001-api-gateway-jwt-authentication.md)
- [ADR 0002: Monorepo shared packages](adr/0002-monorepo-shared-packages.md)
- [ADR 0003: Service database isolation](adr/0003-service-database-isolation.md)
- [ADR 0004: RAG pipeline (Voyage, Pinecone, Groq/xAI, SSE)](adr/0004-rag-pipeline-grok-sse-pinecone.md)
- [ADR 0005: Team chat realtime with Socket.IO through the gateway](adr/0005-chat-realtime-socketio-through-gateway.md)

## 6. Audit

- [Project audit and completion roadmap](PROJECT_AUDIT_AND_COMPLETION_ROADMAP.md)
  — a dated snapshot of findings and the fix roadmap. Many findings have since
  been fixed; check the code and the documents above for current behaviour.
- [Wave 6 reviews and evidence](wave-6/) — the final stabilization wave's
  security, CI and testing reviews (historical, 2026-11).
- [Bug-fixing log](../BUGFIXING.md) — historical record of earlier fixes.
