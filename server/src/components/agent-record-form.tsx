"use client";

import { useActionState } from "react";
import { Pencil, ShieldCheck, Terminal } from "lucide-react";
import {
  setAgentRoleAction,
  setAgentRunModeAction,
  setAgyModeAction,
  type AgentRecordState,
} from "@/app/agents/actions";
import type { AgyMode } from "@/lib/agent-record";

// The agent's role, one line, editable from its page (MC task 769bc310). It opens every
// brief: "You are <nickname> (<id>), <role>".
export function AgentRoleForm({ agentId, role }: { agentId: string; role: string | null }) {
  const [state, action, pending] = useActionState<AgentRecordState, FormData>(setAgentRoleAction, null);
  const inputId = `agent-role-${agentId}`;
  return (
    <form action={action} className="space-y-1.5">
      <input type="hidden" name="agentId" value={agentId} />
      <label htmlFor={inputId} className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-2">
        <Pencil className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
        <span>Role</span>
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          id={inputId}
          name="role"
          defaultValue={role ?? ""}
          maxLength={200}
          placeholder="One line, e.g. Backend engineer for the shop repo"
          className="min-w-0 flex-1 rounded-md border border-line bg-panel px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        />
        <button
          type="submit"
          disabled={pending}
          className="rounded-md border border-line bg-panel-muted px-3 py-1.5 text-sm font-medium text-ink hover:bg-panel disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {pending ? "Saving..." : "Save role"}
        </button>
      </div>
      <p className={`text-xs ${state && !state.ok ? "text-status-danger-fg" : "text-ink-3"}`} role="status">
        {state ? state.message : "Opens the agent's brief: “You are <nickname> (<id>), <role>”."}
      </p>
    </form>
  );
}

// Interactive tmux (default) vs headless toggle for CLI harnesses (claude-code, minimax-code, custom).
export function AgentRunModeForm({
  agentId,
  headless,
  unixUser,
}: {
  agentId: string;
  headless: boolean;
  unixUser?: string | null;
}) {
  const [state, action, pending] = useActionState<AgentRecordState, FormData>(setAgentRunModeAction, null);
  const attachHint = unixUser
    ? `sudo -u ${unixUser} tmux -L mc attach -t mc-${agentId}-<task8>-<n>`
    : `tmux -L mc attach -t mc-${agentId}-<task8>-<n>`;

  return (
    <form action={action} className="space-y-1.5 pt-2">
      <input type="hidden" name="agentId" value={agentId} />
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-2">
        <Terminal className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
        <span>Dispatched run mode</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          name="mode"
          value="tmux"
          disabled={pending}
          aria-pressed={!headless}
          className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 ${
            !headless
              ? "border-status-active-border bg-status-active-bg text-status-active-fg"
              : "border-line bg-panel text-ink-2 hover:bg-panel-muted hover:text-ink"
          }`}
        >
          <span>Interactive tmux (default)</span>
        </button>
        <button
          type="submit"
          name="mode"
          value="headless"
          disabled={pending}
          aria-pressed={headless}
          className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 ${
            headless
              ? "border-status-active-border bg-status-active-bg text-status-active-fg"
              : "border-line bg-panel text-ink-2 hover:bg-panel-muted hover:text-ink"
          }`}
        >
          <span>Headless</span>
        </button>
      </div>
      <p className={`text-xs ${state && !state.ok ? "text-status-danger-fg" : "text-ink-3"}`} role="status">
        {state ? (
          state.message
        ) : headless ? (
          "Runs non-interactively in a transient systemd unit (no tmux session)."
        ) : (
          <>
            Runs inside a <code className="font-mono">tmux -L mc</code> session so you can attach live (
            <code className="font-mono">{attachHint}</code>).
          </>
        )}
      </p>
    </form>
  );
}

const AGY_MODE_OPTIONS: ReadonlyArray<{
  value: AgyMode;
  label: string;
  description: string;
}> = [
  {
    value: "auto",
    label: "Auto (default)",
    description: "Approves routine file edits and terminal commands within Agy's auto-mode policy.",
  },
  {
    value: "accept-edits",
    label: "Accept edits",
    description: "Approves file edits automatically and prompts before running shell commands.",
  },
  {
    value: "plan",
    label: "Plan",
    description: "Read-only planning mode: proposes changes without editing files or running commands.",
  },
];

// Execution mode picker for Antigravity (Agy) agents (--mode auto | accept-edits | plan).
// Agy always runs in an interactive tmux session as the watcher's user.
export function AgyModeForm({
  agentId,
  mode,
}: {
  agentId: string;
  mode: AgyMode;
}) {
  const [state, action, pending] = useActionState<AgentRecordState, FormData>(setAgyModeAction, null);
  const active = AGY_MODE_OPTIONS.find((opt) => opt.value === mode) || AGY_MODE_OPTIONS[0];

  return (
    <form action={action} className="space-y-1.5 pt-2">
      <input type="hidden" name="agentId" value={agentId} />
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-2">
        <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
        <span>Agy execution mode</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {AGY_MODE_OPTIONS.map((opt) => {
          const selected = mode === opt.value;
          return (
            <button
              key={opt.value}
              type="submit"
              name="mode"
              value={opt.value}
              disabled={pending}
              aria-pressed={selected}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 ${
                selected
                  ? "border-status-active-border bg-status-active-bg text-status-active-fg"
                  : "border-line bg-panel text-ink-2 hover:bg-panel-muted hover:text-ink"
              }`}
            >
              <span>{opt.label}</span>
            </button>
          );
        })}
      </div>
      <p className={`text-xs ${state && !state.ok ? "text-status-danger-fg" : "text-ink-3"}`} role="status">
        {state ? state.message : active.description}
      </p>
      <p className="text-xs text-ink-3">
        Agy always runs in an interactive <code className="font-mono">tmux -L mc</code> session as the watcher&apos;s user.
      </p>
    </form>
  );
}
