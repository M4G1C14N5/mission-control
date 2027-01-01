import { headers } from "next/headers";
import { CheckCircle2, Circle, RefreshCw, Server, TerminalSquare } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { binaries, installCommand, showSecret as canShowSecret } from "@/lib/agent-install";

// /setup: how to connect an agent box to this Mission Control (docs/SETUP.md, step 2).
// Shows the exact install command for this host. The secret is shown only when the app
// generated it on first start (MC_SECRET_GENERATED, entrypoint.sh) or MC_SETUP_SHOW_SECRET=1;
// a secret set by the operator stays a placeholder here.
export const dynamic = "force-dynamic";

const FRESH_MS = 2 * 60 * 1000;

async function baseUrl(): Promise<string> {
  const pub = (process.env.MC_PUBLIC_URL || "").replace(/\/$/, "");
  if (pub) return pub;
  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || `localhost:${process.env.PORT || 3000}`;
  const proto = (h.get("x-forwarded-proto") || "http").split(",")[0].trim();
  return `${proto}://${host}`;
}

export default async function SetupPage() {
  const url = await baseUrl();
  const showSecret = canShowSecret();
  const secret = showSecret ? process.env.INTERNAL_API_SECRET || "" : "<INTERNAL_API_SECRET>";
  const command = installCommand({ url, secret, owner: process.env.MC_OWNER_ID || null });
  const [agents, collectors] = await Promise.all([
    prisma.agentState.count(),
    prisma.collector.findMany({ orderBy: { observedAt: "desc" }, take: 20 }),
  ]);
  const now = new Date();
  const fresh = collectors.filter((c) => now.getTime() - c.observedAt.getTime() < FRESH_MS);
  const archs = binaries();

  const steps = [
    { done: true, label: "Hosting box: the app and its database are up" },
    { done: agents > 0, label: agents > 0 ? `${agents} agent(s) registered` : "Register the owner (the install command does it)" },
    {
      done: fresh.length > 0,
      label: fresh.length > 0 ? `Watcher heartbeats: ${fresh.map((c) => c.id).join(", ")}` : "Start a watcher on an agent box (the install command does it)",
    },
  ];

  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8 space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Setup</h1>
        <p className="text-sm text-ink-2 max-w-2xl">
          Connect an agent box: the machine where your agents run. It gets the <code className="font-mono text-xs">mc</code> CLI and the
          watcher (one binary, no Node or git needed) as systemd user units. Full guide: docs/SETUP.md.
        </p>
      </header>

      <section className="rounded-lg border border-line bg-panel p-4 space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <Server className="h-4 w-4 text-accent" /> Status
        </h2>
        <ul className="space-y-2 text-sm">
          {steps.map((s) => (
            <li key={s.label} className="flex items-center gap-2 text-ink-2">
              {s.done ? <CheckCircle2 className="h-4 w-4 flex-none text-status-ok-dot" /> : <Circle className="h-4 w-4 flex-none text-ink-3" />}
              {s.label}
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-lg border border-line bg-panel p-4 space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <TerminalSquare className="h-4 w-4 text-accent" /> Agent box install command
        </h2>
        <p className="text-sm text-ink-2">
          Run it on the agent box as the user the agents run as (Ubuntu 24.04 or similar with systemd; {archs.length ? `binary for linux-${archs.join(", linux-")}` : "no binary in this image"}).
        </p>
        <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-line bg-panel-muted p-3 font-mono text-xs text-ink">{command}</pre>
        {!showSecret && (
          <p className="text-xs text-ink-3">
            INTERNAL_API_SECRET was set by the operator, so it is not shown here. Use the value from the hosting box&apos;s configuration.
          </p>
        )}
        <p className="text-xs text-ink-3">
          --owner registers you (the person who approves work) as an agent; it defaults to your Linux user name. Add --name &quot;Your Name&quot; for display, --collectors to pick
          watcher collectors (default host,projects,alerts).
        </p>
      </section>

      <section className="rounded-lg border border-line bg-panel p-4 space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <RefreshCw className="h-4 w-4 text-accent" /> Update
        </h2>
        <p className="text-sm text-ink-2">
          Updates the app and mc if both are on that machine, and backs up the database first. If your agents run on another machine, run it there too.
        </p>
        <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-line bg-panel-muted p-3 font-mono text-xs text-ink">mc update</pre>
      </section>
    </div>
  );
}
