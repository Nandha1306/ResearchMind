import React, { useState, useEffect, useId } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  closestCorners,
  useDroppable,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  useSortable,
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import { useWorkspaceStore } from "../store/workspace.store";
import {
  getWorkspaceBoardsPaged,
  getWorkspaceTasksPaged,
  updateTask,
  createBoard,
} from "../api/task.api";
import { ListTruncatedNotice } from "../components/ui/ListTruncatedNotice";
import type { Board, Task } from "../types/task.types";
import { useWorkspaceMembers } from "../hooks/useWorkspaceMembers";
import { describeMember } from "../utils/members";
import { formatDueDate } from "../utils/meeting-tasks";
import { TaskDetailModal } from "../components/kanban/TaskDetailModal";
import { CreateTaskModal } from "../components/kanban/CreateTaskModal";
import {
  Loader2,
  AlertCircle,
  Building2,
  GripVertical,
  Plus,
  X,
} from "lucide-react";

// Kanban Columns Definition
type TaskStatus = "todo" | "in_progress" | "done";

interface ColumnDef {
  id: TaskStatus;
  title: string;
}

const KANBAN_COLUMNS: ColumnDef[] = [
  { id: "todo", title: "To do" },
  { id: "in_progress", title: "In progress" },
  { id: "done", title: "Done" },
];

// Boards are shown as tabs while there are few of them, and as a list beyond that.
const MAX_BOARD_TABS = 5;

// Priority is a status word: High is waiting on you (pink), the rest are plain.
const PRIORITY_LABELS: Record<Task["priority"], string> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};
const priorityTagClass = (priority: Task["priority"]) =>
  priority === "high" ? "tag tag-pink" : "tag tag-plain";

/**
 * Whole days a due date has passed, or 0. Due dates are calendar dates stored
 * as UTC midnight (ARC-003), so the stored day is compared with today's date.
 */
const daysOverdue = (iso: string | null | undefined, now: Date = new Date()): number => {
  if (!iso) return 0;
  const due = new Date(iso);
  if (Number.isNaN(due.getTime())) return 0;
  const dueDay = Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate());
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today - dueDay) / 86_400_000));
};

// Avatars are initials on a highlighter colour, stable per person.
const AVATAR_COLOURS = ["bg-hl-yellow", "bg-hl-pink", "bg-hl-blue", "bg-hl-green"];
const avatarColour = (id: string) => {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return AVATAR_COLOURS[hash % AVATAR_COLOURS.length];
};
const initialsOf = (label: string) =>
  label
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "?";

// 1. Draggable Task Card Item Component
interface TaskCardProps {
  task: Task;
  isUpdating: boolean;
  onTaskClick: (taskId: string) => void;
}

