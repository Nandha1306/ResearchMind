import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { test, describe } from "node:test";
import { parse } from "yaml";
import { SHUTDOWN_HARD_TIMEOUT_MS } from "../deploy/all-in-one/src/launcher";

/*
 * Free-tier deployment: render.yaml (Render Blueprint). Static checks only;
 * Render itself is not called. The repository is public, so no secret may be
 * written in the file: every secret is `sync: false` (typed into the Render
 * dashboard).
 */

const ROOT = path.resolve(__dirname, "..");
const blueprint = parse(fs.readFileSync(path.join(ROOT, "render.yaml"), "utf8")) as { services: any[] };
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

const web = blueprint.services.find((s) => s.type === "web");
const keyValue = blueprint.services.find((s) => s.type === "keyvalue");
const envVar = (key: string) => (web.envVars as any[]).find((v) => v.key === key);

/** Secrets the services refuse to start without, plus the provider credentials. */
const SECRETS = [
  "JWT_ACCESS_SECRET",
  "JWT_REFRESH_SECRET",
  "INTERNAL_SERVICE_TOKEN",
  "MONGO_URI",
  "GROQ_API_KEY",
  "VOYAGE_API_KEY",
  "PINECONE_API_KEY",
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
  "BACKUP_LLM_API_KEY",
];

describe("render.yaml: the web service", () => {
  test("one free Node web service; the Key Value in the same region", () => {
    assert.strictEqual(blueprint.services.filter((s) => s.type === "web").length, 1);
    assert.strictEqual(web.runtime, "node");
    assert.strictEqual(web.plan, "free");
    assert.strictEqual(keyValue.region, web.region);
    assert.strictEqual(web.healthCheckPath, "/health");
    assert.strictEqual(web.autoDeployTrigger, "checksPass", "deploy only commits whose CI passed");
  });

  test("build: dev dependencies, the services and launcher, then the frontend for a same-origin API", () => {
    const build = String(web.buildCommand);
    assert.match(build, /^npm ci --include=dev && /);
    assert.match(build, /npm run build:deploy/);
    assert.match(build, /VITE_API_URL=\/api npm run build -w frontend$/);
    assert.ok(build.indexOf("build:deploy") < build.indexOf("build -w frontend"));
  });

  test("build:deploy builds all seven services and the launcher; start:deploy runs the launcher it builds", () => {
    const buildDeploy = String(manifest.scripts["build:deploy"]);
    for (const service of [
      "auth-service",
      "workspace-service",
      "document-service",
      "task-service",
      "ai-service",
      "chat-service",
      "api-gateway",
    ]) {
      assert.match(buildDeploy, new RegExp(`-w ${service}\\b`), service);
    }
    assert.match(buildDeploy, /tsc -p deploy\/all-in-one$/);
    assert.strictEqual(web.startCommand, "npm run start:deploy");
    assert.strictEqual(manifest.scripts["start:deploy"], "node deploy/all-in-one/dist/deploy/all-in-one/src/main.js");
  });

  test("Render waits longer than the launcher's shutdown limit before SIGKILL", () => {
    assert.ok(Number.isInteger(web.maxShutdownDelaySeconds));
    assert.ok(web.maxShutdownDelaySeconds <= 300, "Render's maximum");
    assert.ok(web.maxShutdownDelaySeconds * 1000 > SHUTDOWN_HARD_TIMEOUT_MS);
  });
});

describe("render.yaml: environment", () => {
  test("every secret is sync: false and has no value in the file", () => {
    for (const key of SECRETS) {
      const entry = envVar(key);
      assert.ok(entry, `${key} is listed`);
      assert.strictEqual(entry.sync, false, key);
      assert.ok(!("value" in entry) && !("generateValue" in entry), `${key} has no value in the file`);
    }
  });

  test("no variable that looks secret carries a value", () => {
    for (const entry of web.envVars as any[]) {
      if (/SECRET|TOKEN|PASSWORD|_KEY$|_URI$/.test(entry.key)) {
        assert.ok(!("value" in entry), `${entry.key} must not have a value in the file`);
      }
    }
  });

  test("REDIS_URL is the Key Value's internal connection string; production mode; settings that must match development", () => {
    assert.deepStrictEqual(envVar("REDIS_URL").fromService, {
      type: "keyvalue",
      name: keyValue.name,
      property: "connectionString",
    });
    assert.strictEqual(envVar("NODE_ENV").value, "production");
    assert.strictEqual(envVar("VOYAGE_MODEL").value, "voyage-3");
    assert.strictEqual(envVar("VOYAGE_EMBEDDING_DIMENSION").value, "1024");
    assert.strictEqual(envVar("REVIEW_RUN_TIMEOUT_MS").value, "1800000");
    assert.match(String(envVar("TRUST_PROXY").value), /^[1-9]$|^10$/, "a hop count, never `true`");
  });

  test("HOST and the internal service URLs are left to the launcher", () => {
    for (const key of ["HOST", "PORT", "AUTH_SERVICE_URL", "WORKSPACE_SERVICE_URL", "DOCUMENT_SERVICE_URL", "TASK_SERVICE_URL", "AI_SERVICE_URL", "CHAT_SERVICE_URL", "FRONTEND_DIST_DIR"]) {
      assert.strictEqual(envVar(key), undefined, key);
    }
  });
});

describe("render.yaml: the Key Value", () => {
  test("free, private network only, and it never evicts queued embedding jobs", () => {
    assert.strictEqual(keyValue.plan, "free");
    assert.deepStrictEqual(keyValue.ipAllowList, []);
    assert.strictEqual(keyValue.maxmemoryPolicy, "noeviction");
  });
});
