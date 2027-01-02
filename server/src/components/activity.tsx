"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ChevronDown, X } from "lucide-react";
import type { LogRow } from "@/lib/board-data";

const KINDS = [["all", "All"], ["told", "Notified"], ["done", "Finished"], ["ask", "Questions"], ["bad", "Problems"], ["action", "Actions"]] as const;
type Kind = (typeof KINDS)[number][0];
const COLORS: Record<LogRow["kind"], string> = { done: "text-[#6ee7b7]", told: "text-white", ask: "text-[#ffd666]", warn: "text-[#ffd666]", error: "text-[#ffa28f]", action: "text-[#a5d4ff]", tool: "text-[#a5d4ff]", "": "" };
const ring = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#34d399]";

// Folded or open is remembered on this device.
const KEY = "mc-activity";
const listeners = new Set<() => void>();
const store = {
  get: () => { try { return localStorage.getItem(KEY) === "folded"; } catch { return false; } },
  set: (folded: boolean) => { try { localStorage.setItem(KEY, folded ? "folded" : "open"); } catch { /* private window */ } listeners.forEach((l) => l()); },
  on: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
};

/**
 * The activity log under the board and under an agent. On a wide screen it folds to one line; on a
 * phone it is that line, and opens over the whole screen. `own` leaves out the agent's name.
 */
export function Activity({ rows, own = false }: { rows: LogRow[]; own?: boolean }) {
  const folded = useSyncExternalStore(store.on, store.get, () => false);
  const [full, setFull] = useState(false);
  const [kind, setKind] = useState<Kind>("all");
  useEffect(() => {
    if (!full) return;
    // Esc closes the log only, not the panel it is in.
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setFull(false); } };
    document.addEventListener("keydown", esc, true);
    return () => document.removeEventListener("keydown", esc, true);
  }, [full]);
  // Every tool an agent uses would bury the rest on the board: there they are under Actions.
  const shown = rows.filter((r) => kind === "all" ? own || r.kind !== "tool" : kind === "bad" ? r.kind === "warn" || r.kind === "error" : kind === "action" ? r.kind === "action" || r.kind === "tool" : r.kind === kind);
  const last = rows.find((r) => own || r.kind !== "tool");
  const list = folded ? "md:hidden" : "md:flex";
  const toggle = `min-h-11 items-center gap-2 rounded-lg px-2 text-lg font-semibold hover:bg-white/10 ${ring}`;
  return (
    <section aria-label="Activity" className={`flex flex-none flex-col bg-log text-[#e4f2ec] ${full ? "max-md:fixed max-md:inset-0 max-md:z-40" : ""} ${folded ? "" : "md:h-[min(16rem,34dvh)]"}`}>
      <div className={`flex min-h-13 flex-none items-center gap-x-1 px-2 md:px-3 ${full ? "max-md:flex-wrap max-md:pt-2" : ""}`}>
        <h2 className={`flex-none ${full ? "max-md:basis-full" : ""}`}>
          <button type="button" aria-expanded={!folded} onClick={() => store.set(!folded)} className={`hidden md:flex ${toggle}`}>
            Activity<ChevronDown className={`h-5 w-5 transition-transform ${folded ? "rotate-180" : ""}`} aria-hidden="true" />
          </button>
          <button type="button" aria-expanded={full} onClick={() => setFull(!full)} className={`flex md:hidden ${toggle} ${full ? "w-full justify-between" : ""}`}>
            Activity{full ? <X className="h-6 w-6" aria-label="Close" /> : <ChevronDown className="h-5 w-5 rotate-180" aria-hidden="true" />}
          </button>
        </h2>
        {last ? <p className={`min-w-0 flex-1 truncate px-2 font-mono text-sm text-[#a9cdbf] ${full ? "max-md:hidden" : ""} ${folded ? "" : "md:hidden"}`}>{last.time} {own || !last.who ? "" : `${last.who}: `}{last.text}</p> : null}
        <div role="group" aria-label="Show" className={`ml-auto min-w-0 overflow-x-auto [scrollbar-width:none] ${full ? "flex max-md:ml-0" : "hidden"} ${list}`}>
          {KINDS.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={`min-h-11 flex-none rounded-lg px-2.5 text-[0.95rem] ${ring} ${kind === k ? "bg-[#34d399] font-semibold text-[#05261b]" : "text-[#a9cdbf] hover:text-white"}`}>{label}</button>
          ))}
        </div>
      </div>
      <ul tabIndex={0} aria-label="Activity log" className={`relative min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-3 font-mono text-sm leading-relaxed [scrollbar-color:#ffffff44_transparent] [scrollbar-width:thin] md:px-5 ${ring} ${full ? "flex" : "hidden"} ${list}`}>
        {shown.map((l) => (
          <li key={l.id} className={`grid flex-none gap-x-2.5 py-0.5 max-md:border-b max-md:border-white/10 max-md:py-1.5 ${own ? "grid-cols-[3.4rem_minmax(0,1fr)]" : "grid-cols-[3.4rem_minmax(0,1fr)] md:grid-cols-[3.4rem_6rem_minmax(0,1fr)]"}`}>
            <span className="text-[#8fb5a6]">{l.time}</span>
            {own ? null : <b className="truncate font-semibold">{l.who}</b>}
            <span className={`break-words ${COLORS[l.kind]} ${own ? "" : "max-md:col-span-2"}`}>
              {l.taskId ? <Link href={`/?task=${encodeURIComponent(l.taskId)}`} scroll={false} prefetch={false} onClick={() => setFull(false)} className={`hover:underline ${ring}`}>{l.text}</Link> : l.text}
            </span>
          </li>
        ))}
        {shown.length ? null : <li className="text-[#a9cdbf]">Nothing to show yet.</li>}
      </ul>
    </section>
  );
}
