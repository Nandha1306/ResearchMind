import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { infraDescribe } from "./helpers/infra";
import { setTestSecrets, listen } from "./helpers/test-env";
import { connectTestDatabase, mongoSkip } from "./helpers/test-mongo";

/*
 * Phase 5, PR 2: notes -- Markdown documents written in the app (by a member,
 * or by the AI agent after approval). REAL document-service app on a
 * disposable MongoDB; workspace membership stubbed over HTTP; Redis points at
 * a closed port, so queueing for indexing fails on the handled path (the note
 * is kept and marked failed, which also proves it was queued).
 */

setTestSecrets();
process.env.REDIS_URL = "redis://127.0.0.1:6599";
process.env.AI_SERVICE_URL = "http://127.0.0.1:9"; // vector cleanup unreachable (never-claimed notes still delete)

const id = () => new mongoose.Types.ObjectId().toString();
const WS = id();
const OTHER_WS = id();
const USER = id();
const token = jwt.sign({ userId: USER }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256", expiresIn: "10m" });

let db: { cleanup: () => Promise<void> } | undefined;
let docApp: { url: string; close: () => Promise<void> } | undefined;
let workspaceStub: { url: string; close: () => Promise<void> } | undefined;
let docRedis: any;
let tmpDir: string;
const startDir = process.cwd();

before(async () => {
  if (mongoSkip) return;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rm-notes-"));
  process.chdir(tmpDir);
  db = await connectTestDatabase("notes");
  workspaceStub = await listen((req, res) => {
    res.setHeader("Content-Type", "application/json");
    const member = (req.url ?? "").startsWith(`/api/workspaces/${WS}/`);
    res.end(JSON.stringify({ success: true, data: { isMember: member, isOwner: member } }));
  });
  process.env.WORKSPACE_SERVICE_URL = workspaceStub.url;
  ({ default: docRedis } = await import("../services/document-service/src/config/redis"));
  const { default: documentApp } = await import("../services/document-service/src/app");
  docApp = await listen(documentApp);
});

after(async () => {
  await docApp?.close();
  await workspaceStub?.close();
  docRedis?.disconnect();
  await db?.cleanup();
  if (tmpDir) {
    process.chdir(startDir);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

const createNote = (body: unknown, auth: string | null = `Bearer ${token}`) =>
  fetch(`${docApp!.url}/api/documents/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify(body),
  });
const get = (p: string) => fetch(`${docApp!.url}${p}`, { headers: { Authorization: `Bearer ${token}` } });

infraDescribe("Phase 5 PR 2: notes (document-service)", mongoSkip, () => {
  test("201: a note is stored as fileType note with its type, no file, and is queued for indexing", async () => {
    const res = await createNote({ workspaceId: WS, title: "  Weekly summary  ", content: "# Findings\n\n- one", noteType: "meeting_summary" });
    assert.strictEqual(res.status, 201);
    const { data } = await res.json();
    assert.strictEqual(data.fileType, "note");
    assert.strictEqual(data.noteType, "meeting_summary");
    assert.strictEqual(data.originalName, "Weekly summary");
    assert.strictEqual(data.uploadedBy, USER);
    assert.strictEqual(data.hasFile, false);
    assert.strictEqual(data.fileSize, Buffer.byteLength("# Findings\n\n- one"));
    assert.strictEqual(data.embeddingStatus, "failed", "Redis is down in this suite: queueing was attempted and failed");
    for (const field of ["cloudinaryUrl", "cloudinaryPublicId"]) assert.ok(!(field in data), field);

    const list = await (await get(`/api/documents/workspace/${WS}`)).json();
    const listed = list.data.find((d: any) => d._id === data._id);
    assert.strictEqual(listed.fileType, "note");
    assert.strictEqual(listed.extractedText, undefined, "the list never carries text");
    const single = await (await get(`/api/documents/${data._id}`)).json();
    assert.strictEqual(single.data.extractedText, "# Findings\n\n- one");

    // The real outage path is proven above. From here on ioredis rejects
    // commands at once while disconnected (no offline queue), so the later
    // tests' notes take the same handled path without each waiting through the
    // growing reconnect backoff (4 s, 7 s, 11 s...). Not disconnect(): called
    // between reconnect attempts it leaves commands queued forever.
    docRedis.options.enableOfflineQueue = false;
  });

  test("the note type defaults to note; every allowed type is accepted", async () => {
    const plain = await (await createNote({ workspaceId: WS, title: "Plain", content: "x" })).json();
    assert.strictEqual(plain.data.noteType, "note");
    for (const noteType of ["note", "meeting_summary", "literature_review", "report_section"]) {
      assert.strictEqual((await createNote({ workspaceId: WS, title: noteType, content: "x", noteType })).status, 201, noteType);
    }
  });

  test("400 for invalid input; 401 without a token; 403 for a non-member", async () => {
    for (const body of [
      { workspaceId: WS, content: "x" },
      { workspaceId: WS, title: "  ", content: "x" },
      { workspaceId: WS, title: "T", content: "   " },
      { workspaceId: WS, title: "T", content: "x".repeat(50_001) },
      { workspaceId: WS, title: "x".repeat(201), content: "x" },
      { workspaceId: WS, title: "Bell\u0007", content: "x" },
      { workspaceId: WS, title: "T", content: "x", noteType: "diary" },
      { workspaceId: "nope", title: "T", content: "x" },
    ]) {
      assert.strictEqual((await createNote(body)).status, 400, JSON.stringify(body).slice(0, 60));
    }
    assert.strictEqual((await createNote({ workspaceId: WS, title: "T", content: "x" }, null)).status, 401);
    assert.strictEqual((await createNote({ workspaceId: OTHER_WS, title: "T", content: "x" })).status, 403);
  });

  test("50,000 characters of a non-Latin script fit (body larger than the default 100 kB)", async () => {
    const content = "த".repeat(50_000);
    const res = await createNote({ workspaceId: WS, title: "Tamil", content });
    assert.strictEqual(res.status, 201);
    const { data } = await res.json();
    assert.strictEqual(data.fileSize, Buffer.byteLength(content));
  });

  test("a note has no file (404), can be read through the internal text route, and can be deleted", async () => {
    const { data } = await (await createNote({ workspaceId: WS, title: "To delete", content: "Some text" })).json();
    const file = await get(`/api/documents/${data._id}/file`);
    assert.strictEqual(file.status, 404);
    assert.match((await file.json()).message, /no stored file/);

    const text = await fetch(`${docApp!.url}/internal/documents/${data._id}/text?workspaceId=${WS}`, {
      headers: { "X-Internal-Token": process.env.INTERNAL_SERVICE_TOKEN! },
    });
    assert.strictEqual(text.status, 200);
    assert.strictEqual((await text.json()).data.text, "Some text");

    const del = await fetch(`${docApp!.url}/api/documents/${data._id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
    assert.strictEqual(del.status, 200);
    assert.strictEqual((await get(`/api/documents/${data._id}`)).status, 404);
  });

  test("the embedding worker can claim a note and gets fileType note as its source", async () => {
    const { data } = await (await createNote({ workspaceId: WS, title: "Indexed", content: "Index me" })).json();
    const headers = { "X-Internal-Token": process.env.INTERNAL_SERVICE_TOKEN!, "Content-Type": "application/json" };
    const claim = await fetch(`${docApp!.url}/internal/documents/${data._id}/embedding/claim`, { method: "POST", headers });
    assert.strictEqual(claim.status, 200);
    const { claimToken } = (await claim.json()).data;
    const source = await fetch(`${docApp!.url}/internal/documents/${data._id}/embedding-source?workspaceId=${WS}&claimToken=${claimToken}`, { headers });
    assert.strictEqual(source.status, 200);
    const body = await source.json();
    assert.strictEqual(body.data.fileType, "note");
    assert.strictEqual(body.data.extractedText, "Index me");
  });
});
