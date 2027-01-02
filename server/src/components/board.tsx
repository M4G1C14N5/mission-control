"use client";

import { useEffect, useState, useTransition, type DragEvent } from "react";
import { asOwner } from "@/components/owner-sign-in";
import Link, { useLinkStatus } from "next/link";
import { MessageSquare } from "lucide-react";
import { decideTaskAction, editTaskAction, stopTaskAction, type TaskActionState } from "@/app/missions/actions";
import { Activity } from "@/components/activity";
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
  const [ideas, setIdeas] = useState(showIdeas);
  const [tab, setTab] = useState<Column>(showIdeas ? "idea" : count("you") ? "you" : count("run") ? "run" : "next");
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
      const res = await asOwner(run).catch(() => null);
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

  // Whoever needs the owner comes first, then who is working: on a phone only two fit.
  const order: BoardAgent["tone"][] = ["you", "run", "ok", "off"];
  const team = agents.filter((a) => a.ai).sort((a, b) => order.indexOf(a.tone) - order.indexOf(b.tone));
  const wide = ideas || tab === "idea";

  return (
    <div data-fit className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[9.5rem_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
      <aside aria-label="Agents" className="px-2 py-1 lg:overflow-y-auto lg:border-r lg:border-line lg:px-1.5 lg:py-3 lg:[scrollbar-width:thin]">
        <h2 className="hidden px-1.5 pb-1.5 font-semibold lg:block">Agents</h2>
        <ul className="flex gap-1 overflow-x-auto p-0.5 [scrollbar-width:none] lg:flex-col lg:overflow-visible lg:p-0">
          {team.map((a) => (
            <li key={a.id} className="w-40 flex-none lg:w-auto">
              <Link
                href={`/?agent=${encodeURIComponent(a.id)}`}
                scroll={false}
                prefetch={false}
                draggable={false}
                {...zone(`agent:${a.id}`, true, (c) => give(c, a.id))}
                className={`grid w-full grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-2 rounded-xl p-1.5 hover:bg-field ${ring} ${over === `agent:${a.id}` ? "outline-3 outline-dashed outline-accent" : ""}`}
              >
                <AgentPicture picture={a.picture} name={a.name} className="pointer-events-none w-10" />
                <span className="pointer-events-none min-w-0">
                  <span className="block truncate text-[0.95rem] leading-tight font-semibold">{a.name}</span>
                  <span className={`mt-0.5 ${TONES[a.tone]}`}>{a.line}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-col">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 px-4 py-2.5 md:px-5">
          <h1 className="min-w-0 flex-1 basis-60 text-xl font-semibold tracking-tight break-words">
            {count("run")} in progress, {count("you")} waiting for you
          </h1>
          {trouble ? <Link href="/agents" className={`flex min-h-11 items-center rounded-md font-medium text-bad hover:underline ${ring}`}>{trouble === 1 ? "1 agent can't start" : `${trouble} agents can't start`}</Link> : null}
        </div>

        <div role="group" aria-label="Column" className="flex flex-none overflow-x-auto bg-bg [scrollbar-width:none] md:hidden">
          {COLUMNS.map((c) => (
            <button key={c.id} type="button" aria-pressed={tab === c.id} onClick={() => setTab(c.id)} className={`min-h-12 flex-auto px-3 font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${tab === c.id ? `${c.field} text-ink` : "text-ink-2"}`}>
              {c.name} {cards.filter((t) => t.column === c.id).length}
            </button>
          ))}
        </div>

        <div className={`flex min-h-0 flex-1 md:grid md:grid-rows-[minmax(0,1fr)] ${wide ? "md:grid-cols-5" : "md:grid-cols-[3.25rem_repeat(4,minmax(0,1fr))]"}`}>
          {COLUMNS.map((c) => {
            const list = cards.filter((t) => t.column === c.id);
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
                className={`min-h-0 min-w-0 flex-1 flex-col pt-3.5 md:flex ${tab === c.id ? "flex" : "hidden"} ${c.id === "you" && !list.length ? "bg-field" : c.field} ${over === `col:${c.id}` ? "outline-4 -outline-offset-4 outline-ink" : ""}`}
              >
                <h2 className="mb-3 hidden flex-none items-baseline px-3.5 justify-between text-xl leading-tight font-bold md:flex">
                  {c.name}
                  <span className="text-lg font-normal tabular-nums">{list.length}</span>
                </h2>
                <div tabIndex={0} role="group" aria-label={`${c.name}, tasks`} className="relative min-h-0 flex-1 overflow-y-auto px-4 pb-4 [scrollbar-width:thin] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent md:px-3.5">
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
                </div>
              </section>
            );
          })}
        </div>

        <Activity rows={log} />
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
