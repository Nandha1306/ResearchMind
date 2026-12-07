import assert from "node:assert";
import { test, describe } from "node:test";
import "./helpers/test-env"; // dead-port REDIS_URL/MONGO_URI defaults before any service code
import {
  AgentStreamParser,
  applyAgentEvent,
  applyDecision,
  approvalMsLeft,
  canDecide,
  describeStepInput,
  emptyRunView,
  expireApproval,
  formatCountdown,
  readAgentStream,
  storedErrorMessage,
  toolLabel,
  viewFromRecord,
  type AgentRunView,
} from "../frontend/src/utils/agent-stream.ts";
import type { AgentRunRecord, AgentStreamEvent } from "../frontend/src/types/agent.types.ts";

/*
 * Phase 5, PR 3: the Agent page's stream reader and state (pure logic, no
 * React). The wire format is the one ai-service's agent controller writes
 * (`event: <name>\ndata: <json>\n\n`, `: ping` heartbeats).
 */

// The parity tests load ai-service modules, which need these set (never used: no provider call).
process.env.VOYAGE_API_KEY ||= "test-voyage-key";
process.env.PINECONE_API_KEY ||= "test-pinecone-key";
process.env.PINECONE_INDEX ||= "test-index";
process.env.XAI_API_KEY ||= "gsk_test_key_for_unit_tests";

