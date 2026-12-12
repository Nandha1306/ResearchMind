import fs from "fs";
import net from "net";
import path from "path";

/**
 * All seven services in ONE Node process (free-tier deployment; see
 * docs/deployment/free-tier-plan.md).
 *
 * Six separate processes need about 490 MB after warm-up; one process with
 * the same services needs about a quarter of that, wakes once on a sleeping
 * free instance and keeps every internal call on 127.0.0.1. The services run
 * unchanged: each still reads PORT when its module loads, connects through
 * Mongoose's default connection and registers its own graceful shutdown (with
 * the coordinator from packages/shared/lifecycle/shutdown.ts).
 *
 * Order: the six internal services load one after another, each with its own
 * PORT on 127.0.0.1; when all of them are listening, the gateway loads on the
 * public PORT, so the host's health check passes only once the whole app
 * can answer.
 */

export interface ServiceSpec {
  name: string;
  /** Internal port; the gateway uses the public PORT instead. */
  port: number;
}

/** The internal services, in load order, with their usual ports. */
export const INTERNAL_SERVICES: readonly ServiceSpec[] = [
  { name: "auth-service", port: 5001 },
  { name: "workspace-service", port: 5002 },
  { name: "document-service", port: 5003 },
  { name: "task-service", port: 5004 },
  { name: "ai-service", port: 5006 },
  { name: "chat-service", port: 5007 },
];

export const GATEWAY_SERVICE = "api-gateway";

/** Where each service finds the others (set to 127.0.0.1, never `localhost`, which may resolve to ::1). */
export const SERVICE_URL_VARIABLES: Readonly<Record<string, string>> = {
  AUTH_SERVICE_URL: "auth-service",
  WORKSPACE_SERVICE_URL: "workspace-service",
  DOCUMENT_SERVICE_URL: "document-service",
  TASK_SERVICE_URL: "task-service",
  AI_SERVICE_URL: "ai-service",
  CHAT_SERVICE_URL: "chat-service",
};

/** Default public port when the host sets none (local runs). */
export const DEFAULT_PUBLIC_PORT = "5000";

/**
 * Limit for the shared shutdown: room for ai-service's 30 s drain. The host
 * must wait longer between SIGTERM and SIGKILL (render.yaml
 * maxShutdownDelaySeconds).
 */
export const SHUTDOWN_HARD_TIMEOUT_MS = 45_000;

/** How long the internal services may take to start listening (slow on 0.1 CPU). */
export const STARTUP_TIMEOUT_MS = 300_000;

/** The compiled entry of a service (`npm run build -w <service>`). */
export const serviceEntry = (root: string, service: string) =>
  path.join(root, "services", service, "dist", "services", service, "src", "server.js");

