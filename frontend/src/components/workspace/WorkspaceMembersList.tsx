import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { UserMinus, Loader2 } from "lucide-react";
import { useWorkspaceStore } from "../../store/workspace.store";
import { useAuthStore } from "../../store/auth.store";
import { useWorkspaceMembers } from "../../hooks/useWorkspaceMembers";
import { workspaceApi } from "../../api/workspace.api";
import { canRemoveMember } from "../../utils/workspace-roles";

/**
 * Members of the current workspace. The owner sees a Remove action next to
 * every other member (SEC-010); the server enforces the rule (403 for anyone
 * else) and the removed member loses access immediately. Their tasks are
 * unassigned by the server.
 */
export const WorkspaceMembersList: React.FC = () => {
  const queryClient = useQueryClient();
  const { currentWorkspace, fetchWorkspaces } = useWorkspaceStore();
  const { user } = useAuthStore();
  const workspaceId = currentWorkspace?._id;
  const { data: members = [], isLoading, isError } = useWorkspaceMembers(workspaceId);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const removeMember = async (memberId: string, name: string) => {
    if (!workspaceId || removingId) return;
    if (!window.confirm(`Remove ${name} from this workspace? They lose access immediately and their tasks are unassigned.`)) {
      return;
    }
    setRemovingId(memberId);
    setMessage(null);
    try {
      await workspaceApi.removeMember(workspaceId, memberId);
      await queryClient.invalidateQueries({ queryKey: ["workspace-members", workspaceId] });
      // Refresh the stored workspace (member count) without blocking the UI.
      void fetchWorkspaces().catch(() => {});
      setMessage(`${name} was removed.`);
    } catch (err) {
      const serverMessage = (err as { response?: { data?: { message?: string } } }).response?.data?.message;
      setMessage(`Could not remove ${name}: ${serverMessage || (err as Error)?.message || "Please try again."}`);
    } finally {
      setRemovingId(null);
    }
  };

  if (!workspaceId) return null;

  return (
    <div>
      <h3 className="text-[12px] font-medium text-text-muted pb-1.5 border-b border-border-default">Members</h3>
      {isLoading && <p className="py-2 text-[12.5px] text-text-muted">Loading members...</p>}
      {isError && <p className="py-2 text-[12.5px] text-error">Members could not be loaded.</p>}
      <ul className="divide-y divide-border-default">
        {members.map((member) => {
          const isOwnerRow = member.userId === currentWorkspace?.ownerId;
          return (
            <li key={member.userId} className="flex items-center justify-between gap-2 py-2 min-h-10">
              <span className="min-w-0 truncate text-[13.5px] text-text-primary" title={member.email || member.name}>
                {member.name}
                {isOwnerRow && <span className="ml-1.5 text-[12px] text-text-muted">Owner</span>}
              </span>
              {canRemoveMember(currentWorkspace, user, member.userId) && (
                <button
                  type="button"
                  onClick={() => void removeMember(member.userId, member.name)}
                  disabled={Boolean(removingId)}
                  className="w-7 h-7 grid place-items-center rounded-lg text-text-muted hover:text-error hover:bg-error/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
                  title={`Remove ${member.name}`}
                  aria-label={`Remove ${member.name}`}
                >
                  {removingId === member.userId ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <UserMinus className="w-3.5 h-3.5" />
                  )}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {message && (
        <p className="pt-2 text-[12.5px] text-text-secondary" role="status">
          {message}
        </p>
      )}
    </div>
  );
};
