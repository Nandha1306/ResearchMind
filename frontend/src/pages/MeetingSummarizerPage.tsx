import React, { useState, useEffect, useId } from "react";
import { Link } from "react-router-dom";
import { useWorkspaceStore } from "../store/workspace.store";
import { summarizeMeeting } from "../api/ai.api";
import { getWorkspaceBoards, createBoard, bulkCreateTasks } from "../api/task.api";
import {
  buildActionItemTasks,
  buildImportKey,
  MAX_MEETING_NOTES_LENGTH,
  MAX_TASKS_PER_IMPORT,
  meetingNotesProblem,
} from "../utils/meeting-tasks";

/** A random id for one generated summary (scopes its import keys). */
const newSummaryKey = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
import type { Board, MeetingSummary, Task } from "../types/task.types";
import { MathMarkdown } from "../components/ui/MathMarkdown";
import {
  Calendar,
  Users,
  CheckCircle2,
  HelpCircle,
  Clock,
  Loader2,
  AlertCircle,
  Check,
  Building2,
  Plus,
  ExternalLink,
} from "lucide-react";

/** Up to two initials for an attendee's name ("Dr. Priya" -> "DP"). */
const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .map((part) => part.replace(/[^\p{L}\p{N}]/gu, "").charAt(0))
    .filter(Boolean)
    .join("")
    .slice(0, 2)
    .toUpperCase() || "?";

