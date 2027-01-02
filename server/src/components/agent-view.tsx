import Link from "next/link";
import { addMissionAction } from "@/app/missions/actions";
import { Activity } from "@/components/activity";
import { AgentHarnesses } from "@/components/agent-harnesses";
import { SettingRow } from "@/components/agent-settings";
import { RETIRED_AGENTS, getStaleInfo } from "@/components/agent-board";
import { TONES } from "@/components/board-tones";
import { NewTaskModal } from "@/components/new-task-modal";
import { PictureForm } from "@/components/picture-form";
import { AgentPicture } from "@/components/robots";
import { allOf, asks, harnessChoices, label, listKey } from "@/lib/agent-harness";
import { loadAgentModels, modelSettable } from "@/lib/agent-model";
import { agyMode, isHeadless } from "@/lib/agent-record";
import { PICTURES } from "@/lib/board";
import { loadAgents, loadLog } from "@/lib/board-data";
import { prisma } from "@/lib/prisma";

const AGY_MODES = [
  { value: "auto", label: "Edits and runs commands" },
  { value: "accept-edits", label: "Edits, asks before commands" },
  { value: "plan", label: "Only plans" },
];
const WINDOW = [
  { value: "tmux", label: "In a terminal you can open" },
  { value: "headless", label: "In the background" },
];

