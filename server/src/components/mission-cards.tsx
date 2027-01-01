import Link from "next/link";
import type { Mission } from "@prisma/client";
import {
  AlertTriangle,
  ArrowUp,
  Check,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  Minus,
  Play,
  Rocket,
  ShieldAlert,
  Sparkles,
  User,
  X,
  XCircle,
} from "lucide-react";
import { RelativeTime, formatEasternTime } from "@/components/agent-board";
import {
  approveTaskAction,
  claimTaskAction,
  rejectTaskAction,
} from "@/app/missions/actions";
import {
  getModelLabel,
  stripModelLine,
  taskModel as modelOf,
} from "@/lib/agent-model";
import { label as harnessLabel } from "@/lib/agent-harness";

const ANTIGRAVITY_URL_REGEX =
  /(https?:\/\/(?:[a-zA-Z0-9-]+\.)*antigravity\.google\.com[^\s)]*)/g;

export function PriorityBadge({
  priority,
}: {
  priority: string | null | undefined;
}) {
  const key = (priority || "low").toLowerCase();
  if (key === "high") {
    return (
      <span className="inline-flex items-center gap-1 rounded-sm border border-status-danger-border bg-status-danger-bg px-1.5 py-0.5 text-xs font-medium text-status-danger-fg">
        <ArrowUp className="h-3 w-3 flex-none" aria-hidden="true" />
        <span>High</span>
      </span>
    );
  }
  if (key === "medium") {
    return (
      <span className="inline-flex items-center gap-1 rounded-sm border border-status-warn-border bg-status-warn-bg px-1.5 py-0.5 text-xs font-medium text-status-warn-fg">
        <AlertTriangle className="h-3 w-3 flex-none" aria-hidden="true" />
        <span>Medium</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-sm border border-status-neutral-border bg-status-neutral-bg px-1.5 py-0.5 text-xs font-medium text-status-neutral-fg">
      <Minus className="h-3 w-3 flex-none" aria-hidden="true" />
      <span>Low</span>
    </span>
  );
}

export function TaskStatusBadge({
  status,
}: {
  status: string | null | undefined;
}) {
  const key = (status || "pending").toLowerCase();
  if (key === "active") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-status-active-border bg-status-active-bg px-2.5 py-0.5 text-xs font-medium text-status-active-fg">
        <Sparkles
          className="h-3.5 w-3.5 flex-none animate-pulse"
          aria-hidden="true"
        />
        <span>Active</span>
      </span>
    );
  }
  if (key === "completed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-status-ok-border bg-status-ok-bg px-2.5 py-0.5 text-xs font-medium text-status-ok-fg">
        <CheckCircle2 className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
        <span>Completed</span>
      </span>
    );
  }
  if (key === "failed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-status-danger-border bg-status-danger-bg px-2.5 py-0.5 text-xs font-medium text-status-danger-fg">
        <XCircle className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
        <span>Failed</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-status-neutral-border bg-status-neutral-bg px-2.5 py-0.5 text-xs font-medium text-status-neutral-fg">
      <Clock className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
      <span>{{ blocked: "Blocked", stopped: "Stopped", deleted: "Deleted", idea: "Idea" }[key] ?? "Pending"}</span>
    </span>
  );
}

export function ApprovalBadge({
  approval,
  approvedBy,
  approvedAt,
}: {
  approval: string | null | undefined;
  approvedBy?: string | null;
  approvedAt?: Date | string | null;
}) {
  const key = (approval || "").toLowerCase();
  const eastern = formatEasternTime(approvedAt);

  if (key === "needed") {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full border border-status-warn-border bg-status-warn-bg px-2 py-0.5 text-xs font-semibold text-status-warn-fg"
        title="Waiting for the owner's approval before the dispatcher starts the assigned agent"
      >
        <ShieldAlert className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
        <span>Needs approval</span>
      </span>
    );
  }

  if (key === "approved") {
    const label = approvedBy ? `Approved by ${approvedBy}` : "Approved";
    const tooltip = eastern ? `${label} · ${eastern}` : label;
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full border border-status-ok-border bg-status-ok-bg px-2 py-0.5 text-xs font-medium text-status-ok-fg"
        title={tooltip}
      >
        <CheckCircle2 className="h-3 w-3 flex-none" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }

  if (key === "rejected") {
    const label = approvedBy ? `Rejected by ${approvedBy}` : "Rejected";
    const tooltip = eastern ? `${label} · ${eastern}` : label;
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full border border-status-danger-border bg-status-danger-bg px-2 py-0.5 text-xs font-medium text-status-danger-fg"
        title={tooltip}
      >
        <XCircle className="h-3 w-3 flex-none" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }

  return null;
}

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

