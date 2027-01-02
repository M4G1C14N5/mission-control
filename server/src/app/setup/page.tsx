import { headers } from "next/headers";
import Link from "next/link";
import { Check, ChevronRight } from "lucide-react";
import { AutoRefresh } from "@/components/AutoRefresh";
import { CopyCommand } from "@/components/copy-command";
import { NewAgentForm } from "@/components/new-agent-form";
import { AgentPicture } from "@/components/robots";
import { binaries, installCommand, showSecret as canShowSecret } from "@/lib/agent-install";
import { newAgentChoices } from "@/lib/new-agent";
import { prisma } from "@/lib/prisma";

// /setup: from a running app to the first agent (docs/SETUP.md). The secret is in the command
// only when the app generated it on first start (MC_SECRET_GENERATED, entrypoint.sh) or
// MC_SETUP_SHOW_SECRET=1; a secret set by the operator stays a placeholder here.
export const dynamic = "force-dynamic";

const FRESH_MS = 2 * 60 * 1000;
const button = "inline-flex min-h-11 items-center rounded-lg px-4 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const first = `${button} bg-accent text-panel hover:bg-accent-hover`;
const second = `${button} bg-field hover:bg-field-hover`;
const lead = "mt-2 mb-4 max-w-prose text-ink-2";
const fold = "flex min-h-12 cursor-pointer list-none items-center gap-1.5 font-semibold focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden";

async function baseUrl(): Promise<string> {
  const pub = (process.env.MC_PUBLIC_URL || "").replace(/\/$/, "");
  if (pub) return pub;
  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || `localhost:${process.env.PORT || 3000}`;
  const proto = (h.get("x-forwarded-proto") || "http").split(",")[0].trim();
  return `${proto}://${host}`;
}

