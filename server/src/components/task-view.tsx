import Link from "next/link";
import { RotateCcw } from "lucide-react";
import type { AgentState, Mission, TaskChange, TaskMessage } from "@prisma/client";
import { claimTaskAction, restartTaskAction } from "@/app/missions/actions";
import { OwnerForm } from "@/components/owner-sign-in";
import { RelativeTime, RETIRED_AGENTS } from "@/components/agent-board";
import { LinkifiedText } from "@/components/linkified-text";
import { ApprovalActionButtons, DispatchInfoValue } from "@/components/mission-cards";
import { AgentPicture } from "@/components/robots";
import { RestoreTaskForm, TaskAdminPanel } from "@/components/task-admin-panel";
import { TaskConversation } from "@/components/task-conversation";
import { TaskHistory } from "@/components/task-history";
import { TaskTabs } from "@/components/task-panel";
import { asks, harnessChoices, label as harnessLabel } from "@/lib/agent-harness";
import { getModelLabel, loadAgentModels, stripModelLine, taskModel } from "@/lib/agent-model";
import { agentPictures, asked, isAi, needsOk, runOver } from "@/lib/board";
import { restartCheck } from "@/lib/mc-api";
import { approverId } from "@/lib/mission-service";
import { prisma } from "@/lib/prisma";
import { isRunning } from "@/lib/task-admin";
import { conversation } from "@/lib/task-chat";
import { taskHistory } from "@/lib/task-history";

const STATUS: Record<string, string> = { idea: "Idea", pending: "Up next", active: "Working", blocked: "Blocked", stopped: "Stopped", completed: "Done", failed: "Failed", deleted: "Deleted" };
const quiet = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-card px-4 font-semibold text-ink hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

function status(t: Mission): [string, string] {
  if (asked(t)) return ["Waits for your answer", "bg-you text-you-ink"];
  if (needsOk(t)) return ["Needs your OK", "bg-you text-you-ink"];
  if (runOver(t)) return ["Run ended", "bg-you text-you-ink"];
  if (isRunning(t)) return ["Working", "bg-run text-run-ink"];
  if (t.status === "completed") return ["Done", "bg-done text-ink"];
  return [STATUS[t.status] ?? t.status, t.status === "failed" ? "bg-field text-bad" : "bg-field text-ink"];
}

