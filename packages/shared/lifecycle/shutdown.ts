import type { Server } from "http";

export interface ShutdownStep {
  name: string;
  close: () => unknown | Promise<unknown>;
}

export interface ShutdownOptions {
  serviceName: string;
  /** HTTP server to stop accepting connections first (omit for workers). */
  server?: Server;
  /**
   * Runs before the server is closed, e.g. to close WebSockets: upgraded
   * connections are not closed by the server's grace period and would hold
   * server.close() open until the hard timeout. A failure is reported like a
   * failed step.
   */
  beforeServerClose?: () => unknown | Promise<unknown>;
  /**
   * Runs after the server has stopped and before the steps. Several services
   * in one process (deploy/all-in-one) wait here until every service has
   * stopped taking requests, so none closes the shared MongoDB connection
   * while another is still finishing a request.
   */
  afterServerClose?: () => unknown | Promise<unknown>;
  /** Run in order after the server stops (e.g. stop worker, then DB, then Redis). */
  steps?: ShutdownStep[];
  /** Hard limit before forcing exit(1). */
  timeoutMs?: number;
  /**
   * How long in-flight requests (including SSE streams) may keep running
   * after the server stops accepting new connections. Remaining connections
   * are then closed so the cleanup steps still run within `timeoutMs`.
   */
  serverGraceMs?: number;
  /** Injected for tests; defaults to process.exit. */
  exit?: (code: number) => void;
}

const closeServer = (server: Server, graceMs: number): Promise<void> =>
  new Promise((resolve) => {
    // Calling close() on a server that is not listening reports an error via
    // the callback; either way we are done waiting.
    server.close(() => {
      clearTimeout(forceTimer);
      resolve();
    });
    // Release idle keep-alive sockets immediately.
    server.closeIdleConnections?.();
    // Long-lived connections (e.g. an SSE answer still streaming) would
    // otherwise hold close() open until the hard timeout and skip cleanup.
    const forceTimer = setTimeout(() => server.closeAllConnections?.(), graceMs);
  });

/**
 * Build the shutdown routine. Returned separately from signal wiring so it can
 * be unit-tested without sending real signals.
 *
 * Order: beforeServerClose (if any) -> stop accepting HTTP traffic (in-flight requests get `serverGraceMs`)
 * -> run steps in order -> exit(0). Every step runs even if an earlier one
 * fails; any failure, or exceeding `timeoutMs`, exits with code 1 so the
 * failure is visible to the supervisor. A second call while shutting down
 * forces exit(1) immediately.
 *
 * The timeout timer is intentionally NOT unref'd: if a step hangs on a
 * promise with nothing else keeping the event loop alive, the process must
 * still end with a visible exit(1) rather than silently exiting 0.
 */
export const createShutdownHandler = (options: ShutdownOptions) => {
  const {
    serviceName,
    server,
    steps = [],
    timeoutMs = 10_000,
    exit = (code: number) => process.exit(code),
  } = options;
  const serverGraceMs = Math.min(options.serverGraceMs ?? 5_000, timeoutMs / 2);

  let shuttingDown = false;

  return async (reason: string): Promise<void> => {
    if (shuttingDown) {
      console.warn(`[${serviceName}] ${reason} received again; forcing exit`);
      exit(1);
      return;
    }
    shuttingDown = true;
    console.log(`[${serviceName}] ${reason} received; shutting down gracefully`);

    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      console.error(`[${serviceName}] shutdown timed out after ${timeoutMs} ms; forcing exit`);
      exit(1);
    }, timeoutMs);

    let failed = false;

    if (options.beforeServerClose) {
      try {
        await options.beforeServerClose();
      } catch (error) {
        failed = true;
        console.error(`[${serviceName}] shutdown step "before server close" failed: ${(error as Error)?.message}`);
      }
    }

    if (server) {
      await closeServer(server, serverGraceMs);
    }

    if (options.afterServerClose) {
      try {
        await options.afterServerClose();
      } catch (error) {
        failed = true;
        console.error(`[${serviceName}] shutdown step "after server close" failed: ${(error as Error)?.message}`);
      }
    }

    for (const step of steps) {
      try {
        await step.close();
      } catch (error) {
        failed = true;
        console.error(
          `[${serviceName}] shutdown step "${step.name}" failed: ${(error as Error)?.message}`
        );
      }
    }

    finished = true;
    clearTimeout(timer);
    console.log(`[${serviceName}] shutdown complete`);
    exit(failed ? 1 : 0);
  };
};

/*
 * Several services in one process (deploy/all-in-one, the free-tier
 * deployment). Each service would otherwise wire its own signal handlers, and
 * the first to finish would call process.exit while the others were still
 * draining. Instead a coordinator, installed by the launcher before any
 * service loads, collects every service's shutdown and exits once.
 *
 * Each service compiles its own copy of this file, so the coordinator is
 * found through a process-wide symbol rather than module state.
 */
const COORDINATOR_KEY = Symbol.for("researchmind.shutdownCoordinator");

