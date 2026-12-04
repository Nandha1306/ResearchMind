import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { infraDescribe } from "./helpers/infra";
import { setTestSecrets, listen } from "./helpers/test-env";
import { connectTestDatabase, mongoSkip } from "./helpers/test-mongo";

/*
 * Phase 5, PR 1: GET /internal/documents/:id/text (document-service), used by
 * the agent's read_document tool. REAL document-service app on a disposable
 * MongoDB. The route needs the internal service token, returns only a live
 * document of the named workspace, and truncates the text.
 */

setTestSecrets();
process.env.REDIS_URL = "redis://127.0.0.1:6599";

const id = () => new mongoose.Types.ObjectId().toString();
const WS = id();
const OTHER_WS = id();
const USER = id();
const LONG_TEXT = "abcdefghij".repeat(6000); // 60,000 characters

let db: { cleanup: () => Promise<void> } | undefined;
let docApp: { url: string; close: () => Promise<void> } | undefined;
let docRedis: any;
let tmpDir: string;
const startDir = process.cwd();
let ids: { live: string; long: string; deleted: string; foreign: string };

before(async () => {
  if (mongoSkip) return;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rm-doctext-"));
  process.chdir(tmpDir);
  db = await connectTestDatabase("doctext");

  const { Document } = await import("../services/document-service/src/models/Document");
  ({ default: docRedis } = await import("../services/document-service/src/config/redis"));
  const mk = (workspaceId: string, extra: Record<string, unknown> = {}) =>
    Document.create({
      workspaceId,
      uploadedBy: USER,
      originalName: "Paper.pdf",
      fileType: "pdf",
      fileSize: 1,
      extractedText: "Short extracted text.",
      embeddingStatus: "indexed",
      ...extra,
    });
  ids = {
    live: (await mk(WS))._id.toString(),
    long: (await mk(WS, { originalName: "Long.pdf", extractedText: LONG_TEXT }))._id.toString(),
    deleted: (await mk(WS, { deletedAt: new Date() }))._id.toString(),
    foreign: (await mk(OTHER_WS))._id.toString(),
  };
  const { default: documentApp } = await import("../services/document-service/src/app");
  docApp = await listen(documentApp);
});

after(async () => {
  await docApp?.close();
  docRedis?.disconnect();
  await db?.cleanup();
  if (tmpDir) {
    process.chdir(startDir); // Windows cannot remove the current directory
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

const getText = (documentId: string, query: string, token: string | null = process.env.INTERNAL_SERVICE_TOKEN!) =>
  fetch(`${docApp!.url}/internal/documents/${documentId}/text?${query}`, {
    headers: token ? { "X-Internal-Token": token } : {},
  });

infraDescribe("Phase 5: internal document text route for the agent's read_document", mongoSkip, () => {
  test("200: a live document of the workspace, with title and default truncation (12,000 chars)", async () => {
    const res = await getText(ids.live, `workspaceId=${WS}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    const { data } = await res.json();
    assert.deepStrictEqual(
      { documentId: data.documentId, title: data.title, text: data.text, truncated: data.truncated, totalChars: data.totalChars },
      { documentId: ids.live, title: "Paper.pdf", text: "Short extracted text.", truncated: false, totalChars: 21 }
    );

    const long = await (await getText(ids.long, `workspaceId=${WS}`)).json();
    assert.strictEqual(long.data.text.length, 12_000);
    assert.strictEqual(long.data.truncated, true);
    assert.strictEqual(long.data.totalChars, 60_000);
  });

  test("maxChars is honoured and capped at 50,000", async () => {
    const small = await (await getText(ids.long, `workspaceId=${WS}&maxChars=100`)).json();
    assert.strictEqual(small.data.text.length, 100);
    const capped = await (await getText(ids.long, `workspaceId=${WS}&maxChars=999999`)).json();
    assert.strictEqual(capped.data.text.length, 50_000);
  });

  test("Phase 6: offset reads the text page by page; truncated says whether text remains", async () => {
    const first = (await (await getText(ids.long, `workspaceId=${WS}&maxChars=50000`)).json()).data;
    assert.strictEqual(first.offset, 0);
    assert.strictEqual(first.truncated, true);
    const second = (await (await getText(ids.long, `workspaceId=${WS}&maxChars=50000&offset=50000`)).json()).data;
    assert.strictEqual(second.offset, 50_000);
    assert.strictEqual(second.text.length, 10_000);
    assert.strictEqual(second.truncated, false);
    assert.strictEqual(second.totalChars, 60_000);
    assert.strictEqual(first.text + second.text, LONG_TEXT, "the pages join up exactly");

    const past = (await (await getText(ids.long, `workspaceId=${WS}&offset=999999`)).json()).data;
    assert.strictEqual(past.text, "");
    assert.strictEqual(past.truncated, false);
  });

  test("Phase 6: an invalid offset is 400 (negative, not a number, repeated)", async () => {
    for (const query of ["offset=-1", "offset=abc", "offset=1.5", "offset=1&offset=2"]) {
      assert.strictEqual((await getText(ids.live, `workspaceId=${WS}&${query}`)).status, 400, query);
    }
  });

  test("403 for another workspace's document, 410 for a deleted one, 404 for a missing or malformed id", async () => {
    assert.strictEqual((await getText(ids.foreign, `workspaceId=${WS}`)).status, 403);
    assert.strictEqual((await getText(ids.deleted, `workspaceId=${WS}`)).status, 410);
    assert.strictEqual((await getText(id(), `workspaceId=${WS}`)).status, 404);
    assert.strictEqual((await getText("not-an-id", `workspaceId=${WS}`)).status, 404);
    const body = await (await getText(ids.foreign, `workspaceId=${WS}`)).json();
    assert.strictEqual(body.data, undefined, "no text in a refusal");
  });

  test("400 without a valid workspaceId", async () => {
    assert.strictEqual((await getText(ids.live, "")).status, 400);
    assert.strictEqual((await getText(ids.live, "workspaceId=xyz")).status, 400);
  });

  test("401/403 without or with a wrong internal token; a user JWT is not enough", async () => {
    assert.ok([401, 403].includes((await getText(ids.live, `workspaceId=${WS}`, null)).status));
    assert.ok([401, 403].includes((await getText(ids.live, `workspaceId=${WS}`, "wrong-token-wrong-token-wrong-token-00")).status));
    const userJwt = jwt.sign({ userId: USER }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256", expiresIn: "5m" });
    const res = await fetch(`${docApp!.url}/internal/documents/${ids.live}/text?workspaceId=${WS}`, {
      headers: { Authorization: `Bearer ${userJwt}` },
    });
    assert.ok([401, 403].includes(res.status));
  });

  test("the public document routes never return the extracted text", async () => {
    const userJwt = jwt.sign({ userId: USER }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256", expiresIn: "5m" });
    const res = await fetch(`${docApp!.url}/api/documents/${ids.live}/text?workspaceId=${WS}`, {
      headers: { Authorization: `Bearer ${userJwt}` },
    });
    assert.notStrictEqual(res.status, 200);
    assert.doesNotMatch(await res.text(), /Short extracted text/);
  });
});