export function DispatchStateBlock({
  dispatchedAt,
  dispatchInfo,
  nowMs,
}: {
  dispatchedAt: Date | string | null | undefined;
  dispatchInfo: string | null | undefined;
  nowMs: number;
}) {
  if (!dispatchedAt && !dispatchInfo) return null;

  const isFailed = (dispatchInfo || "").toLowerCase().startsWith("launch failed");

  return (
    <div
      className={`rounded-md border px-2.5 py-2 text-xs space-y-1 ${
        isFailed
          ? "border-status-danger-border bg-status-danger-bg/50 text-status-danger-fg"
          : "border-line bg-panel px-2.5 py-2 text-ink-2"
      }`}
    >
      {dispatchedAt ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Rocket
            className={`h-3.5 w-3.5 flex-none ${
              isFailed ? "text-status-danger-fg" : "text-accent"
            }`}
            aria-hidden="true"
          />
          <span className="text-ink-3 font-medium">Started:</span>
          <span className="font-medium text-ink">
            <RelativeTime
              date={dispatchedAt}
              nowMs={nowMs}
              fallback="just now"
            />
          </span>
        </div>
      ) : null}

      {dispatchInfo ? (
        <div className="flex flex-wrap items-start gap-1.5 min-w-0">
          <span className="text-ink-3 font-medium flex-none">Dispatch:</span>
          <DispatchInfoValue info={dispatchInfo} className="min-w-0 flex-1" />
        </div>
      ) : null}
    </div>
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
      <form action={approveTaskAction} className="w-full">
        <input type="hidden" name="taskId" value={taskId} />
        <button
          type="submit"
          aria-label={`Approve task: ${taskTitle}`}
          className="w-full min-h-10 inline-flex items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-2 text-xs font-semibold text-panel hover:bg-accent-hover transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Check className="h-4 w-4 flex-none" aria-hidden="true" />
          <span>Approve</span>
        </button>
      </form>
      <form action={rejectTaskAction} className="w-full">
        <input type="hidden" name="taskId" value={taskId} />
        <button
          type="submit"
          aria-label={`Reject task: ${taskTitle}`}
          className="w-full min-h-10 inline-flex items-center justify-center gap-1.5 rounded-md border border-status-danger-border bg-status-danger-bg px-3 py-2 text-xs font-semibold text-status-danger-fg hover:opacity-90 transition-opacity focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <X className="h-4 w-4 flex-none" aria-hidden="true" />
          <span>Reject</span>
        </button>
      </form>
    </div>
  );
}

export function ModelBadge({
  model,
  agentId,
}: {
  model: string | null | undefined;
  agentId?: string | null;
}) {
  if (!model) return null;
  const label = agentId ? getModelLabel(agentId, model) : null;
  const tooltip = label ? `${label} (${model})` : model;
  return (
    <span
      title={tooltip}
      className="inline-flex max-w-full items-center gap-1 rounded-sm border border-line bg-panel px-1.5 py-0.5 text-xs text-ink-2"
    >
      <Cpu className="h-3 w-3 flex-none text-accent" aria-hidden="true" />
      <span className="text-ink-3 flex-none">Model:</span>
      <span
        className={
          label
            ? "font-medium text-ink truncate"
            : "font-mono text-ink truncate"
        }
      >
        {label || model}
      </span>
    </span>
  );
}

