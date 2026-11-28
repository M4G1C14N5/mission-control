import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileWarning,
  FolderGit2,
  GitBranch,
  Globe,
} from "lucide-react";
import { prisma } from "@/lib/prisma";
import { AutoRefresh } from "@/components/AutoRefresh";
import { RelativeTime } from "@/components/agent-board";
import {
  ProjectsDirectory,
  type SerializedProject,
} from "@/components/projects-directory";
import type { Project } from "@prisma/client";

export const dynamic = "force-dynamic";
// The agent host's workspace folder, for display only (the projects collector reads
// MC_WORKSPACE_DIR on the host; set the same value in the app's env to show it here).
const WORKSPACE_DIR = process.env.MC_WORKSPACE_DIR || "the workspace folder";

const PROJECTS_STALE_MS = 15 * 60 * 1000;

function getLatestActivityMs(project: Project): number {
  const commitMs = project.lastCommitAt ? project.lastCommitAt.getTime() : 0;
  const pushMs = project.lastPushAt ? project.lastPushAt.getTime() : 0;
  return Math.max(commitMs, pushMs);
}

async function getProjectsPageData() {
  const now = new Date();
  let rawProjects: Project[] = [];

  try {
    rawProjects = await prisma.project.findMany();
  } catch {
    rawProjects = [];
  }

  const sorted = [...rawProjects].sort((a, b) => {
    const actA = getLatestActivityMs(a);
    const actB = getLatestActivityMs(b);
    if (actA !== actB) return actB - actA;
    if (a.hasGit !== b.hasGit) return a.hasGit ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  let newestObservedAt: Date | null = null;
  for (const p of sorted) {
    if (
      p.observedAt &&
      (!newestObservedAt || p.observedAt.getTime() > newestObservedAt.getTime())
    ) {
      newestObservedAt = p.observedAt;
    }
  }

  const serialized: SerializedProject[] = sorted.map((p) => ({
    id: p.id,
    name: p.name,
    path: p.path,
    description: p.description,
    status: p.status,
    coolifyUuid: p.coolifyUuid,
    hasGit: p.hasGit,
    branch: p.branch,
    lastCommitAt: p.lastCommitAt ? p.lastCommitAt.toISOString() : null,
    lastCommitSubject: p.lastCommitSubject,
    lastCommitAuthor: p.lastCommitAuthor,
    dirtyFiles: p.dirtyFiles,
    ahead: p.ahead,
    behind: p.behind,
    repoFullName: p.repoFullName,
    repoUrl: p.repoUrl,
    repoPrivate: p.repoPrivate,
    defaultBranch: p.defaultBranch,
    lastPushAt: p.lastPushAt ? p.lastPushAt.toISOString() : null,
    openPrs: p.openPrs,
    openIssues: p.openIssues,
    observedAt: p.observedAt.toISOString(),
  }));

  const nowMs = now.getTime();
  const isStale =
    !newestObservedAt ||
    nowMs - newestObservedAt.getTime() > PROJECTS_STALE_MS;

  const totalCount = serialized.length;
  const gitCount = serialized.filter((p) => p.hasGit).length;
  const githubCount = serialized.filter((p) => Boolean(p.repoUrl)).length;
  const attentionCount = serialized.filter(
    (p) => (p.dirtyFiles ?? 0) > 0 || (p.ahead ?? 0) > 0
  ).length;

  return {
    nowMs,
    projects: serialized,
    newestObservedAt,
    isStale,
    totalCount,
    gitCount,
    githubCount,
    attentionCount,
  };
}

export default async function ProjectsPage() {
  const data = await getProjectsPageData();

  return (
    <div className="mx-auto max-w-6xl p-4 md:p-8">
      <AutoRefresh interval={30000} />

      <header className="mb-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Projects
          </h1>
          <p className="text-sm text-ink-2 max-w-2xl">
            Workspace folders in{" "}
            <code className="rounded-sm border border-line bg-panel-muted px-1.5 py-0.5 font-mono text-xs text-ink">
              {WORKSPACE_DIR}
            </code>{" "}
            and their linked GitHub repositories, sorted by most recent commit or
            push.
          </p>
        </div>

        {/* Updated X ago + stale indicator (> 15 min) */}
        <div className="flex flex-wrap items-center gap-2 flex-none">
          {data.newestObservedAt ? (
            <div
              className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium ${
                data.isStale
                  ? "border-status-warn-border bg-status-warn-bg text-status-warn-fg"
                  : "border-line bg-panel text-ink-2"
              }`}
            >
              {data.isStale ? (
                <AlertTriangle
                  className="h-3.5 w-3.5 flex-none text-status-warn-fg"
                  aria-hidden="true"
                />
              ) : (
                <CheckCircle2
                  className="h-3.5 w-3.5 flex-none text-accent"
                  aria-hidden="true"
                />
              )}
              <span>
                Updated{" "}
                <RelativeTime
                  date={data.newestObservedAt}
                  nowMs={data.nowMs}
                  fallback="just now"
                  className="font-semibold text-ink"
                />
              </span>
              {data.isStale ? (
                <span className="rounded-sm border border-status-warn-border bg-panel/60 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-status-warn-fg">
                  Stale (&gt;15m)
                </span>
              ) : null}
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5 rounded-md border border-status-warn-border bg-status-warn-bg px-3 py-1.5 text-xs font-medium text-status-warn-fg">
              <Clock className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
              <span>Waiting for collector pass (every 5 min)</span>
            </div>
          )}
        </div>
      </header>

      {/* Summary KPI strip */}
      <section
        aria-label="Project summary metrics"
        className="mb-6 grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4"
      >
        <KpiCard
          icon={
            <FolderGit2 className="h-4 w-4 text-accent" aria-hidden="true" />
          }
          label="Workspace projects"
          value={String(data.totalCount)}
        />
        <KpiCard
          icon={<GitBranch className="h-4 w-4 text-accent" aria-hidden="true" />}
          label="Git repositories"
          value={`${data.gitCount} / ${data.totalCount}`}
        />
        <KpiCard
          icon={<Globe className="h-4 w-4 text-accent" aria-hidden="true" />}
          label="Linked on GitHub"
          value={`${data.githubCount} / ${data.totalCount}`}
        />
        <KpiCard
          icon={
            <FileWarning
              className={`h-4 w-4 ${
                data.attentionCount > 0 ? "text-status-warn-fg" : "text-accent"
              }`}
              aria-hidden="true"
            />
          }
          label="Uncommitted / unpushed"
          value={String(data.attentionCount)}
        />
      </section>

      {data.projects.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line bg-panel p-8 text-center space-y-1.5">
          <div className="text-sm font-medium text-ink">
            No projects observed yet
          </div>
          <div className="text-xs text-ink-3">
            The watcher projects collector refreshes every 5 minutes from{" "}
            <code className="font-mono">{WORKSPACE_DIR}</code>.
          </div>
        </div>
      ) : (
        <ProjectsDirectory projects={data.projects} nowMs={data.nowMs} />
      )}
    </div>
  );
}

function KpiCard({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-lg border border-line bg-panel p-4 flex flex-col justify-between gap-1.5">
      <div className="flex items-center gap-1.5 text-xs font-medium text-ink-3">
        {icon}
        <span className="leading-snug">{label}</span>
      </div>
      <div className="text-xl font-semibold tracking-tight text-ink tabular-nums">
        {value}
      </div>
    </div>
  );
}
