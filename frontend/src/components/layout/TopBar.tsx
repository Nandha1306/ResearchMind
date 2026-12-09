import React, { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { MAX_UI_QUERY_LENGTH } from "../../utils/navigation";
import { useAuthStore } from "../../store/auth.store";
import { useWorkspaceStore } from "../../store/workspace.store";
import { useSignOut } from "../../hooks/useSignOut";
import { useTheme } from "../../lib/theme";
import {
  Menu,
  Search,
  Bell,
  Sun,
  Moon,
  PanelLeftClose,
  PanelLeft,
  LogOut,
  Loader2,
} from "lucide-react";

interface TopBarProps {
  isSidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onOpenMobileSidebar: () => void;
  onToggleRightPanel: () => void;
  isRightPanelVisible: boolean;
}

export const TopBar: React.FC<TopBarProps> = ({
  isSidebarCollapsed,
  onToggleSidebar,
  onOpenMobileSidebar,
  onToggleRightPanel,
  isRightPanelVisible,
}) => {
  const location = useLocation();
  const { user } = useAuthStore();
  const { currentWorkspace } = useWorkspaceStore();
  const { signOut, isSigningOut } = useSignOut();
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement | null>(null);

  /*
   * "Search or ask ResearchMind" (P1-A25): submitting asks the AI researcher,
   * the same hand-off as the right-panel ask box. Cmd/Ctrl+K focuses it, as
   * the shortcut badge promises.
   */
  const navigate = useNavigate();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [searchText, setSearchText] = useState("");
  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const question = searchText.trim();
    if (!question) return;
    navigate("/dashboard/ai-researcher", { state: { initialQuery: question } });
    setSearchText("");
    searchInputRef.current?.blur();
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const { theme, toggleTheme } = useTheme();

  // Close the account menu on an outside click or Escape.
  useEffect(() => {
    if (!isUserMenuOpen) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setIsUserMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsUserMenuOpen(false);
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isUserMenuOpen]);

  // Compute page label for breadcrumb
  const getPageLabel = () => {
    const path = location.pathname;
    if (path === "/dashboard") return "Overview";
    if (path.startsWith("/dashboard/tasks")) return "Tasks";
    if (path.startsWith("/dashboard/documents")) return "Documents";
    if (path.startsWith("/dashboard/chat")) return "Team Chat";
    if (path.startsWith("/dashboard/sources")) return "Sources";
    if (path.startsWith("/dashboard/analytics")) return "Analytics";
    if (path.startsWith("/dashboard/ai-researcher")) return "AI Researcher";
    if (path.startsWith("/dashboard/agent")) return "AI Agent";
    if (path.startsWith("/dashboard/literature-review")) return "Literature Review";
    if (path.startsWith("/dashboard/meeting-notes")) return "Meeting Notes";
    if (path.startsWith("/dashboard/report-drafter")) return "Report Drafter";
    if (path.startsWith("/dashboard/settings")) return "Settings";
    return "Overview";
  };

  const userInitials = user?.name
    ? user.name.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase()
    : "U";

  const iconButton =
    "w-9 h-9 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] transition-colors cursor-pointer shrink-0";

  return (
    <header className="h-14 bg-bg-base/90 backdrop-blur-md border-b border-border-default px-4 md:px-6 flex items-center gap-3 sticky top-0 z-20">
      {/* Mobile: open the sidebar */}
      <button onClick={onOpenMobileSidebar} className={`${iconButton} md:hidden -ml-1.5`} title="Open the menu" aria-label="Open the menu">
        <Menu className="w-5 h-5" />
      </button>

      {/* Desktop: fold the sidebar to a rail */}
      <button
        onClick={onToggleSidebar}
        className={`${iconButton} hidden md:grid -ml-2`}
        title={isSidebarCollapsed ? "Expand Sidebar" : "Collapse Sidebar"}
        aria-label={isSidebarCollapsed ? "Expand the sidebar" : "Collapse the sidebar"}
      >
        {isSidebarCollapsed ? <PanelLeft className="w-[18px] h-[18px]" /> : <PanelLeftClose className="w-[18px] h-[18px]" />}
      </button>

      {/* Where you are: Workspace / Page */}
      <p className="text-[13.5px] text-text-muted whitespace-nowrap overflow-hidden text-ellipsis min-w-0 max-w-[160px] sm:max-w-xs md:max-w-md select-none">
        <span>{currentWorkspace?.name || "Workspace"}</span>
        <span aria-hidden="true"> / </span>
        <strong className="text-text-primary font-[650]">{getPageLabel()}</strong>
      </p>

      {/* Ask ResearchMind: a sheet you can write a question on */}
      <form onSubmit={submitSearch} role="search" className="hidden sm:flex items-center ml-auto w-[min(380px,40vw)] relative">
        <Search className="w-4 h-4 absolute left-3 text-text-muted pointer-events-none" aria-hidden="true" />
        <input
          ref={searchInputRef}
          type="text"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          maxLength={MAX_UI_QUERY_LENGTH}
          aria-label="Ask ResearchMind"
          placeholder="Ask your documents a question"
          className="w-full h-[38px] pl-9 pr-14 text-[13.5px] text-text-primary bg-bg-surface border border-border-strong rounded-lg hover:border-text-secondary focus:border-text-primary focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--hl-yellow)_75%,transparent)] outline-none transition-[border-color,box-shadow]"
        />
        <kbd className="absolute right-2.5 text-[11px] font-semibold px-1.5 py-px rounded border border-border-strong border-b-2 bg-bg-surface text-text-secondary select-none pointer-events-none">
          Ctrl K
        </kbd>
      </form>

      <div className="flex items-center gap-1 ml-auto sm:ml-2">
        {/* The insight panel on the right */}
        <button
          onClick={onToggleRightPanel}
          aria-pressed={isRightPanelVisible}
          className={`${iconButton} ${isRightPanelVisible ? "text-text-primary bg-text-primary/[0.06]" : ""}`}
          title="Toggle Right Context Panel"
          aria-label="Show or hide the workspace panel"
        >
          <PanelLeft className="w-[18px] h-[18px] rotate-180" />
        </button>

        {/* Paper or night */}
        <button
          onClick={toggleTheme}
          className={iconButton}
          title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
          aria-label={theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme"}
        >
          {theme === "dark" ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
        </button>

        {/* Notifications are not built yet: shown disabled, with no fake unread dot. */}
        <button
          type="button"
          disabled
          aria-disabled="true"
          className={`${iconButton} opacity-45 cursor-not-allowed hover:bg-transparent hover:text-text-secondary`}
          title="Notifications are not available yet"
        >
          <Bell className="w-[18px] h-[18px]" />
        </button>

        {/* Account menu */}
        <div className="relative ml-1.5 shrink-0" ref={userMenuRef}>
          <button
            type="button"
            onClick={() => setIsUserMenuOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={isUserMenuOpen}
            aria-label={user?.name ? `Account menu for ${user.name}` : "Account menu"}
            className="w-[30px] h-[30px] rounded-full bg-hl-yellow text-on-hl text-[11px] font-bold tracking-[0.02em] flex items-center justify-center select-none cursor-pointer"
          >
            {userInitials}
          </button>

          {isUserMenuOpen && (
            <div role="menu" aria-label="Account" className="absolute right-0 top-full mt-2 w-60 sheet py-1.5 z-50">
              <div className="px-3 py-2 border-b border-border-subtle">
                <p className="text-[13.5px] font-[650] text-text-primary truncate">{user?.name || "Signed in"}</p>
                {user?.email && <p className="text-[12px] text-text-muted truncate mt-0.5">{user.email}</p>}
              </div>

              <button
                type="button"
                role="menuitem"
                onClick={signOut}
                disabled={isSigningOut}
                className="w-full mt-1 px-3 py-2 text-left text-[13.5px] font-medium text-text-secondary hover:text-error hover:bg-error/10 flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus:outline-none focus:bg-error/10 focus:text-error"
              >
                {isSigningOut ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogOut className="w-3.5 h-3.5" />}
                <span>{isSigningOut ? "Signing out..." : "Sign Out"}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
