import React, { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuthStore } from "../../store/auth.store";
import { useWorkspaceStore } from "../../store/workspace.store";
import { CreateWorkspaceModal } from "../workspace/CreateWorkspaceModal";
import { JoinWorkspaceModal } from "../workspace/JoinWorkspaceModal";
import { useReviewRunStore } from "../../store/review-run.store";
import { BrandLogo } from "../brand/BrandLogo";
import { useChatUnreadTotals } from "../../hooks/useChatUnread";
import { unreadBadge, unreadLabel } from "../../utils/chat";
import {
  Bot,
  LayoutDashboard,
  CheckSquare,
  FileText,
  Database,
  BarChart3,
  Cpu,
  BookOpen,
  FileCode,
  PenTool,
  Settings,
  Plus,
  ChevronsUpDown,
  LogIn,
  MessagesSquare,
  type LucideIcon,
} from "lucide-react";

interface SidebarProps {
  isCollapsed: boolean;
  onToggleCollapse: () => void;
}

interface NavItem {
  name: string;
  icon: LucideIcon;
  path: string;
}

const MAIN_ITEMS: NavItem[] = [
  { name: "Overview", icon: LayoutDashboard, path: "/dashboard" },
  { name: "Tasks", icon: CheckSquare, path: "/dashboard/tasks" },
  { name: "Documents", icon: FileText, path: "/dashboard/documents" },
  { name: "Team Chat", icon: MessagesSquare, path: "/dashboard/chat" },
  { name: "Sources", icon: Database, path: "/dashboard/sources" },
  { name: "Analytics", icon: BarChart3, path: "/dashboard/analytics" },
];

const AI_ITEMS: NavItem[] = [
  { name: "AI Researcher", icon: Cpu, path: "/dashboard/ai-researcher" },
  { name: "AI Agent", icon: Bot, path: "/dashboard/agent" },
  { name: "Literature Review", icon: BookOpen, path: "/dashboard/literature-review" },
  { name: "Meeting Notes", icon: FileCode, path: "/dashboard/meeting-notes" },
  { name: "Report Drafter", icon: PenTool, path: "/dashboard/report-drafter" },
];

const initialsOf = (name: string | undefined, fallback: string) =>
  name ? name.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase() : fallback;

/*
 * The notebook's left page: tracing paper with the exercise book's red double
 * margin line on its right edge. The current page is marked with a yellow
 * highlighter stroke; counts that need you are pink, work in progress is blue.
 */
