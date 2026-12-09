# ADR 0005: Chat Live Updates over Socket.IO, Proxied by the Gateway

* **Status**: Accepted
* **Date**: 2026-12-06
* **Deciders**: ResearchMind Core Team

> Recorded after the fact (documentation pass after Phase 7). It describes the
> decision as implemented in `services/chat-service/src/realtime/` and
> `services/api-gateway/src/realtime/chat-socket-proxy.ts`; the protocol is in
> [api.md §5d](../reference/api.md).

---

## 1. Context & Problem Statement
Phase 7 added team chat (`chat-service`, port 5007): channels, private groups, direct messages, reactions, typing and presence. Messages must appear in other members' browsers without polling. The browser talks only to the gateway (one origin in the CSP and in `CORS_ORIGIN`), every service binds `127.0.0.1` by default (SEC-004), and membership must be re-checked live because the owner can remove a member at any time (SEC-010).

We needed to decide how the live channel reaches the browser and where it is authenticated.

---

## 2. Options Considered

### Option A: Polling the REST API
The client re-reads the message list every few seconds.

* **Pros**: No new protocol; the gateway's limits and checks apply unchanged.
* **Cons**: Seconds of delay, many requests against the general rate limit, no typing or presence.

### Option B: Browser connects to chat-service directly
Expose chat-service's Socket.IO port to browsers.

* **Pros**: No proxy code.
* **Cons**: A second public origin (CSP, CORS, TLS), breaks the loopback-only default for internal services, and the gateway's origin and header rules would not apply.

### Option C: Socket.IO in chat-service, WebSocket upgrades proxied by the gateway (Chosen)
chat-service runs Socket.IO on its own HTTP port (path `/socket.io`, WebSocket transport only). The gateway handles the HTTP server's `upgrade` event for the exact path `/socket.io/`, checks a present `Origin` against the `CORS_ORIGIN` allow-list, strips client internal/forwarding headers, and pipes the connection to chat-service. chat-service verifies the access token in the Socket.IO handshake and re-checks workspace membership on every join. Sockets only receive; every write goes through the REST routes.

* **Pros**: One public origin; services stay on loopback; writes keep the gateway's rate limits and the REST validation; the socket carries no new write surface.
* **Cons**: Upgrades bypass the Express middleware chain, so the gateway needs its own path and origin checks; rooms and presence are in memory, so chat-service runs as a single instance.

---

## 3. Decision Rationale
We chose **Option C** because:
1. **One edge**: the browser keeps a single API origin, and the CSP only adds its `ws:`/`wss:` twin.
2. **Same trust model as REST**: the token is checked by the owning service, membership is checked live, and a removed member's sockets are dropped through an internal route that workspace-service calls.
3. **Small surface**: receive-only sockets with per-socket limits (10 sockets per user, 30 events per 10 s, 16 KB payloads) keep the live channel from becoming a second API.

---

## 4. Consequences

### Positive
- Live messages, typing, presence, unread and mention badges without polling.
- No new public port; the deployment keeps one origin.
- Writes stay idempotent and rate-limited through REST (`clientMessageId`, the 30-per-minute send limit).

### Negative / Tradeoffs
- chat-service must run as one instance; scaling out needs the Socket.IO Redis adapter.
- Gateway and chat-service shutdown must close WebSockets first (`beforeServerClose`), because upgraded connections are not covered by the HTTP grace period.
- If workspace-service cannot reach chat-service after a removal, an already joined socket keeps receiving until it reconnects or its token expires.
