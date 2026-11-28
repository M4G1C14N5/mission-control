"use client";

import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  CircleDot,
  Clock,
  ExternalLink,
  FileWarning,
  Folder,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Globe,
  Info,
  Lock,
  Search,
  UploadCloud,
  X,
} from "lucide-react";
import { formatAge, formatEasternTime, EASTERN_TIME_ZONE } from "@/components/agent-board";

export interface SerializedProject {
  id: string;
  name: string;
  path: string;
  description: string | null;
  status: string | null;
  coolifyUuid: string | null;
  hasGit: boolean;
  branch: string | null;
  lastCommitAt: string | null;
  lastCommitSubject: string | null;
  lastCommitAuthor: string | null;
  dirtyFiles: number | null;
  ahead: number | null;
  behind: number | null;
  repoFullName: string | null;
  repoUrl: string | null;
  repoPrivate: boolean | null;
  defaultBranch: string | null;
  lastPushAt: string | null;
  openPrs: number | null;
  openIssues: number | null;
  observedAt: string;
}

type FilterKey = "all" | "attention" | "github" | "local";

function sanitizeCopy(text: string | null | undefined): string | null {
  if (!text) return null;
  const cleaned = text.replace(/\s*[—–]\s*/g, " - ").trim();
  return cleaned || null;
}

function isPlaceholderText(text: string | null | undefined): boolean {
  if (!text) return true;
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (/^\[add here\]$/i.test(trimmed)) return true;
  if (/\[add here\]/i.test(trimmed) && /project name:/i.test(trimmed)) return true;
  return false;
}

function getMeaningfulStatus(status: string | null | undefined): string | null {
  if (!status || isPlaceholderText(status)) return null;
  return sanitizeCopy(status);
}

function getMeaningfulDescription(
  description: string | null | undefined
): string | null {
  if (!description || isPlaceholderText(description)) return null;
  return sanitizeCopy(description);
}

function ProjectTime({
  iso,
  nowMs,
  fallback = "none recorded",
  className = "",
}: {
  iso: string | null | undefined;
  nowMs: number;
  fallback?: string;
  className?: string;
}) {
  const relative = formatAge(iso, nowMs);
  const eastern = formatEasternTime(iso);
  if (!iso || !relative || !eastern) {
    return <span className={`text-ink-3 ${className}`}>{fallback}</span>;
  }

  return (
    <time
      dateTime={iso}
      title={`${eastern} (${EASTERN_TIME_ZONE})`}
      className={`decoration-line-strong decoration-dotted underline-offset-2 hover:underline cursor-help tabular-nums ${className}`}
    >
      {relative}
    </time>
  );
}

function StatusPill({ status }: { status: string }) {
  const lower = status.toLowerCase();
  const isRunning = lower.startsWith("running");

  if (isRunning) {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full border border-status-ok-border bg-status-ok-bg px-2 py-0.5 text-xs font-medium text-status-ok-fg"
        title={`Status from summary.md: ${status}`}
      >
        <CheckCircle2 className="h-3 w-3 flex-none" aria-hidden="true" />
        <span>{status}</span>
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border border-status-neutral-border bg-status-neutral-bg px-2 py-0.5 text-xs font-medium text-status-neutral-fg"
      title={`Status from summary.md: ${status}`}
    >
      <Info className="h-3 w-3 flex-none" aria-hidden="true" />
      <span>{status}</span>
    </span>
  );
}

