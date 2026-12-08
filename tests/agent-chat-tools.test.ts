import assert from "node:assert";
import { test, describe, before, after, beforeEach } from "node:test";
import { setTestSecrets, listen } from "./helpers/test-env";

/*
 * Phase 7, PR 5: the agent's chat tools (list_channels, post_channel_message).
 * REAL agent loop, tools and service clients; scripted LLM; one in-process
 * HTTP stub for workspace-service and chat-service. During a run nothing is
 * posted: post_channel_message only proposes (every request is a GET), never
 * offers a direct message, and turns "@Name" into a real mention only when
 * the name means exactly one person who can see the channel.
 */

setTestSecrets();
process.env.REDIS_URL = "redis://127.0.0.1:6599";
process.env.VOYAGE_API_KEY ||= "test-voyage-key";
process.env.PINECONE_API_KEY ||= "test-pinecone-key";
process.env.PINECONE_INDEX ||= "test-index";
process.env.XAI_API_KEY ||= "gsk_test_key_for_unit_tests";

const WS = "665f1c2b9d3e4a00aaaa0901";
const ME = "665f1c2b9d3e4a00bbbb0901";
const RAVI = "665f1c2b9d3e4a00bbbb0902";
const PRIYA_A = "665f1c2b9d3e4a00bbbb0903";
const PRIYA_B = "665f1c2b9d3e4a00bbbb0904";
const MEERA = "665f1c2b9d3e4a00bbbb0905";
const GENERAL = "665f1c2b9d3e4a00cccc0901";
const PAPERS = "665f1c2b9d3e4a00cccc0902";
const OLD = "665f1c2b9d3e4a00cccc0903";
const GROUP = "665f1c2b9d3e4a00cccc0904";
const DM = "665f1c2b9d3e4a00cccc0905";

const MEMBERS = [
  { userId: ME, name: "Asha Kumar" },
  { userId: RAVI, name: "Ravi Shankar" },
  { userId: PRIYA_A, name: "Priya Nair" },
  { userId: PRIYA_B, name: "Priya Das" },
  { userId: MEERA, name: "Meera Iyer" },
];
const CHANNELS = [
  { _id: GENERAL, name: "general", type: "public", description: "Workspace-wide conversation", archivedAt: null },
  { _id: PAPERS, name: "papers", type: "public", description: "Reading list", archivedAt: null },
  { _id: OLD, name: "old-stuff", type: "public", description: "", archivedAt: "2026-11-01T00:00:00.000Z" },
  { _id: GROUP, name: "design-team", type: "private", description: "", archivedAt: null, memberIds: [ME, RAVI] },
  { _id: DM, name: `dm-${ME}-${MEERA}`, type: "dm", description: "", archivedAt: null, memberIds: [ME, MEERA] },
];

let stub: { url: string; close: () => Promise<void> };
let agent: typeof import("../services/ai-service/src/agent/agent.service");
let seen: Array<{ method: string; path: string; auth?: string }> = [];
let llmCalls: any[] = [];
let script: Array<(params: any, opts: any) => any> = [];

const toolCall = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const reply = (message: Record<string, unknown>) => () => ({ choices: [{ message: { role: "assistant", ...message } }] });
const answer = (text: string) => reply({ content: text });
const calls = (...c: unknown[]) => reply({ content: null, tool_calls: c });

const runWith = async () => {
  const events: Array<{ event: string; data: any }> = [];
  const result = await agent.runAgent({
    workspaceId: WS,
    userId: ME,
    authHeader: "Bearer user-token",
    instruction: "Do it",
    emit: (event, data) => events.push({ event, data }),
    signal: new AbortController().signal,
  });
  return { result, events, results: events.filter((e) => e.event === "step_result").map((e) => e.data) };
};
const toolMessages = (callIndex: number) =>
  llmCalls[callIndex].messages.filter((m: any) => m.role === "tool").map((m: any) => m.content as string);

