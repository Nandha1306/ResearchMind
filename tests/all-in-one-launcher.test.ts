import assert from "node:assert";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test, describe, afterEach } from "node:test";
import "./helpers/test-env"; // A-5: dead-port REDIS_URL/MONGO_URI defaults before any service code
import {
  DEFAULT_PUBLIC_PORT,
  GATEWAY_SERVICE,
  INTERNAL_SERVICES,
  SERVICE_URL_VARIABLES,
  findRepoRoot,
  launch,
  prepareEnvironment,
  serviceEntry,
  waitForPort,
} from "../deploy/all-in-one/src/launcher";
import { createShutdownCoordinator, setActiveShutdownCoordinator } from "../packages/shared/lifecycle/shutdown";
import { journal } from "./fixtures/all-in-one/fake-service";

/*
 * Free-tier deployment: all seven services in one Node process
 * (deploy/all-in-one). The launcher gives each internal service its port on
 * 127.0.0.1, starts the gateway only when they all listen, and every service
 * shares one shutdown. The real services are covered by their own tests; here
 * stand-ins (tests/fixtures/all-in-one) show the launcher's behaviour.
 */

const ROOT = path.resolve(__dirname, "..");
const FIXTURES = path.join(__dirname, "fixtures", "all-in-one");
const fixture = (name: string) => path.join(FIXTURES, `${name}.ts`);
const importEntry = (entry: string) => import(pathToFileURL(entry).href);

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });

/** A GET that does not keep its connection open (so a closing server is not held up). */
const get = (port: number) =>
  new Promise<string>((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/", agent: false, headers: { Connection: "close" } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve(body));
    });
    req.on("error", reject);
  });

const ORIGINAL_PORT = process.env.PORT;
afterEach(() => {
  setActiveShutdownCoordinator(undefined);
  if (ORIGINAL_PORT === undefined) delete process.env.PORT;
  else process.env.PORT = ORIGINAL_PORT;
});

describe("all-in-one: environment", () => {
  test("refuses HOST: it would move every internal service onto that interface", () => {
    const result = prepareEnvironment({ HOST: "0.0.0.0" }, ROOT);
    assert.strictEqual(result.ok, false);
    assert.match(!result.ok ? result.message : "", /HOST must not be set/);
  });

  test("defaults: service URLs on 127.0.0.1, the frontend build, public port 5000", () => {
    const env: NodeJS.ProcessEnv = {};
    const result = prepareEnvironment(env, ROOT);
    assert.ok(result.ok);
    assert.strictEqual(result.publicPort, DEFAULT_PUBLIC_PORT);
    for (const [variable, service] of Object.entries(SERVICE_URL_VARIABLES)) {
      const port = INTERNAL_SERVICES.find((s) => s.name === service)!.port;
      assert.strictEqual(env[variable], `http://127.0.0.1:${port}`, variable);
    }
    assert.strictEqual(env.FRONTEND_DIST_DIR, path.join(ROOT, "frontend", "dist"));
    assert.strictEqual(env.CORS_ORIGIN, undefined, "no public URL known: the gateway's loopback default applies");
  });

  test("CORS_ORIGIN defaults to the host's public URL (the app's own origin), an explicit value wins", () => {
    const render: NodeJS.ProcessEnv = { RENDER_EXTERNAL_URL: "https://researchmind.onrender.com/", PORT: "10000" };
    const result = prepareEnvironment(render, ROOT);
    assert.ok(result.ok);
    assert.strictEqual(render.CORS_ORIGIN, "https://researchmind.onrender.com");
    assert.strictEqual(result.publicPort, "10000");

    const explicit: NodeJS.ProcessEnv = {
      RENDER_EXTERNAL_URL: "https://researchmind.onrender.com",
      CORS_ORIGIN: "https://app.example.com",
      AUTH_SERVICE_URL: "http://127.0.0.1:6001",
    };
    assert.ok(prepareEnvironment(explicit, ROOT).ok);
    assert.strictEqual(explicit.CORS_ORIGIN, "https://app.example.com");
    assert.strictEqual(explicit.AUTH_SERVICE_URL, "http://127.0.0.1:6001");

    assert.strictEqual(prepareEnvironment({ RENDER_EXTERNAL_URL: "not a url" }, ROOT).ok, false);
  });

  test("the launcher's ports are each service's own default PORT, and every built service is included", () => {
    // Services that are built (a "build" script); notification-service is a Phase 8 placeholder.
    const services = fs.readdirSync(path.join(ROOT, "services")).filter((name) => {
      const manifest = path.join(ROOT, "services", name, "package.json");
      return fs.existsSync(manifest) && Boolean(JSON.parse(fs.readFileSync(manifest, "utf8")).scripts?.build);
    });
    assert.deepStrictEqual(
      [...INTERNAL_SERVICES.map((s) => s.name), GATEWAY_SERVICE].sort(),
      services.sort(),
      "every built service is loaded"
    );
    for (const { name, port } of INTERNAL_SERVICES) {
      const source = fs.readFileSync(path.join(ROOT, "services", name, "src", "server.ts"), "utf8");
      assert.match(source, new RegExp(`process\\.env\\.PORT \\|\\|\\s*${port}\\b`), name);
    }
  });

  test("entries are the compiled server.js of each service; the repository root is found from anywhere inside it", () => {
    assert.strictEqual(
      serviceEntry(ROOT, "ai-service"),
      path.join(ROOT, "services", "ai-service", "dist", "services", "ai-service", "src", "server.js")
    );
    assert.strictEqual(findRepoRoot(path.join(ROOT, "deploy", "all-in-one", "src")), ROOT);
    assert.throws(() => findRepoRoot(os.tmpdir()), /repository root not found/);
  });
});

