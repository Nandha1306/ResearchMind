import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { test, describe, beforeEach } from "node:test";
import { createReviewRunStore, type ReviewRunStore } from "../frontend/src/store/review-run.core.ts";
import { REVIEW_STOPPED_MESSAGE } from "../frontend/src/utils/review-stream.ts";

/*
 * The tab's literature review (frontend/src/store/review-run.core.ts): it
 * keeps running while the user is on another page and ends only on done,
 * Stop, a workspace change or sign-out. The stream is a fake reader fed by
 * the test; no React, no network.
 */

const WS = "665f1c2b9d3e4a00aaaa0901";
const OTHER_WS = "665f1c2b9d3e4a00aaaa0902";
const SELECTION = [
  { documentId: "d1", name: "kumar.pdf" },
  { documentId: "d2", name: "lee.pdf" },
];
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const DONE = sse("done", {
  reviewId: "665f1c2b9d3e4a00eeee0901",
  status: "completed",
  title: "Literature Review",
  markdown: "# Literature Review\n\nText.\n",
  citationReport: { removed: [], sectionsWithoutCitations: [], droppedQuotes: 0 },
  skippedPapers: [],
});

/** A stream the test writes to; reading it rejects once the request is aborted (as fetch does). */
const fakeStream = (signal: AbortSignal) => {
  const encoder = new TextEncoder();
  const queue: string[] = [];
  let ended = false;
  let wake: (() => void) | null = null;
  const poke = () => {
    wake?.();
    wake = null;
  };
  signal.addEventListener("abort", poke);
  const reader = {
    read: async (): Promise<{ done: boolean; value?: Uint8Array }> => {
      for (;;) {
        if (signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
        if (queue.length) return { done: false, value: encoder.encode(queue.shift()!) };
        if (ended) return { done: true };
        await new Promise<void>((resolve) => (wake = resolve));
      }
    },
    cancel: async () => {
      ended = true;
      poke();
    },
    releaseLock: () => undefined,
  };
  return {
    reader: reader as unknown as ReadableStreamDefaultReader<Uint8Array>,
    push: (chunk: string) => {
      queue.push(chunk);
      poke();
    },
    end: () => {
      ended = true;
      poke();
    },
  };
};

let store: ReviewRunStore;
let streams: Array<ReturnType<typeof fakeStream> & { request: any; signal: AbortSignal }>;
let ended: string[];
let failStart: unknown = null;

const tick = () => new Promise((resolve) => setImmediate(resolve));
const startReview = async (workspaceId: string | undefined = WS) => {
  const running = store.getState().start(workspaceId, SELECTION, " evaluation ");
  await tick();
  return { running, stream: streams[streams.length - 1] };
};

beforeEach(() => {
  streams = [];
  ended = [];
  failStart = null;
  store = createReviewRunStore({
    streamReview: async (request, signal) => {
      if (failStart) throw failStart;
      const stream = fakeStream(signal);
      streams.push({ ...stream, request, signal });
      return stream.reader;
    },
    onEnded: (workspaceId) => ended.push(workspaceId),
  });
});

describe("review run store: a review keeps running away from its page", () => {
  test("the page is closed mid-review: the review goes on, ends, and is flagged unseen until the page opens", async () => {
    store.getState().setPageOpen(true);
    const { running, stream } = await startReview();
    assert.deepStrictEqual(stream.request, { workspaceId: WS, documentIds: ["d1", "d2"], focus: "evaluation" });
    store.getState().setPageOpen(false); // the user opens another page
    stream.push(sse("start", { title: "Literature Review", papers: [{ paperId: "P1", documentId: "d1" }, { paperId: "P2", documentId: "d2" }] }));
    stream.push(sse("paper_start", { paperId: "P1" }));
    await tick();
    assert.strictEqual(store.getState().isRunning, true);
    assert.strictEqual(store.getState().run!.view.papers[0].status, "reading");
    assert.strictEqual(stream.signal.aborted, false, "leaving the page does not stop the request");
    stream.push(DONE);
    await running;
    const state = store.getState();
    assert.strictEqual(state.isRunning, false);
    assert.strictEqual(state.run!.view.status, "completed");
    assert.strictEqual(state.unseenResult, true);
    assert.deepStrictEqual(ended, [WS], "the history is refreshed");
    store.getState().setPageOpen(true);
    assert.strictEqual(store.getState().unseenResult, false);
  });

  test("ending while the page is open is not flagged unseen", async () => {
    store.getState().setPageOpen(true);
    const { running, stream } = await startReview();
    stream.push(DONE);
    await running;
    assert.strictEqual(store.getState().unseenResult, false);
  });

  test("the stream ends before done: incomplete, the history is still refreshed", async () => {
    const { running, stream } = await startReview();
    stream.end();
    await running;
    assert.strictEqual(store.getState().run!.view.error?.code, "INCOMPLETE");
    assert.deepStrictEqual(ended, [WS]);
  });

  test("Stop aborts the request, marks the review stopped and drops later events", async () => {
    const { running, stream } = await startReview();
    store.getState().stop();
    assert.strictEqual(stream.signal.aborted, true);
    stream.push(DONE);
    await running;
    const state = store.getState();
    assert.strictEqual(state.isRunning, false);
    assert.strictEqual(state.run!.view.finished, true);
    assert.deepStrictEqual(state.run!.view.error, { code: "STOPPED", message: REVIEW_STOPPED_MESSAGE });
    assert.strictEqual(state.run!.view.status, null, "the late done was ignored");
    assert.deepStrictEqual(ended, []);
    assert.strictEqual(state.unseenResult, false);
  });

  test("another workspace stops and forgets the review; the same workspace keeps it", async () => {
    const { running, stream } = await startReview();
    store.getState().workspaceChanged(WS);
    assert.strictEqual(store.getState().isRunning, true);
    store.getState().workspaceChanged(OTHER_WS);
    assert.strictEqual(stream.signal.aborted, true);
    await running;
    assert.strictEqual(store.getState().run, null);
    assert.strictEqual(store.getState().isRunning, false);
  });

  test("sign-out (clear) stops and forgets the review", async () => {
    const { running, stream } = await startReview();
    store.getState().clear();
    assert.strictEqual(stream.signal.aborted, true);
    await running;
    assert.deepStrictEqual([store.getState().run, store.getState().isRunning, store.getState().unseenResult], [null, false, false]);
  });

  test("one review at a time: start and show are ignored while one runs", async () => {
    const { running, stream } = await startReview();
    await store.getState().start(WS, SELECTION, "");
    assert.strictEqual(streams.length, 1);
    const before = store.getState().run;
    store.getState().show(WS, { ...before!.view, title: "Stored" });
    assert.strictEqual(store.getState().run, before);
    stream.push(DONE);
    await running;
    store.getState().show(WS, { ...store.getState().run!.view, title: "Stored" });
    assert.strictEqual(store.getState().run!.view.title, "Stored");
  });

  test("the backup provider is allowed only when the user ticked it", async () => {
    const first = store.getState().start(WS, SELECTION, "");
    await tick();
    assert.strictEqual("allowBackupProvider" in streams[0].request, false, "unticked: not even false is sent");
    store.getState().stop();
    await first;
    const second = store.getState().start(WS, SELECTION, "", true);
    await tick();
    assert.strictEqual(streams[1].request.allowBackupProvider, true);
    store.getState().stop();
    await second;
  });

  test("an invalid selection or no workspace: an error view, no request", async () => {
    await store.getState().start(WS, SELECTION.slice(0, 1), "");
    assert.match(store.getState().run!.view.error!.message, /at least 2/i);
    await store.getState().start(undefined, SELECTION, "");
    assert.strictEqual(store.getState().run!.view.error!.message, "Please select a workspace.");
    assert.strictEqual(streams.length, 0);
    assert.strictEqual(store.getState().isRunning, false);
  });

  test("a request that fails shows the server's message; nothing to refresh", async () => {
    failStart = { response: { status: 429, data: { message: "You've reached the hourly limit for literature reviews." } } };
    await store.getState().start(WS, SELECTION, "");
    const state = store.getState();
    assert.strictEqual(state.run!.view.error!.code, "REQUEST_FAILED");
    assert.match(state.run!.view.error!.message, /hourly limit/);
    assert.strictEqual(state.isRunning, false);
    assert.deepStrictEqual(ended, []);
  });
});

describe("review run store: wiring", () => {
  const read = (...parts: string[]) => fs.readFileSync(path.join(__dirname, "..", "frontend", "src", ...parts), "utf8");

  test("the page no longer stops the review when it unmounts; it uses the shared store", () => {
    const hook = read("hooks", "useLiteratureReview.ts");
    assert.doesNotMatch(hook, /\.abort\(\)/);
    assert.match(hook, /reviewRunStore/);
    assert.match(hook, /setPageOpen\(true\)/);
    assert.match(hook, /setPageOpen\(false\)/);
  });

  test("the store follows the workspace and the sign-in, and is not persisted", () => {
    const wiring = read("store", "review-run.store.ts");
    assert.match(wiring, /useWorkspaceStore\.subscribe/);
    assert.match(wiring, /useAuthStore\.subscribe/);
    assert.match(wiring, /\.clear\(\)/);
    assert.doesNotMatch(wiring + read("store", "review-run.core.ts"), /persist\(|zustand\/middleware/);
  });

  test("AppShell warns before a reload while a review runs; the sidebar shows its state", () => {
    const shell = read("layouts", "AppShell.tsx");
    assert.match(shell, /beforeunload/);
    assert.match(shell, /useReviewRunStore\(\(state\) => state\.isRunning\)/);
    const sidebar = read("components", "layout", "Sidebar.tsx");
    assert.match(sidebar, /useReviewRunStore/);
    assert.match(sidebar, /review in progress/);
  });

  test("the 'papers are public' checkbox: off by default, shown only when a backup is configured", () => {
    const page = read("pages", "LiteratureReviewPage.tsx");
    assert.match(page, /const \[allowBackup, setAllowBackup\] = useState\(false\)/);
    assert.match(page, /\{review\.backupProvider && \(/);
    assert.match(page, /may use this text to improve its/);
    const hook = read("hooks", "useLiteratureReview.ts");
    assert.match(hook, /allowBackupProvider && backupProvider !== null/, "never sent when the server offers no backup");
  });

  test("stored reviews cannot be opened while a review is written", () => {
    assert.match(read("pages", "LiteratureReviewPage.tsx"), /disabled=\{isRunning\}/);
    assert.match(read("components", "review", "ReviewHistory.tsx"), /disabled \|\| openingId !== null/);
  });
});