export const MeetingSummarizerPage: React.FC = () => {
  const meetingNotesId = useId();
  const targetBoardId = useId();
  const { currentWorkspace } = useWorkspaceStore();

  // State
  const [meetingNotes, setMeetingNotes] = useState<string>("");
  const [boards, setBoards] = useState<Board[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string>("");
  const [summaryData, setSummaryData] = useState<MeetingSummary | null>(null);
  const [selectedActionIndices, setSelectedActionIndices] = useState<number[]>([]);
  const [createdTasksResult, setCreatedTasksResult] = useState<Task[] | null>(null);
  /** True when the last import had already been created by an earlier request. */
  const [createdTasksReplayed, setCreatedTasksReplayed] = useState(false);
  /** Identifies the current summary; import keys are derived from it. */
  const [summaryKey, setSummaryKey] = useState<string>("");
  /** Action items of the current summary that are already tasks. */
  const [createdIndices, setCreatedIndices] = useState<number[]>([]);

  // Quick Create Board State
  const [newBoardName, setNewBoardName] = useState<string>("");
  const [creatingBoard, setCreatingBoard] = useState<boolean>(false);

  // Independent Loading States
  const [boardsLoading, setBoardsLoading] = useState<boolean>(false);
  const [summarizing, setSummarizing] = useState<boolean>(false);
  const [creatingTasks, setCreatingTasks] = useState<boolean>(false);

  // Independent Error States
  const [boardsError, setBoardsError] = useState<string | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [taskCreationError, setTaskCreationError] = useState<string | null>(null);

  // 1. Fetch Real Boards when Active Workspace changes
  useEffect(() => {
    setSummaryData(null);
    setSelectedActionIndices([]);
    setCreatedTasksResult(null);
    setSummaryError(null);
    setTaskCreationError(null);

    if (!currentWorkspace?._id) {
      setBoards([]);
      setSelectedBoardId("");
      return;
    }

    const fetchBoards = async () => {
      setBoardsLoading(true);
      setBoardsError(null);
      try {
        const workspaceBoards = await getWorkspaceBoards(currentWorkspace._id);
        setBoards(workspaceBoards);
        if (workspaceBoards.length > 0) {
          setSelectedBoardId(workspaceBoards[0]._id);
        } else {
          setSelectedBoardId("");
        }
      } catch (err: any) {
        const message =
          err.response?.data?.message ||
          err.message ||
          "Failed to load workspace boards";
        setBoardsError(message);
        setBoards([]);
      } finally {
        setBoardsLoading(false);
      }
    };

    fetchBoards();
  }, [currentWorkspace?._id]);

  // Quick Create Board Handler
  const handleQuickCreateBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentWorkspace?._id || !newBoardName.trim()) return;

    setCreatingBoard(true);
    setBoardsError(null);
    try {
      const created = await createBoard(currentWorkspace._id, newBoardName.trim());
      setBoards((prev) => [...prev, created]);
      setSelectedBoardId(created._id);
      setNewBoardName("");
    } catch (err: any) {
      const message =
        err.response?.data?.message || err.message || "Failed to create board";
      setBoardsError(message);
    } finally {
      setCreatingBoard(false);
    }
  };

  // 2. Summarize Meeting Handler
  const handleSummarize = async () => {
    const trimmed = meetingNotes.trim();
    if (!currentWorkspace?._id || meetingNotesProblem(trimmed) !== null) return;

    setSummarizing(true);
    setSummaryError(null);
    setSummaryData(null);
    setCreatedTasksResult(null);
    setTaskCreationError(null);

    try {
      const summary = await summarizeMeeting({
        workspaceId: currentWorkspace._id,
        text: trimmed,
      });

      setSummaryData(summary);
      setSummaryKey(newSummaryKey());
      setCreatedIndices([]);
      if (summary.action_items && summary.action_items.length > 0) {
        setSelectedActionIndices(summary.action_items.map((_, idx) => idx));
      } else {
        setSelectedActionIndices([]);
      }
    } catch (err: any) {
      let errorMessage = "Failed to generate meeting summary. Please try again.";
      if (err.response?.status === 400) {
        errorMessage = err.response.data?.message || "Please provide valid meeting notes (at least 10 characters).";
      } else if (err.response?.status === 401) {
        errorMessage = "Your session has expired. Please sign in again.";
      } else if (err.response?.status === 403) {
        errorMessage = "You do not have access to this workspace.";
      } else if (err.message) {
        errorMessage = err.message;
      }
      setSummaryError(errorMessage);
    } finally {
      setSummarizing(false);
    }
  };

  // Toggle Action Item Checkbox
  const toggleActionItem = (index: number) => {
    // An action item that is already a task cannot be created again.
    if (createdIndices.includes(index)) return;
    setSelectedActionIndices((prev) =>
      prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index]
    );
  };

  const toggleAllActionItems = () => {
    if (!summaryData?.action_items) return;
    const selectable = summaryData.action_items
      .map((_, idx) => idx)
      .filter((idx) => !createdIndices.includes(idx));
    if (selectable.every((idx) => selectedActionIndices.includes(idx))) {
      setSelectedActionIndices([]);
    } else {
      setSelectedActionIndices(selectable);
    }
  };

  // Selected action items that are not tasks yet.
  const pendingIndices = selectedActionIndices.filter((idx) => !createdIndices.includes(idx));
  const tooManySelected = pendingIndices.length > MAX_TASKS_PER_IMPORT;

  // 3. Create Tasks Handler
  const handleCreateTasks = async () => {
    if (
      !currentWorkspace?._id ||
      !selectedBoardId ||
      !summaryData?.action_items ||
      pendingIndices.length === 0 ||
      tooManySelected ||
      creatingTasks
    ) {
      return;
    }

    setCreatingTasks(true);
    setTaskCreationError(null);
    setCreatedTasksResult(null);
    setCreatedTasksReplayed(false);

    const indices = [...pendingIndices];

    try {
      const result = await bulkCreateTasks(currentWorkspace._id, {
        tasks: buildActionItemTasks(summaryData.action_items, indices, selectedBoardId),
        // Same summary + board + selection => same key: a repeated submission
        // returns the tasks created the first time instead of duplicating them.
        importKey: buildImportKey(`${summaryKey}-${selectedBoardId}`, indices),
      });

      setCreatedTasksResult(result.tasks);
      setCreatedTasksReplayed(result.replayed);
      setCreatedIndices((prev) => [...new Set([...prev, ...indices])]);
      setSelectedActionIndices((prev) => prev.filter((idx) => !indices.includes(idx)));
    } catch (err: any) {
      // The import is all-or-nothing on the server: on any error, no task
      // from this request was created.
      let errorMessage = "Failed to create tasks. No tasks were created.";
      if (err.response?.status === 400) {
        errorMessage = err.response.data?.message || "Invalid task payload or board reference.";
      } else if (err.response?.status === 401) {
        errorMessage = "Your session has expired. Please sign in again.";
      } else if (err.response?.status === 403) {
        errorMessage = "You do not have access to this workspace.";
      } else if (err.response?.status === 409) {
        errorMessage =
          err.response.data?.message ||
          "These tasks are already being created. Please wait and try again.";
      } else if (err.response?.data?.message) {
        errorMessage = `${err.response.data.message} No tasks were created.`;
      } else if (err.message) {
        errorMessage = err.message;
      }
      setTaskCreationError(errorMessage);
    } finally {
      setCreatingTasks(false);
    }
  };

  if (!currentWorkspace) {
    return (
      <div className="px-6 md:px-9 pt-10 pb-20 max-w-[1320px] w-full">
        <h1 className="page-title">Meeting notes</h1>
        <div className="sheet mt-8 max-w-xl px-6 py-6 flex items-start gap-4">
          <Building2 className="w-6 h-6 text-text-muted shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <h2 className="section-title">No workspace selected</h2>
            <p className="mt-2 font-read text-[15px] text-text-secondary">
              Please select or create a workspace from the workspace switcher to access the Meeting Summarizer.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // ISS-039: the server's 10..50,000-character rule, checked before sending.
  const notesLength = meetingNotes.trim().length;
  const isInputValid = meetingNotesProblem(meetingNotes) === null;
  const notesTooLong = notesLength > MAX_MEETING_NOTES_LENGTH;
  const actionItems = summaryData?.action_items ?? [];

  return (
    <div className="px-6 md:px-9 pt-10 pb-20 max-w-[1320px] w-full">
      <header className="mb-9">
        <h1 className="page-title">Meeting notes</h1>
        <p className="page-lede mt-3">
          Paste rough notes from a meeting. You get a clean summary, the decisions and open questions, and action items
          that can go straight onto a task board.
        </p>
      </header>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] gap-9 items-start">
        {/* The notepad: ruled paper with a margin, the one place ruled lines belong. */}
        <div className="min-w-0">
          <div
            className="rounded-[2px] shadow-sheet bg-bg-surface pl-[70px] pr-5 pt-7 pb-5"
            style={{
              backgroundImage:
                "linear-gradient(90deg, transparent 54px, var(--margin) 54px, var(--margin) 55px, transparent 55px), repeating-linear-gradient(var(--bg-surface) 0 27px, var(--border-default) 27px 28px)",
            }}
          >
            <label htmlFor={meetingNotesId} className="sr-only">
              Meeting Notes Text
            </label>
            <textarea
              id={meetingNotesId}
              rows={17}
              className="block w-full -mt-1.5 p-0 border-0 bg-transparent font-read text-[15px] leading-[28px] text-text-primary placeholder:text-text-muted outline-none resize-y min-h-[476px]"
              placeholder="Paste your meeting notes here (e.g. August 20 meeting notes with attendees, decisions, and action items)..."
              value={meetingNotes}
              onChange={(e) => setMeetingNotes(e.target.value)}
              disabled={summarizing}
            />
          </div>

          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3">
            <span className={`text-[13.5px] ${notesTooLong ? "text-error" : "text-text-muted"}`} aria-live="polite">
              {notesLength === 0
                ? "0 characters entered"
                : notesTooLong
                  ? `${notesLength.toLocaleString("en-US")} / ${MAX_MEETING_NOTES_LENGTH.toLocaleString("en-US")} characters: ${meetingNotesProblem(meetingNotes)}`
                  : `${notesLength.toLocaleString("en-US")} / ${MAX_MEETING_NOTES_LENGTH.toLocaleString("en-US")} characters`}
            </span>
            <button type="button" onClick={handleSummarize} disabled={!isInputValid || summarizing} className="btn-ink">
              {summarizing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Summarizing...</span>
                </>
              ) : (
                <span>Summarize meeting</span>
              )}
            </button>
          </div>

          {summaryError && (
            <div role="alert" className="mt-4 p-3.5 rounded-[3px] bg-error/10 border-l-[3px] border-error flex items-start gap-2.5 text-[13.5px] text-text-secondary">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-error" aria-hidden="true" />
              <span>{summaryError}</span>
            </div>
          )}
        </div>

        {/* The minutes */}
        {!summaryData ? (
          <div className="rounded-[3px] border border-dashed border-border-strong px-7 py-8">
            {summarizing ? (
              <p className="flex items-center gap-2 text-[13.5px] text-text-secondary" role="status">
                <span className="tag tag-blue">
                  <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  Summarizing
                </span>
                Reading your notes…
              </p>
            ) : (
              <p className="font-read text-[15px] text-text-muted">
                The summary appears here: who came, what was decided, open questions and the action items.
              </p>
            )}
          </div>
        ) : (
          <section aria-labelledby="minutes-heading" className="sheet min-w-0 px-6 sm:px-8 py-7 animate-in fade-in duration-300">
            <h2 id="minutes-heading" className="font-display-section text-[28px] leading-[1.1] text-text-primary">
              Meeting summary
            </h2>
            {(summaryData.meeting_date || summaryData.next_meeting) && (
              <p className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13.5px] text-text-muted">
                {summaryData.meeting_date && (
                  <span className="inline-flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5" aria-hidden="true" />
                    {summaryData.meeting_date}
                  </span>
                )}
                {summaryData.next_meeting && (
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                    Next meeting: {summaryData.next_meeting}
                  </span>
                )}
              </p>
            )}

            {summaryData.attendees && summaryData.attendees.length > 0 && (
              <div className="mt-6">
                <h3 className="text-[13.5px] font-bold text-text-primary mb-2">Who came</h3>
                <ul className="flex flex-wrap gap-x-4 gap-y-2">
                  {summaryData.attendees.map((attendee, idx) => (
                    <li key={idx} className="inline-flex items-center gap-1.5 text-[13.5px] text-text-primary">
                      <span
                        className="w-6 h-6 rounded-full bg-bg-elevated border border-border-default text-[10.5px] font-bold text-text-secondary grid place-items-center"
                        aria-hidden="true"
                      >
                        {initialsOf(attendee)}
                      </span>
                      {attendee}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {summaryData.summary && (
              <div className="mt-6">
                <h3 className="text-[13.5px] font-bold text-text-primary mb-1.5">Summary</h3>
                <MathMarkdown content={summaryData.summary} className="prose-read" />
              </div>
            )}

            {summaryData.decisions && summaryData.decisions.length > 0 && (
              <div className="mt-6">
                <h3 className="text-[13.5px] font-bold text-text-primary mb-1.5">Decisions</h3>
                <ul className="list-disc pl-5 space-y-1 font-read text-[15.5px] leading-normal text-text-primary marker:text-text-muted">
                  {summaryData.decisions.map((decision, idx) => (
                    <li key={idx}>{decision}</li>
                  ))}
                </ul>
              </div>
            )}

            {summaryData.open_questions && summaryData.open_questions.length > 0 && (
              <div className="mt-6">
                <h3 className="text-[13.5px] font-bold text-text-primary mb-1.5 flex items-center gap-1.5">
                  <HelpCircle className="w-3.5 h-3.5 text-text-muted" aria-hidden="true" />
                  Open questions
                </h3>
                <ul className="list-disc pl-5 space-y-1 font-read text-[15.5px] leading-normal text-text-primary marker:text-text-muted">
                  {summaryData.open_questions.map((question, idx) => (
                    <li key={idx}>{question}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Action items -> tasks on a board */}
            <div className="mt-7">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <h3 className="text-[13.5px] font-bold text-text-primary">Action items</h3>
                {actionItems.length > 0 && (
                  <button type="button" onClick={toggleAllActionItems} className="link-ink text-[12px]">
                    {selectedActionIndices.length === actionItems.length ? "Deselect all" : "Select all"}
                  </button>
                )}
              </div>

              {actionItems.length > 0 ? (
                <ul className="border-t border-border-default divide-y divide-border-default">
                  {actionItems.map((item, idx) => {
                    const isCreated = createdIndices.includes(idx);
                    const isSelected = !isCreated && selectedActionIndices.includes(idx);
                    return (
                      <li key={idx}>
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={isCreated || isSelected}
                          aria-disabled={isCreated}
                          onClick={() => toggleActionItem(idx)}
                          title={isCreated ? "Already created as a task" : undefined}
                          className={`w-full flex items-start gap-3 py-2.5 text-left ${isCreated ? "cursor-default" : "cursor-pointer"}`}
                        >
                          <span
                            className={`mt-0.5 w-[18px] h-[18px] rounded-[4px] border-[1.5px] grid place-items-center shrink-0 transition-colors ${
                              isCreated
                                ? "bg-hl-green border-hl-green text-on-hl"
                                : isSelected
                                  ? "bg-accent-primary border-accent-primary text-on-accent"
                                  : "border-border-strong bg-bg-surface"
                            }`}
                            aria-hidden="true"
                          >
                            {(isSelected || isCreated) && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-[15px] font-medium leading-snug text-text-primary">{item.task}</span>
                            {(item.assignee || item.due || isCreated) && (
                              <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-text-secondary">
                                {item.assignee && (
                                  <span className="inline-flex items-center gap-1">
                                    <Users className="w-3 h-3 text-text-muted" aria-hidden="true" />
                                    {item.assignee}
                                  </span>
                                )}
                                {item.due && (
                                  <span className="inline-flex items-center gap-1 font-semibold">
                                    <Calendar className="w-3 h-3 text-text-muted" aria-hidden="true" />
                                    {item.due}
                                  </span>
                                )}
                                {isCreated && <span className="tag tag-green">Task created</span>}
                              </span>
                            )}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="font-read text-[15px] text-text-muted">No action items were identified in these meeting notes.</p>
              )}

              {actionItems.length > 0 && (
                <div className="mt-5 pt-5 border-t border-border-default space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                    <div>
                      <label htmlFor={targetBoardId} className="label-paper">
                        Task board
                      </label>
                      <span className="block text-[12px] text-text-muted">Select which board will store the created tasks.</span>
                    </div>

                    {boardsLoading ? (
                      <span className="flex items-center gap-2 text-[13.5px] text-text-secondary">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        Loading boards...
                      </span>
                    ) : boards.length > 0 ? (
                      <select
                        id={targetBoardId}
                        value={selectedBoardId}
                        onChange={(e) => setSelectedBoardId(e.target.value)}
                        className="input-paper h-10 px-3 text-[13.5px] sm:w-[220px]"
                      >
                        {boards.map((b) => (
                          <option key={b._id} value={b._id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="text-[13.5px] text-warning font-medium">No boards available in this workspace</span>
                    )}
                  </div>

                  {boardsError && (
                    <div role="alert" className="p-3 rounded-[3px] bg-error/10 border-l-[3px] border-error text-[13.5px] text-text-secondary flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 text-error" aria-hidden="true" />
                      <span>{boardsError}</span>
                    </div>
                  )}

                  {/* Inline Quick Board Creation Form when No Boards Exist */}
                  {boards.length === 0 && !boardsLoading && (
                    <div className="p-4 rounded-[3px] bg-bg-elevated border border-border-default space-y-3">
                      <p className="text-[13.5px] text-text-secondary">
                        A task board is required before action items can be created as tasks. Create a board below:
                      </p>
                      <form onSubmit={handleQuickCreateBoard} className="flex items-center gap-2">
                        <input
                          type="text"
                          aria-label="New board name"
                          placeholder="e.g. Sprint 1 Board, Research Tasks"
                          value={newBoardName}
                          onChange={(e) => setNewBoardName(e.target.value)}
                          className="input-paper h-9 px-3 text-[13.5px] flex-1"
                          required
                        />
                        <button type="submit" disabled={creatingBoard || !newBoardName.trim()} className="btn-quiet btn-sm shrink-0">
                          {creatingBoard ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          <span>Create board</span>
                        </button>
                      </form>
                    </div>
                  )}

                  {taskCreationError && (
                    <div role="alert" className="p-3 rounded-[3px] bg-error/10 border-l-[3px] border-error text-[13.5px] text-text-secondary flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 text-error" aria-hidden="true" />
                      <span>{taskCreationError}</span>
                    </div>
                  )}

                  {/* Task Creation Success Notification */}
                  {createdTasksResult && (
                    <div role="status" className="p-3.5 rounded-[3px] bg-bg-elevated border-l-[3px] border-hl-green text-[13.5px] text-text-secondary space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-2 font-semibold text-text-primary">
                          <CheckCircle2 className="w-4 h-4 shrink-0 text-success" aria-hidden="true" />
                          {createdTasksReplayed
                            ? `These ${createdTasksResult.length} tasks had already been created; no duplicates were made.`
                            : `${createdTasksResult.length} ${createdTasksResult.length === 1 ? "task" : "tasks"} created successfully!`}
                        </span>
                        <Link to="/dashboard/tasks" className="link-ink text-[13.5px] inline-flex items-center gap-1.5">
                          Open in Kanban
                          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        </Link>
                      </div>
                      <ul className="pl-6 list-disc space-y-0.5">
                        {createdTasksResult.map((task) => (
                          <li key={task._id}>{task.title}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {tooManySelected && (
                    <p className="text-[12px] text-warning">Select at most {MAX_TASKS_PER_IMPORT} action items at a time.</p>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleCreateTasks}
                      disabled={
                        creatingTasks ||
                        boards.length === 0 ||
                        !selectedBoardId ||
                        pendingIndices.length === 0 ||
                        tooManySelected
                      }
                      className="btn-ink"
                    >
                      {creatingTasks ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                          <span>Creating tasks...</span>
                        </>
                      ) : (
                        <>
                          <Plus className="w-4 h-4" aria-hidden="true" />
                          <span>
                            Create {pendingIndices.length} selected {pendingIndices.length === 1 ? "task" : "tasks"}
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
