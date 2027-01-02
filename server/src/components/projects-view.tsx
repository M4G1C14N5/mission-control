"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";

export type ProjectRow = {
  id: string; name: string; about: string; group: "unsaved" | "week" | "quiet"; state: string; unsaved: string[];
  change: { text: string; by: string } | null; branch: string | null; behind: number; prs: number; issues: number;
  privateRepo: boolean | null; repo: string | null; url: string | null; path: string;
};
const GROUPS = [["unsaved", "Not on GitHub yet"], ["week", "Changed this week"], ["quiet", "Quiet"]] as const;
const ring = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent";
const pad = "px-4 md:px-6";

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 border-t border-line py-2.5"><dt className="text-ink-2">{name}</dt><dd className="font-medium break-words">{children}</dd></div>;
}

// The list, and the chosen project beside it. On a phone the project covers the list; going back closes it.
export function ProjectsView({ projects }: { projects: ProjectRow[] }) {
  const [q, setQ] = useState("");
  const asked = useSearchParams().get("project");
  const find = q.trim().toLowerCase();
  const list = projects.filter((p) => !find || `${p.name} ${p.about} ${p.repo ?? ""} ${p.change?.text ?? ""}`.toLowerCase().includes(find));
  const groups = GROUPS.map(([id, label]) => ({ id, label, rows: list.filter((p) => p.group === id) })).filter((g) => g.rows.length);
  const p = projects.find((x) => x.id === asked) ?? groups[0]?.rows[0];
  if (!projects.length) {
    return (
      <div className={`${pad} py-10`}>
        <h1 className="text-2xl font-bold tracking-tight">Projects</h1>
        <p className="mt-2 max-w-prose text-ink-2">None yet. The projects collector looks for them on your agent box every 5 minutes, in the folder set as MC_WORKSPACE_DIR.</p>
      </div>
    );
  }
  return (
    <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] md:grid-cols-[minmax(0,1.5fr)_minmax(20rem,1fr)]">
      <div className={`relative min-h-0 overflow-y-auto pb-5 [scrollbar-width:thin] ${asked && p ? "max-md:hidden" : ""}`}>
        <div className={`flex flex-wrap items-center justify-between gap-3 pt-4.5 pb-3.5 ${pad}`}>
          <h1 className="text-[1.75rem] leading-tight font-bold tracking-tight">Projects</h1>
          <div className="relative w-full md:w-64">
            <Search className="pointer-events-none absolute top-3 left-3 h-5 w-5 text-ink-3" aria-hidden="true" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a project" placeholder="Find a project" className={`min-h-11 w-full rounded-lg border border-line-strong bg-bg pr-3 pl-10 text-base placeholder:text-ink-3 ${ring}`} />
          </div>
        </div>
        {groups.map((g) => (
          <section key={g.id} aria-labelledby={`g-${g.id}`}>
            <h2 id={`g-${g.id}`} className={`sticky top-0 z-[1] flex justify-between border-b border-line bg-bg pt-5 pb-2 text-lg font-bold ${pad}`}>{g.label}<span className="font-normal tabular-nums">{g.rows.length}</span></h2>
            <ul>
              {g.rows.map((x) => (
                <li key={x.id}>
                  <Link href={`/projects?project=${encodeURIComponent(x.id)}`} replace={Boolean(asked)} scroll={false} prefetch={false} aria-current={x === p ? "true" : undefined} className={`grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-line py-2.5 md:grid-cols-[minmax(0,1fr)_11rem] md:gap-5 ${pad} ${ring} ${x === p ? "md:bg-done" : ""} hover:bg-field`}>
                    <span className="min-w-0"><b className="block truncate font-semibold">{x.name}</b>{x.about ? <span className="block truncate text-sm text-ink-2">{x.about}</span> : null}</span>
                    <span className="max-w-36 text-right text-sm text-ink-2 md:max-w-none">{x.state}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {list.length ? null : <p className={`py-3 ${pad}`}>No project matches that.</p>}
      </div>
      {p ? (
        <aside aria-label="Project" className={`relative min-h-0 overflow-y-auto bg-field px-4 pt-2 pb-8 [scrollbar-width:thin] md:px-7 md:pt-6.5 ${asked ? "" : "max-md:hidden"}`}>
          <Link href="/projects" scroll={false} className={`inline-flex min-h-11 items-center gap-1 rounded-sm font-semibold underline underline-offset-4 md:hidden ${ring}`}><ChevronLeft className="h-5 w-5" aria-hidden="true" />All projects</Link>
          <h2 className="text-[1.75rem] leading-tight font-bold tracking-tight break-words">{p.name}</h2>
          {p.about ? <p className="mt-2 max-w-prose text-ink-2">{p.about}</p> : null}
          {p.unsaved.length ? <div className="mt-4 rounded-xl bg-you px-4 py-3 text-you-ink"><b className="block font-semibold">Only on your box</b>{p.unsaved.join(". ")}.</div> : null}
          <dl className="mt-4">
            {p.change ? <Fact name="Last change">{p.change.text}<span className="block text-sm font-normal text-ink-2">{p.change.by}</span></Fact> : null}
            {p.branch ? <Fact name="Branch">{p.branch}{p.behind ? <span className="block text-sm font-normal text-ink-2">{p.behind} behind GitHub</span> : null}</Fact> : null}
            {p.repo ? <><Fact name="Pull requests">{p.prs ? `${p.prs} open` : "None open"}</Fact><Fact name="Issues">{p.issues ? `${p.issues} open` : "None open"}</Fact></> : null}
            {p.privateRepo === null ? null : <Fact name="Who can see it">{p.privateRepo ? "Only people you invite (private)" : "Everyone (public)"}</Fact>}
            <Fact name="Folder"><span className="break-all">{p.path}</span></Fact>
          </dl>
          {p.url ? <a href={p.url} target="_blank" rel="noreferrer" className="mt-4 inline-flex min-h-11 items-center gap-1 rounded-lg bg-accent px-4 font-semibold text-panel hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">Open on GitHub<ChevronRight className="h-4 w-4" aria-hidden="true" /></a> : null}
        </aside>
      ) : null}
    </div>
  );
}
