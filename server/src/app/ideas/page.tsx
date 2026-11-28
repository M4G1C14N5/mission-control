import Link from "next/link";
import { prisma } from "@/lib/prisma";
import type { Mission } from "@prisma/client";

export const dynamic = "force-dynamic";

// Ideas are missions with status "idea", unassigned until approved (MC task 9b986038).
// `mc task submit <id>` sends one for approval; approving it makes it a to-do task.
export default async function IdeasPage() {
  let ideas: Mission[] = [];
  try {
    ideas = await prisma.mission.findMany({
      where: { status: "idea" },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
  } catch {
    ideas = [];
  }
  const waiting = ideas.filter((i) => i.approval === "needed").length;

  return (
    <div className="mx-auto max-w-5xl p-4 md:p-8">
      <header className="mb-6 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          Ideas
        </h1>
        <p className="text-sm text-ink-2">
          Ideas stay unassigned until you approve them. Submit one with{" "}
          <code className="text-xs">mc task submit &lt;id&gt;</code>; approving
          it turns it into a task for the owner named in its plan.
        </p>
        {waiting > 0 ? (
          <p className="text-sm">
            <Link
              href="/missions?filter=approval"
              className="font-medium text-accent hover:underline"
            >
              {waiting} waiting for your approval
            </Link>
          </p>
        ) : null}
      </header>

      <div className="flex flex-col gap-3">
        {ideas.map((i) => (
          <div
            key={i.id}
            className={`rounded-lg border p-4 space-y-1.5 ${
              i.approval === "needed"
                ? "border-status-warn-border bg-status-warn-bg/25"
                : "border-line bg-panel"
            }`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={`/missions/${encodeURIComponent(i.id)}`}
                className="font-medium text-sm text-ink hover:underline"
              >
                {i.title}
              </Link>
              {i.label ? (
                <span className="rounded-full bg-panel-muted px-2 py-0.5 text-xs text-ink-2">
                  {i.label}
                </span>
              ) : null}
              <ApprovalBadge approval={i.approval} />
            </div>
            {i.description ? (
              <div className="text-sm text-ink-2 whitespace-pre-line line-clamp-6">
                {i.description}
              </div>
            ) : null}
            {i.note ? (
              <div className="text-xs text-ink-2">Note: {i.note}</div>
            ) : null}
            <div className="text-xs text-ink-3">
              {i.createdBy || "unknown agent"} · held by {i.agentId || "nobody"}{" "}
              · {i.createdAt.toISOString().slice(0, 10)} · {i.id.slice(0, 8)}
            </div>
          </div>
        ))}
        {ideas.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line bg-panel p-8 text-center text-sm text-ink-3">
            No ideas yet.
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ApprovalBadge({ approval }: { approval: string | null }) {
  if (approval === "needed") {
    return (
      <span className="rounded-full border border-status-warn-border bg-status-warn-bg px-2 py-0.5 text-xs font-medium text-status-warn-fg">
        Waiting for approval
      </span>
    );
  }
  if (approval === "rejected") {
    return (
      <span className="rounded-full border border-status-danger-border bg-status-danger-bg px-2 py-0.5 text-xs font-medium text-status-danger-fg">
        Rejected
      </span>
    );
  }
  return null;
}
