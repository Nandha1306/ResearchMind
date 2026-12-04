import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { infraDescribe } from "./helpers/infra";
import { setTestSecrets, listen } from "./helpers/test-env";
import { connectTestDatabase, mongoSkip } from "./helpers/test-mongo";

/*
 * Phase 6, PR 1: literature reviews and paper cards on a disposable MongoDB.
 *
 * REAL ai routes, review pipeline, ReviewRun and PaperCard models (unique
 * and TTL indexes). Stubbed over HTTP: workspace-service (membership) and
 * document-service's internal text route. The LLM is a fake that answers by
 * prompt kind. No provider call.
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
const D1 = id();
const D2 = id();
const sign = (userId: string) => jwt.sign({ userId }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256", expiresIn: "10m" });
const QUOTE = "The proposed detector reaches 91.5% mean precision.";
const texts: Record<string, string> = {
  [D1]: `First paper. ${QUOTE} It uses transformers.`,
  [D2]: `Second paper. ${QUOTE} It uses decision trees.`,
};

let db: { cleanup: () => Promise<void> } | undefined;
let aiApp: { url: string; close: () => Promise<void> } | undefined;
let stub: { url: string; close: () => Promise<void> } | undefined;
let tmpDir: string;
const startDir = process.cwd();
let ReviewRun: any;
let PaperCard: any;
let cards: any;
let llmKinds: string[] = [];

const kindOf = (params: any) => {
  const system = String(params.messages?.[0]?.content ?? "");
  if (system.includes("the full text of a research paper")) return "whole";
  if (system.includes("literature review planner")) return "themes";
  if (system.includes("Write ONE section")) return "section";
  if (system.includes("Write the remaining parts")) return "frame";
  return "other";
};
const json = (value: unknown) => ({ choices: [{ message: { content: JSON.stringify(value) }, finish_reason: "stop" }] });

const fakeLlm = async (params: any) => {
  const kind = kindOf(params);
  llmKinds.push(kind);
  if (kind === "whole") {
    const paperId = String(params.messages[1].content).match(/id="(P\d+)"/)?.[1] ?? "P?";
    return json({ title: `Paper ${paperId}`, authors: ["J. Smith", "K. Rao", "L. Chen"], year: "2022", method: "Transformers", quotes: [QUOTE] });
  }
  if (kind === "themes") return json({ themes: [{ name: "Detectors", description: "", paperIds: ["P1", "P2"] }] });
  if (kind === "frame") return json({ introduction: "Intro [P1].", researchGaps: "Gaps [P2].", conclusion: "End." });
  if (kind === "section") {
    return (async function* () {
      yield { choices: [{ delta: { content: "Both detectors are compared [P1, P2]." } }] };
    })();
  }
  throw new Error(`test: unexpected LLM call (${kind})`);
};

const parseSse = (raw: string) =>
  raw
    .split("\n\n")
    .filter((block) => block.startsWith("event: "))
    .map((block) => {
      const [eventLine, dataLine] = block.split("\n");
      return { event: eventLine.slice("event: ".length), data: JSON.parse(dataLine.slice("data: ".length)) };
    });

const get = (urlPath: string, userId = USER) => fetch(`${aiApp!.url}${urlPath}`, { headers: { Authorization: `Bearer ${sign(userId)}` } });

before(async () => {
  if (mongoSkip) return;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rm-review-"));
  process.chdir(tmpDir);
  db = await connectTestDatabase("review");

  stub = await listen((req, res) => {
    res.setHeader("Content-Type", "application/json");
    const url = new URL(req.url ?? "/", "http://stub");
    if (url.pathname === `/api/workspaces/${WS}/membership`) {
      return res.end(JSON.stringify({ success: true, data: { isMember: true, isOwner: false } }));
    }
    const match = url.pathname.match(/^\/internal\/documents\/([a-f0-9]{24})\/text$/);
    const text = match ? texts[match[1]] : undefined;
    if (match && text !== undefined && req.headers["x-internal-token"] === process.env.INTERNAL_SERVICE_TOKEN) {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const maxChars = Number(url.searchParams.get("maxChars"));
      return res.end(
        JSON.stringify({
          success: true,
          data: { documentId: match[1], title: "paper.pdf", fileType: "pdf", totalChars: text.length, offset, truncated: false, text: text.slice(offset, offset + maxChars) },
        })
      );
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ success: false }));
  });
  process.env.WORKSPACE_SERVICE_URL = stub.url;
  process.env.DOCUMENT_SERVICE_URL = stub.url;

  ({ ReviewRun } = await import("../services/ai-service/src/models/ReviewRun"));
  ({ PaperCard } = await import("../services/ai-service/src/models/PaperCard"));
  await ReviewRun.init();
  await PaperCard.init();
  cards = await import("../services/ai-service/src/review/paper-card.service");
  const llm = await import("../services/ai-service/src/review/review.llm");
  llm.reviewLlm.complete = fakeLlm as any;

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
    process.chdir(startDir); // Windows cannot remove the current directory
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

const generate = async () => {
  const res = await fetch(`${aiApp!.url}/api/ai/generate-review`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${sign(USER)}` },
    body: JSON.stringify({ workspaceId: WS, documentIds: [D1, D2] }),
  });
  assert.strictEqual(res.status, 200);
  return parseSse(await res.text());
};

infraDescribe("Phase 6: literature reviews and paper cards on MongoDB", mongoSkip, () => {
  test("a review is stored for its user; its cards are stored; a second review reuses them", async () => {
    llmKinds = [];
    const first = await generate();
    const done = first.find((e) => e.event === "done")!.data;
    assert.strictEqual(done.status, "completed");
    assert.deepStrictEqual(llmKinds, ["whole", "whole", "themes", "section", "frame"]);

    const stored = await ReviewRun.findById(done.reviewId).lean();
    assert.strictEqual(stored.userId, USER);
    assert.strictEqual(stored.workspaceId, WS);
    assert.strictEqual(stored.markdown, done.markdown);
    assert.match(stored.markdown, /\[Smith et al\., 2022a; Smith et al\., 2022b\]/, "same base label told apart");
    assert.strictEqual(await PaperCard.countDocuments({ workspaceId: WS }), 2);
    const card = await PaperCard.findOne({ documentId: D1 }).lean();
    assert.strictEqual(card.coverage, "full");
    assert.strictEqual(card.readChars, texts[D1].length);
    assert.match(card.textHash, /^[a-f0-9]{64}$/);

    llmKinds = [];
    const second = await generate();
    assert.deepStrictEqual(llmKinds, ["themes", "section", "frame"], "no card calls the second time");
    assert.deepStrictEqual(second.filter((e) => e.event === "paper_done").map((e) => e.data.cached), [true, true]);
    assert.strictEqual(await PaperCard.countDocuments({ workspaceId: WS }), 2, "no duplicate cards");
  });

  test("changed text, another prompt version or another model never reuses a card", async () => {
    const card = await PaperCard.findOne({ documentId: D1 }).lean();
    const key = { workspaceId: WS, documentId: D1, textHash: card.textHash, readChars: card.readChars, promptVersion: card.promptVersion, aiModel: card.aiModel };
    assert.ok(await cards.paperCardStore.find(key));
    for (const change of [{ textHash: "0".repeat(64) }, { promptVersion: card.promptVersion + 1 }, { aiModel: "other-model" }, { readChars: card.readChars + 1 }]) {
      assert.strictEqual(await cards.paperCardStore.find({ ...key, ...change }), null, JSON.stringify(change));
    }
  });

  test("the card key is unique (a concurrent second save is refused) and unused cards expire (TTL index)", async () => {
    const card = await PaperCard.findOne({ documentId: D1 }).lean();
    const { _id, createdAt, updatedAt, __v, ...copy } = card;
    await assert.rejects(PaperCard.create(copy), (error: any) => error?.code === 11000);
    const indexes = await PaperCard.collection.indexes();
    const ttl = indexes.find((index: any) => index.name === "paper_card_ttl");
    assert.strictEqual(ttl?.expireAfterSeconds, 90 * 24 * 60 * 60);
  });

  test("history: only the caller's own reviews, without review text or cards; paged by cursor", async () => {
    await ReviewRun.create({ workspaceId: WS, userId: OTHER, title: "Someone else's", status: "completed", aiModel: "m", markdown: "# secret" });
    const res = await get(`/api/ai/reviews/workspace/${WS}?limit=1`);
    assert.strictEqual(res.status, 200);
    const page1 = await res.json();
    assert.strictEqual(page1.data.length, 1);
    assert.strictEqual(page1.meta.hasMore, true);
    for (const row of page1.data) {
      assert.strictEqual(row.markdown, undefined);
      assert.strictEqual(row.userId, undefined);
      assert.ok(row.papers.every((paper: any) => paper.card === undefined));
    }
    const page2 = await (await get(`/api/ai/reviews/workspace/${WS}?limit=1&cursor=${page1.meta.nextCursor}`)).json();
    assert.strictEqual(page2.data.length, 1);
    assert.strictEqual(page2.meta.hasMore, false);
    assert.notStrictEqual(page2.data[0]._id, page1.data[0]._id);
    for (const row of [...page1.data, ...page2.data]) assert.notStrictEqual(row.title, "Someone else's");
  });

  test("one review: the owner gets it in full; another member gets 404", async () => {
    const own = await ReviewRun.findOne({ userId: USER }).lean();
    const res = await get(`/api/ai/reviews/${own._id}`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.data.markdown, own.markdown);
    assert.strictEqual(body.data.userId, undefined);
    assert.ok(body.data.papers[0].card.title, "the full review includes the cards");
    assert.strictEqual((await get(`/api/ai/reviews/${own._id}`, OTHER)).status, 404);
  });
});
