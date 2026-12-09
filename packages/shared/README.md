# Shared Package (`packages/shared`)

Shared backend code for the **ResearchMind** monorepo: error handling, JWT and internal-token authentication, workspace membership checks, secret validation, health checks, and connection/shutdown lifecycle helpers.

---

## 1. Purpose
The `packages/shared` package centralizes shared backend logic, error abstractions, and async utility wrappers used across multiple microservices to ensure consistent error formats and reduce code duplication.

---

## 2. Responsibilities
- Standardizing operational application errors (`AppError`).
- Providing an async route handler wrapper (`asyncHandler`) to catch unhandled promise rejections.
- Providing global Express error middleware (`errorMiddleware`) that formats error JSON responses (`{ success: false, message }`) uniformly across all services, and `notFoundHandler` (JSON `404 Route not found`, ISS-041).
- Redacting provider error details before they are logged (`errors/safe-error.ts`: `describeErrorForLog`, `redactSecrets`; RT-007).
- One access-token verifier for every service (`auth/access-token.ts`, `verifyAccessToken`: HS256 only, `userId` must be a 24-hex id; SEC-019) and the JWT middleware built on it (`auth/authenticate.ts`), used by document-, task-, ai- and chat-service; chat-service also uses `verifyAccessToken` in its Socket.IO handshake.
- Internal service-to-service authentication via the `X-Internal-Token` header (`auth/internal-auth.middleware.ts`), used by auth-, task-, ai- and chat-service and by some document-service internal routes.
- Workspace membership checks against workspace-service (`auth/workspace-membership.ts`): malformed workspace id → `400`, not authenticated → `401`, check could not complete (timeout 3 s, network error, 5xx) → `503`; otherwise `true`/`false` (callers answer `403` for non-members). `getWorkspaceAccess` returns `{ isMember, isOwner }` and `assertWorkspaceOwner` enforces owner-only actions (a missing `isOwner` counts as not owner; SEC-010). `getWorkspaceMemberIds` returns the member user ids (task assignees; chat group members and @mentions).
- Startup secret validation (`config/secrets.ts`): a required secret that is missing, a placeholder, shorter than 32 characters or a known-insecure value stops the service; only the variable name is reported.
- Bounded numeric settings (`config/bounded-env.ts`, `readBoundedIntEnv` / `readBoundedFloatEnv`: an invalid or out-of-range value logs a warning and uses the default).
- HTTP helpers: the shared access-log format with the request id (`http/access-log.ts`), the `CORS_ORIGIN` parser and allow-list (`http/cors-origins.ts`, used by the gateway), and cursor paging for list routes (`http/list-page.ts`, ISS-043).
- Health check handler (`health/healthCheck.ts`), listening on `HOST` with a clean exit on `EADDRINUSE` (`lifecycle/listen.ts`, `startHttpServer`), MongoDB connection (`lifecycle/mongo.ts`), Redis reconnect/close helpers (`lifecycle/redis.ts`) and graceful shutdown (`lifecycle/shutdown.ts`, with an optional `beforeServerClose` hook that the gateway and chat-service use to close WebSockets first).

---

## 3. Folder Structure
```
packages/shared/
├── auth/
│   ├── access-token.ts               # verifyAccessToken (HS256, userId check)
│   ├── authenticate.ts               # JWT access-token middleware
│   ├── internal-auth.middleware.ts   # X-Internal-Token middleware
│   └── workspace-membership.ts       # Membership checks against workspace-service
├── config/
│   ├── bounded-env.ts        # readBoundedIntEnv / readBoundedFloatEnv
│   └── secrets.ts            # requireSecret / assertRequiredSecrets / assertDistinctSecrets
├── errors/
│   ├── AppError.ts           # Custom operational error class extending Error
│   ├── asyncHandler.ts       # Express async route wrapper
│   ├── error.middleware.ts   # Express global error handler and notFoundHandler
│   └── safe-error.ts         # describeErrorForLog / redactSecrets
├── health/
│   └── healthCheck.ts        # createHealthHandler
├── http/
│   ├── access-log.ts         # ACCESS_LOG_FORMAT (morgan, with request id)
│   ├── cors-origins.ts       # CORS_ORIGIN parser and allow-list
│   └── list-page.ts          # cursor paging helpers
├── lifecycle/
│   ├── listen.ts             # startHttpServer (HOST, EADDRINUSE)
│   ├── mongo.ts              # connectMongo / disconnectMongo
│   ├── redis.ts              # Redis reconnect and close helpers
│   └── shutdown.ts           # registerGracefulShutdown
└── README.md
```

---

## 4. API Endpoints
*Not applicable.* This folder has no `package.json` and is not an npm package: services import its files by relative path (for example `../../../packages/shared/errors/AppError`), and each service's `tsc` build compiles the imported files into that service's `dist/`.

---

## 5. Environment Variables
Read by the shared code in whichever service imports it:

| Variable | Used by | Notes |
|----------|---------|-------|
| `JWT_ACCESS_SECRET` | `auth/authenticate.ts` | Required; same value in every service |
| `HOST` | `lifecycle/listen.ts` | Default `127.0.0.1` for the internal services, `0.0.0.0` for the gateway (chosen by the caller) |
| `INTERNAL_SERVICE_TOKEN` | `auth/internal-auth.middleware.ts` | Without it every internal request is rejected (`401`) |
| `WORKSPACE_SERVICE_URL` | `auth/workspace-membership.ts` | Default `http://127.0.0.1:5002` |
| `MONGO_URI` / `MONGODB_URI` | `lifecycle/mongo.ts` (`resolveMongoUri`) | The calling service chooses which names to read; see its README |

Required secrets are checked by `config/secrets.ts` (minimum 32 characters). The full per-service list is in [docs/reference/environment-variables.md](../../docs/reference/environment-variables.md).

---

## 6. Key Exports & Usage

### `AppError` (`errors/AppError.ts`)
```typescript
import { AppError } from "../../../packages/shared/errors/AppError";

// Throw operational HTTP error with status code
throw new AppError("Workspace not found", 404);
```

### `errorMiddleware` (`errors/error.middleware.ts`)
```typescript
import app from "express";
import { errorMiddleware } from "../../../packages/shared/errors/error.middleware";

// Mount as final Express middleware
app.use(errorMiddleware);
```

---

## 7. Local Development Commands

There is nothing to build or start: the code is compiled as part of each service that imports it. From the repository root:

```bash
npm install   # installs the dependencies this code uses (express, mongoose, jsonwebtoken, ...) at the root
npm test      # the shared code is covered by tests/lifecycle.test.ts, error-middleware.test.ts, internal-auth.test.ts, workspace-membership.test.ts and others  [TESTED]
```

A change here affects every service that imports the changed file; typecheck all seven services afterwards (see [Testing](../../docs/testing.md)).

Related folders: `packages/validation` holds the zod request schemas (also imported by relative path): `validation.ts` (`validate()` middleware: unknown keys stripped, `400` with `errors[]`) and `schemas/` for auth, workspace, task, ai (query, search, meeting summary, agent run and approval, literature review request), note (Phase 5) and chat (Phase 7). It has no README of its own. `packages/shared-config` (a stub `package.json` and `tsconfig.base.json`), `packages/shared-types` and `packages/shared-utils` (empty) are unused scaffolding.

---

## 8. Related Documentation

- [Security model](../../docs/architecture/security.md) (JWT, internal token, membership checks, secrets)
- [Deployment and operations](../../docs/deployment/docker-process.md) (health checks, graceful shutdown)
- [Environment variables](../../docs/reference/environment-variables.md)
- [Testing](../../docs/testing.md)
