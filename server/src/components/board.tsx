"use client";

import { useEffect, useState, useTransition, type DragEvent } from "react";
import Link, { useLinkStatus } from "next/link";
import { MessageSquare } from "lucide-react";
import { decideTaskAction, editTaskAction, stopTaskAction, type TaskActionState } from "@/app/missions/actions";
import { TONES } from "@/components/board-tones";
import { AgentPicture } from "@/components/robots";
import type { BoardAgent, BoardCard, LogRow } from "@/lib/board-data";
import type { Column } from "@/lib/board";

const COLUMNS: { id: Column; name: string; field: string; empty: string }[] = [
  { id: "idea", name: "Ideas", field: "bg-field", empty: "No ideas yet." },
  { id: "you", name: "Needs you", field: "bg-you", empty: "Nothing is waiting for you." },
  { id: "next", name: "Up next", field: "bg-field", empty: "Nothing is queued." },
  { id: "run", name: "Working", field: "bg-run", empty: "Nobody is working on a task." },
  { id: "done", name: "Done today", field: "bg-done", empty: "Nothing finished yet." },
];
const LOG_KINDS = [["all", "All"], ["done", "Finished"], ["warn", "Warnings"], ["error", "Errors"], ["action", "Actions"]] as const;
const LOG_COLORS: Record<LogRow["kind"], string> = { done: "text-[#6ee7b7]", warn: "text-[#ffd666]", error: "text-[#ffa28f]", action: "text-[#a5d4ff]", "": "" };
const ring = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const button = `inline-flex min-h-11 items-center justify-center rounded-lg px-3.5 font-semibold disabled:opacity-50 ${ring}`;

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};
type Toast = { text: string; undo?: { label: string; run: () => Promise<TaskActionState> } };

