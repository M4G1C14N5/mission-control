"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { AgentPicture } from "@/components/robots";
import type { Picture } from "@/lib/board";
import type { Bar, ModelRow, Range } from "@/lib/usage-page";

const ring = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const short = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e7 ? `${Math.round(n / 1e6)}M` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n)));
const num = new Intl.NumberFormat("en-US");

// Tokens over time in one colour, and who used them. Choosing an agent shows only its bars.
export function UsageChart({ ranges, agents }: { ranges: Record<Range, { bars: Bar[]; models: ModelRow[] }>; agents: { id: string; name: string; picture: Picture | null }[] }) {
  const [range, setRange] = useState<Range>("7 days");
  const [who, setWho] = useState<string | null>(null);
  const { bars, models } = ranges[range];
  const values = bars.map((b) => (who ? b.byAgent[who] ?? 0 : Object.values(b.byAgent).reduce((a, n) => a + n, 0)));
  const total = values.reduce((a, n) => a + n, 0);
  const max = Math.max(1, ...values);
  const top = values.indexOf(Math.max(...values));
  // As many labels as fit; the last bar always has one.
  const every = bars.length > 24 ? 7 : bars.length > 13 ? 6 : bars.length > 7 ? 3 : 1;
  const rows = agents.map((a) => ({ ...a, tokens: bars.reduce((n, b) => n + (b.byAgent[a.id] ?? 0), 0) })).sort((a, b) => b.tokens - a.tokens);
  const most = Math.max(1, rows[0]?.tokens ?? 1);
  const me = agents.find((a) => a.id === who);
  const table = models.filter((m) => !who || m.agentId === who);
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id;
  return (
    <>
      <div className="mt-8 grid gap-x-9 gap-y-8 md:mt-10 md:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <section aria-labelledby="used" className="min-w-0">
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-3">
            <h2 id="used" aria-live="polite" className="text-xl font-bold tabular-nums">{me ? `${me.name} used` : "Tokens used:"} {short(total)}</h2>
            <div role="group" aria-label="Time" className="flex rounded-[0.65rem] bg-field p-0.75 max-md:w-full">
              {(Object.keys(ranges) as Range[]).map((r) => (
                <button key={r} type="button" aria-pressed={r === range} onClick={() => setRange(r)} className={`min-h-11 rounded-lg px-3 text-[0.95rem] max-md:flex-1 max-md:px-1 ${ring} ${r === range ? "bg-card font-semibold text-ink" : "text-ink-2 hover:text-ink"}`}>{r}</button>
              ))}
            </div>
          </div>
          {total ? (
            <>
              <div role="group" aria-label={`Tokens, ${range}`} className="mt-4.5 flex h-45 gap-0.5 border-b border-line-strong md:h-57.5">
                {bars.map((b, i) => (
                  <div key={b.full} tabIndex={0} role="img" aria-label={`${b.full}: ${short(values[i])} tokens`} className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end focus-visible:outline-2 focus-visible:outline-accent">
                    {i === top ? <span aria-hidden="true" className="mb-1 text-sm whitespace-nowrap tabular-nums group-hover:invisible">{short(values[i])}</span> : null}
                    <span className={`w-full max-w-11.5 rounded-t bg-accent group-hover:bg-accent-hover group-focus:bg-accent-hover ${values[i] ? "min-h-0.5" : ""}`} style={{ height: `${(values[i] / max) * 84}%` }} />
                    <span aria-hidden="true" className={`pointer-events-none absolute top-0 z-[1] hidden rounded-md bg-ink px-2 py-1 text-sm whitespace-nowrap text-bg group-hover:block group-focus:block ${i < bars.length / 4 ? "left-0" : i >= (bars.length * 3) / 4 ? "right-0" : ""}`}>{b.full}: {short(values[i])} tokens</span>
                  </div>
                ))}
              </div>
              <div aria-hidden="true" className="mt-1.5 flex gap-0.5">
                {bars.map((b, i) => <span key={b.full} className="relative h-5 min-w-0 flex-1 text-sm text-ink-2">{(bars.length - 1 - i) % every === 0 ? <span className={`absolute whitespace-nowrap ${i === bars.length - 1 && every > 1 ? "right-0" : "left-1/2 -translate-x-1/2"}`}>{b.label}</span> : null}</span>)}
              </div>
            </>
          ) : <p className="mt-4 rounded-xl bg-field px-4 py-6 text-ink-2">{me ? `${me.name} used nothing` : "Nothing was used"} in this time.</p>}
        </section>
        <section aria-labelledby="who" className="min-w-0">
          <div className="flex min-h-11 items-center justify-between gap-3">
            <h2 id="who" className="text-xl font-bold">Who used it</h2>
            {who ? <button type="button" onClick={() => setWho(null)} className={`min-h-11 rounded-md font-semibold underline underline-offset-4 ${ring}`}>Show all</button> : null}
          </div>
          <ul className="mt-2 space-y-1">
            {rows.map((a) => (
              <li key={a.id}>
                <button type="button" aria-pressed={who === a.id} onClick={() => setWho(who === a.id ? null : a.id)} className={`grid w-full grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-3 rounded-xl p-2 text-left ${ring} ${who === a.id ? "bg-done" : "hover:bg-field"}`}>
                  <AgentPicture picture={a.picture} name={a.name} className="w-10" />
                  <span className="min-w-0">
                    <span className="flex justify-between gap-3 font-semibold"><span className="truncate">{a.name}</span><span className="font-normal tabular-nums">{short(a.tokens)}</span></span>
                    <span className="mt-1 block h-2 rounded-full bg-field"><span className="block h-full rounded-full bg-accent" style={{ width: `${a.tokens ? Math.max(1, (a.tokens / most) * 100) : 0}%` }} /></span>
                  </span>
                </button>
              </li>
            ))}
            {rows.length ? null : <li className="text-ink-2">Nobody yet. Agents show up here after their first model call.</li>}
          </ul>
        </section>
      </div>
      {table.length ? (
        <details className="group/n mt-8 border-t border-line">
          <summary className={`flex min-h-13 cursor-pointer list-none items-center gap-1.5 text-lg font-semibold [&::-webkit-details-marker]:hidden ${ring}`}><ChevronRight className="h-5 w-5 transition-transform group-open/n:rotate-90" aria-hidden="true" />Numbers per model</summary>
          <div tabIndex={0} role="region" aria-label="Numbers per model" className={`overflow-x-auto pb-4 ${ring}`}>
            <table className="w-full min-w-[50rem] text-left tabular-nums">
              <thead className="text-sm text-ink-2"><tr>{["Agent", "Model", "Calls", "Errors", "Tokens in", "Tokens out", "From cache", "Cost"].map((h, i) => <th key={h} scope="col" className={`px-2 py-2 font-medium first:pl-0 ${i > 1 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line border-t border-line">
                {table.map((m) => (
                  <tr key={`${m.agentId}|${m.provider}|${m.model}`}>
                    <td className="py-2.5 pr-2">{name(m.agentId)}</td>
                    <td className="px-2 py-2.5"><span className="font-medium">{m.model}</span> <span className="text-sm text-ink-2">{m.provider}</span></td>
                    {[num.format(m.calls), m.errors + m.limited ? `${num.format(m.errors)}${m.limited ? `, ${m.limited} over the limit` : ""}` : "0", short(m.tokensIn), short(m.tokensOut), short(m.cacheRead), m.costUsd >= 0.01 ? `$${m.costUsd.toFixed(2)}` : m.costUsd > 0 ? "under $0.01" : "$0"].map((v, i) => <td key={i} className="px-2 py-2.5 text-right">{v}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </>
  );
}