export function ProjectsDirectory({
  projects,
  nowMs,
}: {
  projects: SerializedProject[];
  nowMs: number;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");

  const normalizedQuery = query.trim().toLowerCase();

  const attentionCount = projects.filter(
    (p) => (p.dirtyFiles ?? 0) > 0 || (p.ahead ?? 0) > 0
  ).length;
  const githubCount = projects.filter((p) => Boolean(p.repoUrl)).length;
  const localOnlyCount = projects.filter((p) => !p.repoUrl).length;

  const filtered = projects.filter((p) => {
    if (filter === "attention") {
      if ((p.dirtyFiles ?? 0) <= 0 && (p.ahead ?? 0) <= 0) return false;
    } else if (filter === "github") {
      if (!p.repoUrl) return false;
    } else if (filter === "local") {
      if (p.repoUrl) return false;
    }

    if (!normalizedQuery) return true;

    const haystack = [
      p.name,
      p.description,
      p.status,
      p.repoFullName,
      p.branch,
      p.lastCommitSubject,
      p.lastCommitAuthor,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    return haystack.includes(normalizedQuery);
  });

  const filters: Array<{ key: FilterKey; label: string; count: number }> = [
    { key: "all", label: "All", count: projects.length },
    { key: "attention", label: "Uncommitted / unpushed", count: attentionCount },
    { key: "github", label: "On GitHub", count: githubCount },
    { key: "local", label: "Local only", count: localOnlyCount },
  ];

  return (
    <div className="space-y-5">
      {/* Search and filter controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 rounded-lg border border-line bg-panel p-3.5">
        <div className="relative flex-1 min-w-0">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search projects by name, repo, branch, commit, or description..."
            aria-label="Search projects"
            className="w-full rounded-md border border-line bg-bg pl-9 pr-9 py-2 text-sm text-ink placeholder:text-ink-3 outline-none focus:border-accent focus:ring-1 focus:ring-accent"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search query"
              className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 items-center justify-center rounded-sm text-ink-3 hover:bg-panel-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div
          role="group"
          aria-label="Filter projects"
          className="flex flex-wrap items-center gap-1.5"
        >
          {filters.map((item) => {
            const active = filter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setFilter(item.key)}
                aria-pressed={active}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  active
                    ? "border-accent-border bg-accent-bg text-accent"
                    : "border-line bg-panel-muted/50 text-ink-2 hover:bg-panel-muted hover:text-ink"
                }`}
              >
                <span>{item.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[11px] leading-none tabular-nums ${
                    active
                      ? "bg-panel text-ink"
                      : "bg-panel text-ink-3"
                  }`}
                >
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Results count summary when filtering */}
      {normalizedQuery || filter !== "all" ? (
        <div
          className="flex items-center justify-between text-xs text-ink-2 px-1"
          aria-live="polite"
        >
          <span>
            Showing <strong className="font-semibold text-ink">{filtered.length}</strong>{" "}
            of {projects.length} projects
          </span>
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setFilter("all");
            }}
            className="font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
          >
            Reset filters
          </button>
        </div>
      ) : null}

      {/* Project list */}
      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line bg-panel p-8 text-center space-y-2">
          <div className="text-sm font-medium text-ink">
            No matching projects found
          </div>
          <div className="text-xs text-ink-3">
            Try adjusting your search query or selecting a different filter.
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5">
          {filtered.map((project) => (
            <ProjectCard key={project.id} project={project} nowMs={nowMs} />
          ))}
        </div>
      )}
    </div>
  );
}