// One task: beside the board (panel) or on its own page. Same content, same rules.
export async function TaskView({ id, panel = false }: { id: string; panel?: boolean }) {
  const nowMs = new Date().getTime();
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
    console.error("[tasks] could not read the task:", error);
  }
  if (!mission) return <p className="px-4 py-20 text-center text-ink-2 md:px-6">There is no task <code className="font-mono text-sm break-all">{id}</code>.</p>;

  const pictures = agentPictures(agents);
  const agent = agents.find((a) => a.id === mission.agentId);
  const names = Object.fromEntries(agents.map((a) => [a.id, a.name]));
  const say = (who: string | null) => (who ? (who === ownerId ? "you" : names[who] ?? who) : "somebody");
  const deleted = mission.status === "deleted";
  const waits = mission.approval === "needed" && !deleted;
  // Runs that ended without completing, and stopped tasks.
  const canRestart = !restartCheck(mission) && Boolean(mission.dispatchedAt || mission.status === "stopped");
  const model = taskModel(mission);
  const text = stripModelLine(mission.description);
  const [statusText, statusColor] = status(mission);
  const Title = panel ? "h2" : "h1";
  const facts: [string, React.ReactNode][] = [
    ["Created", <>by {say(mission.createdBy)}, <RelativeTime date={mission.createdAt} nowMs={nowMs} fallback="" /></>],
    ...(mission.approval && !waits ? [["Your OK", <>{mission.approval === "approved" ? "Given" : "Refused"} by {say(mission.approvedBy)} {mission.approvedAt ? <RelativeTime date={mission.approvedAt} nowMs={nowMs} fallback="" /> : null}</>] as [string, React.ReactNode]] : []),
    ...(mission.dispatchedAt ? [["Started", <RelativeTime key="s" date={mission.dispatchedAt} nowMs={nowMs} fallback="" />] as [string, React.ReactNode]] : []),
    ...(mission.completedAt ? [["Finished", <RelativeTime key="f" date={mission.completedAt} nowMs={nowMs} fallback="" />] as [string, React.ReactNode]] : []),
    ...(agent?.harness ? [["Runs on", `${harnessLabel(mission.harness || agent.harness)}${mission.harness ? "" : " (default)"}`] as [string, React.ReactNode]] : []),
    ...(model ? [["Model", (mission.agentId && getModelLabel(mission.agentId, model)) || model] as [string, React.ReactNode]] : []),
    ...(mission.label ? [["Label", mission.label] as [string, React.ReactNode]] : []),
  ];

  const attention = deleted ? (
    <section aria-label="Deleted" className="flex flex-col gap-3 bg-field px-4 py-4 md:px-6">
      <p className="break-words">
        Deleted by {say(mission.deletedBy)} <RelativeTime date={mission.deletedAt} nowMs={nowMs} fallback="" />
        {mission.deleteReason ? `: ${mission.deleteReason}` : ""}. Restoring puts it back where it was.
      </p>
      <RestoreTaskForm taskId={mission.id} />
    </section>
  ) : waits ? (
    <section aria-label="Needs your OK" className="space-y-2 bg-you px-4 py-4 text-you-ink md:px-6">
      <p className="font-semibold">
        {asks(agent, mission.harness) && mission.harness
          ? `${say(mission.agentId)} asks before every task on ${harnessLabel(mission.harness)}.`
          : mission.createdBy && mission.agentId ? `${names[mission.createdBy] ?? mission.createdBy} wants ${say(mission.agentId)} to do this.` : "This waits for your OK."}
      </p>
      <p className="text-sm">{mission.agentId ? "It starts soon after you approve." : "Approving makes it a task."}</p>
      <div className="max-w-sm"><ApprovalActionButtons taskId={mission.id} taskTitle={mission.title} /></div>
    </section>
  ) : canRestart ? (
    <section aria-label="Run ended" className="flex flex-wrap items-center justify-between gap-3 bg-you px-4 py-4 text-you-ink md:px-6">
      <p className="min-w-0 flex-1 basis-60 break-words">
        <span className="font-semibold">{mission.status === "stopped" ? "Stopped." : "The run ended without finishing."}</span>{" "}
        {mission.status === "stopped" ? mission.note : mission.dispatchInfo}
      </p>
      <OwnerForm action={restartTaskAction}>
        <input type="hidden" name="taskId" value={mission.id} />
        <button type="submit" className={quiet}><RotateCcw className="h-4 w-4" aria-hidden="true" />Start again</button>
      </OwnerForm>
    </section>
  ) : null;

  const details = (
    <div className="space-y-7">
      {deleted ? null : (
        <TaskAdminPanel
          task={{
            id: mission.id, title: mission.title, description: text, priority: mission.priority, agentId: mission.agentId,
            harness: mission.harness, model, status: mission.status, running: isRunning(mission),
          }}
          agents={agents.filter((a) => !RETIRED_AGENTS.has(a.id.toLowerCase())).map((a) => ({ id: a.id, name: a.name, harnesses: harnessChoices(a) }))}
          modelsByAgent={await loadAgentModels(prisma)}
        />
      )}
      <section aria-labelledby="task-what">
        <h3 id="task-what" className="text-lg font-semibold">What to do</h3>
        {text ? <div className="mt-1.5 leading-relaxed whitespace-pre-wrap break-words"><LinkifiedText text={text} /></div> : <p className="mt-1.5 text-ink-2">No description.</p>}
      </section>
      {mission.note && !(canRestart && mission.status === "stopped") ? (
        <section aria-labelledby="task-note">
          <h3 id="task-note" className="text-lg font-semibold">Note</h3>
          <p className="mt-1.5 whitespace-pre-wrap break-words">{mission.note}</p>
        </section>
      ) : null}
      {mission.result ? (
        <section aria-labelledby="task-result">
          <h3 id="task-result" className="text-lg font-semibold">Result</h3>
          <div className="mt-1.5 leading-relaxed whitespace-pre-wrap break-words"><LinkifiedText text={mission.result} showExternalIcon /></div>
        </section>
      ) : null}
      <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 gap-y-2">
        {facts.map(([k, v]) => <div key={k} className="contents"><dt className="text-ink-2">{k}</dt><dd className="break-words">{v}</dd></div>)}
      </dl>
      <details>
        <summary className="min-h-11 cursor-pointer py-2 text-lg font-semibold focus-visible:outline-2 focus-visible:outline-accent">History</summary>
        <div className="pt-2"><TaskHistory rows={history} nowMs={nowMs} /></div>
      </details>
      <details>
        <summary className="min-h-11 cursor-pointer py-2 text-lg font-semibold focus-visible:outline-2 focus-visible:outline-accent">Technical details</summary>
        <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 gap-y-2 pt-2 text-sm">
          <dt className="text-ink-2">Task id</dt><dd className="font-mono break-all">{mission.id}</dd>
          <dt className="text-ink-2">Run</dt><dd>{mission.dispatchInfo ? <DispatchInfoValue info={mission.dispatchInfo} /> : "None"}</dd>
          <dt className="text-ink-2">Priority</dt><dd>{mission.priority}</dd>
        </dl>
        {mission.status === "pending" && !waits && mission.agentId && !mission.dispatchedAt ? (
          <OwnerForm action={claimTaskAction} className="pt-3">
            <input type="hidden" name="taskId" value={mission.id} />
            <input type="hidden" name="agentId" value={mission.agentId} />
            <button type="submit" className={`${quiet} bg-field`}>Mark as started</button>
          </OwnerForm>
        ) : null}
      </details>
    </div>
  );

  return (
    <article className="flex min-h-0 flex-1 flex-col">
      <header className={`px-4 pt-4 pb-3 md:px-6 ${panel ? "pr-28 md:pr-32" : ""}`}>
        <Title className="text-xl leading-tight font-bold tracking-tight break-words">{mission.priority === "high" ? <span className="text-bad">High </span> : null}{mission.title}</Title>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <AgentPicture picture={mission.agentId ? pictures[mission.agentId] : null} name={mission.agentId ? names[mission.agentId] ?? mission.agentId : null} className="w-8" />
          {mission.agentId ? <Link href={`${panel ? "/" : "/agents"}?agent=${encodeURIComponent(mission.agentId)}`} scroll={false} className="rounded-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-accent">{names[mission.agentId] ?? mission.agentId}</Link> : <span>No agent yet</span>}
          <span className={`rounded-md px-2 py-0.5 text-sm font-medium ${statusColor}`}>{statusText}</span>
        </div>
      </header>
      {attention}
      <TaskTabs
        messages={messages.length}
        startOn={messages.length || isRunning(mission) ? "talk" : "details"}
        talk={<TaskConversation task={mission} messages={messages} ownerId={ownerId} names={names} pictures={pictures} nowMs={nowMs} people={agents.filter((a) => !isAi(a)).map((a) => a.id)} />}
        details={details}
      />
    </article>
  );
}