export function Board({ agents, cards, log, showIdeas, trouble }: { agents: BoardAgent[]; cards: BoardCard[]; log: LogRow[]; showIdeas: boolean; trouble: number }) {
  const count = (c: Column) => cards.filter((t) => t.column === c).length;
  const [who, setWho] = useState<string | null>(null);
  const [ideas, setIdeas] = useState(showIdeas);
  const [tab, setTab] = useState<Column>(showIdeas ? "idea" : count("you") ? "you" : count("run") ? "run" : "next");
  const [kind, setKind] = useState<(typeof LOG_KINDS)[number][0]>("all");
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [busy, start] = useTransition();
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 9000);
    return () => clearTimeout(t);
  }, [toast]);

  const act = (run: () => Promise<TaskActionState>, ok: Toast) =>
    start(async () => {
      const res = await run().catch(() => null);
      setToast(res?.ok ? ok : { text: res?.message ?? "That didn't work. Try again." });
    });
  const nameOf = (id: string | null) => agents.find((a) => a.id === id)?.name ?? id ?? "nobody";
  const decide = (card: BoardCard, approve: boolean) =>
    act(() => decideTaskAction(null, form({ taskId: card.id, decision: approve ? "approve" : "reject" })), {
      text: approve ? (card.agentId ? `Approved. ${nameOf(card.agentId)} starts soon.` : "Approved.") : "Rejected.",
      undo: approve && !card.idea ? { label: "Stop it", run: () => stopTaskAction(null, form({ taskId: card.id })) } : undefined,
    });
  const give = (card: BoardCard, agentId: string) => {
    if (card.agentId === agentId) return;
    const back = { taskId: card.id, agentId: card.agentId ?? "", harness: card.harness ?? "", model: card.model ?? "" };
    act(() => editTaskAction(null, form({ taskId: card.id, agentId })), {
      text: `Given to ${nameOf(agentId)}.${card.needsOk ? " It still needs your OK." : ""}`,
      undo: { label: "Undo", run: () => editTaskAction(null, form(back)) },
    });
  };

  const dragged = cards.find((c) => c.id === drag);
  const zone = (id: string, allowed: boolean, drop: (c: BoardCard) => void) =>
    dragged && allowed
      ? {
          onDragOver: (e: DragEvent) => { e.preventDefault(); setOver(id); },
          onDragLeave: (e: DragEvent<HTMLElement>) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); },
          onDrop: (e: DragEvent) => { e.preventDefault(); setOver(null); setDrag(null); drop(dragged); },
        }
      : {};

  const shown = cards.filter((c) => !who || c.agentId === who);
  const rows = log.filter((l) => (!who || l.agentId === who) && (kind === "all" || l.kind === kind));
  const me = agents.find((a) => a.id === who);
  // Whoever needs the owner comes first, then who is working: on a phone only two fit.
  const order: BoardAgent["tone"][] = ["you", "run", "bad", ""];
  const team = agents.filter((a) => a.ai).sort((a, b) => order.indexOf(a.tone) - order.indexOf(b.tone));
  const wide = ideas || tab === "idea";

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] xl:grid-cols-[17.5rem_minmax(0,1fr)]">
      <aside aria-label="Agents" className="px-2 py-2 xl:border-r xl:border-line xl:px-3 xl:py-4">
        <div className="hidden min-h-11 items-center justify-between px-2 xl:flex">
          <h2 className="text-lg font-semibold">Agents</h2>
          {who ? <button type="button" onClick={() => setWho(null)} className={`min-h-11 rounded-md text-sm font-semibold text-accent hover:underline ${ring}`}>Show all</button> : null}
        </div>
        <ul className="flex gap-1 overflow-x-auto p-1 [scrollbar-width:thin] xl:flex-col xl:overflow-visible xl:p-0">
          {team.map((a) => (
            <li key={a.id} className="w-52 flex-none xl:w-auto">
              <button
                type="button"
                aria-pressed={who === a.id}
                onClick={() => setWho(who === a.id ? null : a.id)}
                {...zone(`agent:${a.id}`, true, (c) => give(c, a.id))}
                className={`grid w-full grid-cols-[3.25rem_minmax(0,1fr)] items-center gap-3 rounded-xl p-2 text-left ${ring} ${who === a.id ? "bg-done" : "hover:bg-field"} ${over === `agent:${a.id}` ? "outline-3 outline-dashed outline-accent" : ""}`}
              >
                <AgentPicture picture={a.picture} name={a.name} className="pointer-events-none w-13" />
                <span className="pointer-events-none min-w-0">
                  <span className="flex items-baseline justify-between gap-2 font-semibold leading-tight">
                    <span className="truncate">{a.name}</span>
                    {a.next ? <span className="flex-none text-sm font-medium text-ink-2">{a.next} next</span> : null}
                  </span>
                  <span className={`mt-0.5 line-clamp-2 block text-sm leading-snug break-words ${TONES[a.tone]}`}>{a.line}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <div className="flex min-w-0 flex-col">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 px-4 py-2.5 md:px-5">
          <h1 className="min-w-0 flex-1 basis-60 text-xl font-semibold tracking-tight break-words">
            {me ? `${me.name}${me.role ? `, ${me.role}` : ""}` : `${count("run")} working, ${count("you")} waiting for you`}
          </h1>
          {me ? <Link href={`/agents/${encodeURIComponent(me.id)}`} className={`${button} bg-field hover:bg-field-hover`}>Open profile</Link>
            : trouble ? <Link href="/agents" className={`flex min-h-11 items-center rounded-md font-medium text-bad hover:underline ${ring}`}>{trouble === 1 ? "1 agent can't start" : `${trouble} agents can't start`}</Link> : null}
        </div>

        <div role="group" aria-label="Column" className="sticky top-0 z-10 flex overflow-x-auto bg-bg [scrollbar-width:none] md:hidden">
          {COLUMNS.map((c) => (
            <button key={c.id} type="button" aria-pressed={tab === c.id} onClick={() => setTab(c.id)} className={`min-h-12 flex-auto px-3 font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${tab === c.id ? `${c.field} text-ink` : "text-ink-2"}`}>
              {c.name} {shown.filter((t) => t.column === c.id).length}
            </button>
          ))}
        </div>

        <div className={`flex flex-auto md:grid md:min-h-[27rem] ${wide ? "md:grid-cols-5" : "md:grid-cols-[3.25rem_repeat(4,minmax(0,1fr))]"}`}>
          {COLUMNS.map((c) => {
            const list = shown.filter((t) => t.column === c.id);
            const folded = c.id === "idea" && !wide;
            if (folded) {
              return (
                <button key={c.id} type="button" onClick={() => setIdeas(true)} aria-label={`Show ${list.length} ideas`} className="hidden justify-center border-t border-line pt-5 text-lg font-bold hover:bg-field focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent md:flex">
                  <span className="[writing-mode:vertical-rl]">Ideas {list.length}</span>
                </button>
              );
            }
            const canDrop = c.id === "next" && Boolean(dragged?.needsOk);
            return (
              <section
                key={c.id}
                aria-label={c.name}
                {...zone(`col:${c.id}`, canDrop, (card) => decide(card, true))}
                className={`min-h-64 min-w-0 flex-1 px-4 pt-4 pb-8 md:block md:px-3.5 ${tab === c.id ? "block" : "hidden"} ${c.id === "you" && !list.length ? "bg-field" : c.field} ${over === `col:${c.id}` ? "outline-4 -outline-offset-4 outline-ink" : ""}`}
              >
                <h2 className="mb-3.5 hidden items-baseline justify-between text-xl leading-tight font-bold md:flex">
                  {c.name}
                  <span className="text-lg font-normal tabular-nums">{list.length}</span>
                </h2>
                <ul className="space-y-2.5">
                  {list.map((card) => (
                    <Card
                      key={card.id}
                      card={card}
                      agent={agents.find((a) => a.id === card.agentId)}
                      busy={busy}
                      onDecide={(ok) => decide(card, ok)}
                      onDrag={(on) => { setDrag(on ? card.id : null); if (!on) setOver(null); }}
                    />
                  ))}
                </ul>
                {list.length ? null : <p className="text-ink-2">{c.empty}</p>}
                {c.id === "idea" ? <button type="button" onClick={() => { setIdeas(false); if (tab === "idea") setTab("next"); }} className={`mt-1 hidden min-h-11 rounded-md font-semibold underline underline-offset-4 md:block ${ring}`}>Fold ideas away</button> : null}
                {c.id === "done" ? <Link href="/missions" className={`mt-1 inline-flex min-h-11 items-center rounded-md font-semibold underline underline-offset-4 ${ring}`}>All tasks</Link> : null}
              </section>
            );
          })}
        </div>

        <section aria-label="Activity" className="bg-log text-[#e4f2ec]">
          <div className="flex flex-wrap items-center gap-1 px-4 py-1.5 md:px-5">
            <h2 className="mr-auto basis-full pt-2 text-lg font-semibold md:basis-auto md:pt-0">Activity{me ? ` of ${me.name}` : ""}</h2>
            {LOG_KINDS.map(([k, label]) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={`min-h-11 rounded-lg px-2.5 text-[0.95rem] focus-visible:outline-2 focus-visible:outline-[#34d399] md:px-3 ${kind === k ? "bg-[#34d399] font-semibold text-[#05261b]" : "text-[#a9cdbf] hover:text-white"}`}>{label}</button>
            ))}
          </div>
          <ul tabIndex={0} aria-label="Activity log" className="h-52 overflow-y-auto px-4 pb-4 font-mono text-sm leading-relaxed [scrollbar-width:thin] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#34d399] md:px-5">
            {rows.map((l) => (
              <li key={l.id} className="grid grid-cols-[3.4rem_4.5rem_minmax(0,1fr)] gap-2.5 py-0.5 md:grid-cols-[3.6rem_6rem_minmax(0,1fr)]">
                <span className="text-[#8fb5a6]">{l.time}</span>
                <b className="truncate font-semibold">{l.who}</b>
                <span className={`break-words ${LOG_COLORS[l.kind]}`}>
                  {l.taskId ? <Link href={`/?task=${encodeURIComponent(l.taskId)}`} scroll={false} prefetch={false} className="hover:underline focus-visible:outline-2 focus-visible:outline-[#34d399]">{l.text}</Link> : l.text}
                </span>
              </li>
            ))}
            {rows.length ? null : <li>Nothing to show yet.</li>}
          </ul>
        </section>
      </div>

      <div role="status" className="pointer-events-none fixed inset-x-4 bottom-4 z-30 flex justify-center">
        {toast ? (
          <p className="pointer-events-auto flex min-h-12 items-center gap-4 rounded-xl bg-accent px-4 text-panel">
            <span>{toast.text}</span>
            {toast.undo ? (
              <button type="button" disabled={busy} onClick={() => act(toast.undo!.run, { text: toast.undo!.label === "Undo" ? "Undone." : "Stopped. You find it under All tasks." })} className="min-h-11 font-bold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-panel">{toast.undo.label}</button>
            ) : null}
          </p>
        ) : null}
      </div>
    </div>
  );
}

