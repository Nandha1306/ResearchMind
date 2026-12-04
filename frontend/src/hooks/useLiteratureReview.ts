import { useCallback, useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { fetchReview, fetchReviews, streamReview } from "../api/review.api";
import { documentApi } from "../api/document.api";
import type { ReviewPage, ReviewRecord } from "../types/review.types";
import { reviewFocusProblem, reviewSelectionProblem } from "../lib/validations/review.schema";
import {
  REVIEW_INCOMPLETE_MESSAGE,
  REVIEW_STOPPED_MESSAGE,
  applyReviewEvent,
  emptyReviewView,
  readReviewStream,
  reviewNoteProblem,
  reviewNoteTitle,
  viewFromReviewRecord,
  type ReviewView,
} from "../utils/review-stream";

type ApiError = { response?: { status?: number; data?: { message?: unknown } }; message?: string };

const messageOf = (err: unknown, fallback: string): string => {
  const e = err as ApiError;
  const server = e?.response?.data?.message;
  return typeof server === "string" && server ? server : e?.message || fallback;
};

export interface ReviewSelection {
  documentId: string;
  name: string;
}

export type SaveState = { status: "idle" } | { status: "saving" } | { status: "saved"; noteId: string } | { status: "error"; message: string };

/**
 * Literature review (Phase 6, PR 2): one live review at a time, the user's own
 * review history, and saving a review as a note. The state logic lives in
 * utils/review-stream.ts (pure, unit-tested); this hook wires it to the API.
 */
export const useLiteratureReview = ({
  workspaceId,
  documentNames,
}: {
  workspaceId: string | undefined;
  /** Document id -> file name, to name skipped papers of stored reviews. */
  documentNames: Record<string, string>;
}) => {
  const queryClient = useQueryClient();
  const [view, setView] = useState<ReviewView | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const abortRef = useRef<AbortController | null>(null);
  const openRequestRef = useRef(0);

  const history = useInfiniteQuery<ReviewPage, Error, { pages: ReviewPage[] }, (string | undefined)[], string | null>({
    queryKey: ["reviews", workspaceId],
    queryFn: ({ pageParam }) => fetchReviews(workspaceId as string, pageParam),
    initialPageParam: null,
    getNextPageParam: (last) => (last.meta?.hasMore && last.meta.nextCursor ? last.meta.nextCursor : undefined),
    enabled: Boolean(workspaceId),
    staleTime: 1000 * 30,
  });
  const reviews: ReviewRecord[] = history.data?.pages.flatMap((page) => page.data) ?? [];

  const refreshHistory = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["reviews", workspaceId] });
  }, [queryClient, workspaceId]);

  const reset = useCallback(() => {
    if (abortRef.current) {
      // A review in progress is stopped (the server stores nothing).
      abortRef.current.abort();
      abortRef.current = null;
      setView((current) =>
        current && !current.finished ? { ...current, finished: true, error: { code: "STOPPED", message: REVIEW_STOPPED_MESSAGE } } : current
      );
    }
    openRequestRef.current++;
    setIsRunning(false);
    setOpeningId(null);
    setOpenError(null);
    setSave({ status: "idle" });
  }, []);

  // A different workspace: drop the current review (not on mount).
  const lastWorkspaceIdRef = useRef(workspaceId);
  useEffect(() => {
    if (lastWorkspaceIdRef.current === workspaceId) return;
    lastWorkspaceIdRef.current = workspaceId;
    reset();
    setView(null);
  }, [workspaceId, reset]);

  // Leaving the page stops a review in progress (the server then stores nothing).
  useEffect(() => () => abortRef.current?.abort(), []);

  const run = useCallback(
    async (selection: ReviewSelection[], focus: string) => {
      const documentIds = selection.map((paper) => paper.documentId);
      const invalid = reviewSelectionProblem(documentIds) ?? reviewFocusProblem(focus);
      if (invalid || !workspaceId) {
        setView({
          ...emptyReviewView(selection, focus),
          finished: true,
          error: { code: "INVALID", message: invalid ?? "Please select a workspace." },
        });
        return;
      }
      reset();
      const controller = new AbortController();
      abortRef.current = controller;
      const isCurrent = () => abortRef.current === controller && !controller.signal.aborted;

      const trimmedFocus = focus.trim();
      setView(emptyReviewView(selection, trimmedFocus));
      setIsRunning(true);
      try {
        const reader = await streamReview(
          { workspaceId, documentIds, ...(trimmedFocus ? { focus: trimmedFocus } : {}) },
          controller.signal
        );
        const outcome = await readReviewStream(
          reader,
          (event) => {
            if (isCurrent()) setView((current) => (current ? applyReviewEvent(current, event) : current));
          },
          isCurrent
        );
        if (!outcome || !isCurrent()) return;
        if (outcome.kind === "incomplete") {
          setView((current) =>
            current
              ? { ...current, finished: true, error: current.error ?? { code: "INCOMPLETE", message: REVIEW_INCOMPLETE_MESSAGE } }
              : current
          );
        }
        refreshHistory();
      } catch (err) {
        if (!isCurrent()) return;
        setView((current) =>
          current
            ? {
                ...current,
                finished: true,
                error: { code: "REQUEST_FAILED", message: messageOf(err, "The review could not be started. Please try again.") },
              }
            : current
        );
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsRunning(false);
        }
      }
    },
    [workspaceId, refreshHistory, reset]
  );

  const stop = useCallback(() => {
    if (!abortRef.current) return;
    abortRef.current.abort();
    abortRef.current = null;
    setIsRunning(false);
    setView((current) =>
      current && !current.finished ? { ...current, finished: true, error: { code: "STOPPED", message: REVIEW_STOPPED_MESSAGE } } : current
    );
  }, []);

  /** Open a stored review (the list has no text: the full review is fetched). */
  const openReview = useCallback(
    async (record: ReviewRecord) => {
      reset();
      const request = ++openRequestRef.current;
      setOpeningId(record._id);
      try {
        const full = await fetchReview(record._id);
        if (openRequestRef.current !== request) return;
        setView(viewFromReviewRecord(full, documentNames));
      } catch (err) {
        if (openRequestRef.current !== request) return;
        setOpenError(messageOf(err, "This review could not be opened. Please try again."));
      } finally {
        if (openRequestRef.current === request) setOpeningId(null);
      }
    },
    [reset, documentNames]
  );

  const clear = useCallback(() => {
    reset();
    setView(null);
  }, [reset]);

  /** Save the finished review as a "literature_review" note (indexed for search like any note). */
  const saveAsNote = useCallback(async () => {
    if (!view?.finished || view.status !== "completed" || !workspaceId) return;
    if (save.status === "saving" || save.status === "saved") return;
    const problem = reviewNoteProblem(view.markdown);
    if (problem) {
      setSave({ status: "error", message: problem });
      return;
    }
    setSave({ status: "saving" });
    try {
      const note = await documentApi.createNote(workspaceId, {
        title: reviewNoteTitle(view.title),
        content: view.markdown.trim(),
        noteType: "literature_review",
      });
      setSave({ status: "saved", noteId: note._id });
      void queryClient.invalidateQueries({ queryKey: ["documents", workspaceId] });
    } catch (err) {
      setSave({ status: "error", message: messageOf(err, "The review could not be saved as a note. Please try again.") });
    }
  }, [view, workspaceId, save.status, queryClient]);

  return {
    view,
    isRunning,
    run,
    stop,
    openReview,
    openingId,
    openError,
    clear,
    save,
    saveAsNote,
    reviews,
    historyLoading: history.isLoading,
    historyError: history.error,
    hasMoreHistory: Boolean(history.hasNextPage),
    loadMoreHistory: () => void history.fetchNextPage(),
    loadingMoreHistory: history.isFetchingNextPage,
  };
};
