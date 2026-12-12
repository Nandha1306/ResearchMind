import assert from "node:assert";
import { test, describe, afterEach } from "node:test";
import "./helpers/test-env"; // A-5: dead-port REDIS_URL/MONGO_URI defaults before any service code
import {
  createShutdownCoordinator,
  getActiveShutdownCoordinator,
  registerGracefulShutdown,
  setActiveShutdownCoordinator,
} from "../packages/shared/lifecycle/shutdown";

/*
 * Free-tier deployment (deploy/all-in-one): several services in one process
 * share one shutdown. Every service stops taking requests first; only when
 * all have stopped does any service close its connections (the MongoDB
 * connection is shared); the process exits once, 1 if any service failed.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const recorder = () => {
  const codes: number[] = [];
  let resolveFirst: (code: number) => void = () => undefined;
  const first = new Promise<number>((resolve) => {
    resolveFirst = resolve;
  });
  return {
    codes,
    first,
    exit: (code: number) => {
      codes.push(code);
      resolveFirst(code);
    },
  };
};

afterEach(() => setActiveShutdownCoordinator(undefined));

describe("shutdown coordinator (several services in one process)", () => {
  test("no service closes its connections before every service has stopped taking requests; one exit(0)", async () => {
    const exit = recorder();
    const events: string[] = [];
    const coordinator = createShutdownCoordinator({ exit: exit.exit, hardTimeoutMs: 5_000 });
    coordinator.register({
      serviceName: "fast",
      steps: [{ name: "mongodb", close: () => void events.push("fast: closes mongodb") }],
    });
    coordinator.register({
      serviceName: "slow",
      beforeServerClose: async () => {
        await sleep(150);
        events.push("slow: stopped taking requests");
      },
      steps: [{ name: "mongodb", close: () => void events.push("slow: closes mongodb") }],
    });

    await coordinator.shutdown("SIGTERM");

    assert.deepStrictEqual(exit.codes, [0]);
    assert.strictEqual(events[0], "slow: stopped taking requests");
    assert.deepStrictEqual(events.slice(1).sort(), ["fast: closes mongodb", "slow: closes mongodb"]);
  });

  test("a failing service: the others still finish, and the process exits once with 1", async () => {
    const exit = recorder();
    const events: string[] = [];
    const coordinator = createShutdownCoordinator({ exit: exit.exit, hardTimeoutMs: 5_000 });
    coordinator.register({
      serviceName: "broken",
      steps: [
        {
          name: "redis",
          close: () => {
            throw new Error("boom");
          },
        },
      ],
    });
    coordinator.register({
      serviceName: "fine",
      steps: [{ name: "mongodb", close: () => void events.push("fine: closed") }],
    });

    await coordinator.shutdown("SIGTERM");

    assert.deepStrictEqual(exit.codes, [1]);
    assert.deepStrictEqual(events, ["fine: closed"]);
  });

  test("a service that hangs before stopping is ended by its own timeout, which releases the others", async () => {
    const exit = recorder();
    const events: string[] = [];
    const coordinator = createShutdownCoordinator({ exit: exit.exit, hardTimeoutMs: 5_000 });
    coordinator.register({
      serviceName: "stuck",
      timeoutMs: 200,
      beforeServerClose: () => new Promise(() => undefined),
    });
    coordinator.register({
      serviceName: "waiting",
      steps: [{ name: "mongodb", close: () => void events.push("waiting: closed") }],
    });

    const started = Date.now();
    await coordinator.shutdown("SIGTERM");

    assert.deepStrictEqual(exit.codes, [1]);
    assert.deepStrictEqual(events, ["waiting: closed"]);
    assert.ok(Date.now() - started < 2_000, "released by the stuck service's own timeout");
  });

  test("the hard limit ends a shutdown that does not finish", async () => {
    const exit = recorder();
    const coordinator = createShutdownCoordinator({ exit: exit.exit, hardTimeoutMs: 150 });
    coordinator.register({
      serviceName: "hangs in a step",
      timeoutMs: 1_000,
      steps: [{ name: "never", close: () => new Promise(() => undefined) }],
    });

    void coordinator.shutdown("SIGTERM");

    assert.strictEqual(await exit.first, 1);
    await sleep(1_100); // the service's own timer fires too; still one forced exit first
    assert.strictEqual(exit.codes[0], 1);
  });

  test("a second signal during shutdown forces exit(1) at once", async () => {
    const exit = recorder();
    const coordinator = createShutdownCoordinator({ exit: exit.exit, hardTimeoutMs: 5_000 });
    coordinator.register({
      serviceName: "slow",
      beforeServerClose: () => sleep(200),
    });

    const first = coordinator.shutdown("SIGTERM");
    await coordinator.shutdown("SIGINT");
    assert.deepStrictEqual(exit.codes, [1]);
    await first;
  });

  test("with no registered service it exits 0", async () => {
    const exit = recorder();
    await createShutdownCoordinator({ exit: exit.exit }).shutdown("SIGTERM");
    assert.deepStrictEqual(exit.codes, [0]);
  });

  test("registerGracefulShutdown hands the service to the active coordinator and adds no signal listeners", () => {
    const coordinator = createShutdownCoordinator({ exit: () => undefined });
    setActiveShutdownCoordinator(coordinator);
    assert.strictEqual(getActiveShutdownCoordinator(), coordinator);

    const before = { term: process.listenerCount("SIGTERM"), int: process.listenerCount("SIGINT") };
    registerGracefulShutdown({ serviceName: "auth-service" });
    registerGracefulShutdown({ serviceName: "ai-service" });

    assert.deepStrictEqual(coordinator.serviceNames(), ["auth-service", "ai-service"]);
    assert.strictEqual(process.listenerCount("SIGTERM"), before.term);
    assert.strictEqual(process.listenerCount("SIGINT"), before.int);
  });
});
