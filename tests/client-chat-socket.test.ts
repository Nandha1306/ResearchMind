import assert from "node:assert";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, describe, afterEach } from "node:test";
import { Server } from "socket.io";
import { openChatSocket, type ChatSocket } from "../frontend/src/lib/chat-socket.ts";
import type { ChatConnectionState } from "../frontend/src/types/chat.types.ts";

/*
 * Phase 7, PR 3: the chat page's socket client against a real Socket.IO
 * server that behaves like chat-service's handshake (docs/reference/api.md
 * §5d): refused tokens, `session:expired` followed by a server disconnect,
 * and the per-user connection limit. No chat-service, MongoDB or network
 * beyond loopback.
 */

interface Harness {
  url: string;
  io: Server;
  close(): Promise<void>;
}

const startServer = async (
  check: (token: string) => string | null
): Promise<Harness> => {
  const server = http.createServer();
  const io = new Server(server, { path: "/socket.io", transports: ["websocket"] });
  io.use((socket, next) => {
    const refusal = check(String(socket.handshake.auth?.token ?? ""));
    next(refusal ? new Error(refusal) : undefined);
  });
  io.on("connection", (socket) => {
    socket.on("ping:test", (_payload: unknown, ack: (value: unknown) => void) => ack({ ok: true, data: { token: socket.handshake.auth.token } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    io,
    close: () => new Promise<void>((resolve) => io.close(() => resolve())),
  };
};

const waitFor = async (condition: () => boolean, what: string, ms = 5000) => {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const open: ChatSocket[] = [];
const servers: Harness[] = [];
afterEach(async () => {
  open.splice(0).forEach((chat) => chat.close());
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const client = (
  url: string,
  tokens: { current: string },
  renew: () => Promise<unknown>
) => {
  const states: ChatConnectionState[] = [];
  const connected: boolean[] = [];
  const fatal: string[] = [];
  /** When each refused connection attempt started (passed to the renewal). */
  const renewals: number[] = [];
  const chat = openChatSocket({
    url,
    // Node has no cookie jar: the test server reads an explicit token (the
    // web app relies on the httpOnly session cookie instead).
    getToken: () => tokens.current,
    renewSession: async (attemptStartedAt) => {
      renewals.push(attemptStartedAt);
      await renew();
    },
    onConnectionChange: (state) => states.push(state),
    onConnected: (reconnected) => connected.push(reconnected),
    onFatal: (message) => fatal.push(message),
    retryDelayMs: 20,
  });
  open.push(chat);
  return { chat, states, connected, fatal, renewals };
};

describe("chat socket client", () => {
  test("a refused (expired) token is renewed once and the socket connects with the new one", async () => {
    const harness = await startServer((token) => (token === "fresh" ? null : "Invalid or expired access token"));
    servers.push(harness);
    const tokens = { current: "stale" };
    const c = client(harness.url, tokens, async () => {
      tokens.current = "fresh";
      return "fresh";
    });
    await waitFor(() => c.connected.length === 1, "connect");
    assert.strictEqual(c.renewals.length, 1, "renewed once");
    assert.ok(c.renewals[0] > 0 && c.renewals[0] <= Date.now(), "the refused attempt's start is handed to the renewal");
    assert.deepStrictEqual(c.connected, [false]);
    assert.strictEqual(c.states.at(-1), "live");
    const ack = await c.chat.request<{ token: string }>("ping:test", {});
    assert.deepStrictEqual(ack, { ok: true, data: { token: "fresh" } });
  });

  test("session:expired + server disconnect: renew, reconnect, and report it as a reconnection", async () => {
    const harness = await startServer((token) => (token.startsWith("t") ? null : "Invalid or expired access token"));
    servers.push(harness);
    const tokens = { current: "t1" };
    const c = client(harness.url, tokens, async () => {
      tokens.current = "t2";
      return "t2";
    });
    await waitFor(() => c.connected.length === 1, "first connect");
    for (const socket of harness.io.sockets.sockets.values()) {
      socket.emit("session:expired");
      socket.disconnect(true);
    }
    await waitFor(() => c.connected.length === 2, "reconnect");
    assert.deepStrictEqual(c.connected, [false, true]);
    assert.strictEqual(c.renewals.length, 1, "one renewal after the server ended the session");
    assert.ok(c.states.includes("reconnecting"));
    assert.strictEqual(c.states.at(-1), "live");
  });

  test("too many open connections is final: no retry, no renewal", async () => {
    const harness = await startServer(() => "Too many open connections. Close a tab and try again.");
    servers.push(harness);
    const c = client(harness.url, { current: "t" }, async () => "t");
    await waitFor(() => c.fatal.length === 1, "fatal");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepStrictEqual(c.renewals, []);
    assert.deepStrictEqual(c.fatal, ["Too many open connections. Close a tab and try again."]);
    assert.strictEqual(c.states.at(-1), "offline");
  });

  test("a token the server keeps refusing stops after two renewals instead of looping", async () => {
    const harness = await startServer(() => "Invalid or expired access token");
    servers.push(harness);
    const c = client(harness.url, { current: "t" }, async () => "t");
    await waitFor(() => c.fatal.length === 1, "fatal");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.strictEqual(c.renewals.length, 2);
    assert.match(c.fatal[0], /could not be renewed/);
  });

  test("a renewal that fails for a network reason is retried; an ended session goes offline quietly", async () => {
    const harness = await startServer((token) => (token === "ok" ? null : "Invalid or expired access token"));
    servers.push(harness);
    const tokens = { current: "old" };
    let attempts = 0;
    const c = client(harness.url, tokens, async () => {
      attempts++;
      if (attempts === 1) throw Object.assign(new Error("offline"), { name: "RefreshUnavailableError" });
      tokens.current = "ok";
      return "ok";
    });
    await waitFor(() => c.connected.length === 1, "connect after a failed renewal");
    assert.strictEqual(attempts, 2);

    const ended = client(harness.url, { current: "old" }, async () => {
      throw Object.assign(new Error("Your session has expired."), { name: "SessionExpiredError" });
    });
    await waitFor(() => ended.states.at(-1) === "offline", "offline");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepStrictEqual(ended.fatal, [], "sign-out already tells the user; no second message");
    assert.strictEqual(ended.renewals.length, 1);
  });

  test("close() stops everything: no reconnection, no more callbacks", async () => {
    const harness = await startServer(() => null);
    servers.push(harness);
    const c = client(harness.url, { current: "t" }, async () => "t");
    await waitFor(() => c.connected.length === 1, "connect");
    c.chat.close();
    const before = c.states.length;
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.strictEqual(c.states.length, before);
    assert.strictEqual(harness.io.sockets.sockets.size, 0);
  });
});
