import { AutoRefresh } from "@/components/AutoRefresh";
import { ProjectsView, type ProjectRow } from "@/components/projects-view";
import { EASTERN_TIME_ZONE, formatAge } from "@/components/agent-board";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const WEEK = 7 * 24 * 3600 * 1000;
const changed = new Intl.DateTimeFormat("en-US", { timeZone: EASTERN_TIME_ZONE, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const plain = (s: string | null) => (s ?? "").replace(/\s*[—–]\s*/g, ", ").replace(/[*`]/g, "").trim();

// The folders the projects collector found on the agent box, and their GitHub repositories.
export default async function ProjectsPage() {
  const nowMs = new Date().getTime();
  const found = await prisma.project.findMany().catch((error) => { console.error("[projects] could not read them:", error); return []; });
  const rows: ProjectRow[] = found
    .map((p) => {
      const at = Math.max(p.lastCommitAt?.getTime() ?? 0, p.lastPushAt?.getTime() ?? 0);
      const files = p.dirtyFiles ?? 0;
      const ahead = p.ahead ?? 0;
      const age = at ? formatAge(new Date(at), nowMs) ?? "" : "";
      const why = [
        ...(files ? [`${many(files, "file")} changed but not committed`] : []),
        ...(ahead ? [`${many(ahead, "commit")} not pushed`] : []),
        ...(!p.repoUrl ? [p.hasGit ? "No GitHub repository" : "Not in git"] : []),
      ];
      return {
        at,
        id: p.id,
        name: p.name,
        about: plain(p.description),
        group: why.length ? "unsaved" as const : at > nowMs - WEEK ? "week" as const : "quiet" as const,
        state: files ? `${many(files, "file")} not saved` : ahead ? `${many(ahead, "commit")} not pushed` : !p.repoUrl ? (p.hasGit ? "No repository" : "Not in git") : age || "No changes yet",
        unsaved: why,
        change: p.lastCommitSubject ? { text: plain(p.lastCommitSubject), by: [p.lastCommitAuthor, p.lastCommitAt ? changed.format(p.lastCommitAt) : null].filter(Boolean).join(", ") } : null,
        branch: p.branch,
        behind: p.behind ?? 0,
        prs: p.openPrs ?? 0,
        issues: p.openIssues ?? 0,
        privateRepo: p.repoPrivate,
        repo: p.repoFullName,
        url: p.repoUrl && /^https:\/\//.test(p.repoUrl) ? p.repoUrl : null,
        path: p.path,
      };
    })
    .sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
  const seen = Math.max(0, ...found.map((p) => p.observedAt.getTime()));
  const old = seen && nowMs - seen > 15 * 60 * 1000 ? formatAge(new Date(seen), nowMs) : null;
  return (
    <div data-fit className="flex min-h-0 flex-1 flex-col">
      <AutoRefresh interval={30000} />
      {old ? <p className="flex-none bg-you px-4 py-2.5 text-you-ink md:px-6">Nothing has looked at these folders since {old}, so this may be out of date.</p> : null}
      <ProjectsView projects={rows} />
    </div>
  );
}