// Dims the card while its task is being fetched.
function CardTitle({ card }: { card: BoardCard }) {
  const { pending } = useLinkStatus();
  return (
    <span className={pending ? "opacity-50" : undefined}>
      {card.high ? <span className="text-bad">High </span> : null}
      {card.title}
    </span>
  );
}

function Card({ card, agent, busy, onDecide, onDrag }: { card: BoardCard; agent?: BoardAgent; busy: boolean; onDecide: (approve: boolean) => void; onDrag: (on: boolean) => void }) {
  return (
    <li
      draggable={card.draggable}
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", card.title); e.dataTransfer.effectAllowed = "move"; onDrag(true); }}
      onDragEnd={() => onDrag(false)}
      className={`rounded-xl bg-card p-3 ${card.draggable ? "cursor-grab active:cursor-grabbing" : ""}`}
    >
      <div className="flex gap-3">
        <div className="min-w-0 flex-1">
          <Link href={`/?task=${encodeURIComponent(card.id)}`} scroll={false} prefetch={false} draggable={false} className={`rounded-sm leading-snug font-semibold break-words underline-offset-4 hover:underline ${ring}`}>
            <CardTitle card={card} />
          </Link>
          <p className="mt-1 text-sm leading-snug text-ink-2 break-words">
            {card.line}
            {card.messages ? (
              <span className="ml-2 inline-flex items-center gap-1 align-middle whitespace-nowrap">
                <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                {card.messages}
                <span className="sr-only"> messages</span>
              </span>
            ) : null}
          </p>
        </div>
        <AgentPicture picture={agent?.picture} name={agent?.name ?? card.agentId} className="w-10 self-start" />
      </div>
      {card.needsOk ? (
        <div className="mt-2.5 flex gap-2">
          <button type="button" disabled={busy} aria-label={`Approve: ${card.title}`} onClick={() => onDecide(true)} className={`${button} flex-1 bg-accent text-panel hover:bg-accent-hover`}>Approve</button>
          <button type="button" disabled={busy} aria-label={`Reject: ${card.title}`} onClick={() => onDecide(false)} className={`${button} flex-1 bg-field text-ink hover:bg-field-hover`}>Reject</button>
        </div>
      ) : card.asks ? (
        <Link href={`/?task=${encodeURIComponent(card.id)}`} scroll={false} prefetch={false} aria-label={`Answer: ${card.title}`} className={`${button} mt-2.5 w-full bg-accent text-panel hover:bg-accent-hover`}>Answer</Link>
      ) : null}
    </li>
  );
}
