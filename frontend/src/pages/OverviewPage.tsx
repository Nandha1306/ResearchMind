import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../store/auth.store";
import { useWorkspaceStore } from "../store/workspace.store";
import { summarizeIndexing } from "../utils/document-status";
import { useWorkspaceDocuments } from "../hooks/useDocuments";
import { useWorkspaceMembers } from "../hooks/useWorkspaceMembers";
import { fetchWorkspaceSessions } from "../api/ai.api";
import { getWorkspaceTasks } from "../api/task.api";
import type { AISessionHistoryItem } from "../utils/sse";
import type { Task } from "../types/task.types";
import type { DocumentItem } from "../types/document.types";
import type { WorkspaceMember } from "../types/workspace.types";
import { describeMember } from "../utils/members";
import { InsightCard } from "../components/dashboard/InsightCard";
import { answerPreview } from "../utils/citations";
import { UploadDocumentModal } from "../components/documents/UploadDocumentModal";
import { useUploadDocument } from "../hooks/useDocuments";
import { Upload, Copy, Check } from "lucide-react";

const DAY_MS = 24 * 60 * 60 * 1000;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

const initialsOf = (name: string | undefined) =>
  name ? name.split(" ").filter(Boolean).map((n) => n[0]).join("").slice(0, 2).toUpperCase() : "?";

/*
 * Avatars are initials on a highlighter. You are yellow (as in the sidebar);
 * everyone else keeps one colour, picked from their id so it never changes.
 */
const OTHER_AVATARS = ["bg-hl-pink", "bg-hl-blue", "bg-hl-green"];
const avatarColour = (userId: string | null | undefined, selfId: string | undefined) => {
  if (!userId) return "bg-bg-elevated";
  if (userId === selfId) return "bg-hl-yellow";
  let hash = 0;
  for (let i = 0; i < userId.length; i++) hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  return OTHER_AVATARS[hash % OTHER_AVATARS.length];
};

const Avatar: React.FC<{ name?: string; colour: string; size?: "sm" | "md" }> = ({ name, colour, size = "sm" }) => (
  <span
    aria-hidden="true"
    className={`${colour} ${
      size === "sm" ? "w-7 h-7 text-[10.5px]" : "w-9 h-9 text-[12px]"
    } rounded-full text-on-hl font-bold tracking-[0.02em] grid place-items-center shrink-0 select-none`}
  >
    {initialsOf(name)}
  </span>
);

/**
 * Whole days from today to a task's due date. Due dates are stored at UTC
 * midnight (utils/meeting-tasks formatDueDate), so the due day is read in UTC
 * and compared with today's local calendar date. Negative = overdue.
 */
const daysUntil = (iso: string, now: Date) => {
  const due = new Date(iso);
  if (Number.isNaN(due.getTime())) return null;
  const dueDay = Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate());
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((dueDay - today) / DAY_MS);
};

const whenLabel = (days: number, iso: string) => {
  if (days < 0) return `${plural(-days, "day")} late`;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return new Date(iso).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
};

const PRIORITY_LABEL: Record<Task["priority"], string> = {
  high: "High priority",
  medium: "Medium priority",
  low: "Low priority",
};

const FILE_LABEL: Record<DocumentItem["fileType"], string> = { pdf: "PDF", docx: "DOCX", note: "Note" };

const documentStatus = (doc: DocumentItem) => {
  switch (doc.embeddingStatus) {
    case "indexed":
      return <span className="tag tag-green">Searchable</span>;
    case "failed":
      return <span className="tag tag-red">Failed</span>;
    default:
      return <span className="tag tag-blue">Reading</span>;
  }
};

const shortDate = (iso: string | undefined) => {
  const date = new Date(iso ?? "");
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};

