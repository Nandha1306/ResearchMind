import type { IncomingMessage, ServerResponse } from "node:http";
import { startHttpServer } from "../../../packages/shared/lifecycle/listen";
import { registerGracefulShutdown } from "../../../packages/shared/lifecycle/shutdown";

/**
 * A stand-in for a service's server.ts, for tests/all-in-one-launcher.test.ts:
 * reads PORT when its module loads (as the real services do), listens on
 * 127.0.0.1 (optionally after a delay), registers a graceful shutdown and
 * records what happens in a process-wide journal.
 */
export const journal = (): string[] => {
  const store = globalThis as unknown as { __allInOneJournal?: string[] };
  store.__allInOneJournal ??= [];
  return store.__allInOneJournal;
};

export const startFakeService = (name: string, { listenAfterMs = 0, responseDelayMs = 0 } = {}) => {
  const events = journal();
  const port = process.env.PORT ?? "";
  events.push(`${name} loaded with PORT=${port}`);

  const handler = (_req: IncomingMessage, res: ServerResponse) => {
    setTimeout(() => {
      res.end(name);
      events.push(`${name}: response sent`);
    }, responseDelayMs);
  };

  setTimeout(() => {
    const server = startHttpServer(handler, {
      serviceName: name,
      port,
      log: () => events.push(`${name} listening`),
    });
    registerGracefulShutdown({
      serviceName: name,
      server,
      steps: [{ name: "shared connection", close: () => void events.push(`${name}: closes its connections`) }],
    });
  }, listenAfterMs);
};