export default async function SetupPage({ searchParams }: { searchParams: Promise<{ step?: string }> }) {
  const url = await baseUrl();
  const showSecret = canShowSecret();
  const command = installCommand({ url, secret: showSecret ? process.env.INTERNAL_API_SECRET || "" : "<INTERNAL_API_SECRET>", owner: process.env.MC_OWNER_ID || null });
  const now = new Date().getTime();
  const [agents, collectors] = await Promise.all([
    prisma.agentState.count({ where: { harness: { not: null } } }).catch(() => 0),
    prisma.collector.findMany({ orderBy: { observedAt: "desc" }, take: 20 }).catch(() => []),
  ]);
  const box = collectors.some((c) => now - c.observedAt.getTime() < FRESH_MS);
  const archs = binaries();
  const steps = [
    { name: "Mission Control is running", note: "The app and its database are up", done: true },
    { name: "Connect a box", note: box ? "It reports in" : "The machine your agents run on", done: box },
    { name: "Add your first agent", note: agents ? `${agents} added` : "A name, a picture, what it runs on", done: agents > 0 },
    { name: "Get messages on Discord", note: "You can skip this", done: false },
  ];
  const asked = Number((await searchParams).step);
  const step = asked >= 1 && asked <= 4 ? asked - 1 : Math.max(1, steps.findIndex((s) => !s.done));
  return (
    <div data-fit className="min-h-0 flex-1 max-md:overflow-y-auto md:grid md:grid-cols-[minmax(19rem,0.62fr)_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)]">
      {step === 1 ? <AutoRefresh interval={4000} /> : null}
      <div className="flex flex-col bg-log md:min-h-0 md:overflow-hidden px-4 pt-5.5 text-[#e4f2ec] md:px-8 md:pt-9.5">
        <h1 className="mb-3.5 text-[1.75rem] leading-[1.08] font-bold tracking-tight text-balance md:mb-6.5 md:text-[2.1rem]">Three steps to your first agent</h1>
        <ol className="-mx-3 space-y-0.5">
          {steps.map((s, i) => (
            <li key={s.name}>
              <Link href={`/setup?step=${i + 1}`} scroll={false} aria-current={i === step ? "step" : undefined} className="grid min-h-15 grid-cols-[2.25rem_minmax(0,1fr)] items-center gap-3.5 rounded-xl px-3 py-2 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-[#34d399] aria-[current]:bg-white/15">
                <span className={`grid h-9 w-9 place-items-center rounded-full font-semibold ${s.done ? "bg-[#34d399] text-[#05261b]" : "border-2 border-[#7fa797]"}`}>{s.done ? <Check className="h-5 w-5" aria-label="Done" /> : i + 1}</span>
                <span><b className="block font-semibold">{s.name}</b><span className="block text-sm text-[#a9cdbf]">{s.note}</span></span>
              </Link>
            </li>
          ))}
        </ol>
        <div aria-hidden="true" className="-mx-4 mt-auto flex pt-4 md:-mx-8 md:pt-6">
          {(["painter", "welder", "operator", "titan"] as const).map((p) => <AgentPicture key={p} picture={p} className="w-1/4 rounded-none" />)}
        </div>
      </div>
      <div className="relative min-h-0 px-4 pt-6 pb-12 md:overflow-y-auto md:px-11 md:py-9.5 [&>*]:max-w-[39rem]">
        {step === 0 ? (
          <section>
            <h2 className="text-[1.75rem] leading-tight font-bold tracking-tight">Mission Control is running</h2>
            <p className={lead}>The app answers and the database is ready. Next, connect the machine where your agents run.</p>
            <Link href="/setup?step=2" scroll={false} className={first}>Connect a box</Link>
            <h3 className="mt-9 text-xl font-bold">Update later</h3>
            <p className="mt-1 text-ink-2">Backs up the database, then updates the app and mc if both are on that machine. If your agents run on another machine, run it there too.</p>
            <CopyCommand text="mc update" label="the update command" />
          </section>
        ) : step === 1 ? (
          <section>
            <h2 className="text-[1.75rem] leading-tight font-bold tracking-tight">Connect a box</h2>
            <p className={lead}>Run this on the machine your agents run on, as the user they run as. It needs Linux with systemd, no Node and no git.</p>
            <CopyCommand text={command} label="the install command" />
            {showSecret ? null : <p className="mb-3.5 text-ink-2">Put your own INTERNAL_API_SECRET in it. You set it yourself, so it is not shown here; it is in the configuration of the hosting box.</p>}
            {archs.length ? null : <p className="mb-3.5 rounded-xl bg-you px-4 py-3 text-you-ink">This image has no mc program in it, so the command can&apos;t download it. Use the published image.</p>}
            {box ? (
              <div className="my-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-done px-4 py-3.5"><p><b className="font-semibold">A box is connected.</b> Run the command on another machine to add one more.</p><Link href="/setup?step=3" scroll={false} className={first}>{agents ? "Add another agent" : "Add your first agent"}</Link></div>
            ) : (
              <div role="status" className="my-4 flex items-center gap-3.5 rounded-xl bg-run px-4 py-3.5 text-run-ink"><span aria-hidden="true" className="h-3 w-3 flex-none animate-pulse rounded-full bg-run-ink" /><p><b className="block font-semibold">Waiting for the box</b><span className="text-sm">This page moves on by itself, usually within a minute.</span></p></div>
            )}
            <details className="group border-t border-line"><summary className={fold}><ChevronRight className="h-5 w-5 transition-transform group-open:rotate-90" aria-hidden="true" />It does not show up</summary><p className="pb-4 text-ink-2">Run <code className="font-mono text-sm">mc doctor</code> on that machine. It says what is missing and how to fix it.</p></details>
            <details className="group border-y border-line"><summary className={fold}><ChevronRight className="h-5 w-5 transition-transform group-open:rotate-90" aria-hidden="true" />What you can add to the command</summary>
              <ul className="space-y-1.5 pb-4 text-ink-2">
                <li><code className="font-mono text-sm">--owner</code> is you, the person who approves work. Without it, your Linux user name.</li>
                <li><code className="font-mono text-sm">--name &quot;Your Name&quot;</code> is how you are shown.</li>
                <li><code className="font-mono text-sm">--collectors</code> chooses what is watched. Without it: host, projects and alerts.</li>
                {archs.length ? <li>Made for Linux on {archs.join(" and ")}.</li> : null}
              </ul>
            </details>
          </section>
        ) : step === 2 ? (
          <section>
            <h2 className="text-[1.75rem] leading-tight font-bold tracking-tight">{agents ? "Add another agent" : "Add your first agent"}</h2>
            <p className={lead}>You can change all of this later. On the box, <code className="font-mono text-sm">mc agent add</code> does the same and also tries out what you have installed.</p>
            {agents ? <p className="mb-5"><Link href="/setup?step=4" scroll={false} className={second}>Skip to messages on Discord</Link></p> : null}
            <NewAgentForm {...(await newAgentChoices())} setup />
          </section>
        ) : (
          <section>
            <h2 className="text-[1.75rem] leading-tight font-bold tracking-tight">Get messages on Discord</h2>
            <p className={lead}>Agents can tell you when they finish or need you. Everything also shows up in Activity, so this is optional.</p>
            <ol className="mb-5 list-decimal space-y-2 pl-5">
              <li>In Discord: Channel settings, Integrations, Webhooks, New webhook, Copy webhook URL.</li>
              <li>On the hosting box, put it in <code className="font-mono text-sm">.env</code> next to the compose file as <code className="font-mono text-sm break-all">DISCORD_WEBHOOK_ALERTS=</code> and run <code className="font-mono text-sm">docker compose up -d</code>.</li>
              <li>On the agent box, put the same line in <code className="font-mono text-sm break-all">~/.config/mc/env</code> and run <code className="font-mono text-sm break-all">systemctl --user restart agent-status-watcher</code>.</li>
            </ol>
            <Link href="/" className={first}>Open the board</Link>
          </section>
        )}
      </div>
    </div>
  );
}