export function MissionCard({
  mission,
  nowMs,
  compact = false,
  showClaimButton = true,
}: {
  mission: Mission;
  nowMs: number;
  compact?: boolean;
  showClaimButton?: boolean;
}) {
  const needsApproval = mission.approval === "needed";
  const createdByLabel = mission.createdBy || "unknown";
  const assigneeLabel = mission.agentId || "Unassigned";
  const taskModel = modelOf(mission);
  const descriptionSnippet = taskModel
    ? stripModelLine(mission.description)
    : mission.description || "";

  return (
    <article
      className={`rounded-md border p-3 text-sm space-y-2.5 transition-colors ${
        needsApproval
          ? "border-status-warn-border bg-status-warn-bg/35"
          : "border-line bg-panel-muted/40"
      }`}
    >
      {/* Top badges if approval is set */}
      {mission.approval ? (
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <ApprovalBadge
            approval={mission.approval}
            approvedBy={mission.approvedBy}
            approvedAt={mission.approvedAt}
          />
          <Link
            href={`/missions/${encodeURIComponent(mission.id)}`}
            className="text-xs font-medium text-ink-3 hover:text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
          >
            Details
          </Link>
        </div>
      ) : null}

      {mission.askedAt && ["pending", "active", "blocked"].includes(mission.status) ? (
        <Link
          href={`/missions/${encodeURIComponent(mission.id)}#conversation`}
          className="inline-flex items-center rounded-full border border-status-warn-border bg-status-warn-bg px-2.5 py-0.5 text-xs font-semibold text-status-warn-fg hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Waits for your answer
        </Link>
      ) : null}

      {/* Title linked to task detail */}
      <div className="font-medium text-ink leading-snug break-words">
        <Link
          href={`/missions/${encodeURIComponent(mission.id)}`}
          className="hover:text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
        >
          {mission.title}
        </Link>
      </div>

      {/* Description snippet */}
      {descriptionSnippet ? (
        <div
          className={`text-xs text-ink-2 break-words ${
            compact ? "line-clamp-2" : "line-clamp-3"
          }`}
        >
          {descriptionSnippet}
        </div>
      ) : null}

      {/* Assignee and Created by */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-3">
        <span>
          Assigned:{" "}
          <span className="font-medium text-ink-2">{assigneeLabel}</span>
        </span>
        <span aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1">
          <User className="h-3 w-3 flex-none" aria-hidden="true" />
          <span>Created by:</span>
          <span className="font-medium text-ink-2">{createdByLabel}</span>
        </span>
      </div>

      {/* Per-task model override when set */}
      {mission.harness ? (
        <p className="text-xs text-ink-2">Runs on {harnessLabel(mission.harness)}</p>
      ) : null}
      {taskModel ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <ModelBadge model={taskModel} agentId={mission.agentId} />
        </div>
      ) : null}

      {/* Dispatch state when started or dispatchInfo exists */}
      <DispatchStateBlock
        dispatchedAt={mission.dispatchedAt}
        dispatchInfo={mission.dispatchInfo}
        nowMs={nowMs}
      />

      {/* Approve / Reject buttons when approval is needed */}
      {needsApproval ? (
        <ApprovalActionButtons
          taskId={mission.id}
          taskTitle={mission.title}
        />
      ) : null}

      {/* Footer: Priority badge + action or link */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <PriorityBadge priority={mission.priority} />

        <div className="flex items-center gap-2">
          {showClaimButton &&
          mission.status === "pending" &&
          !needsApproval ? (
            <form action={claimTaskAction}>
              <input type="hidden" name="taskId" value={mission.id} />
              <input
                type="hidden"
                name="agentId"
                value={mission.agentId || ""}
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded-md bg-ink px-2.5 py-1.5 text-xs font-medium text-panel hover:bg-ink-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <Play className="h-3 w-3 flex-none" aria-hidden="true" />
                <span>Claim &amp; wake</span>
              </button>
            </form>
          ) : (
            <Link
              href={`/missions/${encodeURIComponent(mission.id)}`}
              className="text-xs font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
            >
              Task details
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}