/** One agent, in the panel on the right: who it is, how it runs and what it did. */
export async function AgentView({ id }: { id: string }) {
  const nowMs = new Date().getTime();
  const team = await loadAgents(nowMs);
  const agent = team.all.find((a) => a.id === id);
  if (!agent) return <p className="px-4 py-20 text-center text-ink-2 md:px-6">There is no agent <code className="font-mono text-sm break-all">{id}</code>.</p>;
  const [log, models] = await Promise.all([loadLog(id), loadAgentModels(prisma).catch((): Awaited<ReturnType<typeof loadAgentModels>> => ({}))]);
  const me = team.agents.find((a) => a.id === id);
  const picture = team.pictures[id] ?? null;
  const retired = RETIRED_AGENTS.has(id.toLowerCase());
  const stale = retired || !me?.ai ? null : getStaleInfo(agent, new Map(team.collectors.map((c) => [c.id, c])), nowMs);
  const trouble = [
    ...team.problems.filter((p) => p.id === id).map((p) => `${label(p.harness)} can't start as ${p.user}: ${p.detail}`),
    ...(stale?.isStale ? [`Nothing watches this agent: ${stale.reason}`] : []),
    ...(agent.lastError ? [`Last error: ${agent.lastError}`] : []),
    ...(me?.tone === "you" && agent.statusReason ? [agent.statusReason] : []),
  ];
  const cli = ["claude-code", "minimax-code", "custom"].includes(agent.harness ?? "");
  const row = { agentId: id };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]">
        <header className="border-b border-line px-4 py-5 md:px-6">
          <div className="flex items-center gap-4 pr-20">
            <AgentPicture picture={picture} name={agent.name} className="w-24 md:w-28" />
            <div className="min-w-0">
              <h2 className="text-3xl leading-none font-bold tracking-tight break-words">{agent.name}</h2>
              <p className="mt-1.5 text-ink-2 break-words">{agent.role || "No role yet"}{retired ? " (retired)" : ""}</p>
              {me?.ai ? <p className="mt-2"><span className={TONES[me.tone]}>{me.line}</span></p> : null}
            </div>
          </div>
          {trouble.length ? <ul className="mt-4 space-y-1 rounded-xl bg-you px-4 py-3 text-you-ink">{trouble.map((t) => <li key={t} className="break-words">{t}</li>)}</ul> : null}
          <div className="mt-4 flex flex-wrap items-start gap-2.5">
            {me?.ai && !retired ? (
              <NewTaskModal
                agents={team.agents.filter((a) => a.ai).map((a) => team.all.find((x) => x.id === a.id)!).map((a) => ({ id: a.id, name: a.name, defaultModel: a.defaultModel, harness: a.harness, harnesses: harnessChoices(a) }))}
                modelsByAgent={models}
                action={addMissionAction}
                triggerLabel={`Give ${agent.name} a task`}
                agentId={id}
              />
            ) : null}
            <PictureForm agentId={id} current={picture} pictures={PICTURES} />
          </div>
        </header>

        <div className="space-y-7 px-4 py-5 md:px-6">
          <section aria-labelledby="agent-runs">
            <h3 id="agent-runs" className="text-xl font-bold">{me?.ai ? `How ${agent.name} runs` : "About"}</h3>
            <ul className="mt-1 divide-y divide-line">
              <SettingRow {...row} name="name" label="Name" value={agent.name} />
              <SettingRow {...row} name="role" label="Role" value={agent.role ?? ""} hint="One line. Every task starts with it." />
              {agent.harness ? (
                <>
                  {agent.harness === "custom" || allOf(agent).length > 1
                    ? <li className="grid min-h-15 grid-cols-[6rem_minmax(0,1fr)] items-center gap-3 py-2"><span className="text-ink-2">Runs on</span><span className="font-medium">{label(agent.harness)}</span></li>
                    : <SettingRow {...row} name="harness" label="Runs on" value={agent.harness} options={["claude-code", "antigravity", "minimax-code", "openclaw"].map((h) => ({ value: h, label: label(h) }))} hint="Its model goes back to that harness's own choice." />}
                  {modelSettable(id, agent.harness) && models[id]?.length ? <SettingRow {...row} name="model" label="Model" value={agent.defaultModel ?? ""} options={[{ value: "", label: `${label(agent.harness)}'s own choice` }, ...models[id].map((m) => ({ value: m.id, label: m.label }))]} hint="For tasks that don't name a model." /> : null}
                  <SettingRow {...row} name="host" label="Box" value={agent.host ?? ""} shown={agent.host || "Any"} hint="The name of the machine that starts it. Empty means any." />
                  {agent.harness === "openclaw" ? null : (
                    <>
                      <SettingRow {...row} name="workdir" label="Folder" value={agent.workdir ?? ""} shown={agent.workdir || "Its home folder"} />
                      {agent.harness === "antigravity" ? null : <SettingRow {...row} name="unixUser" label="User" value={agent.unixUser ?? ""} shown={agent.unixUser || "The watcher's"} hint="The Linux user it runs as. Empty means the same as the watcher." />}
                      {cli ? <SettingRow {...row} name="window" label="Window" value={isHeadless(agent) ? "headless" : "tmux"} options={WINDOW} /> : null}
                      {agent.harness === "antigravity" ? <SettingRow {...row} name="mode" label="May do" value={agyMode(agent)} options={AGY_MODES} /> : null}
                      <SettingRow {...row} name="extraArgs" label="Arguments" value={agent.extraArgs ?? ""} shown={agent.extraArgs || "None"} hint="Extra command line arguments." />
                    </>
                  )}
                  <SettingRow {...row} name="instructions" label="Instructions" value={agent.instructions ?? ""} shown={agent.instructions || "None"} long hint="Extra lines for every task." />
                </>
              ) : null}
            </ul>
          </section>
          {agent.harness && agent.harness !== "openclaw" ? (
            <AgentHarnesses
              agentId={id}
              toolLock={Boolean(agent.toolLock)}
              defaultLabel={label(agent.harness)}
              added={allOf(agent).slice(1).map((a) => ({
                harness: a.harness as string,
                label: label(a.harness as string),
                asks: asks(agent, a.harness),
                defaultModel: a.defaultModel,
                unixUser: a.unixUser,
                workdir: a.workdir,
                extraArgs: a.extraArgs,
                models: models[listKey(agent, a.harness)] ?? [],
              }))}
              available={["claude-code", "antigravity", "minimax-code"]
                .filter((h) => !allOf(agent).some((a) => a.harness === h))
                .map((h) => ({ harness: h, label: label(h) }))}
            />
          ) : null}
          {agent.harness ? <p><Link href={`/missions?q=${encodeURIComponent(id)}`} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">All tasks of {agent.name}</Link></p> : null}
        </div>
      </div>
      <Activity rows={log.map((l) => ({ ...l, who: agent.name }))} own />
    </div>
  );
}
