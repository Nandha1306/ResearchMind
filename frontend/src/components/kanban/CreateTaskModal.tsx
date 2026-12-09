import React, { useState, useEffect, useRef, useId } from "react";
import { createTask } from "../../api/task.api";
import type { Board, Task } from "../../types/task.types";
import type { WorkspaceMember } from "../../types/workspace.types";
import {
  X,
  Loader2,
  AlertCircle,
  RefreshCw,
} from "lucide-react";

interface CreateTaskModalProps {
  onClose: () => void;
  workspaceId: string;
  boards: Board[];
  boardsLoading: boolean;
  boardsError?: string | null;
  onRetryBoards?: () => void;
  /** Board currently shown on the Kanban; preselected for convenience. */
  defaultBoardId?: string;
  /** Workspace members; options are keyed and valued by userId. */
  members: WorkspaceMember[];
  onTaskCreated: (task: Task) => void;
}

/** Minimal shape of the axios errors this app surfaces. */
interface ApiErrorShape {
  response?: { status?: number; data?: { message?: string } };
  message?: string;
}

const STATUS_OPTIONS: Array<{ value: Task["status"]; label: string }> = [
  { value: "todo", label: "To do" },
  { value: "in_progress", label: "In progress" },
  { value: "done", label: "Done" },
];

const PRIORITY_OPTIONS: Array<{ value: Task["priority"]; label: string }> = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