const encoder = new TextEncoder();
const sse =(event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

const fakeReader = (chunks: Array<string | Uint8Array>) => {
  let i = 0;
  let cancelled = false;
  const reader = {
    read: async () =>
      i < chunks.length
        ? { done: false, value: typeof chunks[i] === "string" ? encoder.encode(chunks[i++] as string) : (chunks[i++] as Uint8Array) }
        : { done: true, value: undefined },
    cancel: async () => {
      cancelled = true;
    },
  };
  return { reader: reader as unknown as ReadableStreamDefaultReader<Uint8Array>, wasCancelled: () => cancelled };
};

const readAll = async (chunks: Array<string | Uint8Array>, isCurrent?: () => boolean) => {
  const events: AgentStreamEvent[] = [];
  const { reader, wasCancelled } = fakeReader(chunks);
  const outcome = await readAgentStream(reader, (e) => events.push(e), isCurrent);
  return { outcome, events, wasCancelled };
};

const fold = (events: AgentStreamEvent[], start: AgentRunView = emptyRunView("Plan")) => events.reduce(applyAgentEvent, start);

const FULL_RUN = [
  sse("step", { index: 1, tool: "list_tasks", input: { due_within_days: 7 } }),
  ": ping\n\n",
  sse("step_result", { index: 1, ok: true, summary: "3 tasks", durationMs: 120 }),
  sse("step", { index: 2, tool: "create_task", input: { title: "Review" } }),
  sse("step_result", { index: 2, ok: true, summary: 'Proposed: Create task "Review"', durationMs: 40 }),
  sse("answer", { text: "Three tasks are due.", limitReached: false }),
  sse("approval_required", {
    runId: "665f1c2b9d3e4a00eeee0601",
    expiresAt: "2026-12-02T12:10:00.000Z",
    actions: [{ actionId: "a1", type: "create_task", preview: 'Create task "Review"', warnings: ["No member matches"] }],
  }),
  sse("done", { runId: "665f1c2b9d3e4a00eeee0601", status: "awaiting_approval" }),
];

describe("readAgentStream (frontend/src/utils/agent-stream.ts)", () => {
  test("a complete run: every event in order, heartbeats ignored, outcome done, connection released", async () => {
    const { outcome, events, wasCancelled } = await readAll([FULL_RUN.join("")]);
    assert.deepStrictEqual(outcome, { kind: "done" });
    assert.deepStrictEqual(events.map((e) => e.type), ["step", "step_result", "step", "step_result", "answer", "approval_required", "done"]);
    assert.ok(wasCancelled(), "the reader is released after done");
  });

  test("chunk boundaries anywhere (one byte at a time, inside a multi-byte character) give the same events", async () => {
    const text = FULL_RUN.join("").replace("Three tasks", "மூன்று tasks");
    const bytes = encoder.encode(text);
    const oneByOne = Array.from(bytes, (b) => new Uint8Array([b]));
    const whole = await readAll([text]);
    const split = await readAll(oneByOne);
    assert.deepStrictEqual(split.events, whole.events);
    assert.strictEqual((split.events[4] as any).text, "மூன்று tasks are due.");
  });

  test("CRLF framing and a final event without a trailing blank line are parsed", async () => {
    const crlf = sse("answer", { text: "Hi", limitReached: true }).replace(/\n/g, "\r\n");
    const last = `event: done\ndata: ${JSON.stringify({ runId: null, status: "failed" })}`;
    const { outcome, events } = await readAll([crlf, last]);
    assert.deepStrictEqual(events, [
      { type: "answer", text: "Hi", limitReached: true },
      { type: "done", runId: null, status: "failed" },
    ]);
    assert.deepStrictEqual(outcome, { kind: "done" });
  });

  test("nothing after done is delivered", async () => {
    const { events } = await readAll([sse("done", { runId: "r", status: "completed" }), sse("answer", { text: "late", limitReached: false })]);
    assert.deepStrictEqual(events.map((e) => e.type), ["done"]);
  });

  test("a stream that closes without done is incomplete (an error event alone does not finish it)", async () => {
    const { outcome, events } = await readAll([sse("step", { index: 1, tool: "list_tasks", input: {} }), sse("error", { code: "AGENT_FAILED", message: "x" })]);
    assert.deepStrictEqual(outcome, { kind: "incomplete" });
    assert.deepStrictEqual(events.map((e) => e.type), ["step", "error"]);
  });

  test("a superseded run stops at once: null, the reader is cancelled, nothing more is delivered", async () => {
    let current = true;
    const events: AgentStreamEvent[] = [];
    const { reader, wasCancelled } = fakeReader([sse("step", { index: 1, tool: "t", input: {} }), sse("answer", { text: "x", limitReached: false })]);
    const outcome = await readAgentStream(
      reader,
      (e) => {
        events.push(e);
        current = false;
      },
      () => current
    );
    assert.strictEqual(outcome, null);
    assert.strictEqual(events.length, 1);
    assert.ok(wasCancelled());
  });

  test("malformed JSON, unknown events and an approval without a run id are skipped; payload fields are type-checked", () => {
    const parser = new AgentStreamParser();
    const events = parser.push(
      "event: step\ndata: {not json\n\n" +
        sse("mystery", { a: 1 }) +
        sse("approval_required", { runId: "", actions: [] }) +
        sse("step_result", { index: "1", ok: "yes", summary: 5, durationMs: null })
    );
    assert.deepStrictEqual(events, [{ type: "step_result", index: 0, ok: false, summary: "", durationMs: 0 }]);
  });
});

describe("the Agent page state", () => {
  test("a full run folds into steps (running, then finished), the answer, proposals and the final status", () => {
    const parser = new AgentStreamParser();
    const events = parser.push(FULL_RUN.join(""));
    const midway = fold(events.slice(0, 3));
    assert.deepStrictEqual(midway.steps.map((s) => [s.index, s.ok]), [[1, true], [2, null]], "step 2 is still running");

    const view = fold(events);
    assert.strictEqual(view.answer, "Three tasks are due.");
    assert.deepStrictEqual(view.steps.map((s) => [s.tool, s.ok, s.durationMs]), [["list_tasks", true, 120], ["create_task", true, 40]]);
    assert.strictEqual(view.approval?.runId, "665f1c2b9d3e4a00eeee0601");
    assert.deepStrictEqual(view.approval?.actions[0], {
      actionId: "a1",
      type: "create_task",
      preview: 'Create task "Review"',
      warnings: ["No member matches"],
      status: "proposed",
      resultId: null,
      error: null,
    });
    assert.strictEqual(view.status, "awaiting_approval");
    assert.ok(view.finished);
    assert.strictEqual(applyAgentEvent(view, { type: "answer", text: "late", limitReached: false }), view, "events after done change nothing");
  });

  test("a step_result without its step still appears; steps stay in index order", () => {
    const view = fold([
      { type: "step_result", index: 2, ok: false, summary: "failed", durationMs: 5 },
      { type: "step", index: 1, tool: "list_tasks", input: {} },
    ]);
    assert.deepStrictEqual(view.steps.map((s) => [s.index, s.ok]), [[1, null], [2, false]]);
  });

  test("decisions: only while awaiting, before the deadline, with something proposed", () => {
    const view = fold(new AgentStreamParser().push(FULL_RUN.join("")));
    const before = Date.parse("2026-12-02T12:05:00.000Z");
    const after = Date.parse("2026-12-02T12:10:00.001Z");
    assert.strictEqual(canDecide(view, before), true);
    assert.strictEqual(canDecide(view, after), false, "past the deadline");
    assert.strictEqual(approvalMsLeft(view.approval, before), 5 * 60 * 1000);
    assert.strictEqual(approvalMsLeft(view.approval, after), 0);
    assert.strictEqual(canDecide({ ...view, finished: false }, before), false, "not while the run is streaming");
    assert.strictEqual(canDecide(expireApproval(view), before), false, "expired");
  });

  test("applyDecision merges per-action outcomes; expireApproval only touches proposed actions", () => {
    const base = fold(new AgentStreamParser().push(FULL_RUN.join("")));
    const two: AgentRunView = {
      ...base,
      approval: {
        ...base.approval!,
        actions: [...base.approval!.actions, { ...base.approval!.actions[0], actionId: "a2", type: "create_document" }],
      },
    };
    const decided = applyDecision(two, {
      runId: "665f1c2b9d3e4a00eeee0601",
      status: "partially_failed",
      actions: [
        { actionId: "a1", type: "create_task", preview: "", status: "done", resultId: "t1", error: null },
        { actionId: "a2", type: "create_document", preview: "", status: "failed", resultId: null, error: "The note could not be saved." },
      ],
    });
    assert.strictEqual(decided.status, "partially_failed");
    assert.deepStrictEqual(decided.approval!.actions.map((a) => [a.status, a.resultId, a.error]), [["done", "t1", null], ["failed", null, "The note could not be saved."]]);
    assert.strictEqual(applyDecision(two, { runId: "other", status: "approved", actions: [] }), two, "another run's result is ignored");

    const partly = applyDecision(two, { runId: "665f1c2b9d3e4a00eeee0601", status: "awaiting_approval", actions: [{ actionId: "a1", type: "create_task", preview: "", status: "done", resultId: "t1", error: null }] });
    assert.deepStrictEqual(expireApproval(partly).approval!.actions.map((a) => a.status), ["done", "expired"]);
  });

  test("a stored run opens with its steps, answer, proposals and a fixed message for its failure", () => {
    const record: AgentRunRecord = {
      _id: "r1",
      workspaceId: "w",
      instruction: "Plan",
      answer: "",
      status: "failed",
      errorCode: "AGENT_TIMEOUT",
      steps: [{ index: 1, tool: "list_tasks", input: {}, ok: true, summary: "2 tasks", durationMs: 10 }],
      actions: [],
      expiresAt: null,
      decidedAt: null,
      rounds: 2,
      aiModel: "m",
      durationMs: 100,
      createdAt: "2026-12-02T12:00:00.000Z",
    };
    const view = viewFromRecord(record);
    assert.ok(view.finished);
    assert.strictEqual(view.approval, null);
    assert.strictEqual(view.error?.message, storedErrorMessage("AGENT_TIMEOUT"));
    const withActions = viewFromRecord({
      ...record,
      status: "awaiting_approval",
      errorCode: null,
      expiresAt: "2026-12-02T12:10:00.000Z",
      actions: [{ actionId: "a1", type: "create_document", preview: "Save note", warnings: [], status: "proposed", resultId: null, error: null }],
    });
    assert.strictEqual(withActions.approval?.runId, "r1");
    assert.strictEqual(canDecide(withActions, Date.parse("2026-12-02T12:01:00.000Z")), true, "a pending run can be approved from the history");

    // A stored step without `input` (MongoDB drops empty objects) used to crash the page.
    const withoutInput = viewFromRecord({
      ...record,
      steps: [{ index: 1, tool: "list_boards", ok: true, summary: "1 board(s)", durationMs: 50 } as any],
    });
    assert.deepStrictEqual(withoutInput.steps[0].input, {});
    assert.deepStrictEqual(describeStepInput(undefined), []);
    assert.deepStrictEqual(describeStepInput(null), []);
  });

  test("Phase 7: a proposed chat message keeps its type in approval_required", async () => {
    const { events } = await readAll([
      sse("approval_required", {
        runId: "665f1c2b9d3e4a00eeee0602",
        expiresAt: "2026-12-07T12:10:00.000Z",
        actions: [{ actionId: "a1", type: "post_channel_message", preview: "Post in #papers: hi", warnings: [] }],
      }) + sse("done", { runId: "665f1c2b9d3e4a00eeee0602", status: "awaiting_approval" }),
    ]);
    const approval = events.find((e) => e.type === "approval_required") as any;
    assert.strictEqual(approval.actions[0].type, "post_channel_message");
    assert.strictEqual(toolLabel("post_channel_message"), "Proposed a chat message");
    assert.strictEqual(toolLabel("list_channels"), "Listed chat channels");
  });

  test("labels: known tools are named, unknown ones shown as they are; inputs become short pairs; countdown m:ss", () => {
    assert.strictEqual(toolLabel("list_tasks"), "Listed tasks");
    assert.strictEqual(toolLabel("create_document"), "Proposed a note");
    assert.strictEqual(toolLabel("new_tool"), "new_tool");
    assert.deepStrictEqual(describeStepInput({ due_within_days: 7, query: "x".repeat(100), empty: "", none: null }), [
      "due within days: 7",
      `query: ${"x".repeat(79)}…`,
    ]);
    assert.strictEqual(formatCountdown(600_000), "10:00");
    assert.strictEqual(formatCountdown(65_500), "1:06");
    assert.strictEqual(formatCountdown(-5), "0:00");
  });
});

describe("parity with ai-service", () => {
  test("stored failures show the same fixed messages the stream sends", async () => {
    const { AGENT_ERROR_MESSAGES } = await import("../services/ai-service/src/agent/agent.service");
    for (const [code, message] of Object.entries(AGENT_ERROR_MESSAGES)) {
      assert.strictEqual(storedErrorMessage(code), message, code);
    }
  });

  test("every registered tool has a readable label", async () => {
    const { AGENT_TOOLS } = await import("../services/ai-service/src/agent/tools/registry");
    for (const tool of AGENT_TOOLS) {
      assert.notStrictEqual(toolLabel(tool.name), tool.name, `${tool.name} has no label`);
    }
  });
});
