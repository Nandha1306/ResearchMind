import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, describe, before, after } from "node:test";
import "./helpers/test-env"; // A-5: dead-port REDIS_URL/MONGO_URI defaults before any service code
import { setTestSecrets } from "./helpers/test-env";
import { buildClientCsp } from "../frontend/csp";
import { builtCspOf, createFrontendHandler } from "../services/api-gateway/src/frontend/static-frontend";

/*
 * Free-tier deployment: the gateway serves the built frontend when
 * FRONTEND_DIST_DIR is set, so the app and the API share one origin (the
 * httpOnly session cookies need one site). The page's CSP comes from the
 * build's meta tag and is sent as a header with frame-ancestors 'none'.
 * API paths keep their JSON answers.
 */

const DIST = fs.mkdtempSync(path.join(os.tmpdir(), "rm-frontend-dist-"));
const POLICY = buildClientCsp("/api");
const INDEX_HTML = `<!doctype html><html><head>\n    <meta http-equiv="Content-Security-Policy" content="${POLICY}" />\n<title>ResearchMind</title></head><body><div id="root"></div></body></html>`;

fs.writeFileSync(path.join(DIST, "index.html"), INDEX_HTML);
fs.mkdirSync(path.join(DIST, "assets"));
fs.writeFileSync(path.join(DIST, "assets", "index-abc123.js"), "console.log('app');");
fs.writeFileSync(path.join(DIST, "favicon-32.png"), "png");
fs.writeFileSync(path.join(DIST, ".secret"), "do not serve");

setTestSecrets();
process.env.FRONTEND_DIST_DIR = DIST;

let gateway: { url: string; port: number; close: () => Promise<void> };

before(async () => {
  const { startGateway } = await import("./helpers/gateway");
  gateway = await startGateway();
});

after(async () => {
  await gateway?.close();
  fs.rmSync(DIST, { recursive: true, force: true });
});

const EXPECTED_CSP = `${POLICY}; frame-ancestors 'none'`;

describe("gateway: the built frontend (FRONTEND_DIST_DIR)", () => {
  test("/ is the app, with the build's CSP as a header plus frame-ancestors 'none', revalidated on every load", async () => {
    const res = await fetch(`${gateway.url}/`);
    assert.strictEqual(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^text\/html/);
    assert.strictEqual(res.headers.get("content-security-policy"), EXPECTED_CSP);
    assert.strictEqual(res.headers.get("cache-control"), "no-cache");
    assert.strictEqual(await res.text(), INDEX_HTML);
  });

  test("a page route of the single-page app gets index.html (a refresh on /workspaces/... works)", async () => {
    for (const route of ["/workspaces/665f1c2b9d3e4a00cccc0017/chat", "/login", "/index.html"]) {
      const res = await fetch(`${gateway.url}${route}`);
      assert.strictEqual(res.status, 200, route);
      assert.strictEqual(await res.text(), INDEX_HTML, route);
      assert.strictEqual(res.headers.get("content-security-policy"), EXPECTED_CSP, route);
    }
  });

  test("hashed assets are cached for a year; other files are revalidated", async () => {
    const asset = await fetch(`${gateway.url}/assets/index-abc123.js`);
    assert.strictEqual(asset.status, 200);
    assert.match(asset.headers.get("content-type") ?? "", /javascript/);
    assert.strictEqual(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.strictEqual(await asset.text(), "console.log('app');");

    const icon = await fetch(`${gateway.url}/favicon-32.png`);
    assert.strictEqual(icon.status, 200);
    assert.strictEqual(icon.headers.get("cache-control"), "no-cache");
    await icon.arrayBuffer();
  });

  test("a missing file is the JSON 404, not the app", async () => {
    const res = await fetch(`${gateway.url}/assets/missing-123.js`);
    assert.strictEqual(res.status, 404);
    assert.deepStrictEqual(await res.json(), { success: false, message: "Route not found" });
  });

  test("API, socket, health and docs paths are never answered with the app", async () => {
    for (const route of ["/api/unknown", "/api", "/API/unknown", "/socket.io/", "/api-docs"]) {
      const res = await fetch(`${gateway.url}${route}`);
      assert.strictEqual(res.status, 404, route);
      assert.match(res.headers.get("content-type") ?? "", /application\/json/, route);
      await res.text();
    }
    const health = await fetch(`${gateway.url}/health`);
    assert.strictEqual(health.status, 200);
    assert.strictEqual((await health.json()).service, "api-gateway");
  });

  test("only GET and HEAD: other methods get the JSON 404", async () => {
    const head = await fetch(`${gateway.url}/`, { method: "HEAD" });
    assert.strictEqual(head.status, 200);
    const post = await fetch(`${gateway.url}/`, { method: "POST" });
    assert.strictEqual(post.status, 404);
    assert.match(post.headers.get("content-type") ?? "", /application\/json/);
    await post.text();
  });

  test("dot files are never served; a path outside the folder is refused before it is looked up", async () => {
    const dotfile = await fetch(`${gateway.url}/.secret`);
    assert.doesNotMatch(await dotfile.text(), /do not serve/);

    const { rawRequest } = await import("./helpers/gateway");
    const traversal = await rawRequest(gateway.port, "GET", "/assets/../../package.json");
    assert.strictEqual(traversal.status, 400);
    assert.doesNotMatch(traversal.body, /"workspaces"/);
  });
});

describe("gateway: refusing a frontend folder that is not a production build", () => {
  test("no index.html, or an index.html without the CSP meta tag, stops the gateway", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "rm-frontend-empty-"));
    try {
      assert.throws(() => createFrontendHandler(empty), /FRONTEND_DIST_DIR: no index\.html/);
      fs.writeFileSync(path.join(empty, "index.html"), "<html><head></head></html>");
      assert.throws(() => createFrontendHandler(empty), /no Content-Security-Policy meta tag/);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
    assert.strictEqual(builtCspOf(INDEX_HTML), POLICY);
  });
});