const TaskCardItem: React.FC<TaskCardProps> = ({ task, isUpdating, onTaskClick }) => {
  // Shared, cached member list (one request for the whole board).
  const workspaceId = useWorkspaceStore((state) => state.currentWorkspace?._id);
  const membersQuery = useWorkspaceMembers(workspaceId);
  const assignee = describeMember(
    membersQuery.isError ? null : membersQuery.data,
    task.assigneeId
  );
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: task._id });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.3 : 1,
  };

  const isDone = task.status === "done";
  const dueLabel = formatDueDate(task.dueDate);
  const lateBy = isDone ? 0 : daysOverdue(task.dueDate);

  return (
    <div
      ref={setNodeRef}
      style={style}
      onClick={() => onTaskClick(task._id)}
      data-task-card
      className={`sheet relative px-4 pt-3.5 pb-3 group select-none cursor-pointer transition-colors hover:border-border-strong ${
        isUpdating ? "opacity-60 pointer-events-none" : ""
      }`}
    >
      {/* Updating Lock Indicator */}
      {isUpdating && (
        <div className="absolute inset-0 bg-bg-surface/80 rounded-[3px] flex items-center justify-center z-10">
          <Loader2 className="w-4 h-4 animate-spin text-text-secondary" />
        </div>
      )}

      {/* The title sits above the index card's red rule. */}
      <div className="flex items-start gap-2 -mx-4 px-4 pb-2.5 border-b border-margin/70">
        <h3
          className={`flex-1 min-w-0 text-[15px] font-[650] leading-snug line-clamp-2 ${
            isDone ? "line-through decoration-border-strong text-text-muted" : "text-text-primary"
          }`}
        >
          {task.title}
        </h3>

        <button
          {...attributes}
          {...listeners}
          onClick={(e) => e.stopPropagation()}
          className="-mr-2 p-1 rounded text-text-muted opacity-60 group-hover:opacity-100 hover:text-text-primary hover:bg-text-primary/[0.06] cursor-grab active:cursor-grabbing shrink-0 transition-opacity"
          aria-label="Drag task"
        >
          <GripVertical className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Body, in reading type */}
      {task.description && (
        <p className="mt-2.5 font-read text-[14px] leading-normal text-text-secondary line-clamp-3">
          {task.description}
        </p>
      )}

      {/* Meta row: status or priority, due date, assignee */}
      <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[12px]">
        {isDone ? (
          <span className="tag tag-green">Done</span>
        ) : (
          <span className={priorityTagClass(task.priority)} title="Priority">
            {PRIORITY_LABELS[task.priority] ?? task.priority}
          </span>
        )}

        {!isDone && dueLabel && (
          lateBy > 0 ? (
            <span className="font-semibold text-error" title={`Due ${dueLabel}`}>
              {lateBy === 1 ? "1 day late" : `${lateBy} days late`}
            </span>
          ) : (
            <span className="font-semibold text-text-secondary">Due {dueLabel}</span>
          )
        )}

        {/* Assignee */}
        {assignee && (
          <span
            role="img"
            aria-label={`Assignee: ${assignee.label}`}
            title={assignee.isMember ? assignee.label : `${assignee.label} (not a current workspace member)`}
            className={`ml-auto w-6 h-6 rounded-full grid place-items-center text-[10px] font-bold tracking-[0.02em] shrink-0 ${
              assignee.isMember && task.assigneeId
                ? `${avatarColour(task.assigneeId)} text-on-hl`
                : "border border-border-strong text-text-muted"
            }`}
          >
            {assignee.label === "…" ? "…" : initialsOf(assignee.label)}
          </span>
        )}
      </div>
    </div>
  );
};

// 2. Droppable Column Component
interface ColumnProps {
  column: ColumnDef;
  tasks: Task[];
  updatingTaskIds: string[];
  onTaskClick: (taskId: string) => void;
}

const KanbanColumnContainer: React.FC<ColumnProps> = ({
  column,
  tasks,
  updatingTaskIds,
  onTaskClick,
}) => {
  const { setNodeRef, isOver } = useDroppable({
    id: column.id,
  });

  const taskIds = tasks.map((t) => t._id);

  return (
    <div ref={setNodeRef} className="min-w-[260px] flex flex-col">
      {/* Column Header: a big condensed heading over an ink rule */}
      <div className="flex items-baseline gap-2.5 px-0.5 pb-3 border-b-2 border-text-primary">
        <h2 className="font-display text-[25px] leading-none text-text-primary">
          {column.title}
        </h2>
        <span className="text-[13.5px] font-semibold text-text-muted">{tasks.length}</span>
      </div>

      {/* Task Cards Container; a yellow wash marks where a card will land. */}
      <div
        className={`flex-1 flex flex-col gap-3.5 pt-4 min-h-[240px] rounded-[4px] transition-colors ${
          isOver ? "bg-accent-bg" : ""
        }`}
      >
        <SortableContext
          items={taskIds}
          strategy={verticalListSortingStrategy}
        >
          {tasks.length > 0 ? (
            tasks.map((task) => (
              <TaskCardItem
                key={task._id}
                task={task}
                isUpdating={updatingTaskIds.includes(task._id)}
                onTaskClick={onTaskClick}
              />
            ))
          ) : (
            <div className="min-h-[120px] rounded-[3px] border border-dashed border-border-strong flex items-center justify-center text-[13.5px] text-text-muted p-4 text-center">
              No tasks in this column
            </div>
          )}
        </SortableContext>
      </div>
    </div>
  );
};