/** The repository root: the nearest folder upwards whose package.json is named "researchmind". */
export const findRepoRoot = (start: string): string => {
  let dir = path.resolve(start);
  for (;;) {
    const manifest = path.join(dir, "package.json");
    if (fs.existsSync(manifest)) {
      try {
        if (JSON.parse(fs.readFileSync(manifest, "utf8")).name === "researchmind") return dir;
      } catch {
        // not ours; keep looking
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`repository root not found above ${start}`);
    dir = parent;
  }
};

export type PreparedEnvironment =
  | { ok: true; publicPort: string; notes: string[] }
  | { ok: false; message: string };

/**
 * Settings the single process needs, applied to `env` (process.env):
 *
 * - HOST must be unset: internal services then listen on 127.0.0.1 and the
 *   gateway on every interface. A HOST would put all of them on it.
 * - *_SERVICE_URL default to the internal ports on 127.0.0.1.
 * - FRONTEND_DIST_DIR defaults to frontend/dist: the gateway serves the app.
 * - CORS_ORIGIN defaults to the host's public URL (Render sets
 *   RENDER_EXTERNAL_URL). The app and the API share that origin, and the
 *   gateway's cross-site write check accepts a state-changing request only
 *   from an origin on this list, the app's own included.
 * - The public PORT is remembered here, before PORT is changed per service.
 */
export const prepareEnvironment = (env: NodeJS.ProcessEnv, root: string): PreparedEnvironment => {
  if (env.HOST?.trim()) {
    return {
      ok: false,
      message:
        "HOST must not be set: in one process the internal services listen on 127.0.0.1 and the gateway on every interface",
    };
  }

  const notes: string[] = [];
  const publicPort = env.PORT?.trim() || DEFAULT_PUBLIC_PORT;

  for (const [variable, service] of Object.entries(SERVICE_URL_VARIABLES)) {
    if (!env[variable]?.trim()) {
      const spec = INTERNAL_SERVICES.find((s) => s.name === service)!;
      env[variable] = `http://127.0.0.1:${spec.port}`;
    }
  }

  if (!env.FRONTEND_DIST_DIR?.trim()) {
    env.FRONTEND_DIST_DIR = path.join(root, "frontend", "dist");
  }

  if (!env.CORS_ORIGIN?.trim()) {
    const external = env.RENDER_EXTERNAL_URL?.trim();
    if (external) {
      try {
        env.CORS_ORIGIN = new URL(external).origin;
        notes.push(`CORS_ORIGIN not set: using the public URL ${env.CORS_ORIGIN}`);
      } catch {
        return { ok: false, message: "RENDER_EXTERNAL_URL is not a URL; set CORS_ORIGIN to the app's origin" };
      }
    } else {
      notes.push("CORS_ORIGIN not set and no public URL known: only loopback origins are allowed (local runs only)");
    }
  }

  return { ok: true, publicPort, notes };
};

/** Resolve once something accepts TCP connections on 127.0.0.1:port; reject at the deadline. */
export const waitForPort = (port: number, deadline: number, retryMs = 250): Promise<void> =>
  new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect(port, "127.0.0.1");
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`nothing is listening on 127.0.0.1:${port}`));
          return;
        }
        setTimeout(attempt, retryMs);
      });
    };
    attempt();
  });

export interface LaunchOptions {
  env: NodeJS.ProcessEnv;
  publicPort: string;
  /** Internal services, in load order. */
  services: ReadonlyArray<ServiceSpec & { entry: string }>;
  gatewayEntry: string;
  /** Loads a service module (require in production). */
  load: (entry: string) => unknown;
  startupTimeoutMs?: number;
  log?: (message: string) => void;
}

/**
 * Load the internal services with their ports, wait until each listens, then
 * load the gateway on the public port. Rejects (the caller exits 1) when an
 * entry is missing or a service does not start in time. A service that fails
 * while starting exits the process itself, as it does on its own.
 */
export const launch = async ({
  env,
  publicPort,
  services,
  gatewayEntry,
  load,
  startupTimeoutMs = STARTUP_TIMEOUT_MS,
  log = (message) => console.log(message),
}: LaunchOptions): Promise<void> => {
  const missing = [...services.map((s) => s.entry), gatewayEntry].filter((entry) => !fs.existsSync(entry));
  if (missing.length > 0) {
    throw new Error(`not built: ${missing.join(", ")} (run npm run build:deploy)`);
  }

  for (const service of services) {
    env.PORT = String(service.port);
    log(`[all-in-one] loading ${service.name} on 127.0.0.1:${service.port}`);
    await load(service.entry);
  }

  const deadline = Date.now() + startupTimeoutMs;
  await Promise.all(
    services.map((service) =>
      waitForPort(service.port, deadline).catch(() => {
        throw new Error(`${service.name} did not start listening on 127.0.0.1:${service.port} in time`);
      })
    )
  );

  env.PORT = publicPort;
  log(`[all-in-one] internal services are listening; loading ${GATEWAY_SERVICE} on port ${publicPort}`);
  await load(gatewayEntry);
};
