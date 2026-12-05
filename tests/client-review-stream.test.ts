import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { test, describe } from "node:test";
import "./helpers/test-env"; // dead-port REDIS_URL/MONGO_URI defaults before any service code
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import {
  REVIEW_STOPPED_MESSAGE,
  ReviewStreamParser,
  applyCitationLabels,
  applyReviewEvent,
  citationNotes,
  describePaper,
  describeStage,
  emptyReviewView,
  escapeInline,
  liveMarkdown,
  liveSectionText,
  readReviewStream,
  reviewFileName,
  reviewNoteProblem,
  reviewNoteTitle,
  reviewableDocuments,
  storedReviewErrorMessage,
  toggleSelection,
  viewFromReviewRecord,
  type ReviewView,
} from "../frontend/src/utils/review-stream.ts";
import { SseEventParser, readSseStream } from "../frontend/src/utils/sse-reader.ts";
import { markdownOptions, plainMarkdownOptions } from "../frontend/src/components/ui/markdown-options.ts";
import type { ReviewRecord, ReviewStreamEvent } from "../frontend/src/types/review.types.ts";
import type { DocumentItem } from "../frontend/src/types/document.types.ts";

/*
 * Phase 6, PR 2: the Literature Review page's stream reader and state (pure
 * logic, no React), the live citation labels (which must match the server's),
 * and the plain Markdown the review is rendered with. The wire format is the
 * one ai-service's review controller writes (`event: <name>\ndata: <json>\n\n`,
 * `: ping` heartbeats).
 */

// The parity tests load ai-service modules, which need these set (never used: no provider call).
process.env.VOYAGE_API_KEY ||= "test-voyage-key";
process.env.PINECONE_API_KEY ||= "test-pinecone-key";
process.env.PINECONE_INDEX ||= "test-index";
process.env.XAI_API_KEY ||= "gsk_test_key_for_unit_tests";

const ROOT = path.join(__dirname, "..");
const read = (...parts: string[]) => fs.readFileSync(path.join(ROOT, ...parts), "utf8");

const encoder = new TextEncoder();
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

const fakeReader = (chunks: string[]) => {
  let i = 0;
  let cancelled = false;
  const reader = {
    read: async () => (i < chunks.length ? { done: false, value: encoder.encode(chunks[i++]) } : { done: true, value: undefined }),
    cancel: async () => {
      cancelled = true;
    },
  };
  return { reader: reader as unknown as ReadableStreamDefaultReader<Uint8Array>, wasCancelled: () => cancelled };
};

const readAll = async (chunks: string[], isCurrent?: () => boolean) => {
  const events: ReviewStreamEvent[] = [];
  const { reader, wasCancelled } = fakeReader(chunks);
  const outcome = await readReviewStream(reader, (e) => events.push(e), isCurrent);
  return { outcome, events, wasCancelled };
};

const SELECTION = [
  { documentId: "d1", name: "kumar-2023.pdf" },
  { documentId: "d2", name: "lee-2021.docx" },
  { documentId: "d3", name: "scan.pdf" },
];

const fold = (events: ReviewStreamEvent[], start: ReviewView = emptyReviewView(SELECTION, "evaluation")) =>
  events.reduce(applyReviewEvent, start);

