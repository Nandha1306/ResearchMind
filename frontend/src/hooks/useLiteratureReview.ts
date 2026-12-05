import { useCallback, useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchReview, fetchReviewOptions, fetchReviews } from "../api/review.api";
import { documentApi } from "../api/document.api";
import type { ReviewPage, ReviewRecord } from "../types/review.types";
import { reviewNoteProblem, reviewNoteTitle, viewFromReviewRecord } from "../utils/review-stream";
import { reviewRunStore, useReviewRunStore } from "../store/review-run.store";
import { errorMessageOf as messageOf, type ReviewSelection } from "../store/review-run.core";

export type { ReviewSelection };

export type SaveState = { status: "idle" } | { status: "saving" } | { status: "saved"; noteId: string } | { status: "error"; message: string };

/**
 * Literature review (Phase 6): the tab's review, the user's own review
 * history, and saving a review as a note. The review itself lives in
 * store/review-run.store.ts so it keeps running while the user is on another
 * page; the state logic is in utils/review-stream.ts (pure, unit-tested).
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
  const run = useReviewRunStore((state) => state.run);
  const isRunning = useReviewRunStore((state) => state.isRunning);
  // Only a review of the current workspace is shown.
  const view = run && run.workspaceId === workspaceId ? run.view : null;
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const openRequestRef = useRef(0);

  // The page is open: a finished review is "seen" (no sidebar dot).
  useEffect(() => {
    reviewRunStore.getState().setPageOpen(true);
    return () => reviewRunStore.getState().setPageOpen(false);
  }, []);

  // The save state belongs to the review shown: another review starts at idle.
  const shownKey = view ? `${view.reviewId ?? ""}|${view.title}|${view.finished}` : "";
  const [saveEntry, setSaveEntry] = useState<{ key: string; state: SaveState }>({ key: "", state: { status: "idle" } });
  const save: SaveState = saveEntry.key === shownKey ? saveEntry.state : { status: "idle" };
  const setSave = useCallback((state: SaveState) => setSaveEntry({ key: shownKey, state }), [shownKey]);

  const history = useInfiniteQuery<ReviewPage, Error, { pages: ReviewPage[] }, (string | undefined)[], string | null>({
    queryKey: ["reviews", workspaceId],
    queryFn: ({ pageParam }) => fetchReviews(workspaceId as string, pageParam),
    initialPageParam: null,
    getNextPageParam: (last) => (last.meta?.hasMore && last.meta.nextCursor ? last.meta.nextCursor : undefined),
    enabled: Boolean(workspaceId),
    staleTime: 1000 * 30,
  });
  const reviews: ReviewRecord[] = history.data?.pages.flatMap((page) => page.data) ?? [];

  // Whether a backup AI provider can be offered (server configuration; rarely changes).
  const options = useQuery({ queryKey: ["review-options"], queryFn: fetchReviewOptions, staleTime: 1000 * 60 * 10 });
  const backupProvider = options.data?.backupProvider ?? null;

  const cancelOpening = useCallback(() => {
    openRequestRef.current++;
    setOpeningId(null);
    setOpenError(null);
  }, []);

  const start = useCallback(
    (selection: ReviewSelection[], focus: string, allowBackupProvider = false) => {
      cancelOpening();
      void reviewRunStore.getState().start(workspaceId, selection, focus, allowBackupProvider && backupProvider !== null);
    },
    [workspaceId, cancelOpening, backupProvider]
  );

  const stop = useCallback(() => reviewRunStore.getState().stop(), []);

  /** Open a stored review (the list has no text: the full review is fetched). Not while a review runs. */
  const openReview = useCallback(
    async (record: ReviewRecord) => {
      if (reviewRunStore.getState().isRunning || !workspaceId) return;
      cancelOpening();
      const request = openRequestRef.current;
      setOpeningId(record._id);
      try {
        const full = await fetchReview(record._id);
        if (openRequestRef.current !== request) return;
        reviewRunStore.getState().show(workspaceId, viewFromReviewRecord(full, documentNames));
      } catch (err) {
        if (openRequestRef.current !== request) return;
        setOpenError(messageOf(err, "This review could not be opened. Please try again."));
      } finally {
        if (openRequestRef.current === request) setOpeningId(null);
      }
    },
    [workspaceId, documentNames, cancelOpening]
  );

  const clear = useCallback(() => {
    cancelOpening();
    reviewRunStore.getState().clear();
  }, [cancelOpening]);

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
  }, [view, workspaceId, save.status, setSave, queryClient]);

  return {
    view,
    isRunning,
    backupProvider,
    run: start,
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
