import React, { useState, useMemo, useRef, useEffect } from "react";
import { MAX_UI_QUERY_LENGTH } from "../../utils/navigation";
import { useNavigate, useLocation } from "react-router-dom";
import { useWorkspaceStore } from "../../store/workspace.store";
import { useAuthStore } from "../../store/auth.store";
import { useWorkspaceDocuments } from "../../hooks/useDocuments";
import { WorkspaceMembersList } from "../workspace/WorkspaceMembersList";
import { Send, ArrowRight } from "lucide-react";

interface RightContextPanelProps {
  isVisible: boolean;
  onClose?: () => void;
}

/*
 * The workspace panel: tracing paper beside the page, with the project's
 * figures, its members, a few shortcuts and a line to ask a question on.
 */
export const RightContextPanel: React.FC<RightContextPanelProps> = ({ isVisible }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { currentWorkspace } = useWorkspaceStore();
  const { user } = useAuthStore();
  const workspaceId = currentWorkspace?._id;
  const { data: documents = [] } = useWorkspaceDocuments(workspaceId);

  const [chatMessage, setChatMessage] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Dynamic context metrics
  const indexedCount = useMemo(() => {
    return documents.filter((d) => d.embeddingStatus === "indexed").length;
  }, [documents]);

  const pdfCount = useMemo(() => {
    return documents.filter((d) => d.fileType === "pdf").length;
  }, [documents]);

  const docxCount = useMemo(() => {
    return documents.filter((d) => d.fileType === "docx").length;
  }, [documents]);

  const noteCount = useMemo(() => {
    return documents.filter((d) => d.fileType === "note").length;
  }, [documents]);

  const activeRole = useMemo(() => {
    if (!currentWorkspace || !user) return "Member";
    return currentWorkspace.ownerId === user.id ? "Owner" : "Member";
  }, [currentWorkspace, user]);

  // Where you are, marked in yellow
  const pageContextLabel = useMemo(() => {
    const path = location.pathname;
    if (path.startsWith("/dashboard/documents")) return "Documents";
    if (path.startsWith("/dashboard/ai-researcher")) return "AI Researcher";
    if (path.startsWith("/dashboard/agent")) return "AI Agent";
    if (path.startsWith("/dashboard/tasks")) return "Tasks";
    if (path.startsWith("/dashboard/chat")) return "Team Chat";
    if (path.startsWith("/dashboard/sources")) return "Sources";
    if (path.startsWith("/dashboard/analytics")) return "Analytics";
    if (path.startsWith("/dashboard/literature-review")) return "Literature review";
    if (path.startsWith("/dashboard/meeting-notes")) return "Meeting notes";
    if (path.startsWith("/dashboard/report-drafter")) return "Report drafter";
    if (path.startsWith("/dashboard/settings")) return "Settings";
    return "Overview";
  }, [location.pathname]);

  // Dynamic auto-grow height for chat textarea
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 120)}px`;
    }
  }, [chatMessage]);

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatMessage.trim()) return;
    navigate("/dashboard/ai-researcher", { state: { initialQuery: chatMessage.trim() } });
    setChatMessage("");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendChat(e);
    }
  };

  if (!isVisible) return null;

  const memberCount = currentWorkspace?.members?.length || 1;

  const shortcut = (label: string, onClick: () => void) => (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="w-full py-2.5 flex items-center justify-between gap-2 text-left text-[13.5px] font-medium text-text-primary cursor-pointer group"
      >
        <span className="group-hover:underline underline-offset-2">{label}</span>
        <ArrowRight className="w-3.5 h-3.5 text-text-muted group-hover:text-text-primary transition-colors" aria-hidden="true" />
      </button>
    </li>
  );

  return (
    <aside className="w-80 shrink-0 bg-bg-base flex flex-col h-full select-none z-15 overflow-hidden">
      {/* 1. The project at a glance (stays put) */}
      <div className="px-5 pt-5 pb-4 border-b border-border-default shrink-0">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[12px] font-medium text-text-muted">This workspace</span>
          <span className="tag tag-yellow truncate max-w-[150px]">{pageContextLabel}</span>
        </div>

        <p className="font-display-section text-[22px] leading-tight text-text-primary mt-2 truncate">
          {currentWorkspace?.name || "No active project"}
        </p>

        <dl className="grid grid-cols-2 gap-3 mt-4">
          <div>
            <dt className="text-[12px] font-medium text-text-muted">Searchable</dt>
            <dd className="text-[14px] font-semibold text-text-primary mt-0.5 tabular-nums">
              {indexedCount} of {documents.length}
            </dd>
          </div>
          <div>
            <dt className="text-[12px] font-medium text-text-muted">Members</dt>
            <dd className="text-[14px] font-semibold text-text-primary mt-0.5">
              {memberCount} <span className="font-normal text-text-muted">(you: {activeRole.toLowerCase()})</span>
            </dd>
          </div>
        </dl>

        {/* What the documents are */}
        <div className="flex flex-wrap items-center gap-1.5 mt-3.5">
          <span className="tag tag-plain tabular-nums">{pdfCount} PDF</span>
          <span className="tag tag-plain tabular-nums">{docxCount} DOCX</span>
          {noteCount > 0 && (
            <span className="tag tag-plain tabular-nums">
              {noteCount} {noteCount === 1 ? "note" : "notes"}
            </span>
          )}
        </div>
      </div>

      {/* 2. Members and shortcuts (scrolls) */}
      <div className="px-5 py-4 flex-1 min-h-0 overflow-y-auto space-y-6 no-scrollbar">
        {/* Members, with a Remove action for the owner (SEC-010). */}
        <WorkspaceMembersList />

        <div>
          <h3 className="text-[12px] font-medium text-text-muted pb-1.5 border-b border-border-default">Shortcuts</h3>
          <ul className="divide-y divide-border-default">
            {shortcut("Ask the AI Researcher", () => navigate("/dashboard/ai-researcher"))}
            {shortcut("Browse documents", () => navigate("/dashboard/documents"))}
            {shortcut("Upload a document", () => navigate("/dashboard/documents"))}
          </ul>
        </div>

        {/* The former "RAG Engine Status: Operational" card was hard-coded and
            never reflected real service health, so it was removed (P1-A25). */}
      </div>

      {/* 3. Ask ResearchMind (anchored to the bottom) */}
      <div className="px-4 py-3.5 border-t border-border-default bg-bg-base shrink-0 mt-auto">
        <form onSubmit={handleSendChat} className="space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="context-panel-ask" className="text-[12px] font-medium text-text-muted">
              Ask ResearchMind
            </label>
            <span className="text-[12px] text-text-muted">Enter to send</span>
          </div>

          <div className="relative">
            <textarea
              id="context-panel-ask"
              ref={textareaRef}
              rows={1}
              value={chatMessage}
              maxLength={MAX_UI_QUERY_LENGTH}
              onChange={(e) => setChatMessage(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Ask about your project..."
              className="input-paper block py-2.5 pl-3 pr-10 text-[13.5px] resize-none max-h-28 no-scrollbar leading-snug"
            />
            <button
              type="submit"
              disabled={!chatMessage.trim()}
              className="absolute right-1.5 bottom-1.5 w-7 h-7 grid place-items-center rounded-md bg-accent-primary text-on-accent hover:bg-accent-hover disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
              title="Submit prompt"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </div>
        </form>
      </div>
    </aside>
  );
};
