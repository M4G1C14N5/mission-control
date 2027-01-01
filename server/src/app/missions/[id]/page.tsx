import Link from "next/link";
import {
  ArrowLeft,
  Bot,
  Calendar,
  CheckCircle2,
  Cpu,
  FileText,
  Play,
  RotateCcw,
  Rocket,
  ShieldAlert,
  Terminal,
  User,
} from "lucide-react";
import { prisma } from "@/lib/prisma";
import { AutoRefresh } from "@/components/AutoRefresh";
import { RelativeTime, RETIRED_AGENTS } from "@/components/agent-board";
import { LinkifiedText } from "@/components/linkified-text";
import {
  ApprovalActionButtons,
  ApprovalBadge,
  DispatchInfoValue,
  PriorityBadge,
  TaskStatusBadge,
} from "@/components/mission-cards";
import { claimTaskAction, restartTaskAction } from "@/app/missions/actions";
import { restartCheck } from "@/lib/mc-api";
import { getModelLabel, loadAgentModels, stripModelLine, taskModel as modelOf } from "@/lib/agent-model";
import { asks, harnessChoices, label as harnessLabel } from "@/lib/agent-harness";
import { isRunning } from "@/lib/task-admin";
import { taskHistory } from "@/lib/task-history";
import { RestoreTaskForm, TaskAdminPanel } from "@/components/task-admin-panel";
import { TaskHistory } from "@/components/task-history";
import { TaskConversation } from "@/components/task-conversation";
import { conversation } from "@/lib/task-chat";
import { approverId } from "@/lib/mission-service";
import type { AgentState, Mission, TaskChange, TaskMessage } from "@prisma/client";

export const dynamic = "force-dynamic";

async function getMissionDetail(id: string) {
  const now = new Date();
  let mission: Mission | null = null;
  let history: TaskChange[] = [];
  let agents: AgentState[] = [];
  let messages: TaskMessage[] = [];
  let ownerId = "";
  try {
    mission = await prisma.mission.findUnique({ where: { id } });
    if (mission) {
      [history, agents, messages, ownerId] = await Promise.all([
        taskHistory(prisma, id),
        prisma.agentState.findMany({ orderBy: { name: "asc" } }),
        conversation(prisma, id),
        approverId(prisma),
      ]);
    }
  } catch (error) {
    console.error("[tasks] could not read the task page:", error);
  }
  return {
    nowMs: now.getTime(),
    mission,
    history,
    messages,
    ownerId,
    names: Object.fromEntries(agents.map((a) => [a.id, a.name])),
    agents: agents.filter((a) => !RETIRED_AGENTS.has(a.id.toLowerCase())),
    modelsByAgent: await loadAgentModels(prisma),
  };
}