before(async () => {
  stub = await listen((req, res) => {
    const path = req.url ?? "";
    seen.push({ method: req.method ?? "", path, auth: req.headers.authorization });
    res.setHeader("Content-Type", "application/json");
    if (path === `/api/workspaces/${WS}`) return res.end(JSON.stringify({ success: true, data: { name: "Lab" } }));
    if (path === `/api/workspaces/${WS}/members`) return res.end(JSON.stringify({ success: true, data: MEMBERS }));
    if (path === `/api/chat/workspaces/${WS}/channels`) return res.end(JSON.stringify({ success: true, data: CHANNELS }));
    res.statusCode = 404;
    res.end(JSON.stringify({ success: false }));
  });
  process.env.WORKSPACE_SERVICE_URL = stub.url;
  process.env.CHAT_SERVICE_URL = stub.url;

  agent = await import("../services/ai-service/src/agent/agent.service");
  agent.agentLlm.complete = async (params: any) => {
    llmCalls.push(params);
    const next = script.shift();
    if (!next) throw new Error("test: the fake LLM script ran out");
    return next(params, {});
  };
});

after(async () => {
  await stub?.close();
});

beforeEach(() => {
  seen = [];
  llmCalls = [];
  script = [];
});

describe("post_channel_message: proposes, never posts", () => {
  test("finds the channel by name (# and capitals ignored), links @mentions, and only reads", async () => {
    script = [
      calls(
        toolCall("c1", "post_channel_message", {
          channel: "#Papers",
          text: "  The review draft is ready. @Ravi Shankar please check section 2, and @meera too. Mail a@b.org  ",
        })
      ),
      answer("Proposed one message."),
    ];
    const { result, results } = await runWith();
    assert.strictEqual(result.status, "completed");
    assert.deepStrictEqual(seen.filter((s) => s.method !== "GET"), [], "the loop made a non-GET request");
    assert.ok(seen.every((s) => s.auth === "Bearer user-token"), "every call is made as the user");
    assert.strictEqual(result.proposals.length, 1);
    const p = result.proposals[0];
    assert.strictEqual(p.type, "post_channel_message");
    assert.deepStrictEqual(p.args, {
      channelId: PAPERS,
      channelName: "papers",
      channelType: "public",
      body: `The review draft is ready. <@${RAVI}> please check section 2, and <@${MEERA}> too. Mail a@b.org`,
    });
    assert.deepStrictEqual(p.warnings, []);
    assert.match(p.preview, /^Post in #papers: The review draft is ready\. @Ravi Shankar please check/, "the preview shows names, not ids");
    assert.strictEqual(results[0].ok, true);
    assert.match(toolMessages(1)[0], /Not done yet/);
  });

  test("ambiguous or unknown names stay plain text, with a warning; in a private group, outsiders are not mentioned", async () => {
    script = [
      calls(
        toolCall("c1", "post_channel_message", { channel: "general", text: "@Priya and @Zed, see @Ravi." }),
        toolCall("c2", "post_channel_message", { channel: "design-team", text: "@Ravi @Meera Iyer sync at 4" })
      ),
      answer("ok"),
    ];
    const { result } = await runWith();
    const [general, group] = result.proposals;
    assert.strictEqual(general.args.body, `@Priya and @Zed, see <@${RAVI}>.`, "the sentence's full stop is kept");
    assert.deepStrictEqual(general.warnings, [
      '"@Priya" matches 2 team members, so nobody is mentioned.',
      '"@Zed" is not a team member, so it stays plain text.',
    ]);
    assert.strictEqual(group.args.channelType, "private");
    assert.strictEqual(group.args.body, `<@${RAVI}> @Meera Iyer sync at 4`);
    assert.deepStrictEqual(group.warnings, ["Meera Iyer is not in this private group, so they will not be notified."]);
    assert.match(group.preview, /^Post in design-team \(private group\): /);
  });

  test("no proposal for an unknown channel (the LLM gets the real names), an archived one, or a direct message", async () => {
    script = [
      calls(
        toolCall("c1", "post_channel_message", { channel: "paper", text: "hi" }),
        toolCall("c2", "post_channel_message", { channel: "old-stuff", text: "hi" }),
        toolCall("c3", "post_channel_message", { channel: `dm-${ME}-${MEERA}`, text: "hi" })
      ),
      answer("ok"),
    ];
    const { result, results } = await runWith();
    assert.strictEqual(result.proposals.length, 0);
    assert.deepStrictEqual(results.map((r) => r.ok), [false, false, false]);
    const [unknown, archived, dm] = toolMessages(1);
    assert.match(unknown, /No channel named \\?"paper\\?"\. Channels the user can post in: general, papers, design-team\./);
    assert.doesNotMatch(unknown, /old-stuff|dm-/, "archived channels and DMs are not offered");
    assert.match(archived, /#old-stuff is archived/);
    assert.match(dm, /Direct messages cannot be posted by the agent/);
    assert.deepStrictEqual(seen.filter((s) => s.method !== "GET"), []);
  });

  test("a message that is too long, or mentions too many people, is refused", async () => {
    script = [
      calls(
        toolCall("c1", "post_channel_message", { channel: "general", text: "x".repeat(4001) }),
        toolCall("c2", "post_channel_message", { channel: "general", text: `${"@Ravi ".repeat(3)}` })
      ),
      answer("ok"),
    ];
    const { result, results } = await runWith();
    assert.strictEqual(results[0].ok, false, "over 4000 characters: refused by the schema");
    assert.strictEqual(result.proposals.length, 1, "the same person three times is one mention");
    assert.strictEqual(result.proposals[0].args.body, `<@${RAVI}> <@${RAVI}> <@${RAVI}>`);
  });
});

describe("list_channels", () => {
  test("public channels and the user's private groups: names, types, descriptions; never DMs or ids", async () => {
    script = [calls(toolCall("c1", "list_channels", {})), answer("ok")];
    const { results } = await runWith();
    assert.strictEqual(results[0].ok, true);
    assert.strictEqual(results[0].summary, "4 channel(s)");
    const payload = toolMessages(1)[0];
    for (const name of ["general", "papers", "old-stuff", "design-team"]) assert.ok(payload.includes(`"name":"${name}"`), name);
    assert.ok(!payload.includes("dm-"), "no direct messages");
    assert.ok(!payload.includes(GENERAL) && !payload.includes(RAVI), "no ids");
    assert.match(payload, /"archived":true/);
  });

  test("the system prompt names the chat tools and how to mention people", async () => {
    script = [answer("ok")];
    await runWith();
    const system = llmCalls[0].messages[0].content as string;
    assert.match(system, /post_channel_message/);
    assert.match(system, /list team chat channels/);
    assert.match(system, /mention people as @ followed by their name/);
  });
});

describe("linkMentions (pure)", () => {
  test("longest full name first, then a unique first name; e-mail addresses and unknown ids are left alone", async () => {
    const { linkMentions } = await import("../services/ai-service/src/agent/tools/chat-channels");
    const members = [
      { userId: "A".repeat(24), name: "Ravi" },
      { userId: "b".repeat(24), name: "Ravi Shankar" },
      { userId: "c".repeat(24), name: "José  Álvarez" },
    ];
    const out = linkMentions("@Ravi Shankar and @Ravi; @josé álvarez! x@ravi", members);
    assert.strictEqual(out.body, `<@${"b".repeat(24)}> and <@${"a".repeat(24)}>; <@${"c".repeat(24)}>! x@ravi`);
    assert.deepStrictEqual(out.mentionedIds, ["b".repeat(24), "a".repeat(24), "c".repeat(24)]);
    assert.deepStrictEqual(out.warnings, []);
    assert.deepStrictEqual(linkMentions("no mentions here", members), { body: "no mentions here", warnings: [], mentionedIds: [] });
  });
});
