import { useStore } from "zustand";
import { streamReview } from "../api/review.api";
import { queryClient } from "../lib/queryClient";
import { useAuthStore } from "./auth.store";
import { useWorkspaceStore } from "./workspace.store";
import { createReviewRunStore, type ReviewRunState } from "./review-run.core";

/**
 * The tab's literature review, shared by the Literature Review page, the
 * sidebar and AppShell; it keeps running while the user is on other pages
 * (see review-run.core.ts for when it stops).
 */
export const reviewRunStore = createReviewRunStore({
  // Called lazily so this module does not need review.api evaluated first.
  streamReview: (request, signal) => streamReview(request, signal),
  onEnded: (workspaceId) => void queryClient.invalidateQueries({ queryKey: ["reviews", workspaceId] }),
});

export const useReviewRunStore = <T>(selector: (state: ReviewRunState) => T): T => useStore(reviewRunStore, selector);

// Another workspace: its review does not belong here.
useWorkspaceStore.subscribe((state, previous) => {
  const id = state.currentWorkspace?._id;
  if (id !== previous.currentWorkspace?._id) reviewRunStore.getState().workspaceChanged(id);
});

// Signed out (button, an expired session, another tab) or another account: stop and forget.
useAuthStore.subscribe((state, previous) => {
  if (!state.isAuthenticated || state.user?.id !== previous.user?.id) {
    if (previous.isAuthenticated) reviewRunStore.getState().clear();
  }
});