export const Sidebar: React.FC<SidebarProps> = ({ isCollapsed, onToggleCollapse }) => {
  const location = useLocation();

  const { user } = useAuthStore();
  const { workspaces, currentWorkspace, setCurrentWorkspace } = useWorkspaceStore();
  const [showWorkspaceDropdown, setShowWorkspaceDropdown] = useState(false);
  const [isCreateWorkspaceModalOpen, setIsCreateWorkspaceModalOpen] = useState(false);
  const [isJoinWorkspaceModalOpen, setIsJoinWorkspaceModalOpen] = useState(false);
  // A literature review running (or finished unseen) while the user is elsewhere.
  const isReviewRunning = useReviewRunStore((state) => state.isRunning);
  const reviewEndedUnseen = useReviewRunStore((state) => state.unseenResult && state.run !== null);
  const reviewCompleted = useReviewRunStore((state) => state.run?.view.status === "completed");
  // Unread team chat messages; the Team Chat page keeps them live while it is open.
  const onChatPage = location.pathname.startsWith("/dashboard/chat");
  const chatTotals = useChatUnreadTotals(currentWorkspace?._id, { live: onChatPage }).data;
  const chatBadge = unreadBadge(chatTotals?.unread);
  const chatMentioned = (chatTotals?.mentions ?? 0) > 0;
  const chatLabel = chatTotals ? unreadLabel("Team Chat", chatTotals.unread, chatTotals.mentions) : undefined;

  const userRole = React.useMemo(() => {
    if (!currentWorkspace || !user) return "Member";
    return currentWorkspace.ownerId === user.id ? "Owner" : "Member";
  }, [currentWorkspace, user]);

  const initials = initialsOf(user?.name, "RM");
  const workspaceInitials = initialsOf(currentWorkspace?.name, "W");

  const isLinkActive = (path: string) => location.pathname === path;

  /** What a nav row shows after its name: the chat count or the review status. */
  const trailing = (item: NavItem) => {
    if (item.path === "/dashboard/chat" && chatBadge) {
      return (
        <span
          aria-hidden="true"
          title={chatLabel}
          className={
            isCollapsed
              ? `absolute top-0.5 right-0.5 min-w-3.5 h-3.5 px-1 rounded-full text-[9px] font-bold leading-none flex items-center justify-center tabular-nums ${
                  chatMentioned ? "bg-hl-pink text-on-hl" : "bg-accent-primary text-on-accent"
                }`
              : chatMentioned
                ? "ml-auto tag tag-pink tabular-nums"
                : "ml-auto text-[12px] font-semibold text-text-muted tabular-nums"
          }
        >
          {chatBadge}
        </span>
      );
    }
    if (item.path === "/dashboard/literature-review" && (isReviewRunning || reviewEndedUnseen)) {
      return (
        <>
          <span
            aria-hidden="true"
            className={`w-2 h-2 rounded-full shrink-0 ${isCollapsed ? "absolute top-1.5 right-1.5" : "ml-auto"} ${
              isReviewRunning
                ? "bg-hl-blue shadow-[0_0_0_3px_color-mix(in_srgb,var(--hl-blue)_45%,transparent)] animate-pulse"
                : reviewCompleted
                  ? "bg-hl-green shadow-[0_0_0_3px_color-mix(in_srgb,var(--hl-green)_45%,transparent)]"
                  : "bg-margin"
            }`}
          />
          <span className="sr-only">
            {isReviewRunning ? "(review in progress)" : reviewCompleted ? "(review ready)" : "(review ended without a result)"}
          </span>
        </>
      );
    }
    return null;
  };

  const navLink = (item: NavItem) => {
    const active = isLinkActive(item.path);
    return (
      <Link
        key={item.name}
        to={item.path}
        aria-current={active ? "page" : undefined}
        aria-label={item.path === "/dashboard/chat" ? chatLabel : undefined}
        className={`flex items-center rounded-[5px] transition-colors group relative ${
          isCollapsed ? "justify-center p-2" : "px-2 py-[7px] gap-[11px]"
        } ${
          active
            ? "text-text-primary font-[650]"
            : "text-text-secondary font-medium hover:text-text-primary hover:bg-text-primary/[0.045]"
        }`}
      >
        <item.icon
          className={`w-[17px] h-[17px] shrink-0 ${active ? "text-text-primary" : "text-text-muted group-hover:text-text-primary"}`}
          aria-hidden="true"
        />
        {!isCollapsed && <span className={`text-[15px] leading-tight py-px ${active ? "hl" : ""}`}>{item.name}</span>}
        {trailing(item)}

        {/* Tooltip for the collapsed rail */}
        {isCollapsed && (
          <div className="absolute left-full ml-2.5 px-2 py-1 sheet text-[12px] text-text-primary font-medium opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap pointer-events-none z-50">
            {item.name}
          </div>
        )}
      </Link>
    );
  };

  return (
    <aside
      className={`fixed left-0 top-0 bottom-0 h-full bg-bg-base margin-rule flex flex-col justify-between z-30 transition-all duration-300 ${
        isCollapsed ? "w-12" : "w-60"
      }`}
    >
      <div className={`flex flex-col flex-1 min-h-0 overflow-y-auto no-scrollbar ${isCollapsed ? "px-1.5 pr-2.5" : "pl-[18px] pr-[22px]"}`}>
        {/* Wordmark */}
        <div className={`h-16 flex items-center shrink-0 ${isCollapsed ? "justify-center" : ""}`}>
          <Link to="/dashboard" className="flex items-center gap-2 select-none text-text-primary no-underline">
            <BrandLogo size={isCollapsed ? 26 : 28} alt={isCollapsed ? "ResearchMind" : ""} />
            {!isCollapsed && <span className="wordmark">ResearchMind</span>}
          </Link>
        </div>

        {/* Workspace switcher: a sheet of paper with an ink stamp */}
        <div className="relative mt-1">
          {isCollapsed ? (
            <button
              onClick={() => onToggleCollapse()}
              className="w-8 h-8 rounded-[3px] bg-accent-primary text-hl-yellow dark:text-on-accent font-display text-[13px] flex items-center justify-center mx-auto cursor-pointer"
              title={currentWorkspace?.name || "Workspace"}
            >
              {workspaceInitials}
            </button>
          ) : (
            <div>
              <button
                onClick={() => setShowWorkspaceDropdown(!showWorkspaceDropdown)}
                aria-expanded={showWorkspaceDropdown}
                className="w-full flex items-center gap-2.5 p-2.5 sheet text-left cursor-pointer hover:border-border-strong transition-colors"
              >
                <span className="w-8 h-8 rounded-[3px] bg-accent-primary text-hl-yellow dark:text-on-accent font-display text-[15px] flex items-center justify-center shrink-0">
                  {workspaceInitials}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-bold text-text-primary leading-tight truncate">
                    {currentWorkspace?.name || "Select a workspace"}
                  </span>
                  <span className="block text-[12px] text-text-muted truncate mt-0.5">
                    Invite code {currentWorkspace?.inviteCode || "none"}
                  </span>
                </span>
                <ChevronsUpDown className="w-4 h-4 text-text-muted shrink-0" aria-hidden="true" />
              </button>

              {showWorkspaceDropdown && (
                <div className="absolute left-0 right-0 top-full mt-1.5 sheet py-1.5 z-40 max-h-72 overflow-y-auto">
                  <span className="block px-3 py-1 text-[12px] text-text-muted">Workspaces</span>
                  {workspaces.map((ws) => {
                    const current = currentWorkspace?._id === ws._id;
                    return (
                      <button
                        key={ws._id}
                        onClick={() => {
                          setCurrentWorkspace(ws);
                          setShowWorkspaceDropdown(false);
                        }}
                        aria-current={current ? "true" : undefined}
                        className={`w-full text-left px-3 py-2 text-[14px] flex items-center justify-between transition-colors cursor-pointer ${
                          current ? "text-text-primary font-semibold" : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary"
                        }`}
                      >
                        <span className={`truncate ${current ? "hl" : ""}`}>{ws.name}</span>
                      </button>
                    );
                  })}

                  <div className="border-t border-border-subtle mt-1.5 pt-2 px-2 grid gap-1.5">
                    <button
                      onClick={() => {
                        setShowWorkspaceDropdown(false);
                        setIsCreateWorkspaceModalOpen(true);
                      }}
                      className="w-full h-8 flex items-center justify-center gap-1.5 rounded-lg bg-accent-primary hover:bg-accent-hover text-on-accent text-[13px] font-semibold transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>New workspace</span>
                    </button>
                    <button
                      onClick={() => {
                        setShowWorkspaceDropdown(false);
                        setIsJoinWorkspaceModalOpen(true);
                      }}
                      className="w-full h-8 flex items-center justify-center gap-1.5 rounded-lg border border-border-strong hover:border-text-secondary text-text-primary text-[13px] font-semibold transition-colors cursor-pointer"
                    >
                      <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Join a workspace</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Navigation */}
        <nav aria-label="Main" className="flex-1 mt-6 grid content-start gap-[22px] pb-4">
          <div className="grid gap-px">{MAIN_ITEMS.map(navLink)}</div>
          <div className="grid gap-px">
            {!isCollapsed && <span className="block px-2 pb-1.5 text-[12px] font-medium text-text-muted">AI tools</span>}
            {AI_ITEMS.map(navLink)}
          </div>
        </nav>
      </div>

      {/* Foot: settings and who is signed in */}
      <div className={`shrink-0 pb-3 grid gap-1 ${isCollapsed ? "px-1.5 pr-2.5" : "pl-[18px] pr-[22px]"}`}>
        <Link
          to="/dashboard/settings"
          aria-current={isLinkActive("/dashboard/settings") ? "page" : undefined}
          className={`flex items-center rounded-[5px] transition-colors group relative ${
            isCollapsed ? "justify-center p-2" : "px-2 py-[7px] gap-[11px]"
          } ${
            isLinkActive("/dashboard/settings")
              ? "text-text-primary font-[650]"
              : "text-text-secondary font-medium hover:text-text-primary hover:bg-text-primary/[0.045]"
          }`}
        >
          <Settings className="w-[17px] h-[17px] text-text-muted group-hover:text-text-primary shrink-0" aria-hidden="true" />
          {!isCollapsed && (
            <span className={`text-[15px] ${isLinkActive("/dashboard/settings") ? "hl" : ""}`}>Workspace settings</span>
          )}
          {isCollapsed && (
            <div className="absolute left-full ml-2.5 px-2 py-1 sheet text-[12px] text-text-primary font-medium opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap pointer-events-none z-50">
              Workspace settings
            </div>
          )}
        </Link>

        <div
          className={`flex items-center border-t border-border-default mt-2 ${isCollapsed ? "justify-center pt-2.5" : "gap-2.5 px-2 pt-2.5"}`}
          title={isCollapsed ? `${user?.name || "User"}, ${userRole}` : undefined}
        >
          <span className="w-[30px] h-[30px] rounded-full bg-hl-yellow text-on-hl text-[11px] font-bold tracking-[0.02em] flex items-center justify-center shrink-0">
            {initials}
          </span>
          {!isCollapsed && (
            <span className="min-w-0 flex-1">
              <span className="block text-[13.5px] font-[650] text-text-primary leading-tight truncate">
                {user?.name || "Researcher"}
              </span>
              <span className="block text-[12px] text-text-muted truncate">{userRole}</span>
            </span>
          )}
        </div>
      </div>

      <CreateWorkspaceModal isOpen={isCreateWorkspaceModalOpen} onClose={() => setIsCreateWorkspaceModalOpen(false)} />
      <JoinWorkspaceModal isOpen={isJoinWorkspaceModalOpen} onClose={() => setIsJoinWorkspaceModalOpen(false)} />
    </aside>
  );
};