const HAPPY = [
  sse("start", { title: "Literature Review: evaluation", papers: [{ paperId: "P1", documentId: "d1" }, { paperId: "P2", documentId: "d2" }, { paperId: "P3", documentId: "d3" }] }),
  sse("paper_start", { paperId: "P1" }),
  sse("paper_progress", { paperId: "P1", part: 1, parts: 3, fallback: false }),
  sse("paper_progress", { paperId: "P1", part: 2, parts: 3, fallback: false }),
  sse("paper_done", { paperId: "P1", ok: true, title: "Attention Evaluation", authors: ["R. Kumar", "A. Shah", "B. Ali"], year: "2023", coverage: "full", cached: false }),
  sse("paper_start", { paperId: "P2" }),
  sse("paper_done", { paperId: "P2", ok: true, title: "Retrieval Metrics", authors: ["J. Lee"], year: "2021", coverage: "partial", cached: true }),
  sse("paper_start", { paperId: "P3" }),
  sse("paper_done", { paperId: "P3", ok: false, reason: "empty_text", message: "No text could be extracted from this document (it may be a scanned PDF)." }),
  ": ping\n\n",
  sse("stage", { stage: "themes" }),
  sse("themes", {
    themes: [{ key: "t1", name: "Benchmarks", description: "How systems are scored", paperIds: ["P1", "P2"] }],
    labels: { P1: "Kumar et al., 2023", P2: "Lee, 2021" },
  }),
  sse("section_start", { key: "t1", title: "Benchmarks" }),
  sse("token", { key: "t1", text: "Scores differ [P1" }),
  sse("token", { key: "t1", text: ", P2]. Recall matters [P2]." }),
  sse("section_done", { key: "t1" }),
  sse("stage", { stage: "frame" }),
  sse("done", {
    reviewId: "665f1c2b9d3e4a00eeee0701",
    status: "completed",
    title: "Literature Review: evaluation",
    markdown: "# Literature Review: evaluation\n\n## 1. Introduction\n\nText.\n",
    citationReport: { removed: ["P9"], sectionsWithoutCitations: [], droppedQuotes: 2 },
    skippedPapers: [{ documentId: "d3", title: "", reason: "empty_text", message: "No text could be extracted from this document (it may be a scanned PDF)." }],
  }),
];

describe("review stream: parsing", () => {
  test("events split across chunks at any point are parsed in order; heartbeats are ignored", async () => {
    const whole = HAPPY.join("");
    const chunks: string[] = [];
    for (let i = 0; i < whole.length; i += 7) chunks.push(whole.slice(i, i + 7));
    const { outcome, events, wasCancelled } = await readAll(chunks);
    assert.deepStrictEqual(outcome, { kind: "done" });
    assert.deepStrictEqual(
      events.map((e) => e.type),
      ["start", "paper_start", "paper_progress", "paper_progress", "paper_done", "paper_start", "paper_done", "paper_start", "paper_done", "stage", "themes", "section_start", "token", "token", "section_done", "stage", "done"]
    );
    assert.strictEqual(wasCancelled(), true, "the reader is released after done");
  });

  test("unknown events and malformed payloads are skipped", () => {
    const parser = new ReviewStreamParser();
    const events = parser.push(`${sse("mystery", { a: 1 })}event: token\ndata: {not json\n\n${sse("paper_start", {})}${sse("section_done", { key: "t1" })}`);
    assert.deepStrictEqual(events, [{ type: "section_done", key: "t1" }]);
  });

  test("a final event without a trailing blank line is still delivered", async () => {
    const last = sse("done", { reviewId: null, status: "failed" }).trimEnd();
    const { outcome, events } = await readAll([sse("start", { title: "T", papers: [] }), last]);
    assert.deepStrictEqual(outcome, { kind: "done" });
    assert.deepStrictEqual(events.at(-1), { type: "done", reviewId: null, status: "failed" });
  });

  test("a stream that closes without done is incomplete", async () => {
    const { outcome, events } = await readAll([sse("start", { title: "T", papers: [] }), sse("error", { code: "LLM_UNAVAILABLE", message: "AI down" })]);
    assert.deepStrictEqual(outcome, { kind: "incomplete" });
    assert.strictEqual(events.at(-1)?.type, "error");
  });

  test("nothing is delivered once the run is no longer current, and the reader is cancelled", async () => {
    let current = true;
    const events: ReviewStreamEvent[] = [];
    const { reader, wasCancelled } = fakeReader([HAPPY[0], HAPPY[1], HAPPY[2]]);
    const outcome = await readReviewStream(
      reader,
      (e) => {
        events.push(e);
        current = false;
      },
      () => current
    );
    assert.strictEqual(outcome, null);
    assert.strictEqual(events.length, 1);
    assert.strictEqual(wasCancelled(), true);
  });

  test("nothing after done is delivered", async () => {
    const { events } = await readAll([HAPPY.at(-1)!, sse("token", { key: "t1", text: "late" })]);
    assert.deepStrictEqual(events.map((e) => e.type), ["done"]);
  });

  test("the shared parser joins multi-line data", () => {
    const events = new SseEventParser().push('event: x\ndata: {"a":\ndata: "b"}\n\n');
    assert.deepStrictEqual(events, [{ name: "x", data: { a: "b" } }]);
  });

  test("readSseStream is generic: the final event decides when to stop", async () => {
    const { reader } = fakeReader([sse("a", 1), sse("b", 2), sse("a", 3)]);
    const seen: string[] = [];
    const outcome = await readSseStream(reader, {
      toEvent: (name, data) => `${name}${data}`,
      onEvent: (e) => seen.push(e),
      isFinal: (e) => e.startsWith("b"),
    });
    assert.deepStrictEqual(outcome, { kind: "done" });
    assert.deepStrictEqual(seen, ["a1", "b2"]);
  });
});

