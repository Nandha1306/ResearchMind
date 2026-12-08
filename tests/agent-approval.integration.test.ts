import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, before, after, beforeEach } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { infraDescribe } from "./helpers/infra";
import { setTestSecrets, listen } from "./helpers/test-env";
import { connectTestDatabase, mongoSkip } from "./helpers/test-mongo";

/*
 * Phase 5, PR 2: approving or rejecting an agent run's proposed changes.
 *
 * REAL ai routes, validation, approval service and AgentRun model on a
 * disposable MongoDB (single-use approval relies on its atomic update).
 * Stubbed over HTTP: workspace-service (membership), task-service (bulk
 * create) and document-service (notes) -- they record what they receive. The
 * LLM is a scripted fake (one end-to-end stream test). No provider call.
 */

setTestSecrets();
process.env.REDIS_URL = "redis://127.0.0.1:6599";
process.env.VOYAGE_API_KEY ||= "test-voyage-key";
process.env.PINECONE_API_KEY ||= "test-pinecone-key";
process.env.PINECONE_INDEX ||= "test-index";
process.env.XAI_API_KEY ||= "gsk_test_key_for_unit_tests";

const id = () => new mongoose.Types.ObjectId().toString();
const WS = id();
const USER = id();
const OTHER = id();
const BOARD = id();
const sign = (userId: string) => jwt.sign({ userId }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256", expiresIn: "10m" });
const TOKEN = sign(USER);

let db: { cleanup: () => Promise<void> } | undefined;
let aiApp: { url: string; close: () => Promise<void> } | undefined;
let stub: { url: string; close: () => Promise<void> } | undefined;
let tmpDir: string;
const startDir = process.cwd();
let AgentRun: any;
let agent: any;

let isMember = true;
let taskStatus = 201;
let noteStatus = 201;
let taskDelayMs = 0;
let chatStatus = 201;
const CHANNEL = id();
let received: Array<{ path: string; auth?: string; body: any }> = [];
let script: Array<() => any> = [];

const taskAction = (actionId: string, title: string) => ({
  actionId,
  type: "create_task",
  args: { boardId: BOARD, boardName: "Research", title, description: "", priority: "high", assigneeId: null, assigneeName: null, dueDate: "2026-12-20T00:00:00.000Z" },
  preview: `Create task "${title}"`,
  warnings: [],
  status: "proposed",
  resultId: null,
  error: null,
});
const noteAction = (actionId: string) => ({
  actionId,
  type: "create_document",
  args: { title: "Summary", content: "# Findings\n\nText.", noteType: "literature_review" },
  preview: 'Save literature review "Summary"',
  warnings: [],
  status: "proposed",
  resultId: null,
  error: null,
});

const chatAction = (actionId: string, body = "The draft is ready") => ({
  actionId,
  type: "post_channel_message",
  args: { channelId: CHANNEL, channelName: "papers", channelType: "public", body },
  preview: `Post in #papers: ${body}`,
  warnings: [],
  status: "proposed",
  resultId: null,
  error: null,
});

const seedRun = (overrides: Record<string, unknown> = {}) =>
  AgentRun.create({
    workspaceId: WS,
    userId: USER,
    instruction: "Plan the week",
    answer: "Proposed.",
    status: "awaiting_approval",
    steps: [],
    actions: [taskAction("a1", "First"), taskAction("a2", "Second"), noteAction("a3")],
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    aiModel: "test-model",
    ...overrides,
  });

const post = (pathName: string, body: unknown = {}, token = TOKEN) =>
  fetch(`${aiApp!.url}/api/ai${pathName}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });

before(async () => {
  if (mongoSkip) return;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rm-approval-"));
  process.chdir(tmpDir);
  db = await connectTestDatabase("agentapproval");

  stub = await listen((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", async () => {
      const p = req.url ?? "";
      const body = raw ? JSON.parse(raw) : null;
      res.setHeader("Content-Type", "application/json");
      if (p === `/api/workspaces/${WS}/membership`) {
        return res.end(JSON.stringify({ success: true, data: { isMember, isOwner: false } }));
      }
      if (p === `/api/workspaces/${WS}`) return res.end(JSON.stringify({ success: true, data: { name: "Lab" } }));
      if (p === `/api/workspaces/${WS}/members`) return res.end(JSON.stringify({ success: true, data: [{ userId: USER, name: "Asha" }] }));
      if (p.startsWith(`/api/tasks/workspaces/${WS}/boards`)) {
        return res.end(JSON.stringify({ success: true, data: [{ _id: BOARD, name: "Research" }] }));
      }
      received.push({ path: p, auth: req.headers.authorization, body });
      if (p === `/api/tasks/workspaces/${WS}/tasks/bulk`) {
        if (taskDelayMs) await new Promise((r) => setTimeout(r, taskDelayMs));
        res.statusCode = taskStatus;
        if (taskStatus >= 400) return res.end(JSON.stringify({ success: false, message: "upstream detail sk-live-secret" }));
        return res.end(JSON.stringify({ success: true, data: body.tasks.map((_t: unknown, i: number) => ({ _id: `task${i}` })), replayed: false }));
      }
      if (p === `/api/chat/workspaces/${WS}/channels/${CHANNEL}/messages`) {
        res.statusCode = chatStatus;
        if (chatStatus >= 400) return res.end(JSON.stringify({ success: false, message: "upstream detail" }));
        return res.end(JSON.stringify({ success: true, data: { _id: "msg1", via: "agent" }, replayed: false }));
      }
      if (p === "/api/documents/notes") {
        res.statusCode = noteStatus;
        if (noteStatus >= 400) return res.end(JSON.stringify({ success: false }));
        return res.end(JSON.stringify({ success: true, data: { _id: "note1", fileType: "note" } }));
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ success: false }));
    });
  });
  process.env.WORKSPACE_SERVICE_URL = stub.url;
  process.env.TASK_SERVICE_URL = stub.url;
  process.env.DOCUMENT_SERVICE_URL = stub.url;
  process.env.CHAT_SERVICE_URL = stub.url;

  ({ AgentRun } = await import("../services/ai-service/src/models/AgentRun"));
  agent = await import("../services/ai-service/src/agent/agent.service");
  agent.agentLlm.complete = async () => {
    const next = script.shift();
    if (!next) throw new Error("test: the fake LLM script ran out");
    return next();
  };

  const { default: aiRoutes } = await import("../services/ai-service/src/routes/ai.routes");
  const { errorMiddleware } = await import("../packages/shared/errors/error.middleware");
  const mini = express();
  mini.use(express.json());
  mini.use("/api/ai", aiRoutes);
  mini.use(errorMiddleware);
  aiApp = await listen(mini);
});

after(async () => {
  await aiApp?.close();
  await stub?.close();
  await db?.cleanup();
  if (tmpDir) {
    process.chdir(startDir);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

beforeEach(async () => {
  if (mongoSkip) return;
  isMember = true;
  taskStatus = 201;
  noteStatus = 201;
  taskDelayMs = 0;
  chatStatus = 201;
  received = [];
  script = [];
  await AgentRun.deleteMany({});
});

infraDescribe("Phase 5 PR 2: approving an agent run's proposed changes", mongoSkip, () => {
  test("approve all: one bulk task request (importKey from the run) and one note, with the user's own token", async () => {
    const run = await seedRun();
    const res = await post(`/agent/runs/${run._id}/approve`);
    assert.strictEqual(res.status, 200);
    const { data } = await res.json();
    assert.strictEqual(data.status, "approved");
    assert.deepStrictEqual(data.actions.map((a: any) => [a.actionId, a.status, a.resultId]), [
      ["a1", "done", "task0"],
      ["a2", "done", "task1"],
      ["a3", "done", "note1"],
    ]);

    assert.strictEqual(received.length, 2);
    const bulk = received[0];
    assert.strictEqual(bulk.auth, `Bearer ${TOKEN}`);
    assert.strictEqual(bulk.body.importKey, `agent-run:${run._id}`);
    assert.deepStrictEqual(bulk.body.tasks, [
      { boardId: BOARD, title: "First", priority: "high", assigneeId: null, dueDate: "2026-12-20T00:00:00.000Z" },
      { boardId: BOARD, title: "Second", priority: "high", assigneeId: null, dueDate: "2026-12-20T00:00:00.000Z" },
    ]);
    const note = received[1];
    assert.strictEqual(note.auth, `Bearer ${TOKEN}`);
    assert.deepStrictEqual(note.body, { workspaceId: WS, title: "Summary", content: "# Findings\n\nText.", noteType: "literature_review" });

    const stored = await AgentRun.findById(run._id).lean();
    assert.strictEqual(stored.status, "approved");
    assert.ok(stored.decidedAt);
    assert.deepStrictEqual(stored.actions.map((a: any) => a.status), ["done", "done", "done"]);
  });

  test("approve a subset: only the selected actions run, the rest are rejected", async () => {
    const run = await seedRun();
    const res = await post(`/agent/runs/${run._id}/approve`, { actionIds: ["a3"] });
    const { data } = await res.json();
    assert.deepStrictEqual(data.actions.map((a: any) => a.status), ["rejected", "rejected", "done"]);
    assert.deepStrictEqual(received.map((r) => r.path), ["/api/documents/notes"]);
  });

  test("single use: a second approval is 409 and changes nothing", async () => {
    const run = await seedRun();
    assert.strictEqual((await post(`/agent/runs/${run._id}/approve`)).status, 200);
    received = [];
    const again = await post(`/agent/runs/${run._id}/approve`);
    assert.strictEqual(again.status, 409);
    assert.match((await again.json()).message, /already approved or rejected/);
    assert.strictEqual(received.length, 0);
    assert.strictEqual((await post(`/agent/runs/${run._id}/reject`)).status, 409);
  });

  test("concurrent approvals: exactly one succeeds, the changes are made once", async () => {
    const run = await seedRun();
    taskDelayMs = 300;
    const statuses = (await Promise.all(Array.from({ length: 6 }, () => post(`/agent/runs/${run._id}/approve`)))).map((r) => r.status);
    assert.deepStrictEqual(statuses.filter((s) => s === 200).length, 1, statuses.join(","));
    assert.ok(statuses.every((s) => s === 200 || s === 409), statuses.join(","));
    assert.strictEqual(received.filter((r) => r.path.endsWith("/tasks/bulk")).length, 1);
    assert.strictEqual(received.filter((r) => r.path === "/api/documents/notes").length, 1);
  });

  test("another user's run is 'not found'; nothing runs and the run is unchanged", async () => {
    const run = await seedRun();
    const res = await post(`/agent/runs/${run._id}/approve`, {}, sign(OTHER));
    assert.strictEqual(res.status, 404);
    assert.strictEqual((await post(`/agent/runs/${run._id}/reject`, {}, sign(OTHER))).status, 404);
    assert.strictEqual(received.length, 0);
    assert.strictEqual((await AgentRun.findById(run._id).lean()).status, "awaiting_approval");
  });

  test("a user who is no longer a member cannot approve (403); nothing runs", async () => {
    const run = await seedRun();
    isMember = false;
    assert.strictEqual((await post(`/agent/runs/${run._id}/approve`)).status, 403);
    assert.strictEqual(received.length, 0);
    assert.strictEqual((await AgentRun.findById(run._id).lean()).status, "awaiting_approval");
  });

  test("expired proposals: 410, the run and its actions are marked expired, nothing runs", async () => {
    const run = await seedRun({ expiresAt: new Date(Date.now() - 1000) });
    const res = await post(`/agent/runs/${run._id}/approve`);
    assert.strictEqual(res.status, 410);
    assert.match((await res.json()).message, /expired/);
    const stored = await AgentRun.findById(run._id).lean();
    assert.strictEqual(stored.status, "expired");
    assert.ok(stored.actions.every((a: any) => a.status === "expired"));
    assert.strictEqual(received.length, 0);
    assert.strictEqual((await post(`/agent/runs/${run._id}/reject`)).status, 410);
  });

  test("reject: nothing runs; approving afterwards is 409", async () => {
    const run = await seedRun();
    const res = await post(`/agent/runs/${run._id}/reject`);
    assert.strictEqual(res.status, 200);
    const { data } = await res.json();
    assert.strictEqual(data.status, "rejected");
    assert.ok(data.actions.every((a: any) => a.status === "rejected"));
    assert.strictEqual((await post(`/agent/runs/${run._id}/approve`)).status, 409);
    assert.strictEqual(received.length, 0);
  });

  test("chat message (Phase 7): posted once as the user, with a clientMessageId fixed by the run and action", async () => {
    const run = await seedRun({ actions: [chatAction("a1"), taskAction("a2", "Follow up")] });
    const res = await post(`/agent/runs/${run._id}/approve`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.data.status, "approved");
    const posted = received.filter((r) => r.path.startsWith("/api/chat/"));
    assert.strictEqual(posted.length, 1);
    assert.strictEqual(posted[0].path, `/api/chat/workspaces/${WS}/channels/${CHANNEL}/messages`);
    assert.strictEqual(posted[0].auth, `Bearer ${TOKEN}`);
    assert.deepStrictEqual(posted[0].body, { body: "The draft is ready", clientMessageId: `agent:${run._id}:a1` });
    const action = body.data.actions.find((a: any) => a.actionId === "a1");
    assert.deepStrictEqual([action.status, action.resultId, action.error], ["done", "msg1", null]);
  });

  test("chat message refused (archived since, or the user left the group): that action fails with a clear reason; the rest still run", async () => {
    for (const [status, reason] of [
      [409, /archived/],
      [404, /no longer exists, or the user is no longer in it/],
    ] as const) {
      received = [];
      chatStatus = status;
      const run = await seedRun({ actions: [chatAction("a1"), noteAction("a2")] });
      const body = await (await post(`/agent/runs/${run._id}/approve`)).json();
      assert.strictEqual(body.data.status, "partially_failed");
      const [chat, note] = body.data.actions;
      assert.strictEqual(chat.status, "failed");
      assert.match(chat.error, reason);
      assert.doesNotMatch(chat.error, /upstream detail/);
      assert.strictEqual(note.status, "done");
    }
  });

  test("a failed task request: task actions failed with a fixed message, the note still made: partially_failed", async () => {
    const run = await seedRun();
    taskStatus = 403;
    const { data } = await (await post(`/agent/runs/${run._id}/approve`)).json();
    assert.strictEqual(data.status, "partially_failed");
    assert.deepStrictEqual(data.actions.map((a: any) => a.status), ["failed", "failed", "done"]);
    assert.strictEqual(data.actions[0].error, "Access denied for this workspace or item.");
    assert.doesNotMatch(JSON.stringify(data), /sk-live/);
    assert.strictEqual((await AgentRun.findById(run._id).lean()).status, "partially_failed");
  });

  test("invalid input: malformed run id 404, unknown or malformed action ids 400, nothing to approve 409", async () => {
    assert.strictEqual((await post("/agent/runs/not-an-id/approve")).status, 404);
    assert.strictEqual((await post(`/agent/runs/${id()}/approve`)).status, 404);
    const run = await seedRun();
    assert.strictEqual((await post(`/agent/runs/${run._id}/approve`, { actionIds: ["a9"] })).status, 400);
    assert.strictEqual((await post(`/agent/runs/${run._id}/approve`, { actionIds: ["$where"] })).status, 400);
    assert.strictEqual((await post(`/agent/runs/${run._id}/approve`, { actionIds: [] })).status, 400);
    assert.strictEqual((await AgentRun.findById(run._id).lean()).status, "awaiting_approval");
    const plain = await seedRun({ status: "completed", actions: [], expiresAt: null });
    assert.strictEqual((await post(`/agent/runs/${plain._id}/approve`)).status, 409);
    assert.strictEqual(received.length, 0);
  });

  test("end to end: a run that proposes changes streams approval_required, stores them, and they can be approved", async () => {
    const call = (cid: string, name: string, args: unknown) => ({ id: cid, type: "function", function: { name, arguments: JSON.stringify(args) } });
    script = [
      () => ({ choices: [{ message: { role: "assistant", content: null, tool_calls: [call("c1", "create_task", { title: "Write methods" }), call("c2", "create_document", { title: "Plan", content: "# Plan", note_type: "report_section" })] } }] }),
      () => ({ choices: [{ message: { role: "assistant", content: "I proposed a task and a note; please approve them." } }] }),
    ];
    const res = await post("/agent", { workspaceId: WS, instruction: "Plan the methods section" });
    const raw = await res.text();
    const events = raw
      .split("\n\n")
      .filter((b) => b.startsWith("event: "))
      .map((b) => ({ event: b.split("\n")[0].slice(7), data: JSON.parse(b.split("\n")[1].slice(6)) }));
    assert.deepStrictEqual(events.map((e) => e.event), ["step", "step_result", "step", "step_result", "answer", "approval_required", "done"]);
    const approval = events[5].data;
    assert.deepStrictEqual(approval.actions.map((a: any) => [a.actionId, a.type]), [["a1", "create_task"], ["a2", "create_document"]]);
    const ttl = Date.parse(approval.expiresAt) - Date.now();
    assert.ok(ttl > 9 * 60 * 1000 && ttl <= 10 * 60 * 1000, `ttl ${ttl}`);
    assert.deepStrictEqual(events[6].data, { runId: approval.runId, status: "awaiting_approval" });
    assert.strictEqual(received.length, 0, "nothing was written during the run");

    const stored = await AgentRun.findById(approval.runId).lean();
    assert.strictEqual(stored.status, "awaiting_approval");
    assert.strictEqual(stored.actions[1].args.noteType, "report_section");

    const done = await (await post(`/agent/runs/${approval.runId}/approve`)).json();
    assert.strictEqual(done.data.status, "approved");
    assert.deepStrictEqual(received.map((r) => r.path), [`/api/tasks/workspaces/${WS}/tasks/bulk`, "/api/documents/notes"]);
  });

  test("PR 3 history: no action arguments or owner id; a run past its deadline reads as expired without being rewritten", async () => {
    await AgentRun.deleteMany({});
    const overdue = await seedRun({ expiresAt: new Date(Date.now() - 1000) });
    await seedRun({ instruction: "Pending" });
    const res = await fetch(`${aiApp!.url}/api/ai/agent/runs/workspace/${WS}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    assert.strictEqual(res.status, 200);
    const { data } = await res.json();
    assert.strictEqual(data.length, 2);
    for (const run of data) {
      assert.ok(!("userId" in run), "owner id");
      for (const action of run.actions) {
        assert.ok(!("args" in action), "action arguments");
        assert.ok(action.preview, "the preview still describes the change");
      }
    }
    const [pending, expired] = data;
    assert.strictEqual(pending.status, "awaiting_approval");
    assert.strictEqual(expired._id, overdue._id.toString());
    assert.strictEqual(expired.status, "expired");
    assert.ok(expired.actions.every((a: any) => a.status === "expired"));
    const stored = await AgentRun.findById(overdue._id).lean();
    assert.strictEqual(stored.status, "awaiting_approval", "reading the history writes nothing");
    assert.ok(stored.actions[0].args.title, "the stored arguments are kept for approval");
  });
});