const formatSize = (bytes: number) => {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const SectionHead: React.FC<{ title: string; sub?: string; action?: React.ReactNode }> = ({ title, sub, action }) => (
  <div className="flex items-end justify-between gap-4 pb-3 border-b border-border-default">
    <div className="min-w-0">
      <h2 className="section-title">{title}</h2>
      {sub && <p className="text-[13.5px] text-text-muted mt-1">{sub}</p>}
    </div>
    {action}
  </div>
);

export const OverviewPage: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const { currentWorkspace } = useWorkspaceStore();
  const workspaceId = currentWorkspace?._id;

  // Real backend documents data
  const { data: documents = [] } = useWorkspaceDocuments(workspaceId);
  const uploadMutation = useUploadDocument(workspaceId);
  const { data: members } = useWorkspaceMembers(workspaceId);

  // Open tasks with due dates, for "Due this week" and the summary.
  const tasksQuery = useQuery<Task[], Error>({
    queryKey: ["overview-tasks", workspaceId],
    queryFn: () => getWorkspaceTasks(workspaceId as string),
    enabled: Boolean(workspaceId),
    staleTime: 1000 * 60,
  });
  const tasks = tasksQuery.data;

  // The user's AI Q&A history in this workspace
  const [sessions, setSessions] = useState<AISessionHistoryItem[]>([]);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [inviteCopied, setInviteCopied] = useState(false);

  useEffect(() => {
    if (!workspaceId) return;
    fetchWorkspaceSessions(workspaceId)
      .then((items) => setSessions(items))
      .catch((err) => console.warn("Could not fetch sessions for overview:", err?.message));
  }, [workspaceId]);

  // Greeting based on the local client hour
  const getGreeting = () => {
    const hr = new Date().getHours();
    if (hr < 12) return "Good morning";
    if (hr < 17) return "Good afternoon";
    return "Good evening";
  };

  const now = new Date();
  const today = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const firstName = user?.name?.split(" ")[0] || "Researcher";

  const indexing = summarizeIndexing(documents);
  const latestSession = sessions.length > 0 ? sessions[0] : null;

  const openTasks = (tasks ?? []).filter((task) => task.status !== "done");
  const dueSoon = openTasks
    .map((task) => ({ task, days: task.dueDate ? daysUntil(task.dueDate, now) : null }))
    .filter((item): item is { task: Task; days: number } => item.days !== null && item.days <= 7)
    .sort((a, b) => a.days - b.days);
  const overdueCount = dueSoon.filter((item) => item.days < 0).length;
  const dueThisWeekCount = dueSoon.length - overdueCount;

  const recentDocuments = [...documents]
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, 4);

  const memberName = (userId: string | null | undefined) => describeMember(members, userId)?.label;
  const openTasksFor = (member: WorkspaceMember) =>
    openTasks.filter((task) => task.assigneeId === member.userId).length;

  const handleUploadSubmit = async (file: File) => {
    await uploadMutation.mutateAsync(file);
    setIsUploadModalOpen(false);
  };

  const copyInviteCode = async () => {
    if (!currentWorkspace?.inviteCode) return;
    try {
      await navigator.clipboard.writeText(currentWorkspace.inviteCode);
      setInviteCopied(true);
      setTimeout(() => setInviteCopied(false), 2000);
    } catch {
      // Clipboard blocked: the code stays selectable on the page.
    }
  };

  const strong = "font-semibold text-text-primary";

  /* The day's entry: one paragraph, written only from what this page has loaded. */
  const documentsSentence =
    indexing.total === 0 ? (
      <>No documents have been added yet. </>
    ) : indexing.indexed === indexing.total ? (
      <>
        {indexing.total === 1 ? "The one document is" : `All ${indexing.total} documents are`} searchable.{" "}
      </>
    ) : (
      <>
        {indexing.indexed} of {plural(indexing.total, "document")} {indexing.total === 1 ? "is" : "are"} searchable
        {indexing.processing > 0 && <>, {indexing.processing} still being read</>}
        {indexing.failed > 0 && (
          <>
            {indexing.processing > 0 ? " and" : ";"} <b className={strong}>{indexing.failed} could not be read</b>
          </>
        )}
        .{" "}
      </>
    );

  const tasksSentence = !tasks ? null : openTasks.length === 0 ? (
    <>No tasks are open. </>
  ) : (
    <>
      {plural(openTasks.length, "task")} {openTasks.length === 1 ? "is" : "are"} open
      {dueThisWeekCount > 0 && (
        <>
          , <b className={strong}>{dueThisWeekCount} due this week</b>
        </>
      )}
      {overdueCount > 0 && (
        <>
          {dueThisWeekCount > 0 ? " and" : ","} <b className={strong}>{overdueCount} overdue</b>
        </>
      )}
      .{" "}
    </>
  );

  const sessionsSentence =
    sessions.length === 0 ? (
      <>You haven't asked your documents anything yet.</>
    ) : (
      <>
        You have asked {plural(sessions.length, "question")} here; the latest answer is below.
      </>
    );

  return (
    // A container: the layout follows this page's own width, which depends on
    // the sidebar and the context panel being open, not on the window's width.
    <div className="@container px-6 md:px-9 pt-10 pb-20 max-w-[1320px] w-full">
      {/* 1. The date, and the day's entry */}
      <header className="flex flex-col @4xl:flex-row @4xl:items-end @4xl:justify-between gap-6">
        <div className="min-w-0">
          <p className="text-[15px] font-medium text-text-secondary">
            {getGreeting()}, {firstName}
          </p>
          <h1 className="font-display text-[clamp(46px,6vw,84px)] leading-[0.92] text-text-primary mt-2">{today}</h1>
          <p className="font-read text-[18px] @3xl:text-[19px] leading-[1.6] text-text-secondary max-w-[62ch] mt-5">
            {documentsSentence}
            {tasksSentence}
            {sessionsSentence}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button type="button" onClick={() => setIsUploadModalOpen(true)} className="btn-quiet">
            <Upload className="w-4 h-4" aria-hidden="true" />
            <span>Upload document</span>
          </button>
          <button type="button" onClick={() => navigate("/dashboard/ai-researcher")} className="btn-ink">
            Ask AI
          </button>
        </div>
      </header>

      {/* 2. The latest answer, and what is due */}
      <div className="mt-10 grid grid-cols-1 @3xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] gap-x-10 gap-y-10 items-start">
        {latestSession ? (
          <InsightCard
            title={latestSession.query}
            description={answerPreview(latestSession.answer, 300)}
            timestamp={new Date(latestSession.createdAt).toLocaleDateString(undefined, {
              month: 'short',
              day: 'numeric',
              year: 'numeric'
            })}
            metricValue={String(latestSession.sources?.length || 0)}
            metricLabel={latestSession.sources?.length === 1 ? "source used" : "sources used"}
            ctaText="Open the AI Researcher"
            onCtaClick={() => navigate("/dashboard/ai-researcher")}
          />
        ) : (
          <article className="sheet p-6 sm:p-8">
            <p className="text-[13.5px] text-text-muted">Your latest answer will be kept here</p>
            <h2 className="font-display text-[clamp(28px,3.2vw,40px)] leading-[1] text-text-primary mt-3">
              Ask your documents a question
            </h2>
            <p className="font-read text-[16.5px] leading-[1.7] text-text-primary mt-5 max-w-[56ch]">
              Ask in plain words. ResearchMind answers from this workspace's documents and{" "}
              <span className="hl">marks the lines it used</span>, so you can check every claim.
            </p>
            <div className="mt-6 pt-4 border-t border-dashed border-border-strong">
              <button type="button" onClick={() => navigate("/dashboard/ai-researcher")} className="btn-ink">
                Open the AI Researcher
              </button>
            </div>
          </article>
        )}

        <aside className="min-w-0 grid gap-8">
          <section aria-labelledby="overview-due">
            <div className="flex items-end justify-between gap-4 pb-3 border-b border-border-default">
              <div className="min-w-0">
                <h2 id="overview-due" className="section-title">Due this week</h2>
                <p className="text-[13.5px] text-text-muted mt-1">Open tasks, overdue first</p>
              </div>
              <button type="button" onClick={() => navigate("/dashboard/tasks")} className="link-ink text-[13.5px] shrink-0">
                All tasks
              </button>
            </div>

            {tasksQuery.isLoading ? (
              <p className="py-4 text-[13.5px] text-text-muted">Loading tasks...</p>
            ) : tasksQuery.isError ? (
              <p className="py-4 text-[13.5px] text-error">Tasks could not be loaded.</p>
            ) : dueSoon.length === 0 ? (
              <p className="py-4 text-[13.5px] text-text-muted">Nothing is due in the next seven days.</p>
            ) : (
              <ul className="divide-y divide-border-default border-b border-border-default">
                {dueSoon.slice(0, 5).map(({ task, days }) => {
                  const assignee = memberName(task.assigneeId);
                  return (
                    <li key={task._id}>
                      <button
                        type="button"
                        onClick={() => navigate("/dashboard/tasks")}
                        className="w-full flex items-center gap-3 py-3 text-left cursor-pointer group"
                      >
                        {task.assigneeId ? (
                          <Avatar name={assignee} colour={avatarColour(task.assigneeId, user?.id)} />
                        ) : (
                          <span aria-hidden="true" className="w-7 h-7 rounded-full border border-dashed border-border-strong shrink-0" />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block text-[14.5px] font-semibold text-text-primary leading-snug truncate group-hover:underline underline-offset-2">
                            {task.title}
                          </span>
                          <span className="block text-[12.5px] text-text-muted truncate mt-0.5">
                            {assignee ? `${assignee}, ` : "Unassigned, "}
                            {PRIORITY_LABEL[task.priority].toLowerCase()}
                          </span>
                        </span>
                        <span
                          className={`text-[13.5px] font-semibold shrink-0 tabular-nums ${
                            days < 0 ? "text-error" : "text-text-primary"
                          }`}
                        >
                          {whenLabel(days, task.dueDate as string)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {currentWorkspace?.inviteCode && (
            <section className="border border-dashed border-border-strong rounded-[3px] p-5" aria-labelledby="overview-invite">
              <h2 id="overview-invite" className="text-[14.5px] font-semibold text-text-primary">Invite your team</h2>
              <p className="text-[12.5px] text-text-muted mt-0.5">
                Share this code. Anyone with it can join {currentWorkspace.name}.
              </p>
              <div className="flex flex-wrap items-center justify-between gap-3 mt-3">
                <span className="font-display text-[34px] leading-none tracking-[0.18em] text-text-primary select-all">
                  {currentWorkspace.inviteCode}
                </span>
                <button type="button" onClick={() => void copyInviteCode()} className="btn-quiet btn-sm">
                  {inviteCopied ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                  <span aria-live="polite">{inviteCopied ? "Copied" : "Copy code"}</span>
                </button>
              </div>
            </section>
          )}
        </aside>
      </div>

      {/* 3. Recently added, and the team */}
      <div className="mt-14 grid grid-cols-1 @3xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] gap-x-10 gap-y-10 items-start">
        <section>
          <SectionHead
            title="Recently added"
            action={
              <button type="button" onClick={() => navigate("/dashboard/documents")} className="link-ink text-[13.5px] shrink-0">
                All documents
              </button>
            }
          />
          {recentDocuments.length === 0 ? (
            <div className="py-5 flex flex-wrap items-center justify-between gap-3">
              <p className="text-[13.5px] text-text-muted">Upload a PDF or Word file and it will be read for search.</p>
              <button type="button" onClick={() => setIsUploadModalOpen(true)} className="btn-quiet btn-sm">
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Upload document</span>
              </button>
            </div>
          ) : (
            <ul className="divide-y divide-border-default border-b border-border-default">
              {recentDocuments.map((doc) => {
                const by = memberName(doc.uploadedBy);
                const meta = [by ? `Added by ${by}` : "Added", shortDate(doc.createdAt)].filter(Boolean).join(", ");
                const size = doc.fileType === "note" ? "" : formatSize(doc.fileSize);
                return (
                  <li key={doc._id}>
                    <button
                      type="button"
                      onClick={() => navigate("/dashboard/documents")}
                      className="w-full flex items-center gap-3.5 py-3 text-left cursor-pointer group"
                    >
                      <span className="w-11 shrink-0 text-center text-[11px] font-bold text-text-secondary border border-border-strong rounded-[3px] py-1 bg-bg-surface">
                        {FILE_LABEL[doc.fileType]}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14.5px] font-semibold text-text-primary leading-snug truncate group-hover:underline underline-offset-2">
                          {doc.originalName}
                        </span>
                        <span className="block text-[12.5px] text-text-muted truncate mt-0.5">
                          {meta}
                          {size && `, ${size}`}
                        </span>
                      </span>
                      <span className="shrink-0">{documentStatus(doc)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section>
          <SectionHead title="Team" sub={tasks ? "Open tasks for each member" : undefined} />
          {!members ? (
            <p className="py-4 text-[13.5px] text-text-muted">Loading members...</p>
          ) : (
            <ul className="divide-y divide-border-default border-b border-border-default">
              {members.map((member) => {
                const isOwner = member.userId === currentWorkspace?.ownerId;
                const open = openTasksFor(member);
                return (
                  <li key={member.userId} className="flex items-center gap-3 py-3">
                    <Avatar name={member.name} colour={avatarColour(member.userId, user?.id)} size="md" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14.5px] font-semibold text-text-primary leading-snug truncate">
                        {member.name}
                        {member.userId === user?.id && <span className="font-normal text-text-muted"> (you)</span>}
                      </span>
                      <span className="block text-[12.5px] text-text-muted truncate">{isOwner ? "Owner" : "Member"}</span>
                    </span>
                    {tasks && (
                      <span className="text-[12.5px] text-text-secondary shrink-0 tabular-nums">
                        {plural(open, "open task")}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Upload Document Modal */}
      <UploadDocumentModal
        isOpen={isUploadModalOpen}
        onClose={() => setIsUploadModalOpen(false)}
        onUpload={handleUploadSubmit}
        isUploading={uploadMutation.isPending}
      />
    </div>
  );
};
