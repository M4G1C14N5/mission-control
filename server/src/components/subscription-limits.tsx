import type { LimitWindow, SubscriptionUsage, UsageSummary } from "@/lib/usage-summary";

// One card per subscription: 5-hour and weekly limits, today, last 7 days, models
// today. Data: src/lib/usage-summary.js (same JSON as GET /api/usage/limits).

function fmtTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(Math.round(n));
}

function fmtReset(iso: string | null, timeZone: string): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

function barTone(pct: number): string {
  if (pct >= 90) return "bg-status-danger-dot";
  if (pct >= 70) return "bg-status-warn-dot";
  return "bg-status-ok-dot";
}

function LimitBar({ label, w, timeZone }: { label: string; w: LimitWindow | null; timeZone: string }) {
  const pct = w?.pct ?? null;
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between text-xs">
        <span className="font-medium uppercase tracking-wide text-ink-3">{label}</span>
        <span className="font-semibold text-ink">{pct === null ? "--" : `${Math.round(pct)}%`}</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-panel-muted" role="img" aria-label={`${label}: ${pct === null ? "unknown" : `${Math.round(pct)}% used`}`}>
        {pct !== null && <div className={`h-full ${barTone(pct)}`} style={{ width: `${Math.max(2, pct)}%` }} />}
      </div>
      <div className="text-[11px] text-ink-3">
        {w?.resetsAt ? `Resets ${fmtReset(w.resetsAt, timeZone)}` : w?.rolledOver ? "Window reset, no new reading" : "No reading"}
      </div>
    </div>
  );
}

const STATE_TEXT: Record<string, string> = { ok: "Live", stale: "Stale", unavailable: "No limit source" };
const STATE_TONE: Record<string, string> = {
  ok: "border-status-ok-border bg-status-ok-bg text-status-ok-fg",
  stale: "border-status-warn-border bg-status-warn-bg text-status-warn-fg",
  unavailable: "border-status-neutral-border bg-status-neutral-bg text-status-neutral-fg",
};

function SubscriptionCard({ s, timeZone }: { s: SubscriptionUsage; timeZone: string }) {
  const peak = Math.max(1, ...s.last7Days.map((d) => d.tokens));
  return (
    <section className="rounded-lg border border-line bg-panel p-4 space-y-4" aria-label={`${s.label} usage`}>
      <header className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-ink">{s.label}</h3>
          <p className="text-xs text-ink-3">{s.plan}</p>
        </div>
        <span
          className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${STATE_TONE[s.limits.state] || STATE_TONE.unavailable}`}
          title={s.limits.error || undefined}
        >
          {STATE_TEXT[s.limits.state] || s.limits.state}
        </span>
      </header>

      <div className="grid grid-cols-2 gap-3">
        <LimitBar label="5-hour" w={s.limits.block} timeZone={timeZone} />
        <LimitBar label="Weekly" w={s.limits.week} timeZone={timeZone} />
      </div>
      {s.limits.state !== "ok" && s.limits.error && <p className="text-[11px] text-ink-3">{s.limits.error}</p>}

      <dl className="grid grid-cols-4 gap-2 text-xs">
        {[
          ["Tokens", fmtTokens(s.today.tokens)],
          ["Output", fmtTokens(s.today.output)],
          ["Messages", String(s.today.messages)],
          ["Last hour", fmtTokens(s.today.lastHour)],
        ].map(([k, v]) => (
          <div key={k}>
            <dt className="text-ink-3">{k}</dt>
            <dd className="font-semibold text-ink">{v}</dd>
          </div>
        ))}
      </dl>

      <div>
        <div className="mb-1 flex justify-between text-[11px] text-ink-3">
          <span className="uppercase tracking-wide">Last 7 days</span>
          <span>peak {fmtTokens(peak)}</span>
        </div>
        <div className="flex h-12 items-end gap-1">
          {s.last7Days.map((d) => (
            <div key={d.date} className="flex flex-1 flex-col items-center gap-0.5" title={`${d.date}: ${fmtTokens(d.tokens)} tokens`}>
              <div className="w-full rounded-sm bg-accent" style={{ height: `${Math.max(2, (d.tokens / peak) * 40)}px` }} />
              <span className="text-[10px] text-ink-3">{d.day}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-1">
        <div className="text-[11px] uppercase tracking-wide text-ink-3">Models today</div>
        {s.modelsToday.length === 0 ? (
          <p className="text-xs text-ink-3">No usage today</p>
        ) : (
          s.modelsToday.slice(0, 4).map((m) => (
            <div key={m.label} className="flex justify-between text-xs">
              <span className="text-ink">{m.label}</span>
              <span className="text-ink-2">{fmtTokens(m.tokens)}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

export function SubscriptionLimits({ summary }: { summary: UsageSummary | null }) {
  if (!summary) return null;
  return (
    <div className="mb-6 space-y-2">
      <h2 className="text-sm font-semibold text-ink">Subscriptions</h2>
      <div className="grid gap-4 md:grid-cols-3">
        {summary.subscriptions.map((s) => (
          <SubscriptionCard key={s.id} s={s} timeZone={summary.timeZone} />
        ))}
      </div>
    </div>
  );
}
