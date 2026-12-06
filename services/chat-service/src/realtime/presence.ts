/**
 * Who is online, per workspace (Phase 7). In memory: chat runs as one
 * process (see docs/deployment/free-tier-plan.md); several instances would
 * need a shared store (for example the Socket.IO Redis adapter).
 *
 * A user counts once however many tabs (sockets) they have open: `add`
 * reports true only for their first socket in the workspace and `remove` only
 * for their last, which is when the others are told.
 */
export class Presence {
  private readonly byWorkspace = new Map<string, Map<string, number>>();

  /** Returns true when this is the user's first socket in the workspace. */
  add(workspaceId: string, userId: string): boolean {
    let users = this.byWorkspace.get(workspaceId);
    if (!users) {
      users = new Map();
      this.byWorkspace.set(workspaceId, users);
    }
    const count = users.get(userId) ?? 0;
    users.set(userId, count + 1);
    return count === 0;
  }

  /** Returns true when that was the user's last socket in the workspace. */
  remove(workspaceId: string, userId: string): boolean {
    const users = this.byWorkspace.get(workspaceId);
    const count = users?.get(userId) ?? 0;
    if (!users || count === 0) return false;
    if (count > 1) {
      users.set(userId, count - 1);
      return false;
    }
    users.delete(userId);
    if (users.size === 0) this.byWorkspace.delete(workspaceId);
    return true;
  }

  /** User ids online in the workspace, sorted. */
  list(workspaceId: string): string[] {
    return [...(this.byWorkspace.get(workspaceId)?.keys() ?? [])].sort();
  }
}
