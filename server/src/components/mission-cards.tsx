import {
  Check,
  ExternalLink,
  X,
} from "lucide-react";
import {
  decideTaskAction,
} from "@/app/missions/actions";
import { OwnerForm } from "@/components/owner-sign-in";

const ANTIGRAVITY_URL_REGEX =
  /(https?:\/\/(?:[a-zA-Z0-9-]+\.)*antigravity\.google\.com[^\s)]*)/g;

export function tmuxAttachFromDispatchInfo(
  info: string | null | undefined,
): string | null {
  if (!info) return null;
  const m =
    /^tmux session (mc-[a-z0-9][a-z0-9_-]*?-(?:[0-9a-f]{4,8}|test)-\d+)(?: as ([a-z_][a-z0-9_-]*))?/.exec(
      info.trim(),
    );
  if (!m) return null;
  const session = m[1];
  const user = m[2];
  return user
    ? `sudo -u ${user} tmux -L mc attach -t ${session}`
    : `tmux -L mc attach -t ${session}`;
}

export function DispatchInfoValue({
  info,
  className = "",
}: {
  info: string | null | undefined;
  className?: string;
}) {
  if (!info) return null;
  const trimmed = info.trim();
  if (!trimmed) return null;

  const isFailed = trimmed.toLowerCase().startsWith("launch failed");
  const parts = trimmed.split(ANTIGRAVITY_URL_REGEX);
  const attachCmd = tmuxAttachFromDispatchInfo(trimmed);

  return (
    <span
      className={`inline-flex flex-wrap items-center gap-1 break-all ${
        isFailed ? "text-status-danger-fg font-medium" : "text-ink-2"
      } ${className}`}
    >
      {parts.map((part, idx) => {
        if (!part) return null;
        if (/^https?:\/\/(?:[a-zA-Z0-9-]+\.)*antigravity\.google\.com/i.test(part)) {
          return (
            <a
              key={idx}
              href={part}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono text-xs font-medium text-accent hover:underline break-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
            >
              <span>{part}</span>
              <ExternalLink
                className="h-3 w-3 flex-none"
                aria-hidden="true"
              />
            </a>
          );
        }
        return (
          <span key={idx} className="font-mono text-xs break-words">
            {part}
          </span>
        );
      })}
      {attachCmd ? (
        <code
          title="Attach to this interactive tmux session on the agent host"
          className="rounded-sm border border-line bg-panel-muted px-1.5 py-0.5 font-mono text-[11px] text-ink"
        >
          {attachCmd}
        </code>
      ) : null}
    </span>
  );
}

export function ApprovalActionButtons({
  taskId,
  taskTitle,
}: {
  taskId: string;
  taskTitle: string;
}) {
  return (
    <div className="grid grid-cols-2 gap-2 pt-1">
      <OwnerForm action={decideTaskAction} className="w-full">
        <input type="hidden" name="decision" value="approve" />
        <input type="hidden" name="taskId" value={taskId} />
        <button
          type="submit"
          aria-label={`Approve task: ${taskTitle}`}
          className="w-full min-h-11 inline-flex items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-2 text-base font-semibold text-panel hover:bg-accent-hover transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Check className="h-4 w-4 flex-none" aria-hidden="true" />
          <span>Approve</span>
        </button>
      </OwnerForm>
      <OwnerForm action={decideTaskAction} className="w-full">
        <input type="hidden" name="decision" value="reject" />
        <input type="hidden" name="taskId" value={taskId} />
        <button
          type="submit"
          aria-label={`Reject task: ${taskTitle}`}
          className="w-full min-h-11 inline-flex items-center justify-center gap-1.5 rounded-md bg-card px-3 py-2 text-base font-semibold text-ink hover:opacity-90 transition-opacity focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <X className="h-4 w-4 flex-none" aria-hidden="true" />
          <span>Reject</span>
        </button>
      </OwnerForm>
    </div>
  );
}
