import React, { useState, useId } from "react";
import { useNavigate } from "react-router-dom";
import { Sun, Moon, LogOut, Loader2, AlertCircle, CheckCircle2 } from "lucide-react";
import { BrandLogo } from "../components/brand/BrandLogo";
import { useWorkspaceStore } from "../store/workspace.store";
import { useAuthStore } from "../store/auth.store";
import { useSignOut } from "../hooks/useSignOut";
import { useTheme } from "../lib/theme";

export const CreateWorkspacePage: React.FC = () => {
  const navigate = useNavigate();
  const inviteCodeInputId = useId();
  const wsNameInputId = useId();
  const wsDescInputId = useId();

  const { createWorkspace, joinWorkspace, fetchWorkspaces } = useWorkspaceStore();
  const { user } = useAuthStore();
  // Same canonical sign-out as the TopBar account menu: this page sits outside
  // AppShell (it is the onboarding route) so it needs its own control, but the
  // teardown must be identical.
  const { signOut, isSigningOut } = useSignOut();

  // Join Workspace Form State
  const [inviteCode, setInviteCode] = useState("");
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  // Create Workspace Form State
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Success Notification State
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Light or dark, shared with the rest of the app (lib/theme).
  const { theme, toggleTheme } = useTheme();

  // Handle Join Workspace Submit
  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (joining) return;
    // The input only LOOKS upper case (CSS); send the normalised code.
    const trimmedCode = inviteCode.trim().toUpperCase();
    if (!trimmedCode) {
      setJoinError("Please enter a valid workspace invite code.");
      return;
    }

    setJoining(true);
    setJoinError(null);
    setSuccessMessage(null);

    try {
      const workspace = await joinWorkspace(trimmedCode);
      if (workspace) {
        setSuccessMessage(`Joined workspace "${workspace.name}" successfully!`);
        await fetchWorkspaces();
        setTimeout(() => navigate("/dashboard"), 800);
      }
    } catch (err: any) {
      setJoinError(err.message || "Failed to join workspace. Please check the invite code.");
      setJoining(false);
    }
  };

  // Handle Create Workspace Submit
  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length < 3) {
      setCreateError("Workspace name must be at least 3 characters long.");
      return;
    }

    setCreating(true);
    setCreateError(null);
    setSuccessMessage(null);

    try {
      const workspace = await createWorkspace({
        name: trimmedName,
        description: description.trim() || undefined,
      });

      if (workspace) {
        setSuccessMessage(`Workspace "${workspace.name}" created successfully!`);
        await fetchWorkspaces();
        setTimeout(() => navigate("/dashboard"), 800);
      }
    } catch (err: any) {
      setCreateError(err.message || "Failed to create workspace.");
      setCreating(false);
    }
  };

  const errorBox = (message: string) => (
    <div role="alert" className="px-3 py-2.5 rounded-lg bg-error/10 border border-error/30 text-error text-[13.5px] flex items-start gap-2">
      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
      <span>{message}</span>
    </div>
  );

  return (
    <div className="min-h-screen w-full flex flex-col bg-bg-base text-text-primary">
      {/* The wordmark, the theme and a way out */}
      <header className="flex items-center justify-between gap-4 px-6 sm:px-14 pt-8">
        <div className="flex items-center gap-2">
          <BrandLogo size={28} />
          <span className="wordmark">ResearchMind</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={toggleTheme}
            className="w-9 h-9 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] transition-colors cursor-pointer"
            aria-label="Toggle Theme"
            title={theme === "dark" ? "Light theme" : "Dark theme"}
          >
            {theme === "dark" ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
          </button>

          <button type="button" onClick={signOut} disabled={isSigningOut} className="btn-quiet btn-sm">
            {isSigningOut ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogOut className="w-3.5 h-3.5" />}
            <span>{isSigningOut ? "Signing out..." : "Sign out"}</span>
          </button>
        </div>
      </header>

      <main className="flex-1 px-6 sm:px-14 pt-12 pb-16">
        <p className="text-[15px] font-medium text-text-secondary">
          Welcome to ResearchMind{user?.name ? `, ${user.name}` : ""}. Start a workspace for your project, or join your team's.
        </p>

        {/* Global Success Notification */}
        {successMessage && (
          <p role="status" className="mt-4 flex items-center gap-2 text-[14px] font-semibold text-success">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMessage}</span>
          </p>
        )}

        <div className="mt-8 grid gap-12 md:grid-cols-2 md:gap-0 max-w-[1040px]">
          {/* Start a workspace */}
          <section className="md:pr-12" aria-labelledby="setup-create-title">
            <h1 id="setup-create-title" className="page-title">Start a workspace</h1>
            <p className="page-lede mt-3 max-w-[44ch]">
              One workspace per project. Everything you upload, write and ask stays inside it, visible only to its members.
            </p>

            <form onSubmit={handleCreateSubmit} className="mt-7 space-y-4 max-w-[400px]">
              {createError && errorBox(createError)}

              <div className="space-y-1.5">
                <label htmlFor={wsNameInputId} className="label-paper">
                  Workspace name
                </label>
                <input
                  id={wsNameInputId}
                  type="text"
                  placeholder="e.g. Solar Microgrid"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="input-paper h-10 px-3"
                  autoFocus
                  required
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor={wsDescInputId} className="label-paper">
                  What is it about? <span className="font-normal text-text-muted">(optional)</span>
                </label>
                <textarea
                  id={wsDescInputId}
                  rows={3}
                  placeholder="A sentence on the research goal, for the team."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="input-paper px-3 py-2.5 resize-y"
                />
              </div>

              <button type="submit" disabled={creating || !name.trim()} className="btn-ink">
                {creating && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Create workspace</span>
              </button>
            </form>
          </section>

          {/* Join your team */}
          <section className="md:pl-12 md:border-l border-border-default" aria-labelledby="setup-join-title">
            <h2 id="setup-join-title" className="page-title">Join your team</h2>
            <p className="page-lede mt-3 max-w-[44ch]">
              Ask the workspace owner for the invite code. You'll see the team's documents as soon as you join.
            </p>

            <form onSubmit={handleJoinSubmit} className="mt-7 space-y-4 max-w-[400px]">
              {joinError && errorBox(joinError)}

              <div className="space-y-1.5">
                <label htmlFor={inviteCodeInputId} className="label-paper">
                  Invite code
                </label>
                <input
                  id={inviteCodeInputId}
                  type="text"
                  placeholder="e.g. K3F9Q2XZ"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  className="input-paper h-12 px-3 font-display text-[22px] tracking-[0.2em] uppercase placeholder:normal-case placeholder:font-sans placeholder:font-normal placeholder:[font-stretch:100%] placeholder:text-[15px] placeholder:tracking-normal"
                  required
                />
              </div>

              <button type="submit" disabled={joining || !inviteCode.trim()} className="btn-quiet">
                {joining && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Join workspace</span>
              </button>
            </form>
          </section>
        </div>
      </main>
    </div>
  );
};
