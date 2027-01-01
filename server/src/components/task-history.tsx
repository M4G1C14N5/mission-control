import type { TaskChange } from "@prisma/client";
import { RelativeTime } from "@/components/agent-board";

const VERBS: Record<string, string> = {
  edit: "edited", delete: "deleted", restore: "restored", reassign: "reassigned", block: "blocked", stop: "stopped",
  restart: "restarted", park: "moved to Ideas", submit: "submitted for approval", approve: "approved", reject: "rejected",
  claim: "claimed", complete: "completed", start: "started", run: "ended the run", log: "logged",
};

const FIELDS = ["title", "description", "agent", "model", "priority"];

type Change = { from?: unknown; to?: unknown };
const show = (v: unknown) => (v === null || v === undefined || v === "" ? "none" : String(v));

// What happened to a task, newest first, with old and new values.
export function TaskHistory({ rows, nowMs }: { rows: TaskChange[]; nowMs: number }) {
  if (!rows.length) return <p className="text-sm text-ink-3">Nothing has happened to this task yet.</p>;
  return (
    <ol className="divide-y divide-line">
      {[...rows].reverse().map((r) => {
        // The database returns the fields in its own order.
        const changes = Object.entries((r.changes ?? {}) as Record<string, Change>).sort(([x], [y]) => FIELDS.indexOf(x) - FIELDS.indexOf(y));
        return (
          <li key={r.id} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
              <span className="text-ink">
                <span className="font-semibold">{r.actor}</span> {VERBS[r.action] ?? r.action}
                {changes.length ? ` ${changes.map(([k]) => k).join(", ")}` : ""}
              </span>
              <span className="text-xs text-ink-3"><RelativeTime date={r.at} nowMs={nowMs} fallback="" /></span>
            </div>
            {r.text ? <p className="text-sm text-ink-2 whitespace-pre-wrap break-words">{r.text}</p> : null}
            {changes.map(([k, c]) =>
              k === "description" ? (
                <details key={k} className="text-sm text-ink-2">
                  <summary className="cursor-pointer py-1 text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">Show the old description</summary>
                  <p className="mt-1 rounded-md bg-panel-muted p-3 whitespace-pre-wrap break-words">{show(c.from)}</p>
                </details>
              ) : (
                <p key={k} className="text-sm text-ink-2 break-words">
                  {k}: <span className="line-through decoration-ink-3">{show(c.from)}</span> to <span className="text-ink">{show(c.to)}</span>
                </p>
              )
            )}
          </li>
        );
      })}
    </ol>
  );
}
