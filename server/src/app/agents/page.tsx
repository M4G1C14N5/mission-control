import Link from "next/link";
import { Plus } from "lucide-react";
import { AgentView } from "@/components/agent-view";
import { AutoRefresh } from "@/components/AutoRefresh";
import { CollectorTrouble } from "@/components/agent-board";
import { AgentSetupNotice } from "@/components/agent-setup-notice";
import { TONES } from "@/components/board-tones";
import { AgentPicture } from "@/components/robots";
import { SidePanel } from "@/components/task-panel";
import { loadAgents } from "@/lib/board-data";

export const dynamic = "force-dynamic";

const link = (id: string) => `/agents?agent=${encodeURIComponent(id)}`;

export default async function AgentsPage({ searchParams }: { searchParams: Promise<{ agent?: string }> }) {
  const { agent } = await searchParams;
  const nowMs = new Date().getTime();
  const { agents, all, problems, collectors } = await loadAgents(nowMs);
  const people = agents.filter((a) => !a.ai);
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-5 md:px-6 md:py-8">
      <AutoRefresh interval={5000} />
      <header className="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <h1 className="text-2xl font-bold tracking-tight">Agents</h1>
        <Link href="/agents/new" className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-accent px-4 font-semibold text-panel hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"><Plus className="h-5 w-5" aria-hidden="true" />Add a new agent</Link>
      </header>
      <CollectorTrouble collectors={collectors} nowMs={nowMs} />
      <AgentSetupNotice hasAiAgents={all.some((a) => a.harness)} registered={agents.map((a) => a.id)} problems={problems} />
      <ul className="grid grid-cols-2 gap-x-4 gap-y-7 md:grid-cols-[repeat(auto-fill,minmax(13.5rem,1fr))] md:gap-x-5 md:gap-y-9">
        {agents.filter((a) => a.ai).map((a) => (
          <li key={a.id} className="relative">
            <AgentPicture picture={a.picture} name={a.name} className="w-full" />
            <Link href={link(a.id)} scroll={false} className="mt-2.5 block rounded-sm text-xl font-bold break-words underline-offset-4 after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-2 focus-visible:outline-accent">{a.name}</Link>
            {a.role ? <p className="text-ink-2 break-words">{a.role}</p> : null}
            <p className="mt-1.5"><span className={TONES[a.tone]}>{a.line}</span></p>
          </li>
        ))}
        <li className="relative">
          <span aria-hidden="true" className="grid aspect-square w-full place-items-center rounded-[14%] border-2 border-dashed border-line-strong text-ink-3"><Plus className="h-14 w-14" strokeWidth={1.5} /></span>
          <Link href="/agents/new" className="mt-2.5 block rounded-sm text-xl font-bold underline-offset-4 after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-2 focus-visible:outline-accent">Add a new agent</Link>
          <p className="text-ink-2">Name it, pick a picture, choose what it runs on</p>
        </li>
      </ul>
      {people.length ? (
        <section aria-labelledby="people" className="mt-10">
          <h2 id="people" className="text-xl font-bold">People</h2>
          <ul className="mt-3 flex flex-wrap gap-x-8 gap-y-4">
            {people.map((a) => (
              <li key={a.id} className="flex items-center gap-3">
                <AgentPicture picture={a.picture} name={a.name} className="w-12" />
                <div>
                  <Link href={link(a.id)} scroll={false} className="rounded-sm font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-accent">{a.name}</Link>
                  <p className="text-sm text-ink-2">{a.role || "Not an agent, so nothing starts for them"}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {typeof agent === "string" ? <SidePanel key={agent} label="Agent" back="/agents"><AgentView id={agent} /></SidePanel> : null}
    </div>
  );
}