describe("all-in-one: launching and shutting down", () => {
  test("internal services get their own ports; the gateway loads only when all listen; one shared shutdown", { timeout: 20_000 }, async () => {
    const events = journal();
    events.length = 0;
    const exitCodes: number[] = [];
    const coordinator = createShutdownCoordinator({ exit: (code) => exitCodes.push(code), hardTimeoutMs: 10_000 });
    setActiveShutdownCoordinator(coordinator);

    const [fastPort, slowPort, gatewayPort] = [await freePort(), await freePort(), await freePort()];
    await launch({
      env: process.env,
      publicPort: String(gatewayPort),
      services: [
        { name: "fast", port: fastPort, entry: fixture("fast") },
        { name: "slow", port: slowPort, entry: fixture("slow") },
      ],
      gatewayEntry: fixture("gateway"),
      load: importEntry,
      startupTimeoutMs: 10_000,
      log: () => undefined,
    });
    await waitForPort(gatewayPort, Date.now() + 5_000);

    assert.ok(events.includes(`fast loaded with PORT=${fastPort}`));
    assert.ok(events.includes(`slow loaded with PORT=${slowPort}`));
    assert.ok(events.includes(`gateway loaded with PORT=${gatewayPort}`));
    assert.ok(
      events.indexOf("slow listening") < events.indexOf(`gateway loaded with PORT=${gatewayPort}`),
      "the gateway loads only after the late service listens"
    );
    assert.strictEqual(await get(fastPort), "fast");
    assert.strictEqual(await get(gatewayPort), "gateway");
    assert.deepStrictEqual(coordinator.serviceNames().sort(), ["fast", "gateway", "slow"]);

    // A request still running on "slow" when the signal arrives: it finishes
    // before ANY service closes its connections.
    const inFlight = get(slowPort);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await coordinator.shutdown("SIGTERM");
    assert.strictEqual(await inFlight, "slow");

    assert.deepStrictEqual(exitCodes, [0]);
    const firstClose = events.findIndex((e) => e.endsWith(": closes its connections"));
    assert.ok(events.indexOf("slow: response sent") < firstClose, events.join("\n"));
    assert.strictEqual(events.filter((e) => e.endsWith(": closes its connections")).length, 3);
  });

  test("a missing build is refused before anything loads", async () => {
    const loaded: string[] = [];
    await assert.rejects(
      launch({
        env: {},
        publicPort: "5000",
        services: [{ name: "auth-service", port: 5001, entry: path.join(os.tmpdir(), "no-such-build", "server.js") }],
        gatewayEntry: fixture("gateway"),
        load: (entry) => void loaded.push(entry),
        log: () => undefined,
      }),
      /not built: .*no-such-build.*npm run build:deploy/
    );
    assert.deepStrictEqual(loaded, []);
  });

  test("a service that never listens stops the launch, and the gateway is never loaded", async () => {
    const loaded: string[] = [];
    const port = await freePort();
    await assert.rejects(
      launch({
        env: {},
        publicPort: "5000",
        services: [{ name: "never-listens", port, entry: fixture("never-listens") }],
        gatewayEntry: fixture("gateway"),
        load: (entry) => void loaded.push(entry),
        startupTimeoutMs: 600,
        log: () => undefined,
      }),
      new RegExp(`never-listens did not start listening on 127\\.0\\.0\\.1:${port} in time`)
    );
    assert.deepStrictEqual(loaded, [fixture("never-listens")]);
  });
});