describe("review stream: the view", () => {
  const parse = (chunks: string[]) => new ReviewStreamParser().push(chunks.join(""));

  test("a full review: papers, labels, sections, final Markdown and report", () => {
    const view = fold(parse(HAPPY));
    assert.strictEqual(view.finished, true);
    assert.strictEqual(view.status, "completed");
    assert.strictEqual(view.reviewId, "665f1c2b9d3e4a00eeee0701");
    assert.match(view.markdown, /^# Literature Review: evaluation/);
    assert.deepStrictEqual(view.papers.map((p) => [p.paperId, p.status, p.name]), [
      ["P1", "done", "kumar-2023.pdf"],
      ["P2", "done", "lee-2021.docx"],
      ["P3", "skipped", "scan.pdf"],
    ]);
    assert.strictEqual(view.papers[0].label, "Kumar et al., 2023");
    assert.strictEqual(view.papers[1].cached, true);
    assert.strictEqual(view.papers[1].coverage, "partial");
    assert.match(view.papers[2].skipMessage ?? "", /scanned PDF/);
    assert.deepStrictEqual(view.sections, [{ key: "t1", title: "Benchmarks", text: "Scores differ [P1, P2]. Recall matters [P2].", done: true }]);
    assert.strictEqual(view.skippedPapers[0].title, "scan.pdf", "a skipped paper is named after the selected file");
    assert.deepStrictEqual(view.citationReport, { removed: ["P9"], sectionsWithoutCitations: [], droppedQuotes: 2 });
    assert.strictEqual(view.error, null);
  });

  test("progress is described while papers are read and sections written", () => {
    const events = parse(HAPPY);
    const afterPart2 = fold(events.slice(0, 4));
    assert.strictEqual(describePaper(afterPart2.papers[0]), "Reading part 2 of 3");
    assert.strictEqual(describeStage(afterPart2), "Reading paper P1 (1 of 3)");
    assert.strictEqual(describePaper(afterPart2.papers[1]), "Waiting");
    const afterPapers = fold(events.slice(0, 9));
    assert.strictEqual(describePaper(afterPapers.papers[0]), "Read in full");
    assert.strictEqual(describePaper(afterPapers.papers[1]), "Ready (reused from an earlier review)");
    assert.match(describePaper(afterPapers.papers[2]), /scanned PDF/);
    assert.strictEqual(describeStage(fold(events.slice(0, 10))), "Grouping the papers into themes");
    assert.strictEqual(describeStage(fold(events.slice(0, 13))), "Writing: Benchmarks");
    assert.strictEqual(describeStage(fold(events.slice(0, 16))), "Writing the introduction, research gaps and conclusion");
  });

  test("a provider rate-limit wait is shown, with the paper, until the next event", () => {
    const events = parse([
      HAPPY[0],
      HAPPY[1],
      sse("rate_limited", { seconds: 7, paperId: "P1" }),
      HAPPY[2],
      sse("stage", { stage: "themes" }),
      sse("rate_limited", { seconds: 19.2 }),
    ]);
    assert.deepStrictEqual(events[2], { type: "rate_limited", seconds: 7, paperId: "P1" });
    assert.deepStrictEqual(events[5], { type: "rate_limited", seconds: 20, paperId: null });
    const waiting = fold(events.slice(0, 3));
    assert.strictEqual(describeStage(waiting), "Waiting about 7 s for the AI provider's per-minute limit (paper P1)");
    assert.strictEqual(fold(events.slice(0, 4)).waiting, null, "the next event ends the wait");
    assert.strictEqual(describeStage(fold(events.slice(0, 4))), "Reading paper P1 (1 of 3)");
    assert.strictEqual(describeStage(fold(events)), "Waiting about 20 s for the AI provider's per-minute limit");
    for (const bad of [{}, { seconds: 0 }, { seconds: -3 }, { seconds: "7" }]) assert.deepStrictEqual(parse([sse("rate_limited", bad)]), []);
  });

  test("a used-up provider quota says when to try again", () => {
    const events = parse([
      HAPPY[0],
      sse("error", { code: "LLM_QUOTA_EXCEEDED", message: storedReviewErrorMessage("LLM_QUOTA_EXCEEDED"), retryAfterSeconds: 575 }),
      sse("done", { reviewId: "r1", status: "failed" }),
    ]);
    const view = fold(events);
    assert.strictEqual(view.error?.code, "LLM_QUOTA_EXCEEDED");
    assert.match(view.error!.message, /usage limit has been reached\. .* Try again in about 10 minutes\.$/);
    const once = fold(parse([HAPPY[0], sse("error", { code: "LLM_QUOTA_EXCEEDED", message: "Limit.", retryAfterSeconds: 30 })]));
    assert.strictEqual(once.error?.message, "Limit. Try again in about 1 minute.");
    const unknown = fold(parse([HAPPY[0], sse("error", { code: "LLM_QUOTA_EXCEEDED", message: "Limit.", retryAfterSeconds: "soon" })]));
    assert.strictEqual(unknown.error?.message, "Limit.");
  });

  test("a move to the backup provider is shown in the status line and on each paper it read", () => {
    const events = parse([
      HAPPY[0],
      HAPPY[1],
      sse("provider_switch", { provider: "backup", label: "Google Gemini", reason: "busy", paperId: "P1" }),
      sse("paper_done", { paperId: "P1", ok: true, title: "T", authors: [], year: "2023", coverage: "full", cached: false, readBy: "backup" }),
      sse("paper_start", { paperId: "P2" }),
      sse("paper_done", { paperId: "P2", ok: true, title: "U", authors: [], year: "2021", coverage: "full", cached: false, readBy: "both" }),
      sse("paper_start", { paperId: "P3" }),
    ]);
    assert.deepStrictEqual(events[2], { type: "provider_switch", provider: "backup", label: "Google Gemini", reason: "busy", paperId: "P1" });
    const view = fold(events);
    assert.strictEqual(describeStage(view), "Reading paper P3 (3 of 3) · using Google Gemini");
    assert.strictEqual(describePaper(view.papers[0], view.backupLabel), "Read in full · read by Google Gemini");
    assert.strictEqual(describePaper(view.papers[1], view.backupLabel), "Read in full · partly read by Google Gemini");
    const back = fold([...events, ...parse([sse("provider_switch", { provider: "primary", label: null, reason: "recovered" })])]);
    assert.strictEqual(describeStage(back), "Reading paper P3 (3 of 3)");
    assert.strictEqual(back.backupLabel, "Google Gemini", "the name stays for the papers it read");
    assert.deepStrictEqual(parse([sse("provider_switch", { provider: "somewhere" })]), []);
    const [plain] = parse([sse("paper_done", { paperId: "P1", ok: true, title: "T", authors: [], coverage: "full" })]);
    assert.strictEqual((plain as any).readBy, "primary", "older servers: the main provider");
  });

  test("the fallback read is shown as such", () => {
    const view = fold(parse([HAPPY[0], HAPPY[1], sse("paper_progress", { paperId: "P1", part: 1, parts: 1, fallback: true })]));
    assert.strictEqual(describePaper(view.papers[0]), "Reading the beginning (fallback)");
  });

  test("live Markdown shows labels and hides a citation that is still being written", () => {
    const events = parse(HAPPY);
    const midway = fold(events.slice(0, 13)); // first token: "Scores differ [P1"
    assert.strictEqual(liveMarkdown(midway), "## Benchmarks\n\nScores differ");
    const done = fold(events.slice(0, 15));
    assert.strictEqual(liveMarkdown(done), "## Benchmarks\n\nScores differ [Kumar et al., 2023; Lee, 2021]. Recall matters [Lee, 2021].");
  });

  test("an error, then done failed: the server's message is kept", () => {
    const view = fold(parse([HAPPY[0], sse("error", { code: "REVIEW_TIMEOUT", message: "Too long" }), sse("done", { reviewId: "r1", status: "failed" })]));
    assert.deepStrictEqual(view.error, { code: "REVIEW_TIMEOUT", message: "Too long" });
    assert.strictEqual(view.status, "failed");
    assert.strictEqual(view.finished, true);
  });

  test("done failed without an error event still shows a fixed message", () => {
    const view = fold(parse([HAPPY[0], sse("done", { reviewId: null, status: "failed" })]));
    assert.strictEqual(view.error?.message, storedReviewErrorMessage("REVIEW_FAILED"));
  });

  test("a completed done without Markdown is treated as failed", () => {
    const [event] = parse([sse("done", { reviewId: "r", status: "completed" })]);
    assert.deepStrictEqual(event, { type: "done", reviewId: "r", status: "failed" });
  });

  test("events after done are ignored", () => {
    const view = fold(parse(HAPPY));
    assert.strictEqual(applyReviewEvent(view, { type: "error", code: "X", message: "late" }), view);
  });

  test("the stopped message says nothing was saved", () => {
    assert.match(REVIEW_STOPPED_MESSAGE, /Nothing was saved/);
  });
});

describe("review stream: stored reviews", () => {
  const record = (over: Partial<ReviewRecord> = {}): ReviewRecord => ({
    _id: "665f1c2b9d3e4a00eeee0702",
    workspaceId: "w1",
    title: "Literature Review",
    focus: null,
    documentIds: ["d1", "d3", "d2"],
    status: "completed",
    errorCode: null,
    papers: [
      { paperId: "P1", documentId: "d1", fileTitle: "kumar.pdf", label: "Kumar et al., 2023", coverage: "full", cached: false, card: { title: "Attention", authors: ["R. Kumar"], year: "2023", venue: "", problem: "", method: "", dataset: "", results: "", advantages: "", limitations: "", quotes: [] } },
      { paperId: "P3", documentId: "d2", fileTitle: "lee.docx", label: "Lee, 2021", coverage: "capped", cached: true },
    ],
    skippedPapers: [{ documentId: "d3", title: "", reason: "empty_text", message: "No text." }],
    themes: [{ name: "Benchmarks", description: "", paperIds: ["P1", "P3"] }],
    markdown: "# Literature Review\n",
    citationReport: { removed: [], sectionsWithoutCitations: [], droppedQuotes: 0 },
    llmCalls: 6,
    aiModel: "m",
    durationMs: 1000,
    createdAt: "2026-12-04T10:00:00.000Z",
    ...over,
  });

  test("a stored review shows which papers the backup read", () => {
    const papers = record().papers.map((p, i) => ({ ...p, readBy: i === 0 ? ("backup" as const) : undefined }));
    const view = viewFromReviewRecord(record({ papers, backupLabel: "Google Gemini", backupModel: "gemini-x" }));
    assert.deepStrictEqual(view.papers.filter((p) => p.status === "done").map((p) => p.readBy), ["backup", "primary"]);
    assert.strictEqual(describePaper(view.papers[0], view.backupLabel), "Read in full · read by Google Gemini");
  });

  test("papers keep the selection order; skipped papers are named from the workspace's documents", () => {
    const view = viewFromReviewRecord(record(), { d3: "scan.pdf" });
    assert.deepStrictEqual(view.papers.map((p) => [p.paperId, p.status, p.name]), [
      ["P1", "done", "kumar.pdf"],
      ["P2", "skipped", "scan.pdf"],
      ["P3", "done", "lee.docx"],
    ]);
    assert.strictEqual(view.papers[0].title, "Attention");
    assert.strictEqual(view.papers[2].title, "lee.docx", "the list route has no card: the file title is shown");
    assert.deepStrictEqual(view.labels, { P1: "Kumar et al., 2023", P3: "Lee, 2021" });
    assert.strictEqual(view.finished, true);
    assert.strictEqual(view.reviewId, "665f1c2b9d3e4a00eeee0702");
    assert.strictEqual(view.createdAt, "2026-12-04T10:00:00.000Z");
    assert.strictEqual(view.skippedPapers[0].title, "scan.pdf");
  });

  test("a failed review shows the fixed message of its code", () => {
    const view = viewFromReviewRecord(record({ status: "failed", errorCode: "REVIEW_TIMEOUT", markdown: undefined }));
    assert.strictEqual(view.error?.message, storedReviewErrorMessage("REVIEW_TIMEOUT"));
    assert.strictEqual(view.markdown, "");
  });
});

describe("review stream: helpers", () => {
  test("citation notes describe what the server's checks found", () => {
    assert.deepStrictEqual(citationNotes(null), []);
    assert.deepStrictEqual(citationNotes({ removed: [], sectionsWithoutCitations: [], droppedQuotes: 0 }), []);
    const notes = citationNotes({ removed: ["P9", "P12"], sectionsWithoutCitations: ["Benchmarks"], droppedQuotes: 1 });
    assert.strictEqual(notes.length, 3);
    assert.match(notes[0], /2 paper ids that are not in this review \(P9, P12\)/);
    assert.match(notes[1], /Benchmarks/);
    assert.match(notes[2], /1 quote was left out because it was not found/);
  });

  test("note title and size follow the note rules (200-character title, 50,000-character content)", () => {
    assert.strictEqual(reviewNoteTitle("  Literature   Review  "), "Literature Review");
    assert.strictEqual(reviewNoteTitle(""), "Literature Review");
    const long = reviewNoteTitle(`Literature Review: ${"x".repeat(300)}`);
    assert.strictEqual(long.length, 200);
    assert.ok(long.endsWith("…"));
    assert.strictEqual(reviewNoteProblem("# Review"), null);
    assert.match(reviewNoteProblem("  ") ?? "", /no review text/);
    assert.match(reviewNoteProblem("x".repeat(50_001)) ?? "", /50,000 characters/);
    assert.strictEqual(reviewNoteProblem("x".repeat(50_000)), null);
  });

  test("the Markdown file name is a safe slug", () => {
    assert.strictEqual(reviewFileName("Literature Review: RAG / Évaluation <2024>"), "literature-review-rag-evaluation-2024.md");
    assert.strictEqual(reviewFileName("***"), "literature-review.md");
    assert.ok(reviewFileName("a".repeat(200)).length <= 83);
  });

  test("only uploaded papers can be reviewed, never notes", () => {
    const doc = (id: string, fileType: DocumentItem["fileType"]) => ({ _id: id, fileType }) as DocumentItem;
    assert.deepStrictEqual(reviewableDocuments([doc("a", "pdf"), doc("b", "note"), doc("c", "docx")]).map((d) => d._id), ["a", "c"]);
    assert.deepStrictEqual(reviewableDocuments(undefined), []);
  });

  test("selection keeps its order, unselects, and stops at the maximum", () => {
    assert.deepStrictEqual(toggleSelection([], "a", 2), ["a"]);
    assert.deepStrictEqual(toggleSelection(["a"], "b", 2), ["a", "b"]);
    assert.deepStrictEqual(toggleSelection(["a", "b"], "c", 2), ["a", "b"]);
    assert.deepStrictEqual(toggleSelection(["a", "b"], "a", 2), ["b"]);
  });

  test("a half-written citation at the end is hidden; complete text is untouched", () => {
    const labels = { P1: "Kumar, 2023" };
    for (const tail of ["[", " [", "[P", "[P1", "[P1,", "[P1, P", "[ P1 ;"]) {
      assert.strictEqual(liveSectionText(`Results improve${tail}`, labels), "Results improve", JSON.stringify(tail));
    }
    assert.strictEqual(liveSectionText("Results improve [P1].", labels), "Results improve [Kumar, 2023].");
    assert.strictEqual(liveSectionText("See [the appendix] here", labels), "See [the appendix] here");
  });
});

describe("parity with ai-service", () => {
  const SAMPLES = [
    "Plain text without citations.",
    "One [P1] and two [P1, P2] and mixed [p2; P1].",
    "Unknown [P9] removed, partly unknown [P1, P9], spaced [ P2 ].",
    "Duplicates [P1, P1, P2].",
    "Start of line\n[P2] and tab\t[P1].",
    "Not a citation: [Figure 2], [P], [P1234], [P1 P2].",
    "Adjacent [P1][P2].",
  ];
  const LABELS: Record<string, string> = { P1: "Kumar et al., 2023", P2: "O'Neil_[draft]*, n.d." };

  test("live citation labels match the server's applyCitations exactly", async () => {
    const { applyCitations } = await import("../services/ai-service/src/review/review-format");
    const map = new Map(Object.entries(LABELS));
    for (const sample of SAMPLES) {
      assert.strictEqual(applyCitationLabels(sample, LABELS), applyCitations(sample, map).text, sample);
    }
  });

  test("escaping matches the server's escapeInline", async () => {
    const server = await import("../services/ai-service/src/review/review-format");
    for (const value of ["a*b_c`d[e]f<g>h|i\\j", "plain", "Kumar et al., 2023"]) {
      assert.strictEqual(escapeInline(value), server.escapeInline(value), value);
    }
  });

  test("stored failures show the same fixed messages the stream sends", async () => {
    const { REVIEW_ERROR_MESSAGES } = await import("../services/ai-service/src/review/review.service");
    for (const [code, message] of Object.entries(REVIEW_ERROR_MESSAGES)) {
      assert.strictEqual(storedReviewErrorMessage(code), message, code);
    }
  });

  test("every event the server emits is understood by the client", () => {
    const sources = [
      read("services", "ai-service", "src", "review", "review.service.ts"),
      read("services", "ai-service", "src", "controllers", "review.controller.ts"),
    ].join("\n");
    const names = new Set([...sources.matchAll(/emit\(\s*"([a-z_]+)"/g)].map((m) => m[1]));
    assert.ok(names.size >= 10, `found ${[...names].join(", ")}`);
    const client = read("frontend", "src", "utils", "review-stream.ts");
    for (const name of names) assert.match(client, new RegExp(`case "${name}":`), name);
  });
});

describe("plain Markdown for reviews", () => {
  const render = (options: object, md: string) =>
    renderToStaticMarkup(React.createElement(ReactMarkdown, options as any, md));

  test("escaped brackets and dollar amounts stay text (with math on, they would become LaTeX)", () => {
    const md = "| Paper | Method |\n| --- | --- |\n| Kumar | uses \\[CLS\\] tokens; costs $5 and $10 |";
    const plain = render(plainMarkdownOptions, md);
    assert.match(plain, /<table>/);
    assert.match(plain, /uses \[CLS\] tokens; costs \$5 and \$10/);
    assert.doesNotMatch(plain, /katex/);
    assert.match(render(markdownOptions, "costs $5 and $10"), /katex/, "the math renderer would have read it as LaTeX");
  });

  test("the same hardening as AI answers: no images, no raw HTML, safe links only", () => {
    const html = render(
      plainMarkdownOptions,
      "![x](https://attacker.example/x.png)\n\n<img src=x onerror=alert(1)>\n\n[bad](javascript:alert(1)) [ok](https://e.test/p)"
    );
    assert.doesNotMatch(html, /<img/i);
    assert.doesNotMatch(html, /onerror/i);
    assert.doesNotMatch(html, /href="javascript:/i);
    assert.match(html, /<a href="https:\/\/e\.test\/p" target="_blank" rel="noopener noreferrer nofollow">ok<\/a>/);
  });
});

describe("wiring", () => {
  test("the route opens the Literature Review page (no placeholder)", () => {
    const router = read("frontend", "src", "routes", "AppRouter.tsx");
    assert.match(router, /path="\/dashboard\/literature-review" element=\{<LiteratureReviewPage \/>\}/);
  });

  test("the review and saved literature review notes are rendered without math", () => {
    const doc = read("frontend", "src", "components", "review", "ReviewDocument.tsx");
    assert.match(doc, /<MathMarkdown content=\{view\.markdown\} math=\{false\}/);
    const viewer = read("frontend", "src", "components", "documents", "NoteViewerModal.tsx");
    assert.match(viewer, /math=\{note\.noteType !== "literature_review"\}/);
  });

  test("Save as note creates a literature_review note", () => {
    const hook = read("frontend", "src", "hooks", "useLiteratureReview.ts");
    assert.match(hook, /noteType: "literature_review"/);
  });

  test("PDF export prints only the review: the print stylesheet hides the app while the class is set", () => {
    const css = read("frontend", "src", "index.css");
    assert.match(css, /\.review-print-root \{\s*display: none;/);
    assert.match(css, /html\.rm-print-review #root \{\s*display: none !important;/);
    const doc = read("frontend", "src", "components", "review", "ReviewDocument.tsx");
    assert.match(doc, /const PRINT_CLASS = "rm-print-review"/);
    assert.match(doc, /window\.addEventListener\("afterprint", cleanup\)/);
  });
});
