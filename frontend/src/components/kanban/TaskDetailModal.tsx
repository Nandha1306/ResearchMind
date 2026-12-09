import React, { useState, useEffect, useEffectEvent, useId } from "react";
import { getTaskById, getTaskActivities, getWorkspaceTasks, updateTask, createTask, deleteTask } from "../../api/task.api";
import { useWorkspaceMembers } from "../../hooks/useWorkspaceMembers";
import { useIsWorkspaceOwner } from "../../hooks/useWorkspaceRole";
import { describeMember } from "../../utils/members";
import type { Board, Task, TaskActivity } from "../../types/task.types";
import {
  X,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Calendar,
  Clock,
  User,
  Plus,
  Trash2,
  CheckSquare,
  Square,
} from "lucide-react";

interface TaskDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  taskId: string | null;
  workspaceId: string;
  boards: Board[];
  onTaskUpdated: (task: Task) => void;
  onTaskDeleted: (taskId: string) => void;
}

export const TaskDetailModal: React.FC<TaskDetailModalProps> = ({
  isOpen,
  onClose,
  taskId,
  workspaceId,
  boards,
  onTaskUpdated,
  onTaskDeleted,
}) => {
  const titleId = useId();
  const descId = useId();
  const statusId = useId();
  const priorityId = useId();
  const boardSelectId = useId();
  const dueDateId = useId();
  const subtaskTitleId = useId();

  // Task & Subtask States
  const [task, setTask] = useState<Task | null>(null);
  const [subtasks, setSubtasks] = useState<Task[]>([]);
  const [activities, setActivities] = useState<TaskActivity[]>([]);
  // Only the workspace owner may delete tasks (SEC-010).
  const isOwner = useIsWorkspaceOwner();
  // Members (stable user ids + names) for the assignee picker and activity.
  const membersQuery = useWorkspaceMembers(workspaceId);
  // undefined while loading, null if the list could not be loaded.
  const loadedMembers = membersQuery.isError ? null : membersQuery.data;
  const members = loadedMembers ?? [];

  // Form Fields State
  const [title, setTitle] = useState<string>("");
  const [description, setDescription] = useState<string>("");
  const [status, setStatus] = useState<"todo" | "in_progress" | "done">("todo");
  const [priority, setPriority] = useState<"low" | "medium" | "high">("medium");
  const [boardId, setBoardId] = useState<string>("");
  const [dueDate, setDueDate] = useState<string>("");
  const [assigneeId, setAssigneeId] = useState<string | null>(null);

  // Subtask Creation State
  const [newSubtaskTitle, setNewSubtaskTitle] = useState<string>("");

  // Independent Loading States
  const [taskLoading, setTaskLoading] = useState<boolean>(false);
  const [taskSaving, setTaskSaving] = useState<boolean>(false);
  const [activitiesLoading, setActivitiesLoading] = useState<boolean>(false);
  const [subtasksLoading, setSubtasksLoading] = useState<boolean>(false);
  const [subtaskCreating, setSubtaskCreating] = useState<boolean>(false);

  // Independent Error & Notification States
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState<boolean>(false);
  const [showConfirmClose, setShowConfirmClose] = useState<boolean>(false);
  const [deletingTask, setDeletingTask] = useState<boolean>(false);

  // Effect Events: the effects below call the parent's latest callbacks
  // without re-running (and re-fetching) when the parent passes new ones.
  const reportTaskGone = useEffectEvent((id: string) => onTaskDeleted(id));
  const closeFromEscape = useEffectEvent(() => handleModalCloseAttempt());

  // Fetch Task Details, Subtasks, and Activity History
  useEffect(() => {
    if (!isOpen || !taskId || !workspaceId) {
      setTask(null);
      setSubtasks([]);
      setActivities([]);
      setError(null);
      setSuccessMessage(null);
      setHasUnsavedChanges(false);
      setShowConfirmClose(false);
      return;
    }

    const loadTaskData = async () => {
      setTaskLoading(true);
      setActivitiesLoading(true);
      setSubtasksLoading(true);
      setError(null);
      setSuccessMessage(null);

      try {
        // 1. Fetch Task Details
        const fetchedTask = await getTaskById(workspaceId, taskId);
        setTask(fetchedTask);
        setTitle(fetchedTask.title);
        setDescription(fetchedTask.description || "");
        setStatus(fetchedTask.status);
        setPriority(fetchedTask.priority);
        setBoardId(fetchedTask.boardId);
        setAssigneeId(fetchedTask.assigneeId || null);

        if (fetchedTask.dueDate) {
          const d = new Date(fetchedTask.dueDate);
          setDueDate(!isNaN(d.getTime()) ? d.toISOString().split("T")[0] : "");
        } else {
          setDueDate("");
        }

        // 2. Fetch Activities History
        getTaskActivities(workspaceId, taskId)
          .then((acts) => setActivities(acts))
          .catch(() => setActivities([]))
          .finally(() => setActivitiesLoading(false));

        // 3. Fetch Subtasks server-side
        getWorkspaceTasks(workspaceId, undefined, taskId)
          .then((children) => setSubtasks(children))
          .catch(() => setSubtasks([]))
          .finally(() => setSubtasksLoading(false));


      } catch (err: any) {
        if (err.response?.status === 404) {
          setError("This task no longer exists.");
          if (taskId) reportTaskGone(taskId);
        } else if (err.response?.status === 403) {
          setError("You do not have access to this workspace.");
        } else {
          setError(err.response?.data?.message || err.message || "Failed to load task details.");
        }
      } finally {
        setTaskLoading(false);
      }
    };

    loadTaskData();
  }, [isOpen, taskId, workspaceId]);

  // ESC Key Listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        closeFromEscape();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen]);

  // Track Field Changes for Unsaved Protection
  const handleTitleChange = (val: string) => {
    setTitle(val);
    setHasUnsavedChanges(true);
  };

  const handleDescriptionChange = (val: string) => {
    setDescription(val);
    setHasUnsavedChanges(true);
  };

  const handleStatusChange = (val: "todo" | "in_progress" | "done") => {
    setStatus(val);
    setHasUnsavedChanges(true);
  };

  const handlePriorityChange = (val: "low" | "medium" | "high") => {
    setPriority(val);
    setHasUnsavedChanges(true);
  };

  const handleBoardChange = (val: string) => {
    setBoardId(val);
    setHasUnsavedChanges(true);
  };

  const handleDueDateChange = (val: string) => {
    setDueDate(val);
    setHasUnsavedChanges(true);
  };

  // Close Attempt Handler with Unsaved Protection
  const handleModalCloseAttempt = () => {
    if (hasUnsavedChanges) {
      setShowConfirmClose(true);
    } else {
      onClose();
    }
  };

  const handleConfirmDiscard = () => {
    setShowConfirmClose(false);
    setHasUnsavedChanges(false);
    onClose();
  };

  // Save Task Changes
  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task || !workspaceId || !taskId) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Task title cannot be empty.");
      return;
    }

    setTaskSaving(true);
    setError(null);
    setSuccessMessage(null);

    // Calculate changed fields only
    const updates: Partial<Task> = {};
    if (trimmedTitle !== task.title) updates.title = trimmedTitle;
    if (description !== (task.description || "")) updates.description = description;
    if (status !== task.status) updates.status = status;
    if (priority !== task.priority) updates.priority = priority;
    if (boardId !== task.boardId) updates.boardId = boardId;
    if (assigneeId !== task.assigneeId) updates.assigneeId = assigneeId;

    const formattedDueDate = dueDate ? new Date(dueDate).toISOString() : null;
    const originalDueDateFormatted = task.dueDate ? new Date(task.dueDate).toISOString() : null;
    if (formattedDueDate !== originalDueDateFormatted) {
      updates.dueDate = formattedDueDate;
    }

    if (Object.keys(updates).length === 0) {
      setSuccessMessage("No changes to save.");
      setTaskSaving(false);
      setHasUnsavedChanges(false);
      return;
    }

    try {
      const updated = await updateTask(workspaceId, taskId, updates);
      setTask(updated);
      onTaskUpdated(updated);
      setHasUnsavedChanges(false);
      setSuccessMessage("Task updated successfully!");

      // Refresh Activities after mutation
      getTaskActivities(workspaceId, taskId)
        .then((acts) => setActivities(acts))
        .catch(() => {});

      setTimeout(() => setSuccessMessage(null), 3000);
    } catch (err: any) {
      if (err.response?.status === 404) {
        setError("This task no longer exists.");
        if (taskId) onTaskDeleted(taskId);
      } else {
        setError(err.response?.data?.message || err.message || "Failed to save task changes.");
      }
    } finally {
      setTaskSaving(false);
    }
  };

  // Create Subtask Handler
  const handleAddSubtask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task || !workspaceId || !taskId || !newSubtaskTitle.trim()) return;

    setSubtaskCreating(true);
    setError(null);

    try {
      const createdChild = await createTask(workspaceId, {
        boardId: task.boardId,
        title: newSubtaskTitle.trim(),
        parentTaskId: task._id,
        status: "todo",
        priority: "medium",
      });

      setSubtasks((prev) => [...prev, createdChild]);
      setNewSubtaskTitle("");

      // Refresh Activity history
      getTaskActivities(workspaceId, taskId)
        .then((acts) => setActivities(acts))
        .catch(() => {});
    } catch (err: any) {
      setError(err.response?.data?.message || err.message || "Failed to create subtask.");
    } finally {
      setSubtaskCreating(false);
    }
  };

  // Toggle Subtask Status Handler
  const handleToggleSubtaskStatus = async (subtask: Task) => {
    if (!workspaceId) return;

    const nextStatus: "todo" | "done" = subtask.status === "done" ? "todo" : "done";

    try {
      const updatedSub = await updateTask(workspaceId, subtask._id, { status: nextStatus });
      setSubtasks((prev) => prev.map((s) => (s._id === subtask._id ? updatedSub : s)));

      // Refresh parent task activities
      if (taskId) {
        getTaskActivities(workspaceId, taskId)
          .then((acts) => setActivities(acts))
          .catch(() => {});
      }
    } catch {
      setError("Failed to update subtask status.");
    }
  };

  // Delete Task Handler
  const handleDeleteTask = async () => {
    if (!workspaceId || !taskId) return;

    /*
     * Deleting a task cascades: its whole subtask subtree and every activity
     * row go with it. The old prompt just asked "Are you sure?", which gave no
     * hint that other cards would disappear too. Name the consequence.
     *
     * (Replacing window.confirm with a proper in-app dialog is A11Y-001.)
     */
    const subtaskCount = subtasks.length;
    const confirmMessage = subtaskCount > 0
      ? `Delete "${task?.title ?? "this task"}"?

This will also permanently delete its ${subtaskCount} subtask${subtaskCount === 1 ? "" : "s"} and the activity history for all of them. This cannot be undone.`
      : `Delete "${task?.title ?? "this task"}"?

Its activity history will be permanently deleted too. This cannot be undone.`;

    if (!window.confirm(confirmMessage)) return;

    setDeletingTask(true);
    setError(null);

    try {
      await deleteTask(workspaceId, taskId);
      onTaskDeleted(taskId);
      onClose();
    } catch (err: any) {
      setError(err.response?.data?.message || err.message || "Failed to delete task.");
      setDeletingTask(false);
    }
  };

  if (!isOpen) return null;

  // Small graphite labels in the details grid; fields are paper inputs.
  const metaLabel = "text-[12px] font-medium text-text-muted flex items-center gap-1";
  const metaField = "input-paper h-9 px-2.5 text-[13.5px] dark:[color-scheme:dark]";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="task-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim animate-in fade-in duration-200"
    >
      <div className="sheet w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden text-text-primary">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 px-6 pt-5 pb-4 border-b border-border-default">
          <div className="min-w-0">
            <h2 id="task-modal-title" className="section-title">
              Task details
            </h2>
            {task && (
              <span className="text-[12px] text-text-muted">
                ID: {task._id.substring(0, 8)}...
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Owner only (SEC-010): members get no delete control. */}
            {task && isOwner && (
              <button
                type="button"
                onClick={handleDeleteTask}
                disabled={deletingTask || taskSaving}
                aria-label="Delete task"
                className="btn-danger btn-sm"
              >
                {deletingTask ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>Delete</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleModalCloseAttempt}
              aria-label="Close modal"
              className="w-9 h-9 -mr-2 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Modal Body (Scrollable) */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-7">
          {taskLoading ? (
            <div className="flex flex-col items-center justify-center py-16 text-center text-text-muted space-y-3">
              <Loader2 className="w-7 h-7 animate-spin" />
              <p className="text-[13.5px] font-medium">Loading task details...</p>
            </div>
          ) : error && !task ? (
            <div role="alert" className="px-4 py-3 rounded-lg bg-error/10 border border-error/30 text-error text-[13.5px] flex items-center gap-3">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <span>{error}</span>
            </div>
          ) : task ? (
            <form onSubmit={handleSave} className="space-y-5">
              {/* Alert Notifications */}
              {error && (
                <div role="alert" className="px-3.5 py-3 rounded-lg bg-error/10 border border-error/30 text-[13.5px] text-error flex items-center gap-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {successMessage && (
                <div role="status" className="px-3.5 py-3 rounded-lg bg-success/10 border border-success/30 text-[13.5px] text-success flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{successMessage}</span>
                </div>
              )}

              {/* Title Input */}
              <div className="space-y-1.5">
                <label htmlFor={titleId} className="label-paper">
                  Title <span className="text-error">*</span>
                </label>
                <input
                  id={titleId}
                  type="text"
                  value={title}
                  onChange={(e) => handleTitleChange(e.target.value)}
                  className="input-paper h-11 px-3 text-[16px] font-semibold"
                  placeholder="Task title..."
                  required
                />
              </div>

              {/* Description Input */}
              <div className="space-y-1.5">
                <label htmlFor={descId} className="label-paper">
                  Description
                </label>
                <textarea
                  id={descId}
                  rows={4}
                  value={description}
                  onChange={(e) => handleDescriptionChange(e.target.value)}
                  className="input-paper px-3 py-2.5 font-read text-[15px] leading-relaxed resize-y"
                  placeholder="Add detailed task description..."
                />
              </div>

              {/* Metadata Form Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4 p-4 rounded-[3px] bg-bg-elevated border border-border-default">
                {/* Status Selector */}
                <div className="space-y-1">
                  <label htmlFor={statusId} className={metaLabel}>
                    Status
                  </label>
                  <select
                    id={statusId}
                    value={status}
                    onChange={(e) => handleStatusChange(e.target.value as "todo" | "in_progress" | "done")}
                    className={metaField}
                  >
                    <option value="todo">To do</option>
                    <option value="in_progress">In progress</option>
                    <option value="done">Done</option>
                  </select>
                </div>

                {/* Priority Selector */}
                <div className="space-y-1">
                  <label htmlFor={priorityId} className={metaLabel}>
                    Priority
                  </label>
                  <select
                    id={priorityId}
                    value={priority}
                    onChange={(e) => handlePriorityChange(e.target.value as "low" | "medium" | "high")}
                    className={metaField}
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </select>
                </div>

                {/* Board Selector */}
                <div className="space-y-1">
                  <label htmlFor={boardSelectId} className={metaLabel}>
                    Board
                  </label>
                  <select
                    id={boardSelectId}
                    value={boardId}
                    onChange={(e) => handleBoardChange(e.target.value)}
                    className={metaField}
                  >
                    {boards.map((b) => (
                      <option key={b._id} value={b._id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Due Date Input */}
                <div className="space-y-1">
                  <label htmlFor={dueDateId} className={metaLabel}>
                    <Calendar className="w-3 h-3" aria-hidden="true" />
                    Due date
                  </label>
                  <input
                    id={dueDateId}
                    type="date"
                    value={dueDate}
                    onChange={(e) => handleDueDateChange(e.target.value)}
                    className={metaField}
                  />
                </div>

                {/* Assignee Field Info */}
                <div className="space-y-1">
                  <label htmlFor="assignee-select" className={metaLabel}>
                    <User className="w-3 h-3" aria-hidden="true" />
                    Assignee
                  </label>
                  <select
                    id="assignee-select"
                    value={assigneeId || ""}
                    onChange={(e) => {
                      const val = e.target.value || null;
                      setAssigneeId(val);
                      setHasUnsavedChanges(true);
                    }}
                    className={metaField}
                  >
                    <option value="">Unassigned</option>
                    {/* A stored assignee that is not a current member (a former
                        member, or a name saved before ids were enforced) stays
                        visible instead of silently showing "Unassigned". */}
                    {assigneeId && !members.some((m) => m.userId === assigneeId) && (
                      <option value={assigneeId} disabled>
                        {describeMember(loadedMembers, assigneeId)?.label}
                      </option>
                    )}
                    {members.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.name || m.email || "Member"}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Timestamps Info */}
                <div className="space-y-1 text-[12px] text-text-muted flex flex-col justify-center">
                  <div className="flex items-center gap-1">
                    <Clock className="w-3 h-3" aria-hidden="true" />
                    <span>Created {new Date(task.createdAt).toLocaleDateString()}</span>
                  </div>
                  <div>
                    <span>Updated {new Date(task.updatedAt).toLocaleDateString()}</span>
                  </div>
                </div>
              </div>

              {/* Form Action Buttons */}
              <div className="flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={handleModalCloseAttempt}
                  disabled={taskSaving}
                  className="btn-quiet"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={taskSaving || !title.trim()}
                  className="btn-ink"
                >
                  {taskSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  <span>Save changes</span>
                </button>
              </div>
            </form>
          ) : null}

          {/* Subtasks Section */}
          {task && (
            <div className="space-y-3 pt-5 border-t border-border-default">
              <div className="flex items-baseline gap-2.5">
                <h3 className="font-display-section text-[19px] text-text-primary">Subtasks</h3>
                <span className="text-[13.5px] font-semibold text-text-muted">{subtasks.length}</span>
              </div>

              {/* Subtasks List */}
              {subtasksLoading ? (
                <div className="flex items-center gap-2 text-[13.5px] text-text-muted py-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Loading subtasks...</span>
                </div>
              ) : subtasks.length > 0 ? (
                <div className="divide-y divide-border-default border-y border-border-default">
                  {subtasks.map((sub) => (
                    <div
                      key={sub._id}
                      className="py-2.5 flex items-center justify-between gap-3 text-[14px]"
                    >
                      <button
                        type="button"
                        onClick={() => handleToggleSubtaskStatus(sub)}
                        className="flex items-center gap-2.5 text-left flex-1 min-w-0 cursor-pointer group"
                      >
                        {sub.status === "done" ? (
                          <CheckSquare className="w-4 h-4 text-success shrink-0" />
                        ) : (
                          <Square className="w-4 h-4 text-text-muted shrink-0 group-hover:text-text-primary" />
                        )}
                        <span
                          className={`font-medium truncate ${
                            sub.status === "done" ? "line-through decoration-border-strong text-text-muted" : "text-text-primary"
                          }`}
                        >
                          {sub.title}
                        </span>
                      </button>

                      <span className={sub.priority === "high" ? "tag tag-pink" : "tag tag-plain"}>
                        {sub.priority === "high" ? "High" : sub.priority === "medium" ? "Medium" : "Low"}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[13.5px] text-text-muted">No subtasks added yet.</p>
              )}

              {/* Add Subtask Form */}
              <form onSubmit={handleAddSubtask} className="flex items-center gap-2 pt-1">
                <label htmlFor={subtaskTitleId} className="sr-only">
                  New Subtask Title
                </label>
                <input
                  id={subtaskTitleId}
                  type="text"
                  placeholder="Add a new subtask..."
                  value={newSubtaskTitle}
                  onChange={(e) => setNewSubtaskTitle(e.target.value)}
                  className="input-paper flex-1 h-[30px] px-3 text-[13.5px]"
                />
                <button
                  type="submit"
                  disabled={subtaskCreating || !newSubtaskTitle.trim()}
                  className="btn-ink btn-sm shrink-0"
                >
                  {subtaskCreating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  <span>Add subtask</span>
                </button>
              </form>
            </div>
          )}

          {/* Activity History Timeline Section */}
          {task && (
            <div className="space-y-3 pt-5 border-t border-border-default">
              <h3 className="font-display-section text-[19px] text-text-primary">Activity</h3>

              {activitiesLoading ? (
                <div className="flex items-center gap-2 text-[13.5px] text-text-muted py-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Loading history timeline...</span>
                </div>
              ) : activities.length > 0 ? (
                <div className="relative ml-1 pl-4 space-y-4 border-l border-border-strong">
                  {activities.map((act) => (
                    <div key={act._id} className="relative space-y-1">
                      {/* Timeline Node Dot */}
                      <span className="absolute -left-[21px] top-1.5 w-2 h-2 rounded-full bg-text-muted ring-4 ring-bg-surface" />

                      <div className="flex items-center justify-between gap-3 text-[13.5px]">
                        <span className="font-semibold text-text-primary first-letter:uppercase">
                          {act.action.replace("_", " ")}
                        </span>
                        <span className="text-[12px] text-text-muted shrink-0">
                          {new Date(act.createdAt).toLocaleString()}
                        </span>
                      </div>

                      {act.payload && Object.keys(act.payload).length > 0 && (
                        <div className="px-2.5 py-1.5 rounded-[3px] bg-bg-elevated border border-border-default text-[12px] text-text-secondary font-mono break-all">
                          {JSON.stringify(act.payload)}
                        </div>
                      )}

                      <span className="text-[12px] text-text-muted block">
                        By {describeMember(loadedMembers, act.userId)?.label ?? "Unknown user"}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[13.5px] text-text-muted">No recorded activity history.</p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Discard Unsaved Changes Confirmation Modal */}
      {showConfirmClose && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-scrim">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={`${titleId}-discard`}
            className="sheet p-6 max-w-sm w-full space-y-4 text-center"
          >
            <AlertCircle className="w-9 h-9 text-warning mx-auto" aria-hidden="true" />
            <div className="space-y-1.5">
              <h4 id={`${titleId}-discard`} className="font-display-section text-[19px] text-text-primary">Unsaved changes</h4>
              <p className="text-[13.5px] text-text-secondary">
                You have modified task details. Are you sure you want to discard your changes?
              </p>
            </div>
            <div className="flex items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setShowConfirmClose(false)}
                className="btn-quiet"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={handleConfirmDiscard}
                className="btn-danger"
              >
                Discard changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