export interface ShutdownCoordinator {
  /** Called by registerGracefulShutdown instead of wiring signals. */
  register: (options: ShutdownOptions) => (reason: string) => Promise<void>;
  /** Shut every registered service down together, then exit once. */
  shutdown: (reason: string) => Promise<void>;
  /** Names of the registered services, in registration order. */
  serviceNames: () => string[];
}

export interface ShutdownCoordinatorOptions {
  /** Injected for tests; defaults to process.exit. */
  exit?: (code: number) => void;
  /**
   * Last-resort limit for the whole shutdown. Each service also keeps its own
   * timeout (30 s for ai-service), which normally ends it first. The host
   * must wait longer than this between SIGTERM and SIGKILL.
   */
  hardTimeoutMs?: number;
}

/**
 * Order across services: every service runs `beforeServerClose` and stops its
 * HTTP server (in-flight requests get their grace period); when all have
 * stopped, each runs its own steps (worker, MongoDB, Redis). A service that
 * hangs before that point is ended by its own timeout, which also releases
 * the others. The process exits 1 if any service failed, else 0.
 */
export const createShutdownCoordinator = ({
  exit = (code: number) => process.exit(code),
  hardTimeoutMs = 45_000,
}: ShutdownCoordinatorOptions = {}): ShutdownCoordinator => {
  const services: Array<{ name: string; shutdown: (reason: string) => Promise<void>; done: Promise<number> }> = [];
  let started = false;
  let expected = 0;
  let stopped = 0;
  let releaseBarrier: () => void = () => undefined;
  const barrier = new Promise<void>((resolve) => {
    releaseBarrier = resolve;
  });

  return {
    register: (options) => {
      let counted = false;
      const markStopped = () => {
        if (counted) return;
        counted = true;
        stopped += 1;
        if (started && stopped >= expected) releaseBarrier();
      };
      let resolveDone: (code: number) => void = () => undefined;
      const done = new Promise<number>((resolve) => {
        resolveDone = resolve;
      });
      const shutdown = createShutdownHandler({
        ...options,
        afterServerClose: async () => {
          try {
            await options.afterServerClose?.();
          } finally {
            markStopped();
            await barrier;
          }
        },
        exit: (code) => {
          markStopped();
          resolveDone(code);
        },
      });
      services.push({ name: options.serviceName, shutdown, done });
      return shutdown;
    },

    shutdown: async (reason) => {
      if (started) {
        console.warn(`[all-in-one] ${reason} received again; forcing exit`);
        exit(1);
        return;
      }
      started = true;
      const running = [...services];
      expected = running.length;
      if (expected === 0) {
        exit(0);
        return;
      }
      console.log(`[all-in-one] ${reason} received; shutting down ${expected} services`);
      if (stopped >= expected) releaseBarrier();
      const timer = setTimeout(() => {
        console.error(`[all-in-one] shutdown timed out after ${hardTimeoutMs} ms; forcing exit`);
        exit(1);
      }, hardTimeoutMs);
      for (const service of running) void service.shutdown(reason);
      const codes = await Promise.all(running.map((service) => service.done));
      clearTimeout(timer);
      const failed = running.filter((_, i) => codes[i] !== 0).map((service) => service.name);
      if (failed.length > 0) console.error(`[all-in-one] shutdown failed for: ${failed.join(", ")}`);
      console.log("[all-in-one] shutdown complete");
      exit(failed.length > 0 ? 1 : 0);
    },

    serviceNames: () => services.map((service) => service.name),
  };
};

/** The coordinator registerGracefulShutdown hands services to, if one is set. */
export const getActiveShutdownCoordinator = (): ShutdownCoordinator | undefined =>
  (globalThis as Record<symbol, unknown>)[COORDINATOR_KEY] as ShutdownCoordinator | undefined;

/** Set (or, with undefined, clear) the process-wide coordinator. */
export const setActiveShutdownCoordinator = (coordinator: ShutdownCoordinator | undefined) => {
  (globalThis as Record<symbol, unknown>)[COORDINATOR_KEY] = coordinator;
};

/**
 * For the launcher: create the coordinator, make it the one every service
 * registers with, and wire SIGINT/SIGTERM to it once.
 */
export const installShutdownCoordinator = (options: ShutdownCoordinatorOptions = {}) => {
  const coordinator = createShutdownCoordinator(options);
  setActiveShutdownCoordinator(coordinator);
  process.on("SIGINT", () => void coordinator.shutdown("SIGINT"));
  process.on("SIGTERM", () => void coordinator.shutdown("SIGTERM"));
  return coordinator;
};

/**
 * Wire SIGINT/SIGTERM to a graceful shutdown. When a launcher runs several
 * services in one process, the service is registered with its coordinator
 * instead, which owns the signals.
 */
export const registerGracefulShutdown = (options: ShutdownOptions) => {
  const coordinator = getActiveShutdownCoordinator();
  if (coordinator) return coordinator.register(options);
  const shutdown = createShutdownHandler(options);
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  return shutdown;
};