export default async function MissionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const decodedId = decodeURIComponent(id);
  const { nowMs, mission, history, messages, ownerId, names, agents, modelsByAgent } = await getMissionDetail(decodedId);

  if (!mission) {
    return (
      <div className="mx-auto max-w-4xl p-4 md:p-8 space-y-6">
        <AutoRefresh interval={5000} />
        <Link
          href="/missions"
          className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to missions</span>
        </Link>
        <div className="rounded-lg border border-dashed border-line bg-panel p-8 text-center text-sm text-ink-3">
          Task <code className="font-mono text-ink">{decodedId}</code> not
          found.
        </div>
      </div>
    );
  }

  const deleted = mission.status === "deleted";
  const needsApproval = mission.approval === "needed" && !deleted;
  // Restart (MC task 769bc310): runs that ended without completing, and stopped tasks.
  const canRestart = !restartCheck(mission) && Boolean(mission.dispatchedAt || mission.status === "stopped");
  const createdByLabel = mission.createdBy || "unknown";
  const assigneeLabel = mission.agentId || "Unassigned";
  const taskModel = modelOf(mission);
  const asksOwner = asks(agents.find((a) => a.id === mission.agentId), mission.harness);
  const taskModelLabel =
    taskModel && mission.agentId
      ? getModelLabel(mission.agentId, taskModel)
      : null;

  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8 space-y-6">
      <AutoRefresh interval={5000} />

      <div className="flex items-center justify-between gap-2">
        <Link
          href="/missions"
          className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to missions</span>
        </Link>
        <span className="font-mono text-xs text-ink-3 truncate max-w-48 sm:max-w-none">
          {mission.id}
        </span>
      </div>

      {deleted ? (
        <section aria-label="Deleted" className="flex flex-col gap-3 rounded-lg border border-line-strong bg-panel-muted p-4 sm:flex-row sm:items-center sm:justify-between md:p-5">
          <p className="min-w-0 text-sm text-ink break-words">
            Deleted by {mission.deletedBy}{" "}
            <RelativeTime date={mission.deletedAt} nowMs={nowMs} fallback="" />
            {mission.deleteReason ? `: ${mission.deleteReason}` : ""}. Restoring makes it {mission.deletedFrom} again.
          </p>
          <RestoreTaskForm taskId={mission.id} />
        </section>
      ) : (
        <TaskAdminPanel
          task={{
            id: mission.id,
            title: mission.title,
            description: stripModelLine(mission.description),
            priority: mission.priority,
            agentId: mission.agentId,
            harness: mission.harness,
            model: modelOf(mission),
            status: mission.status,
            running: isRunning(mission),
          }}
          agents={agents.map((a) => ({ id: a.id, name: a.name, harnesses: harnessChoices(a) }))}
          modelsByAgent={modelsByAgent}
        />
      )}

      {/* Approval decision banner when approval === "needed" */}
      {needsApproval ? (
        <section
          aria-label="Approval required"
          className="rounded-lg border border-status-warn-border bg-status-warn-bg/60 p-4 md:p-5 space-y-3"
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert
              className="h-5 w-5 text-status-warn-fg flex-none mt-0.5"
              aria-hidden="true"
            />
            <div className="space-y-1 min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-status-warn-fg">
                  Needs approval
                </h2>
                <span className="text-xs text-ink-2">
                  Created by{" "}
                  <span className="font-semibold text-ink">
                    {createdByLabel}
                  </span>{" "}
                  for{" "}
                  <span className="font-semibold text-ink">
                    {assigneeLabel}
                  </span>
                </span>
              </div>
              <p className="text-xs text-ink-2">
                {asksOwner && mission.harness
                  ? `${mission.agentId} asks before every task on ${harnessLabel(mission.harness)}. It starts once you approve.`
                  : "This task waits for the owner's approval before the dispatcher starts the assigned agent."}
              </p>
            </div>
          </div>
          <div className="max-w-sm">
            <ApprovalActionButtons
              taskId={mission.id}
              taskTitle={mission.title}
            />
          </div>
        </section>
      ) : null}

      {canRestart ? (
        <section
          aria-label="Run ended"
          className="rounded-lg border border-status-warn-border bg-status-warn-bg/60 p-4 md:p-5"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-semibold text-status-warn-fg">
                {mission.status === "stopped" ? "Stopped" : "The run ended without finishing"}
              </h2>
              <p className="text-xs text-ink-2 break-words">
                {mission.dispatchInfo || "No run is going for this task."} Restart sends it back to the
                dispatcher, which starts {mission.agentId} again within about 15 seconds (same as{" "}
                <code className="font-mono">mc task restart {mission.id.slice(0, 8)}</code>).
              </p>
            </div>
            <form action={restartTaskAction} className="flex-none">
              <input type="hidden" name="taskId" value={mission.id} />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel px-3 py-1.5 text-sm font-medium text-ink hover:bg-panel-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Restart
              </button>
            </form>
          </div>
        </section>
      ) : null}

      {/* Main Task Detail Card */}
      <section
        aria-label="Task summary"
        className={`rounded-lg border bg-panel p-5 md:p-6 space-y-5 ${
          needsApproval ? "border-status-warn-border" : "border-line"
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="space-y-2 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <TaskStatusBadge status={mission.status} />
              <PriorityBadge priority={mission.priority} />
              <ApprovalBadge
                approval={mission.approval}
                approvedBy={mission.approvedBy}
                approvedAt={mission.approvedAt}
              />
            </div>
            <h1 className="text-xl font-semibold tracking-tight text-ink break-words">
              {mission.title}
            </h1>
          </div>

          {mission.status === "pending" && !needsApproval ? (
            <form action={claimTaskAction} className="flex-none">
              <input type="hidden" name="taskId" value={mission.id} />
              <input
                type="hidden"
                name="agentId"
                value={mission.agentId || ""}
              />
              <button
                type="submit"
                className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md bg-ink px-3.5 py-2 text-xs font-medium text-panel hover:bg-ink-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <Play className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
                <span>Claim &amp; wake</span>
              </button>
            </form>
          ) : null}
        </div>

        {/* Metadata Grid */}
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          {/* Created by & Created at */}
          <div className="rounded-md border border-line bg-panel-muted/40 p-3 space-y-1">
            <dt className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-3">
              <User className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
              <span>Created by</span>
            </dt>
            <dd className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="font-semibold text-ink">{createdByLabel}</span>
              <span className="text-xs text-ink-3">
                <RelativeTime
                  date={mission.createdAt}
                  nowMs={nowMs}
                  fallback="unknown"
                />
              </span>
            </dd>
          </div>

          {/* Assignee */}
          <div className="rounded-md border border-line bg-panel-muted/40 p-3 space-y-1">
            <dt className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-3">
              <Bot className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
              <span>Assigned to</span>
            </dt>
            <dd className="text-sm font-semibold text-ink">
              {mission.agentId ? (
                <Link
                  href={`/agents/${encodeURIComponent(mission.agentId)}`}
                  className="text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
                >
                  {mission.agentId}
                </Link>
              ) : (
                <span className="text-ink-3 font-normal">Unassigned</span>
              )}
            </dd>
          </div>

          {/* Approval Status */}
          <div className="rounded-md border border-line bg-panel-muted/40 p-3 space-y-1">
            <dt className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-3">
              <ShieldAlert
                className="h-3.5 w-3.5 flex-none"
                aria-hidden="true"
              />
              <span>Approval</span>
            </dt>
            <dd className="flex flex-wrap items-center justify-between gap-2 text-sm">
              {mission.approval === "needed" ? (
                <span className="font-semibold text-status-warn-fg">
                  Needs approval
                </span>
              ) : mission.approval === "approved" ? (
                <>
                  <span className="font-semibold text-status-ok-fg">
                    Approved
                    {mission.approvedBy ? ` by ${mission.approvedBy}` : ""}
                  </span>
                  {mission.approvedAt ? (
                    <span className="text-xs text-ink-3">
                      <RelativeTime
                        date={mission.approvedAt}
                        nowMs={nowMs}
                        fallback=""
                      />
                    </span>
                  ) : null}
                </>
              ) : mission.approval === "rejected" ? (
                <>
                  <span className="font-semibold text-status-danger-fg">
                    Rejected
                    {mission.approvedBy ? ` by ${mission.approvedBy}` : ""}
                  </span>
                  {mission.approvedAt ? (
                    <span className="text-xs text-ink-3">
                      <RelativeTime
                        date={mission.approvedAt}
                        nowMs={nowMs}
                        fallback=""
                      />
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="text-ink-2">Not required</span>
              )}
            </dd>
          </div>

          {/* Dispatch State */}
          <div className="rounded-md border border-line bg-panel-muted/40 p-3 space-y-1.5">
            <dt className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-3">
              <Rocket className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
              <span>Dispatch state</span>
            </dt>
            <dd className="space-y-1 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-ink-3">Started at:</span>
                {mission.dispatchedAt ? (
                  <span className="font-semibold text-ink">
                    <RelativeTime
                      date={mission.dispatchedAt}
                      nowMs={nowMs}
                      fallback="just now"
                    />
                  </span>
                ) : (
                  <span className="text-ink-3">Not dispatched yet</span>
                )}
              </div>
              <div className="flex flex-wrap items-start justify-between gap-2 min-w-0">
                <span className="text-ink-3 flex-none">Dispatch info:</span>
                {mission.dispatchInfo ? (
                  <DispatchInfoValue info={mission.dispatchInfo} />
                ) : (
                  <span className="text-ink-3">None</span>
                )}
              </div>
            </dd>
          </div>

          {mission.harness ? (
            <div className="rounded-md border border-line bg-panel-muted/40 p-3 min-w-0">
              <dt className="flex items-center gap-1.5 text-xs font-medium text-ink-3">
                <Terminal className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
                <span>Harness</span>
              </dt>
              <dd className="text-sm font-medium text-ink">{harnessLabel(mission.harness)}</dd>
            </div>
          ) : null}

          {/* Model Override when set */}
          {taskModel ? (
            <div className="rounded-md border border-line bg-panel-muted/40 p-3 space-y-1 sm:col-span-2">
              <dt className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-3">
                <Cpu
                  className="h-3.5 w-3.5 flex-none text-accent"
                  aria-hidden="true"
                />
                <span>Model override</span>
              </dt>
              <dd className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
                {taskModelLabel ? (
                  <>
                    <span className="font-semibold text-ink">
                      {taskModelLabel}
                    </span>
                    <code className="font-mono text-xs text-ink-2">
                      {taskModel}
                    </code>
                  </>
                ) : (
                  <code className="font-mono text-xs font-semibold text-ink">
                    {taskModel}
                  </code>
                )}
              </dd>
            </div>
          ) : null}
        </dl>

        {/* Description */}
        <div className="border-t border-line pt-4 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-2">
            <FileText
              className="h-3.5 w-3.5 text-accent flex-none"
              aria-hidden="true"
            />
            <span>Description</span>
          </div>
          {stripModelLine(mission.description) ? (
            <div className="rounded-md border border-line bg-panel-muted/30 p-3.5 text-sm leading-relaxed text-ink whitespace-pre-wrap break-words">
              {stripModelLine(mission.description)}
            </div>
          ) : (
            <div className="text-xs text-ink-3">No description provided.</div>
          )}
        </div>

        {/* Latest block / stop / reject reason (MC task 9b986038) */}
        {mission.note ? (
          <div className="border-t border-line pt-4 space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-ink-2">
              Note{mission.label ? ` · ${mission.label}` : ""}
            </div>
            <div className="rounded-md border border-line bg-panel-muted/30 p-3.5 text-sm text-ink-2 whitespace-pre-wrap break-words">
              {mission.note}
            </div>
          </div>
        ) : null}

        {/* Result / Completed info when present */}
        {mission.result || mission.completedAt ? (
          <div className="border-t border-line pt-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-2">
                <CheckCircle2
                  className="h-3.5 w-3.5 text-accent flex-none"
                  aria-hidden="true"
                />
                <span>Outcome</span>
              </div>
              {mission.completedAt ? (
                <div className="inline-flex items-center gap-1 text-xs text-ink-3">
                  <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Completed</span>
                  <RelativeTime
                    date={mission.completedAt}
                    nowMs={nowMs}
                    fallback=""
                  />
                </div>
              ) : null}
            </div>
            {mission.result ? (
              <div className="rounded-md border border-line bg-panel-muted/30 p-3.5 text-sm leading-relaxed text-ink whitespace-pre-wrap break-words">
                <LinkifiedText text={mission.result} showExternalIcon />
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <TaskConversation task={mission} messages={messages} ownerId={ownerId} names={names} nowMs={nowMs} />

      <section aria-labelledby="task-history" className="space-y-4 rounded-lg border border-line bg-panel p-5 md:p-6">
        <h2 id="task-history" className="text-base font-semibold text-ink">History</h2>
        <TaskHistory rows={history} nowMs={nowMs} />
      </section>
    </div>
  );
}
