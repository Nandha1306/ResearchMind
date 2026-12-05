import { createStore } from "zustand/vanilla";
import { reviewFocusProblem, reviewSelectionProblem } from "../lib/validations/review.schema";
import {
  REVIEW_INCOMPLETE_MESSAGE,
  REVIEW_STOPPED_MESSAGE,
  applyReviewEvent,
  emptyReviewView,
  readReviewStream,
  type ReviewView,
} from "../utils/review-stream";

/*
 * The literature review of this browser tab, kept OUTSIDE the page so it keeps
 * running when the user opens another page of the app (the request and its
 * stream live here, not in a component). It ends only when:
 *   - the server finishes it (done, or the stream ends early),
 *   - the user presses Stop,
 *   - the current workspace changes, or the user signs out (clear),
 *   - the tab is closed or reloaded (AppShell warns first while it runs).
 * Not persisted: a reload cannot resume a stream. Pure of the API: the stream
 * and the "review ended" hook are injected (review-run.store.ts wires the real
 * ones), so it is unit-tested in node.
 */

export interface ReviewSelection {
  documentId: string;
  name: string;
}

export interface ReviewRunState {
  /** The live, finished or opened review and the workspace it belongs to; null when none. */
  run: { workspaceId: string; view: ReviewView } | null;
  /** The review's request is in progress. */
  isRunning: boolean;
  /** A review ended while the Literature Review page was not open (sidebar dot). */
  unseenResult: boolean;
  /** The Literature Review page is open. */
  pageOpen: boolean;
  /**
   * Start a review (ignored while one runs: one review at a time).
   * `allowBackupProvider`: the user ticked "these papers are public".
   */
  start: (workspaceId: string | undefined, selection: ReviewSelection[], focus: string, allowBackupProvider?: boolean) => Promise<void>;
  /** Stop the running review; the server stores nothing. */
  stop: () => void;
  /** Show a stored review (ignored while one runs). */
  show: (workspaceId: string, view: ReviewView) => void;
  /** Stop anything running and forget the review (new review, workspace change, sign-out). */
  clear: () => void;
  /** The current workspace is now `workspaceId`: a review of another workspace is cleared. */
  workspaceChanged: (workspaceId: string | undefined) => void;
  setPageOpen: (open: boolean) => void;
}

export interface ReviewRunDeps {
  streamReview: (
    request: { workspaceId: string; documentIds: string[]; focus?: string; allowBackupProvider?: boolean },
    signal: AbortSignal
  ) => Promise<ReadableStreamDefaultReader<Uint8Array>>;
  /** The server finished the review (stored or failed): refresh the history list. */
  onEnded?: (workspaceId: string) => void;
}

type ApiError = { response?: { status?: number; data?: { message?: unknown } }; message?: string };

/** The server's message of a failed request, else the error's, else `fallback`. */
export const errorMessageOf = (err: unknown, fallback: string): string => {
  const e = err as ApiError;
  const server = e?.response?.data?.message;
  return typeof server === "string" && server ? server : e?.message || fallback;
};

const finishedWith = (view: ReviewView, error: { code: string; message: string }): ReviewView =>
  view.finished ? view : { ...view, finished: true, error };

export const createReviewRunStore = (deps: ReviewRunDeps) => {
  // The running review's request; null when none runs. Only the review that
  // owns it may change the state (a stopped review's late events are dropped).
  let controller: AbortController | null = null;

  return createStore<ReviewRunState>()((set, get) => {
    const abort = () => {
      if (!controller) return false;
      controller.abort();
      controller = null;
      return true;
    };

    return {
      run: null,
      isRunning: false,
      unseenResult: false,
      pageOpen: false,

      start: async (workspaceId, selection, focus, allowBackupProvider = false) => {
        if (get().isRunning) return;
        const documentIds = selection.map((paper) => paper.documentId);
        const invalid = reviewSelectionProblem(documentIds) ?? reviewFocusProblem(focus);
        if (invalid || !workspaceId) {
          set({
            run: {
              workspaceId: workspaceId ?? "",
              view: finishedWith(emptyReviewView(selection, focus), {
                code: "INVALID",
                message: invalid ?? "Please select a workspace.",
              }),
            },
            unseenResult: false,
          });
          return;
        }

        const mine = new AbortController();
        controller = mine;
        const isCurrent = () => controller === mine && !mine.signal.aborted;
        const update = (change: (view: ReviewView) => ReviewView) => {
          if (!isCurrent()) return;
          set((state) => (state.run ? { run: { ...state.run, view: change(state.run.view) } } : {}));
        };

        const trimmedFocus = focus.trim();
        set({ run: { workspaceId, view: emptyReviewView(selection, trimmedFocus) }, isRunning: true, unseenResult: false });
        let reachedServerEnd = false;
        try {
          const reader = await deps.streamReview(
            {
              workspaceId,
              documentIds,
              ...(trimmedFocus ? { focus: trimmedFocus } : {}),
              ...(allowBackupProvider ? { allowBackupProvider: true } : {}),
            },
            mine.signal
          );
          const outcome = await readReviewStream(reader, (event) => update((view) => applyReviewEvent(view, event)), isCurrent);
          if (!outcome || !isCurrent()) return;
          reachedServerEnd = true;
          if (outcome.kind === "incomplete") {
            update((view) => finishedWith(view, view.error ?? { code: "INCOMPLETE", message: REVIEW_INCOMPLETE_MESSAGE }));
          }
        } catch (err) {
          update((view) =>
            finishedWith(view, {
              code: "REQUEST_FAILED",
              message: errorMessageOf(err, "The review could not be started. Please try again."),
            })
          );
        } finally {
          if (controller === mine) {
            controller = null;
            set((state) => ({ isRunning: false, unseenResult: !state.pageOpen }));
            if (reachedServerEnd) deps.onEnded?.(workspaceId);
          }
        }
      },

      stop: () => {
        if (!abort()) return;
        set((state) => ({
          isRunning: false,
          run: state.run
            ? { ...state.run, view: finishedWith(state.run.view, { code: "STOPPED", message: REVIEW_STOPPED_MESSAGE }) }
            : null,
        }));
      },

      show: (workspaceId, view) => {
        if (get().isRunning) return;
        set({ run: { workspaceId, view }, unseenResult: false });
      },

      clear: () => {
        abort();
        set({ run: null, isRunning: false, unseenResult: false });
      },

      workspaceChanged: (workspaceId) => {
        const { run } = get();
        if (run && run.workspaceId !== workspaceId) get().clear();
      },

      setPageOpen: (open) => set(open ? { pageOpen: true, unseenResult: false } : { pageOpen: false }),
    };
  });
};

export type ReviewRunStore = ReturnType<typeof createReviewRunStore>;
