import assert from "node:assert";
import { test, describe, before, after, beforeEach } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import { setTestSecrets, listen } from "./helpers/test-env";

/*
 * Phase 5, PR 1: POST /api/ai/agent (SSE) and GET /api/ai/agent/runs/workspace/:id.
 *
 * REAL ai routes, validation, authentication, controller and agent loop.
 * Stubbed: the LLM (scripted fake on agentLlm.complete), workspace-service
 * (membership + members), task-service, and the AgentRun model's create/find
 * (records calls; no MongoDB). No provider call.
 */

setTestSecrets();
process.env.REDIS_URL = "redis://127.0.0.1:6599";
process.env.VOYAGE_API_KEY ||= "test-voyage-key";
process.env.PINECONE_API_KEY ||= "test-pinecone-key";
process.env.PINECONE_INDEX ||= "test-index";
process.env.XAI_API_KEY ||= "gsk_test_key_for_unit_tests";

const WS = "665f1c2b9d3e4a00aaaa0601";
const USER = "665f1c2b9d3e4a00bbbb0601";
const token = jwt.sign({ userId: USER }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256", expiresIn: "5m" });

let aiApp: { url: string; close: () => Promise<void> };
let stub: { url: string; close: () => Promise<void> };
let isMember = true;
let script: Array<(params: any, opts: any) => any> = [];
let llmCalls = 0;
let saved: any[] = [];
let findFilters: any[] = [];
let listProjections: string[] = [];
let listRows: any[] = [{ _id: "665f1c2b9d3e4a00eeee0601", instruction: "x", createdAt: new Date() }];

const reply = (message: Record<string, unknown>) => () => ({ choices: [{ message: { role: "assistant", ...message } }] });
const toolCall = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });

const parseSse = (raw: string) =>
  raw
    .split("\n\n")
    .filter((block) => block.startsWith("event: "))
    .map((block) => {
      const [eventLine, dataLine] = block.split("\n");
      return { event: eventLine.slice("event: ".length), data: JSON.parse(dataLine.slice("data: ".length)) };
    });