// Main Kanban Page Component
export const KanbanPage: React.FC = () => {
  const boardSelectId = useId();
  const boardNameId = useId();
  const { currentWorkspace } = useWorkspaceStore();
  const { data: workspaceMembers = [] } = useWorkspaceMembers(currentWorkspace?._id);

  // State
  const [boards, setBoards] = useState<Board[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string>("");
  const [tasks, setTasks] = useState<Task[]>([]);
  // ISS-043: the list hit the client page ceiling (more exist than were loaded).
  const [boardsTruncated, setBoardsTruncated] = useState<boolean>(false);
  const [tasksTruncated, setTasksTruncated] = useState<boolean>(false);
  const [activeDragTask, setActiveDragTask] = useState<Task | null>(null);
  const [updatingTaskIds, setUpdatingTaskIds] = useState<string[]>([]);

  // Task Detail Modal State
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [isTaskDetailOpen, setIsTaskDetailOpen] = useState<boolean>(false);

  const handleTaskClick = (taskId: string) => {
    setSelectedTaskId(taskId);
    setIsTaskDetailOpen(true);
  };

  const handleTaskUpdatedFromModal = (updatedTask: Task) => {
    if (updatedTask.boardId !== selectedBoardId) {
      setTasks((prev) => prev.filter((t) => t._id !== updatedTask._id));
    } else {
      setTasks((prev) =>
        prev.map((t) => (t._id === updatedTask._id ? updatedTask : t))
      );
    }
  };

  const handleTaskDeletedFromModal = (deletedTaskId: string) => {
    setTasks((prev) => prev.filter((t) => t._id !== deletedTaskId));
  };

  // Task Creation State (normal top-level task)
  const [isCreateTaskOpen, setIsCreateTaskOpen] = useState<boolean>(false);

  // Board Creation State
  const [isCreateBoardOpen, setIsCreateBoardOpen] = useState<boolean>(false);
  const [newBoardName, setNewBoardName] = useState<string>("");
  const [creatingBoard, setCreatingBoard] = useState<boolean>(false);

  // Loading & Error States
  const [boardsLoading, setBoardsLoading] = useState<boolean>(false);
  const [boardsError, setBoardsError] = useState<string | null>(null);
  const [boardsReloadKey, setBoardsReloadKey] = useState<number>(0);
  const [tasksLoading, setTasksLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // DnD Sensors
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
    useSensor(KeyboardSensor)
  );

  // 1. Fetch Real Boards when Workspace changes.
  // `boardsReloadKey` lets the Create Task dialog retry a failed board load.
  useEffect(() => {
    setTasks([]);
    setSelectedBoardId("");
    setError(null);
    setBoardsError(null);
    setBoardsTruncated(false);
    setTasksTruncated(false);

    if (!currentWorkspace?._id) {
      setBoards([]);
      return;
    }

    const fetchBoards = async () => {
      setBoardsLoading(true);
      setError(null);
      setBoardsError(null);
      try {
        const { items: workspaceBoards, truncated } = await getWorkspaceBoardsPaged(currentWorkspace._id);
        setBoards(workspaceBoards);
        setBoardsTruncated(truncated);
        if (workspaceBoards.length > 0) {
          setSelectedBoardId(workspaceBoards[0]._id);
        }
      } catch (err: any) {
        const message =
          err.response?.data?.message || err.message || "Failed to load boards";
        setError(message);
        setBoardsError(message);
        setBoards([]);
      } finally {
        setBoardsLoading(false);
      }
    };

    fetchBoards();
  }, [currentWorkspace?._id, boardsReloadKey]);

  // 2. Fetch Tasks when Selected Board changes
  useEffect(() => {
    if (!currentWorkspace?._id || !selectedBoardId) {
      setTasks([]);
      return;
    }

    const fetchTasks = async () => {
      setTasksLoading(true);
      setError(null);
      try {
        const { items: workspaceTasks, truncated } = await getWorkspaceTasksPaged(
          currentWorkspace._id,
          selectedBoardId,
          null
        );
        setTasks(workspaceTasks);
        setTasksTruncated(truncated);
      } catch (err: any) {
        const message =
          err.response?.data?.message || err.message || "Failed to load tasks";
        setError(message);
        setTasks([]);
      } finally {
        setTasksLoading(false);
      }
    };

    fetchTasks();
  }, [currentWorkspace?._id, selectedBoardId]);

  // Created-task handler: insert into the live Kanban state so the new task is
  // visible immediately, with no refetch and no full page reload. A task created
  // on a different board is persisted but simply isn't part of this view.
  const handleTaskCreated = (createdTask: Task) => {
    if (createdTask.boardId === selectedBoardId) {
      setTasks((prev) =>
        prev.some((t) => t._id === createdTask._id) ? prev : [...prev, createdTask]
      );
    } else {
      // Follow the user to the board they explicitly chose; the board effect
      // refetches that board's tasks, which will include this one.
      setSelectedBoardId(createdTask.boardId);
    }
  };

  // Create Board Handler
  const handleCreateBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentWorkspace?._id || !newBoardName.trim()) return;

    setCreatingBoard(true);
    setError(null);
    try {
      const created = await createBoard(currentWorkspace._id, newBoardName.trim());
      setBoards((prev) => [...prev, created]);
      setSelectedBoardId(created._id);
      setNewBoardName("");
      setIsCreateBoardOpen(false);
    } catch (err: any) {
      const message =
        err.response?.data?.message || err.message || "Failed to create board";
      setError(message);
    } finally {
      setCreatingBoard(false);
    }
  };

  // Drag Start Handler
  const handleDragStart = (event: DragStartEvent) => {
    const taskId = event.active.id as string;
    const task = tasks.find((t) => t._id === taskId);
    if (task) {
      setActiveDragTask(task);
    }
  };

  // Drag End Handler & Backend Persistence
  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveDragTask(null);

    if (!over || !currentWorkspace?._id) return;

    const taskId = active.id as string;
    const targetId = over.id as string;

    const draggedTask = tasks.find((t) => t._id === taskId);
    if (!draggedTask) return;

    let newStatus: TaskStatus | null = null;

    if (KANBAN_COLUMNS.some((col) => col.id === targetId)) {
      newStatus = targetId as TaskStatus;
    } else {
      const targetTask = tasks.find((t) => t._id === targetId);
      if (targetTask) {
        newStatus = targetTask.status;
      }
    }

    if (!newStatus || draggedTask.status === newStatus) return;

    if (updatingTaskIds.includes(taskId)) return;

    const previousStatus = draggedTask.status;

    setTasks((prevTasks) =>
      prevTasks.map((t) => (t._id === taskId ? { ...t, status: newStatus! } : t))
    );

    setUpdatingTaskIds((prev) => [...prev, taskId]);
    setError(null);

    try {
      const updatedTask = await updateTask(currentWorkspace._id, taskId, {
        status: newStatus,
      });

      setTasks((prevTasks) =>
        prevTasks.map((t) => (t._id === taskId ? updatedTask : t))
      );
    } catch (err: any) {
      setTasks((prevTasks) =>
        prevTasks.map((t) =>
          t._id === taskId ? { ...t, status: previousStatus } : t
        )
      );

      let errorMessage = "Unable to update task status. Reverted to previous status.";
      if (err.response?.status === 401) {
        errorMessage = "Your session has expired. Please sign in again.";
      } else if (err.response?.status === 403) {
        errorMessage = "You do not have access to update tasks in this workspace.";
      } else if (err.response?.status === 404) {
        errorMessage = "Task or board no longer exists.";
      } else if (err.message) {
        errorMessage = err.message;
      }
      setError(errorMessage);
    } finally {
      setUpdatingTaskIds((prev) => prev.filter((id) => id !== taskId));
    }
  };

  if (!currentWorkspace) {
    return (
      <div className="px-6 md:px-9 pt-10 pb-20 max-w-4xl mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center">
        <div className="w-14 h-14 sheet flex items-center justify-center text-text-secondary mb-4">
          <Building2 className="w-7 h-7" />
        </div>
        <h2 className="section-title">No workspace selected</h2>
        <p className="font-read text-[15px] text-text-secondary mt-2 max-w-md">
          Select or create a workspace to see its boards and tasks.
        </p>
      </div>
    );
  }

  const showBoardTabs = boards.length > 0 && boards.length <= MAX_BOARD_TABS;

  return (
    <div className="px-6 md:px-9 pt-10 pb-20 max-w-[1320px] w-full flex flex-col flex-1 text-text-primary">
      {/* Page header */}
      <header className="flex items-end justify-between gap-6 flex-wrap mb-8">
        <div>
          <h1 className="page-title">Tasks</h1>
          <p className="page-lede mt-3">
            Drag a card to change its status. Tasks from meeting notes and the AI agent land here once you approve them.
          </p>
        </div>
        {!boardsLoading && boards.length > 0 && (
          <div className="flex gap-2.5">
            <button type="button" onClick={() => setIsCreateTaskOpen(true)} className="btn-ink">
              <Plus className="w-4 h-4" />
              <span>New task</span>
            </button>
          </div>
        )}
      </header>

      {/* Board picker */}
      {(boardsLoading || boards.length > 0) && (
        <div className="flex items-center gap-3 flex-wrap mb-6">
          {boardsLoading ? (
            <div className="flex items-center gap-2 text-[13.5px] text-text-muted">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading boards...</span>
            </div>
          ) : showBoardTabs ? (
            <div
              role="group"
              aria-label="Boards"
              className="flex gap-1 p-[3px] rounded-lg bg-text-primary/[0.06] max-w-full overflow-x-auto"
            >
              {boards.map((board) => {
                const isActive = board._id === selectedBoardId;
                return (
                  <button
                    key={board._id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => setSelectedBoardId(board._id)}
                    className={`px-3 py-1.5 rounded-[5px] text-[13.5px] font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                      isActive
                        ? "bg-bg-surface text-text-primary shadow-sheet"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    {board.name}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center gap-2.5">
              <label htmlFor={boardSelectId} className="text-[13.5px] font-semibold text-text-secondary whitespace-nowrap">
                Board
              </label>
              <select
                id={boardSelectId}
                value={selectedBoardId}
                onChange={(e) => setSelectedBoardId(e.target.value)}
                className="input-paper h-9 px-3 text-[13.5px] font-medium min-w-[200px] w-auto"
              >
                {boards.map((board) => (
                  <option key={board._id} value={board._id}>
                    {board.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {!boardsLoading && (
            <button
              type="button"
              onClick={() => setIsCreateBoardOpen(true)}
              className="btn-quiet btn-sm ml-auto"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New board</span>
            </button>
          )}
        </div>
      )}

      {/* Global Error Banner */}
      {error && (
        <div role="alert" className="mb-5 px-3.5 py-3 rounded-lg bg-error/10 border border-error/30 flex items-center gap-2.5 text-[13.5px] text-error">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {(boardsTruncated || tasksTruncated) && (
        <div className="mb-5 space-y-2">
          {boardsTruncated && <ListTruncatedNotice shown={boards.length} noun="boards" />}
          {tasksTruncated && <ListTruncatedNotice shown={tasks.length} noun="tasks on this board" />}
        </div>
      )}

      {/* Main Board Content Area */}
      {boardsLoading || tasksLoading ? (
        <div className="flex-1 flex flex-col items-center justify-center min-h-[350px] gap-3 text-text-muted">
          <Loader2 className="w-7 h-7 animate-spin" />
          <span className="text-[13.5px] font-medium">Loading tasks...</span>
        </div>
      ) : boards.length === 0 ? (
        <div className="sheet px-8 py-12 flex flex-col items-center justify-center text-center gap-4">
          <div className="space-y-2">
            <h2 className="section-title">No boards yet</h2>
            <p className="font-read text-[15px] leading-relaxed text-text-secondary max-w-md">
              This workspace has no boards. Create one to start adding tasks, either directly or from meeting action items.
            </p>
          </div>
          <button type="button" onClick={() => setIsCreateBoardOpen(true)} className="btn-ink">
            <Plus className="w-4 h-4" />
            <span>Create first board</span>
          </button>
        </div>
      ) : (
        /* DnD Context Grid */
        <DndContext
          sensors={sensors}
          collisionDetection={closestCorners}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
        >
          <div className="flex-1 grid grid-cols-1 md:grid-cols-3 gap-6 items-start overflow-x-auto pb-4">
            {KANBAN_COLUMNS.map((column) => {
              const columnTasks = tasks.filter((t) => t.status === column.id);
              return (
                <KanbanColumnContainer
                  key={column.id}
                  column={column}
                  tasks={columnTasks}
                  updatingTaskIds={updatingTaskIds}
                  onTaskClick={handleTaskClick}
                />
              );
            })}
          </div>

          {/* Active Drag Overlay: the card lifted off the table */}
          <DragOverlay>
            {activeDragTask ? (
              <div className="sheet px-4 pt-3.5 pb-3 pointer-events-none rotate-[-1deg] cursor-grabbing">
                <h3 className="-mx-4 px-4 pb-2.5 border-b border-margin/70 text-[15px] font-[650] leading-snug text-text-primary">
                  {activeDragTask.title}
                </h3>
                <div className="mt-3 flex items-center">
                  <span className={priorityTagClass(activeDragTask.priority)}>
                    {PRIORITY_LABELS[activeDragTask.priority] ?? activeDragTask.priority}
                  </span>
                </div>
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      )}

      {/* Task Detail Modal */}
      {currentWorkspace && (
        <TaskDetailModal
          isOpen={isTaskDetailOpen}
          onClose={() => setIsTaskDetailOpen(false)}
          taskId={selectedTaskId}
          workspaceId={currentWorkspace._id}
          boards={boards}
          onTaskUpdated={handleTaskUpdatedFromModal}
          onTaskDeleted={handleTaskDeletedFromModal}
        />
      )}

      {/* Create Task Modal (top-level tasks only).
          Mounted only while open so each opening starts from a clean form. */}
      {currentWorkspace && isCreateTaskOpen && (
        <CreateTaskModal
          onClose={() => setIsCreateTaskOpen(false)}
          workspaceId={currentWorkspace._id}
          boards={boards}
          boardsLoading={boardsLoading}
          boardsError={boardsError}
          onRetryBoards={() => setBoardsReloadKey((k) => k + 1)}
          defaultBoardId={selectedBoardId}
          members={workspaceMembers}
          onTaskCreated={handleTaskCreated}
        />
      )}

      {/* Create Board Modal */}
      {isCreateBoardOpen && (
        <div className="fixed inset-0 bg-scrim z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={`${boardNameId}-title`}
            className="sheet w-full max-w-md text-text-primary"
          >
            <div className="flex items-center justify-between gap-3 px-6 pt-5 pb-4 border-b border-border-default">
              <h2 id={`${boardNameId}-title`} className="section-title">
                New board
              </h2>
              <button
                type="button"
                onClick={() => setIsCreateBoardOpen(false)}
                aria-label="Close"
                className="w-9 h-9 -mr-2 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateBoard} className="px-6 py-5 space-y-5">
              <div className="space-y-1.5">
                <label htmlFor={boardNameId} className="label-paper">
                  Board name
                </label>
                <input
                  id={boardNameId}
                  type="text"
                  placeholder="e.g. Final build, Report, Literature"
                  value={newBoardName}
                  onChange={(e) => setNewBoardName(e.target.value)}
                  className="input-paper h-10 px-3"
                  autoFocus
                  required
                />
              </div>

              <div className="flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsCreateBoardOpen(false)}
                  className="btn-quiet"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingBoard || !newBoardName.trim()}
                  className="btn-ink"
                >
                  {creatingBoard ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Creating...</span>
                    </>
                  ) : (
                    <span>Create board</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