export const CreateTaskModal: React.FC<CreateTaskModalProps> = ({
  onClose,
  workspaceId,
  boards,
  boardsLoading,
  boardsError,
  onRetryBoards,
  defaultBoardId,
  members,
  onTaskCreated,
}) => {
  const titleId = useId();
  const descId = useId();
  const boardId_ = useId();
  const statusId = useId();
  const priorityId = useId();
  const assigneeId_ = useId();
  const dueDateId = useId();

  const titleInputRef = useRef<HTMLInputElement | null>(null);

  // Guards against a second request while the first is still in flight.
  // A ref is used alongside the state flag because two clicks can land
  // within the same React batch, before `submitting` has re-rendered.
  const inFlightRef = useRef<boolean>(false);

  const [title, setTitle] = useState<string>("");
  const [description, setDescription] = useState<string>("");
  // The component is mounted only while the dialog is open, so opening it is a
  // fresh mount with fresh state -- no reset effect required.
  const [boardId, setBoardId] = useState<string>(() =>
    defaultBoardId && boards.some((b) => b._id === defaultBoardId)
      ? defaultBoardId
      : boards[0]?._id || ""
  );
  const [status, setStatus] = useState<Task["status"]>("todo");
  const [priority, setPriority] = useState<Task["priority"]>("medium");
  const [assigneeId, setAssigneeId] = useState<string>("");
  const [dueDate, setDueDate] = useState<string>("");

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);

  // ESC closes, matching TaskDetailModal / CreateWorkspaceModal behaviour.
  // Ignored mid-submit so an in-flight creation is never orphaned.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !inFlightRef.current) {
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const assignableMembers = members
    .filter((member) => Boolean(member.userId))
    .map((member) => ({
      userId: member.userId,
      label: member.name || member.email || "Member",
    }));

  const hasBoards = boards.length > 0;
  const trimmedTitle = title.trim();
  const canSubmit = !submitting && hasBoards && Boolean(boardId) && Boolean(trimmedTitle);

  const mapError = (err: unknown): string => {
    const apiError = err as ApiErrorShape;
    const serverMessage = apiError?.response?.data?.message;

    switch (apiError?.response?.status) {
      case 400:
        return serverMessage || "That task data isn't valid. Check the title and board, then try again.";
      case 401:
        return "Your session has expired. Please sign in again.";
      case 403:
        return "You do not have access to create tasks in this workspace.";
      case 404:
        return "This workspace or board no longer exists. Refresh the board list and try again.";
      case 500:
        return "The task service failed to create this task. Please try again.";
      default:
        if (apiError?.response?.status) {
          return serverMessage || "Could not create the task. Please try again.";
        }
        return "Could not reach the task service. Check your connection and try again.";
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (inFlightRef.current) return;

    if (!trimmedTitle) {
      setTitleError("Task title is required.");
      titleInputRef.current?.focus();
      return;
    }

    if (!boardId) {
      setError("Select a board for this task.");
      return;
    }

    inFlightRef.current = true;
    setSubmitting(true);
    setError(null);
    setTitleError(null);

    try {
      const created = await createTask(workspaceId, {
        boardId,
        title: trimmedTitle,
        description: description.trim() || undefined,
        status,
        priority,
        assigneeId: assigneeId || null,
        dueDate: dueDate ? new Date(dueDate).toISOString() : null,
        // TOP-LEVEL GUARANTEE: this form never creates a child task. The
        // component receives no parent task id at all, so an open
        // TaskDetailModal cannot leak into this payload. Only the explicit
        // "Add Subtask" flow inside TaskDetailModal sets parentTaskId.
        parentTaskId: null,
      });

      onTaskCreated(created);
      onClose();
    } catch (err) {
      // Keep the modal open with every field intact so the user can retry.
      setError(mapError(err));
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const fieldClass = "input-paper h-10 px-3 text-[14px] dark:[color-scheme:dark]";
  const labelClass = "label-paper";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-task-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim animate-in fade-in duration-200"
    >
      <div className="sheet w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden text-text-primary">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4 border-b border-border-default">
          <div>
            <h2 id="create-task-modal-title" className="section-title">
              New task
            </h2>
            <p className="text-[13.5px] text-text-muted mt-1">
              Adds a new top-level task to a board in this workspace.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close create task dialog"
            className="w-9 h-9 -mr-2 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] transition-colors cursor-pointer disabled:opacity-50 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {boardsLoading ? (
            <div className="flex flex-col items-center justify-center py-12 text-center text-text-muted space-y-3">
              <Loader2 className="w-6 h-6 animate-spin" />
              <p className="text-[13.5px] font-medium">Loading workspace boards...</p>
            </div>
          ) : boardsError ? (
            <div className="space-y-4">
              <div
                role="alert"
                className="px-3.5 py-3 rounded-lg bg-error/10 border border-error/30 text-[13.5px] text-error flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Could not load this workspace's boards, so a task cannot be created yet. {boardsError}
                </span>
              </div>
              {onRetryBoards && (
                <button type="button" onClick={onRetryBoards} className="btn-ink btn-sm">
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry loading boards</span>
                </button>
              )}
            </div>
          ) : !hasBoards ? (
            <div className="flex flex-col items-center justify-center py-10 text-center space-y-2">
              <h3 className="font-display-section text-[18px] text-text-primary">A board is required first</h3>
              <p className="font-read text-[14px] text-text-secondary max-w-xs">
                Tasks live on a board. Create a board in this workspace, then come back to add tasks to it.
              </p>
            </div>
          ) : (
            <form id="create-task-form" onSubmit={handleSubmit} className="space-y-4" noValidate>
              {error && (
                <div
                  role="alert"
                  className="px-3.5 py-3 rounded-lg bg-error/10 border border-error/30 text-[13.5px] text-error flex items-start gap-2.5"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {/* Title (required) */}
              <div className="space-y-1.5">
                <label htmlFor={titleId} className={labelClass}>
                  Title <span className="text-error">*</span>
                </label>
                <input
                  id={titleId}
                  ref={titleInputRef}
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (titleError) setTitleError(null);
                  }}
                  disabled={submitting}
                  aria-required="true"
                  aria-invalid={titleError ? true : undefined}
                  aria-describedby={titleError ? `${titleId}-error` : undefined}
                  placeholder="e.g. Draft the literature review section"
                  className={fieldClass}
                  autoFocus
                />
                {titleError && (
                  <p id={`${titleId}-error`} role="alert" className="text-[12px] text-error">
                    {titleError}
                  </p>
                )}
              </div>

              {/* Board (required) */}
              <div className="space-y-1.5">
                <label htmlFor={boardId_} className={labelClass}>
                  Board <span className="text-error">*</span>
                </label>
                <select
                  id={boardId_}
                  value={boardId}
                  onChange={(e) => setBoardId(e.target.value)}
                  disabled={submitting}
                  aria-required="true"
                  className={fieldClass}
                >
                  {boards.map((board) => (
                    <option key={board._id} value={board._id}>
                      {board.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Description */}
              <div className="space-y-1.5">
                <label htmlFor={descId} className={labelClass}>
                  Description
                </label>
                <textarea
                  id={descId}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={submitting}
                  rows={3}
                  placeholder="Optional context, acceptance criteria, or links."
                  className="input-paper px-3 py-2.5 font-read text-[15px] leading-relaxed resize-y"
                />
              </div>

              {/* Status + Priority */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor={statusId} className={labelClass}>
                    Status
                  </label>
                  <select
                    id={statusId}
                    value={status}
                    onChange={(e) => setStatus(e.target.value as Task["status"])}
                    disabled={submitting}
                    className={fieldClass}
                  >
                    {STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor={priorityId} className={labelClass}>
                    Priority
                  </label>
                  <select
                    id={priorityId}
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as Task["priority"])}
                    disabled={submitting}
                    className={fieldClass}
                  >
                    {PRIORITY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Assignee + Due date */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor={assigneeId_} className={labelClass}>
                    Assignee
                  </label>
                  <select
                    id={assigneeId_}
                    value={assigneeId}
                    onChange={(e) => setAssigneeId(e.target.value)}
                    disabled={submitting}
                    className={fieldClass}
                  >
                    <option value="">Unassigned</option>
                    {assignableMembers.map((member) => (
                      <option key={member.userId} value={member.userId}>
                        {member.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor={dueDateId} className={labelClass}>
                    Due date
                  </label>
                  <input
                    id={dueDateId}
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    disabled={submitting}
                    className={fieldClass}
                  />
                </div>
              </div>
            </form>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 px-6 py-4 border-t border-border-default">
          <button type="button" onClick={onClose} disabled={submitting} className="btn-quiet">
            Cancel
          </button>
          <button
            type="submit"
            form="create-task-form"
            disabled={!canSubmit}
            aria-disabled={!canSubmit}
            aria-busy={submitting}
            className="btn-ink"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Creating...</span>
              </>
            ) : (
              <span>Create task</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