const runAgentRequest = (body: unknown, auth: string | null = `Bearer ${token}`, signal?: AbortSignal) =>
  fetch(`${aiApp.url}/api/ai/agent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify(body),
    signal,
  });

before(async () => {
  stub = await listen((req, res) => {
    res.setHeader("Content-Type", "application/json");
    const path = req.url ?? "";
    if (path === `/api/workspaces/${WS}/membership`) {
      return res.end(JSON.stringify({ success: true, data: { isMember, isOwner: false } }));
    }
    if (path === `/api/workspaces/${WS}`) return res.end(JSON.stringify({ success: true, data: { name: "Lab" } }));
    if (path.startsWith(`/api/tasks/workspaces/${WS}/tasks`)) {
      return res.end(JSON.stringify({ success: true, data: [{ _id: "t1", title: "Write intro", status: "todo", priority: "high", assigneeId: null, dueDate: null }] }));
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ success: false }));
  });
  process.env.WORKSPACE_SERVICE_URL = stub.url;
  process.env.TASK_SERVICE_URL = stub.url;
  process.env.DOCUMENT_SERVICE_URL = stub.url;

  const { AgentRun } = await import("../services/ai-service/src/models/AgentRun");
  (AgentRun as any).create = async (doc: unknown) => {
    saved.push(doc);
    return { _id: { toString: () => "665f1c2b9d3e4a00eeee0601" } };
  };
  (AgentRun as any).find = (filter: unknown) => {
    findFilters.push(filter);
    const chain = {
      select: (projection: string) => {
        listProjections.push(projection);
        return chain;
      },
      sort: () => chain,
      limit: () => chain,
      lean: async () => listRows,
    };
    return chain;
  };

  const agent = await import("../services/ai-service/src/agent/agent.service");
  agent.agentLlm.complete = async (params: any, opts: any) => {
    llmCalls++;
    const next = script.shift();
    if (!next) throw new Error("test: the fake LLM script ran out");
    return next(params, opts);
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
});

beforeEach(() => {
  isMember = true;
  script = [];
  llmCalls = 0;
  saved = [];
  findFilters = [];
  listProjections = [];
  listRows = [{ _id: "665f1c2b9d3e4a00eeee0601", instruction: "x", createdAt: new Date() }];
});

describe("POST /api/ai/agent: validation and access", () => {
  test("401 without a token", async () => {
    const res = await runAgentRequest({ workspaceId: WS, instruction: "List tasks" }, null);
    assert.strictEqual(res.status, 401);
    assert.strictEqual(llmCalls, 0);
  });

  test("400 for a missing, too short or too long instruction, or an invalid workspace id", async () => {
    for (const body of [
      { workspaceId: WS },
      { workspaceId: WS, instruction: "  " },
      { workspaceId: WS, instruction: "x".repeat(2001) },
      { workspaceId: "not-an-id", instruction: "List tasks" },
    ]) {
      const res = await runAgentRequest(body);
      assert.strictEqual(res.status, 400, JSON.stringify(body).slice(0, 80));
    }
    assert.strictEqual(llmCalls, 0);
  });

  test("403 for a non-member; the LLM is never called and nothing is stored", async () => {
    isMember = false;
    const res = await runAgentRequest({ workspaceId: WS, instruction: "List tasks" });
    assert.strictEqual(res.status, 403);
    assert.strictEqual(llmCalls, 0);
    assert.strictEqual(saved.length, 0);
  });
});

describe("POST /api/ai/agent: membership check unavailable", () => {
  test("workspace-service down: 503 JSON before any stream, no LLM call, nothing stored", async () => {
    const saved_ = process.env.WORKSPACE_SERVICE_URL;
    process.env.WORKSPACE_SERVICE_URL = "http://127.0.0.1:9";
    try {
      const res = await runAgentRequest({ workspaceId: WS, instruction: "List tasks" });
      assert.strictEqual(res.status, 503);
      assert.match(res.headers.get("content-type") ?? "", /application\/json/);
      assert.strictEqual(llmCalls, 0);
      assert.strictEqual(saved.length, 0);
    } finally {
      process.env.WORKSPACE_SERVICE_URL = saved_;
    }
  });
});

describe("POST /api/ai/agent: the event stream", () => {
  test("streams step, step_result, answer, done; stores the run with step summaries only", async () => {
    script = [reply({ content: null, tool_calls: [toolCall("c1", "list_tasks", {})] }), reply({ content: "You have one task: Write intro." })];
    const res = await runAgentRequest({ workspaceId: WS, instruction: "  What tasks do we have?  " });
    assert.strictEqual(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    const events = parseSse(await res.text());
    assert.deepStrictEqual(events.map((e) => e.event), ["step", "step_result", "answer", "done"]);
    assert.deepStrictEqual(events[3].data, { runId: "665f1c2b9d3e4a00eeee0601", status: "completed" });

    assert.strictEqual(saved.length, 1);
    const run = saved[0];
    assert.strictEqual(run.workspaceId, WS);
    assert.strictEqual(run.userId, USER);
    assert.strictEqual(run.instruction, "What tasks do we have?", "trimmed instruction stored");
    assert.strictEqual(run.status, "completed");
    assert.strictEqual(run.answer, "You have one task: Write intro.");
    assert.deepStrictEqual(Object.keys(run.steps[0]).sort(), ["durationMs", "index", "input", "ok", "summary", "tool"]);
  });

  test("an LLM failure: error event with a fixed message, then done with status failed; the failed run is stored", async () => {
    script = [() => { throw new Error("upstream exploded with secret sk-live-abcdefghijklmnop"); }];
    const res = await runAgentRequest({ workspaceId: WS, instruction: "List tasks" });
    const raw = await res.text();
    const events = parseSse(raw);
    assert.deepStrictEqual(events.map((e) => e.event), ["error", "done"]);
    assert.strictEqual(events[0].data.code, "LLM_UNAVAILABLE");
    assert.doesNotMatch(raw, /sk-live|exploded/);
    assert.strictEqual(saved[0].status, "failed");
    assert.strictEqual(saved[0].errorCode, "LLM_UNAVAILABLE");
  });

  test("a client that disconnects mid-run gets nothing stored", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    script = [
      async (_p: any, opts: { signal: AbortSignal }) => {
        release();
        await new Promise((resolve, reject) => {
          opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
          setTimeout(resolve, 3000);
        });
        return { choices: [{ message: { role: "assistant", content: "too late" } }] };
      },
    ];
    const client = new AbortController();
    const pending = runAgentRequest({ workspaceId: WS, instruction: "List tasks" }, `Bearer ${token}`, client.signal).catch(() => null);
    await gate;
    client.abort();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.strictEqual(saved.length, 0, "an abandoned run was stored");
  });
});

describe("GET /api/ai/agent/runs/workspace/:workspaceId", () => {
  test("lists only the caller's own runs in that workspace (private history)", async () => {
    const res = await fetch(`${aiApp.url}/api/ai/agent/runs/workspace/${WS}?limit=5`, { headers: { Authorization: `Bearer ${token}` } });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.success, true);
    assert.ok(Array.isArray(body.data));
    assert.ok(body.meta);
    assert.strictEqual(findFilters.length, 1);
    assert.strictEqual(findFilters[0].workspaceId, WS);
    assert.strictEqual(findFilters[0].userId, USER);
  });

  test("paging: limit above 100 is capped, an invalid limit or cursor is 400", async () => {
    const ok = await fetch(`${aiApp.url}/api/ai/agent/runs/workspace/${WS}?limit=500`, { headers: { Authorization: `Bearer ${token}` } });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual((await ok.json()).meta.limit, 100);
    for (const query of ["limit=0", "limit=abc", "cursor=%24%24bad"]) {
      const res = await fetch(`${aiApp.url}/api/ai/agent/runs/workspace/${WS}?${query}`, { headers: { Authorization: `Bearer ${token}` } });
      assert.strictEqual(res.status, 400, query);
    }
  });

  test("400 for an invalid workspace id", async () => {
    const res = await fetch(`${aiApp.url}/api/ai/agent/runs/workspace/not-an-id`, { headers: { Authorization: `Bearer ${token}` } });
    assert.strictEqual(res.status, 400);
    assert.strictEqual(findFilters.length, 0);
  });

  test("PR 3: the history never loads action arguments or the owner id (a proposed note can be 50,000 characters)", async () => {
    const res = await fetch(`${aiApp.url}/api/ai/agent/runs/workspace/${WS}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(listProjections.length, 1);
    const excluded = listProjections[0].split(/\s+/);
    for (const field of ["-actions.args", "-userId"]) assert.ok(excluded.includes(field), field);
  });

  test("PR 3: a run past its approval deadline is listed as expired with its proposed actions; others are unchanged", async () => {
    const past = new Date(Date.now() - 1000);
    const future = new Date(Date.now() + 60_000);
    const action = (actionId: string, status: string) => ({ actionId, type: "create_task", preview: "p", warnings: [], status, resultId: null, error: null });
    listRows = [
      { _id: "665f1c2b9d3e4a00eeee0611", status: "awaiting_approval", expiresAt: past, actions: [action("a1", "proposed"), action("a2", "proposed")], createdAt: new Date() },
      { _id: "665f1c2b9d3e4a00eeee0612", status: "awaiting_approval", expiresAt: future, actions: [action("a1", "proposed")], createdAt: new Date(Date.now() - 1) },
      { _id: "665f1c2b9d3e4a00eeee0613", status: "approved", expiresAt: past, actions: [action("a1", "done")], createdAt: new Date(Date.now() - 2) },
    ];
    const res = await fetch(`${aiApp.url}/api/ai/agent/runs/workspace/${WS}`, { headers: { Authorization: `Bearer ${token}` } });
    const { data } = await res.json();
    assert.strictEqual(data[0].status, "expired");
    assert.deepStrictEqual(data[0].actions.map((a: any) => a.status), ["expired", "expired"]);
    assert.strictEqual(data[1].status, "awaiting_approval", "still within its deadline");
    assert.strictEqual(data[1].actions[0].status, "proposed");
    assert.strictEqual(data[2].status, "approved", "a decided run keeps its status");
    assert.strictEqual(data[2].actions[0].status, "done");
  });

  test("every listed step has an input object, also when MongoDB dropped an empty one (a past run used to crash the page)", async () => {
    listRows = [
      {
        _id: "665f1c2b9d3e4a00eeee0621",
        status: "approved",
        steps: [
          { index: 1, tool: "list_boards", ok: true, summary: "1 board(s)", durationMs: 50 },
          { index: 2, tool: "search_knowledge_base", input: { query: "x" }, ok: true, summary: "s", durationMs: 5 },
        ],
        actions: [],
        createdAt: new Date(),
      },
    ];
    const res = await fetch(`${aiApp.url}/api/ai/agent/runs/workspace/${WS}`, { headers: { Authorization: `Bearer ${token}` } });
    const { data } = await res.json();
    assert.deepStrictEqual(data[0].steps.map((s: any) => s.input), [{}, { query: "x" }]);
  });

  test("403 for a non-member; the history is not read", async () => {
    isMember = false;
    const res = await fetch(`${aiApp.url}/api/ai/agent/runs/workspace/${WS}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.strictEqual(res.status, 403);
    assert.strictEqual(findFilters.length, 0);
  });
});