function ProjectCard({
  project,
  nowMs,
}: {
  project: SerializedProject;
  nowMs: number;
}) {
  const status = getMeaningfulStatus(project.status);
  const description = getMeaningfulDescription(project.description);
  const commitSubject = sanitizeCopy(project.lastCommitSubject);
  const commitAuthor = sanitizeCopy(project.lastCommitAuthor);

  const dirtyCount = project.dirtyFiles ?? 0;
  const aheadCount = project.ahead ?? 0;
  const behindCount = project.behind ?? 0;
  const hasDirty = dirtyCount > 0;
  const hasAhead = aheadCount > 0;
  const hasBehind = behindCount > 0;

  return (
    <article className="rounded-lg border border-line bg-panel p-4 md:p-5 space-y-3.5 transition-colors hover:border-line-strong">
      {/* Row 1: Project Identity, Status, Quiet Warnings, and GitHub link */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
        <div className="space-y-1.5 min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="grid h-7 w-7 flex-none place-items-center rounded-md border border-line bg-panel-muted text-ink-2"
              aria-hidden="true"
            >
              {project.hasGit ? (
                <FolderGit2 className="h-4 w-4 text-accent" />
              ) : (
                <Folder className="h-4 w-4 text-ink-3" />
              )}
            </span>

            <h2 className="text-base font-semibold text-ink break-words">
              {project.name}
            </h2>

            {status ? <StatusPill status={status} /> : null}

            {!project.hasGit ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-status-neutral-border bg-status-neutral-bg px-2 py-0.5 text-xs font-medium text-status-neutral-fg">
                <span>Local folder (no git)</span>
              </span>
            ) : null}

            {/* Quiet warning: uncommitted files */}
            {hasDirty ? (
              <span
                className="inline-flex items-center gap-1 rounded-full border border-status-warn-border bg-status-warn-bg px-2.5 py-0.5 text-xs font-medium text-status-warn-fg"
                title={`${dirtyCount} uncommitted ${
                  dirtyCount === 1 ? "file" : "files"
                } in working tree`}
              >
                <FileWarning className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
                <span>
                  {dirtyCount} uncommitted {dirtyCount === 1 ? "file" : "files"}
                </span>
              </span>
            ) : null}

            {/* Quiet warning: unpushed commits */}
            {hasAhead ? (
              <span
                className="inline-flex items-center gap-1 rounded-full border border-status-warn-border bg-status-warn-bg px-2.5 py-0.5 text-xs font-medium text-status-warn-fg"
                title={`${aheadCount} unpushed ${
                  aheadCount === 1 ? "commit" : "commits"
                } ahead of upstream`}
              >
                <ArrowUp className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
                <span>
                  {aheadCount} unpushed {aheadCount === 1 ? "commit" : "commits"}
                </span>
              </span>
            ) : null}

            {/* Quiet note if behind upstream */}
            {hasBehind ? (
              <span
                className="inline-flex items-center gap-1 rounded-full border border-status-neutral-border bg-status-neutral-bg px-2 py-0.5 text-xs font-medium text-status-neutral-fg"
                title={`${behindCount} ${
                  behindCount === 1 ? "commit" : "commits"
                } behind last fetched upstream`}
              >
                <ArrowDown className="h-3 w-3 flex-none" aria-hidden="true" />
                <span>{behindCount} behind</span>
              </span>
            ) : null}
          </div>

          {description ? (
            <p className="text-sm text-ink-2 leading-relaxed max-w-4xl break-words">
              {description}
            </p>
          ) : (
            <p className="text-xs text-ink-3">
              No project description in summary.md.
            </p>
          )}
        </div>

        {/* Right side: GitHub Repo Link + Visibility Badge */}
        <div className="flex flex-wrap items-center gap-2 lg:justify-end flex-none">
          {project.repoUrl ? (
            <>
              <a
                href={project.repoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel-muted/60 px-2.5 py-1.5 text-xs font-medium text-ink hover:border-line-strong hover:bg-panel-muted hover:text-accent transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                title={`Open ${project.repoFullName || project.repoUrl} on GitHub (new tab)`}
              >
                <span className="font-mono truncate max-w-[220px] sm:max-w-xs">
                  {project.repoFullName || project.repoUrl}
                </span>
                <ExternalLink
                  className="h-3.5 w-3.5 flex-none text-ink-3"
                  aria-hidden="true"
                />
              </a>

              {project.repoPrivate !== null ? (
                <span
                  className="inline-flex items-center gap-1 rounded-md border border-line bg-panel px-2 py-1 text-xs font-medium text-ink-2"
                  title={
                    project.repoPrivate
                      ? "Private GitHub repository"
                      : "Public GitHub repository"
                  }
                >
                  {project.repoPrivate ? (
                    <>
                      <Lock
                        className="h-3 w-3 flex-none text-ink-3"
                        aria-hidden="true"
                      />
                      <span>Private</span>
                    </>
                  ) : (
                    <>
                      <Globe
                        className="h-3 w-3 flex-none text-ink-3"
                        aria-hidden="true"
                      />
                      <span>Public</span>
                    </>
                  )}
                </span>
              ) : null}
            </>
          ) : project.hasGit ? (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel-muted/40 px-2.5 py-1 text-xs text-ink-3">
              <span>No GitHub remote</span>
            </span>
          ) : null}
        </div>
      </div>

      {/* Row 2: Git & GitHub metadata strip */}
      {project.hasGit ? (
        <div className="rounded-md border border-line bg-panel-muted/40 px-3 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 text-xs">
          {/* Left: Branch & Last Commit */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 min-w-0 flex-1">
            {project.branch ? (
              <span
                className="inline-flex items-center gap-1 rounded-sm border border-line bg-panel px-2 py-0.5 font-mono text-xs font-medium text-ink flex-none"
                title={
                  project.defaultBranch &&
                  project.defaultBranch !== project.branch
                    ? `Current branch: ${project.branch} (default: ${project.defaultBranch})`
                    : `Branch: ${project.branch}`
                }
              >
                <GitBranch
                  className="h-3 w-3 text-accent flex-none"
                  aria-hidden="true"
                />
                <span>{project.branch}</span>
              </span>
            ) : null}

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 text-ink-2">
              <span className="inline-flex items-center gap-1 text-ink-3 flex-none">
                <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Last commit:</span>
              </span>

              {commitSubject ? (
                <span
                  className="font-medium text-ink break-words sm:truncate sm:max-w-md md:max-w-lg"
                  title={commitSubject}
                >
                  {commitSubject}
                </span>
              ) : (
                <span className="text-ink-3">no commits yet</span>
              )}

              {commitAuthor ? (
                <span className="text-ink-3">
                  by <span className="text-ink-2 font-medium">{commitAuthor}</span>
                </span>
              ) : null}

              {project.lastCommitAt ? (
                <span className="text-ink-3">
                  · <ProjectTime iso={project.lastCommitAt} nowMs={nowMs} />
                </span>
              ) : null}
            </div>
          </div>

          {/* Right: Last push, Open PRs & Open Issues (calm neutral tokens) */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-ink-2 flex-none border-t border-line pt-2 lg:border-t-0 lg:pt-0">
            {project.repoUrl ? (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <UploadCloud
                    className="h-3.5 w-3.5 text-ink-3 flex-none"
                    aria-hidden="true"
                  />
                  <span className="text-ink-3">Last push:</span>
                  <ProjectTime
                    iso={project.lastPushAt}
                    nowMs={nowMs}
                    fallback="n/a"
                    className="font-medium text-ink"
                  />
                </span>

                <span
                  className="inline-flex items-center gap-1 text-ink-2 tabular-nums"
                  title="Open pull requests on GitHub"
                >
                  <GitPullRequest
                    className="h-3.5 w-3.5 text-ink-3 flex-none"
                    aria-hidden="true"
                  />
                  <span className="font-medium text-ink">
                    {project.openPrs ?? 0}
                  </span>
                  <span className="text-ink-3">
                    {project.openPrs === 1 ? "PR" : "PRs"}
                  </span>
                </span>

                <span
                  className="inline-flex items-center gap-1 text-ink-2 tabular-nums"
                  title="Open issues on GitHub"
                >
                  <CircleDot
                    className="h-3.5 w-3.5 text-ink-3 flex-none"
                    aria-hidden="true"
                  />
                  <span className="font-medium text-ink">
                    {project.openIssues ?? 0}
                  </span>
                  <span className="text-ink-3">
                    {project.openIssues === 1 ? "issue" : "issues"}
                  </span>
                </span>
              </>
            ) : null}

            {!hasDirty && !hasAhead ? (
              <span className="inline-flex items-center gap-1 text-ink-3">
                <CheckCircle2
                  className="h-3.5 w-3.5 text-accent flex-none"
                  aria-hidden="true"
                />
                <span>Clean tree</span>
              </span>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="rounded-md border border-dashed border-line bg-panel-muted/30 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
          <span className="font-mono break-all">{project.path}</span>
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
            <span>
              Observed <ProjectTime iso={project.observedAt} nowMs={nowMs} />
            </span>
          </span>
        </div>
      )}
    </article>
  );
}
