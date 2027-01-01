import { harnessChoices } from "@/lib/agent-harness";
import Link from "next/link";
import { AlertTriangle, Rocket } from "lucide-react";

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
        <section
          aria-label="Next steps"
          className="mb-6 rounded-lg border border-accent/40 bg-panel p-4 md:p-5"
        >
          <div className="flex items-start gap-3">
            <Rocket className="mt-0.5 h-5 w-5 flex-none text-accent" aria-hidden="true" />
            <div className="min-w-0 space-y-2 text-sm text-ink-2">
              <h2 className="text-base font-semibold text-ink">Next step: add an AI agent</h2>
              <p>
                {registered.length
                  ? `Only ${registered.join(", ")} ${registered.length === 1 ? "is" : "are"} registered, and nobody here can take work yet.`
                  : "Nobody is registered yet."}{" "}
                On your agent box, run <code className={code}>mc agent add</code>. It finds the agent
                CLIs you have installed (Claude Code, MiniMax Code, Antigravity, OpenClaw or your own
                command), lists their models, test-runs the one you pick and registers it. Then give
                it a task with <code className={code}>mc task add &quot;...&quot; --agent &lt;id&gt;</code>{" "}
                or the Add task button, and the dispatcher starts it.
              </p>
              <p className="text-xs text-ink-3">
                No agent box yet? Follow the <Link href="/setup" className="text-accent hover:underline">Setup page</Link>.
              </p>
            </div>
          </div>
        </section>
      ) : null}
      {problems.length ? (
        <section
          aria-label="Agents that cannot start"
          className="mb-6 rounded-lg border border-status-warn-border bg-status-warn-bg p-4 text-sm text-status-warn-fg"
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
                    <Link href={`/agents/${p.id}`} className="font-medium underline">
                      {p.id}
                    </Link>{" "}
                    ({p.harness} as {p.user}): {p.detail}
                  </li>
                ))}
              </ul>
              <p className="text-xs">Fix it on the agent box, then check with <code className={code}>mc doctor</code>.</p>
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
