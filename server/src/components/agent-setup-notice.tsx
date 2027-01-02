import { harnessChoices } from "@/lib/agent-harness";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";

// Dashboard notices about the AI agents themselves (MC task 769bc310):
//   - no agent with a harness yet: "Next steps: mc agent add"
//   - an agent whose harness the watcher found missing or logged out (DataStore agent-health:<id>)
export type HarnessProblem = { id: string; harness: string; detail: string; user: string };

const code = "rounded-sm border border-line bg-panel-muted px-1.5 py-0.5 font-mono text-xs text-ink-2";

export function AgentSetupNotice({
  hasAiAgents,
  registered,
  problems,
}: {
  hasAiAgents: boolean;
  registered: string[];
  problems: HarnessProblem[];
}) {
  return (
    <>
      {!hasAiAgents ? (
        <section aria-label="Next step" className="mb-6 flex flex-none flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl bg-run px-5 py-4 text-run-ink">
          <div className="min-w-0 flex-1 basis-72">
            <h2 className="text-lg font-bold">Add your first agent</h2>
            <p>{registered.length ? "Nobody here can take work yet." : "Nobody is registered yet."} Add one here, or run <code className="font-mono text-sm">mc agent add</code> on your agent box: it finds what you have installed and tries it out.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/agents/new" className="inline-flex min-h-11 items-center rounded-lg bg-accent px-4 font-semibold text-panel hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">Add a new agent</Link>
            <Link href="/setup" className="inline-flex min-h-11 items-center rounded-lg bg-card px-4 font-semibold text-ink hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">Connect a box first</Link>
          </div>
        </section>
      ) : null}
      {problems.length ? (
        <section
          aria-label="Agents that cannot start"
          className="mb-6 rounded-xl bg-you p-4 text-you-ink"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 flex-none" aria-hidden="true" />
            <div className="min-w-0 space-y-1.5">
              <h2 className="font-semibold">
                {problems.length === 1 ? "An agent can't be started" : `${problems.length} agents can't be started`}
              </h2>
              <ul className="space-y-1">
                {problems.map((p) => (
                  <li key={p.id} className="break-words">
                    <Link href={`/agents?agent=${encodeURIComponent(p.id)}`} className="font-medium underline">
                      {p.id}
                    </Link>{" "}
                    ({p.harness} as {p.user}): {p.detail}
                  </li>
                ))}
              </ul>
              <p className="text-sm">Fix it on the agent box, then check with <code className={code}>mc doctor</code>.</p>
            </div>
          </div>
        </section>
      ) : null}
    </>
  );
}

// Problems from the watcher's harness checks: missing or logged out, checked in the last day.
export function harnessProblems(
  agents: { id: string; harness: string | null; harnesses?: unknown }[],
  health: { key: string; data: unknown }[],
  nowMs: number,
): HarnessProblem[] {
  const byId = new Map(agents.flatMap((a) => harnessChoices(a).map((h) => [h.key, { id: a.id, harness: h.harness }] as const)));
  const out: HarnessProblem[] = [];
  for (const row of health) {
    const key = row.key.replace(/^agent-health:/, "");
    const d = (row.data || {}) as { installed?: boolean; loggedIn?: boolean | null; detail?: string; user?: string; at?: number };
    const at = byId.get(key);
    if (!at || !d.at || nowMs - d.at > 24 * 3600 * 1000) continue;
    if (d.installed === false || d.loggedIn === false) {
      out.push({ ...at, user: d.user || "?", detail: d.detail || (d.installed === false ? "not installed" : "not logged in") });
    }
  }
  return out;
}
