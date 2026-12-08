import React, { lazy, useEffect } from "react";
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation, useParams } from "react-router-dom";
import { useAuthStore } from "../store/auth.store";
import { defaultRouteFor, postLoginDestination, resolveWorkspaceDeepLink } from "../utils/navigation";
import { LoginPage } from "../pages/LoginPage";
import { RegisterPage } from "../pages/RegisterPage";
import { CreateWorkspacePage } from "../pages/CreateWorkspacePage";
import { ProtectedRoute } from "./ProtectedRoute";
import { useWorkspaceStore } from "../store/workspace.store";
import { useSignOut } from "../hooks/useSignOut";
import { Loader2, AlertCircle, RotateCcw, LogOut } from "lucide-react";

// Full-screen state shown while the workspace list is being resolved for the
// first time in this session.
const WorkspaceResolvingScreen: React.FC = () => (
  <div className="min-h-screen bg-bg-base flex flex-col items-center justify-center gap-3" role="status">
    <Loader2 className="w-7 h-7 animate-spin text-text-primary" />
    <span className="text-text-muted text-[13.5px]">Verifying workspaces...</span>
  </div>
);

// Full-screen state shown when the workspace list could not be loaded at all.
// This must NOT fall through to the onboarding redirect: a failed request is
// not the same thing as "this user has no workspaces".
const WorkspaceUnavailableScreen: React.FC<{
  message: string | null;
  onRetry: () => void;
}> = ({ message, onRetry }) => {
  // This screen replaces the whole app shell, so the TopBar account menu is not
  // mounted. Without its own Sign Out a user whose workspace service is down
  // would be stranded inside the authenticated app with no way out.
  const { signOut, isSigningOut } = useSignOut();

  return (
    <div className="min-h-screen bg-bg-base flex flex-col items-center justify-center p-6">
      <div className="sheet w-full max-w-md p-7">
        <p className="flex items-center gap-2 text-[13.5px] font-semibold text-error">
          <AlertCircle className="w-4 h-4" aria-hidden="true" />
          <span>Something went wrong</span>
        </p>
        <h2 className="section-title mt-2">Couldn't load your workspaces</h2>
        <p className="font-read text-[15px] leading-relaxed text-text-secondary mt-2">
          {message || "We couldn't reach the workspace service. Check your connection and try again."}
        </p>
        <div className="flex items-center gap-2.5 mt-6">
          <button onClick={onRetry} className="btn-ink">
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Try again</span>
          </button>
          <button onClick={signOut} disabled={isSigningOut} className="btn-quiet">
            {isSigningOut ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <LogOut className="w-3.5 h-3.5" />
            )}
            <span>{isSigningOut ? "Signing out..." : "Sign Out"}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

/**
 * Guard for every workspace-scoped route.
 *
 * The zero-workspace decision may only be made AFTER the workspace list has
 * actually been resolved from the server. `workspaces.length === 0` on its own
 * is ambiguous: at first render it just means "not fetched yet".
 *
 * `hasFetchedWorkspaces` (not `isLoading`) is the gate on purpose. `isLoading`
 * is shared with createWorkspace/joinWorkspace, and CreateWorkspaceModal is
 * rendered inside this guard via Sidebar -> AppShell — blocking on `isLoading`
 * would tear the whole app down to a loading screen mid-submit.
 */
const OnboardingGuard: React.FC = () => {
  const workspaces = useWorkspaceStore((state) => state.workspaces);
  const hasFetchedWorkspaces = useWorkspaceStore((state) => state.hasFetchedWorkspaces);
  const isFetchingWorkspaces = useWorkspaceStore((state) => state.isFetchingWorkspaces);
  const error = useWorkspaceStore((state) => state.error);
  const fetchWorkspaces = useWorkspaceStore((state) => state.fetchWorkspaces);

  useEffect(() => {
    fetchWorkspaces();
  }, [fetchWorkspaces]);

  // The list is "undecided" until the first fetch settles, and again whenever a
  // fetch is in flight with nothing to fall back on (e.g. a retry after an
  // error). Requiring `workspaces.length === 0` here keeps a background refetch
  // from tearing the mounted dashboard down to a loading screen.
  const isUndecided =
    !hasFetchedWorkspaces || (isFetchingWorkspaces && workspaces.length === 0);

  // 1. Not resolved yet — hold. Never redirect on an unresolved empty list.
  if (isUndecided) {
    return <WorkspaceResolvingScreen />;
  }

  // 2. Resolved, but the request failed and we have nothing to show. Offer a
  //    retry instead of misreading the failure as "no workspaces".
  if (error && workspaces.length === 0) {
    return <WorkspaceUnavailableScreen message={error} onRetry={fetchWorkspaces} />;
  }

  // 3. Resolved and genuinely empty — this user needs onboarding.
  if (workspaces.length === 0) {
    return <Navigate to="/create-workspace" replace />;
  }

  return <Outlet />;
};

import { AppShell } from "../layouts/AppShell";
import { OverviewPage } from "../pages/OverviewPage";

/*
 * ARC-011: the heavy pages are separate chunks, loaded on first visit (the
 * PDF viewer and the KaTeX renderer come with them). AppShell wraps its
 * <Outlet/> in <Suspense>. Chunks load from same-origin /assets, so the CSP
 * is unchanged.
 */
const DocumentsPage = lazy(() => import("../pages/DocumentsPage").then((m) => ({ default: m.DocumentsPage })));
const SemanticSearchPage = lazy(() =>
  import("../pages/SemanticSearchPage").then((m) => ({ default: m.SemanticSearchPage }))
);
const MeetingSummarizerPage = lazy(() =>
  import("../pages/MeetingSummarizerPage").then((m) => ({ default: m.MeetingSummarizerPage }))
);
const KanbanPage = lazy(() => import("../pages/KanbanPage").then((m) => ({ default: m.KanbanPage })));
const AgentPage = lazy(() => import("../pages/AgentPage").then((m) => ({ default: m.AgentPage })));
const ChatPage = lazy(() => import("../pages/ChatPage").then((m) => ({ default: m.ChatPage })));
const LiteratureReviewPage = lazy(() =>
  import("../pages/LiteratureReviewPage").then((m) => ({ default: m.LiteratureReviewPage }))
);

/*
 * A page that is not built yet: the page's title and what it will be for,
 * over a blank ruled sheet. No sample data.
 */
const PlaceholderPage: React.FC<{ title: string; lede: string }> = ({ title, lede }) => {
  return (
    <div className="px-6 md:px-9 pt-10 pb-20 max-w-[1320px] w-full">
      <header className="mb-8">
        <h1 className="page-title">{title}</h1>
        <p className="page-lede mt-3">{lede}</p>
      </header>
      <div
        className="sheet max-w-[720px] h-64 relative overflow-hidden bg-[repeating-linear-gradient(to_bottom,transparent_0,transparent_31px,var(--border-subtle)_31px,var(--border-subtle)_32px)]"
        aria-hidden="true"
      >
        <span className="absolute inset-y-0 left-14 w-px bg-margin/70" />
      </div>
      <p className="mt-4 text-[13.5px] text-text-muted">This page is not built yet.</p>
    </div>
  );
};

/**
 * `/app/workspace/:id/search` (REQ-128): open the AI researcher for the
 * workspace in the URL. A member's workspace is selected first; a malformed
 * id or a workspace the user does not belong to redirects without switching.
 * Router state (e.g. `initialQuery`) is kept for a member's workspace.
 */
const WorkspaceSearchDeepLink: React.FC = () => {
  const { id } = useParams();
  const location = useLocation();
  const workspaces = useWorkspaceStore((state) => state.workspaces);
  const currentId = useWorkspaceStore((state) => state.currentWorkspace?._id);
  const setCurrentWorkspace = useWorkspaceStore((state) => state.setCurrentWorkspace);
  const resolution = resolveWorkspaceDeepLink(workspaces, currentId, id);
  const target = resolution.action === "select" ? resolution.workspace : null;

  useEffect(() => {
    if (target) setCurrentWorkspace(target);
  }, [target, setCurrentWorkspace]);

  // Selecting: render nothing until the store has switched (next render stays).
  if (resolution.action === "select") return null;
  return (
    <Navigate
      replace
      to="/dashboard/ai-researcher"
      state={resolution.action === "stay" ? location.state : undefined}
    />
  );
};

/** Unknown URLs (and "/"): the dashboard when signed in, otherwise sign-in. */
const DefaultRedirect: React.FC = () => {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  return <Navigate to={defaultRouteFor(isAuthenticated)} replace />;
};

/** Sign-in / sign-up pages are for signed-out users only. */
const GuestOnly: React.FC<{ children: React.ReactElement }> = ({ children }) => {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const location = useLocation();
  if (isAuthenticated) {
    return <Navigate to={postLoginDestination(location.state)} replace />;
  }
  return children;
};

export const AppRouter: React.FC = () => {
  return (
    <BrowserRouter>
      <Routes>
        {/* Public Routes */}
        <Route path="/login" element={<GuestOnly><LoginPage /></GuestOnly>} />
        <Route path="/register" element={<GuestOnly><RegisterPage /></GuestOnly>} />

        {/* Protected Routes */}
        <Route element={<ProtectedRoute />}>
          {/* Dashboard Guard: verify user has at least 1 workspace */}
          <Route element={<OnboardingGuard />}>
            {/* App Layout Shell wrapping all authenticated dashboard pages */}
            <Route element={<AppShell />}>
              <Route path="/dashboard" element={<OverviewPage />} />
              <Route path="/dashboard/tasks" element={<KanbanPage />} />
              <Route path="/dashboard/documents" element={<DocumentsPage />} />
              <Route path="/dashboard/chat" element={<ChatPage />} />
              <Route path="/dashboard/sources" element={<PlaceholderPage title="Sources" lede="This page will list every paper your team has cited, as a reference list you can copy into the report." />} />
              <Route path="/dashboard/analytics" element={<PlaceholderPage title="Analytics" lede="This page will show how the project moves over time: questions asked, documents added and tasks finished." />} />
              <Route path="/dashboard/ai-researcher" element={<SemanticSearchPage />} />
              <Route path="/dashboard/agent" element={<AgentPage />} />
              <Route path="/app/workspace/:id/search" element={<WorkspaceSearchDeepLink />} />
              <Route path="/dashboard/literature-review" element={<LiteratureReviewPage />} />
              <Route path="/dashboard/meeting-notes" element={<MeetingSummarizerPage />} />
              <Route path="/dashboard/report-drafter" element={<PlaceholderPage title="Report drafter" lede="This page will help you draft report sections from your team's notes and sources." />} />
              <Route path="/dashboard/settings" element={<PlaceholderPage title="Workspace settings" lede="This page will let you rename the workspace, change its invite code and manage its members. For now, members are listed in the workspace panel on the right." />} />
            </Route>
          </Route>

          {/* Onboarding & Creation Route: accessible to all authenticated users */}
          <Route path="/create-workspace" element={<CreateWorkspacePage />} />
        </Route>

        {/* Default Redirects */}
        <Route path="*" element={<DefaultRedirect />} />
      </Routes>
    </BrowserRouter>
  );
};
