import { AutoRefresh } from "@/components/AutoRefresh";
import { EASTERN_TIME_ZONE, RETIRED_AGENTS } from "@/components/agent-board";
import { UsageChart } from "@/components/usage-chart";
import { agentPictures } from "@/lib/board";
import { prisma } from "@/lib/prisma";
import { loadUsageSummary } from "@/lib/usage-data";
import { BLOCK_MS, WEEK_MS, pace, usageRanges, type Pace } from "@/lib/usage-page";
import type { SubscriptionUsage } from "@/lib/usage-summary";

export const dynamic = "force-dynamic";

const DAY = 24 * 3600 * 1000;
const clock = new Intl.DateTimeFormat("en-US", { timeZone: EASTERN_TIME_ZONE, hour: "numeric", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat("en-US", { timeZone: EASTERN_TIME_ZONE, weekday: "long" });
const day = new Intl.DateTimeFormat("en-CA", { timeZone: EASTERN_TIME_ZONE });
const list = new Intl.ListFormat("en", { type: "conjunction" });
const short = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n)));

type Meter = { name: string; p: Pace; note: string };

function headline(name: string, week: Pace | null, block: Pace | null, dayName: (ms: number) => string, when: (ms: number) => string): string {
  if (week?.empty) return `${name} is used up until ${dayName(week.resets)}`;
  if (block?.empty) return `${name} is used up until ${when(block.resets)}`;
  if (week?.runsOut) return `${name} runs out ${dayName(week.runsOut)} at this pace`;
  if (block?.runsOut) return `${name} runs out ${when(block.runsOut)} at this pace`;
  if (week && !week.early) return `${name} lasts until ${dayName(week.resets)} at this pace`;
  return week ? `${name}'s week has just started` : `${name} is fine for now`;
}

function Meters({ meters }: { meters: Meter[] }) {
  return meters.map(({ name, p, note }) => (
    <div key={name} className="mt-5">
      <div className="flex items-baseline justify-between gap-3"><b className="text-[1.05rem] font-semibold">{name}</b><strong className="text-2xl font-bold tracking-tight tabular-nums">{Math.round(p.pct)}%</strong></div>
      <div role="img" aria-label={`${name}: ${Math.round(p.pct)}% used, an even pace would be ${p.even}%`} className="relative mt-1.5 mb-1.5 h-5.5 rounded-md bg-current/15">
        <div className="h-full rounded-md bg-current" style={{ width: `${Math.min(100, Math.max(1, p.pct))}%` }} />
        <div className="absolute -inset-y-1 w-0.75 rounded-full bg-ink outline-2 outline-bg" style={{ left: `${p.even}%` }} />
      </div>
      <p className="text-sm">{note}</p>
    </div>
  ));
}

export default async function UsagePage() {
  const now = new Date().getTime();
  const [rows, agents, profiles, alerts, summary] = await Promise.all([
    prisma.usageHourly.findMany({ where: { hour: { gte: new Date(now - 92 * DAY) } } }).catch(() => []),
    prisma.agentState.findMany().catch(() => []),
    prisma.authProfile.findMany().catch(() => []),
    prisma.dataStore.findUnique({ where: { key: "alerts" } }).catch(() => null),
    loadUsageSummary(now, EASTERN_TIME_ZONE).catch(() => null),
  ]);
  const names = new Map(agents.map((a) => [a.id, a.name]));
  const name = (id: string) => names.get(id) ?? id;
  const today = day.format(now);
  const isToday = (ms: number) => day.format(ms) === today;
  const when = (ms: number) => (isToday(ms) ? `today at ${clock.format(ms)}` : `${weekday.format(ms)} at ${clock.format(ms)}`);
  const dayName = (ms: number) => (isToday(ms) ? "today" : weekday.format(ms));

  const subs = (summary?.subscriptions ?? []).flatMap((s: SubscriptionUsage) => {
    const who = [...new Set(rows.filter((r) => s.providers.includes(r.provider) && r.hour.getTime() > now - 7 * DAY).map((r) => name(r.agentId)))].sort();
    const week = pace(s.limits.week, WEEK_MS, now);
    const block = pace(s.limits.block, BLOCK_MS, now);
    if (!who.length && !week && !block) return [];
    const meters: Meter[] = [
      ...(week ? [{ name: "This week", p: week, note: `Starts over ${when(week.resets)}. The line shows an even pace, ${week.even}% by now.` }] : []),
      ...(block ? [{ name: "These 5 hours", p: block, note: `Starts over ${when(block.resets)}.` }] : []),
    ];
    const read = s.limits.observedAt ? Date.parse(s.limits.observedAt) : NaN;
    return [{
      id: s.id, label: s.label, meters,
      line: headline(s.label, week, block, dayName, when),
      used: [who.length ? `Used by ${list.format(who)} this week.` : "Not used this week.", s.today.tokens ? `${short(s.today.tokens)} tokens today.` : ""].filter(Boolean).join(" "),
      old: s.limits.state === "stale" && read ? `The last reading is from ${when(read)}.` : "",
    }];
  });
  const main = subs.find((s) => s.meters.length);
  const rest = subs.filter((s) => s !== main);

  const open = (alerts?.data as { incidents?: Record<string, { title?: string; detail?: string }> } | null)?.incidents ?? {};
  const mine = profiles.filter((p) => !RETIRED_AGENTS.has(p.agentId.toLowerCase()));
  const paused = mine.flatMap((p) => {
    const until = Math.max(p.disabledUntil?.getTime() ?? 0, p.cooldownUntil?.getTime() ?? 0);
    return until > now ? [`${name(p.agentId)}'s ${p.provider} sign-in is paused until ${when(until)}${p.disabledReason || p.cooldownReason ? ` (${(p.disabledReason || p.cooldownReason || "").replace(/_/g, " ")})` : ""}`] : [];
  });
  const quota = Object.entries(open).filter(([k]) => k.startsWith("quota:")).map(([k, i]) => i.title || k);
  const trouble = [...paused, ...quota];

  const live = rows.filter((r) => !RETIRED_AGENTS.has(r.agentId.toLowerCase()));
  const pictures = agentPictures(agents);
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-5 md:px-6 md:py-8">
      <AutoRefresh interval={30000} />
      <h1 className="mb-5 text-[1.75rem] leading-tight font-bold tracking-tight">Usage</h1>
      {main || rest.length || mine.length || trouble.length ? (
        <div className={`grid overflow-hidden rounded-2xl ${main ? "md:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]" : ""}`}>
          {main ? (
            <section className="bg-run px-4.5 pt-5 pb-6 text-run-ink md:px-7 md:pt-6 md:pb-7">
              <h2 className="max-w-[22ch] text-[1.6rem] leading-tight font-bold tracking-tight text-balance">{main.line}</h2>
              <p className="mt-1.5">{main.used} {main.old}</p>
              <Meters meters={main.meters} />
            </section>
          ) : null}
          <div className="divide-y divide-line bg-field">
            {rest.map((s) => (
              <section key={s.id} className="px-4.5 py-4.5 md:px-6 md:py-5.5">
                <h2 className="text-xl font-bold">{s.meters.length ? s.line : s.label}</h2>
                <p className="mt-0.5 text-ink-2">{s.used} {s.old}</p>
                {s.meters.length ? <div className="text-run-ink"><Meters meters={s.meters} /></div> : <p className="mt-1.5 text-sm text-ink-2">How much is left is not known.</p>}
              </section>
            ))}
            {mine.length || trouble.length ? (
              <section className={`px-4.5 py-4.5 md:px-6 md:py-5.5 ${trouble.length ? "bg-you text-you-ink" : ""}`}>
                <h2 className="text-xl font-bold">Sign-ins</h2>
                {trouble.length ? <ul className="mt-0.5 space-y-1">{trouble.map((t) => <li key={t} className="break-words">{t}</li>)}</ul> : <p className="mt-0.5 text-ink-2">{mine.length === 1 ? "The one in use works" : `All ${mine.length} work`}. None is paused or out of quota.</p>}
              </section>
            ) : null}
          </div>
        </div>
      ) : null}
      <UsageChart ranges={usageRanges(live, { now, timeZone: EASTERN_TIME_ZONE })} agents={[...new Set(live.map((r) => r.agentId))].map((id) => ({ id, name: name(id), picture: pictures[id] ?? null }))} />
    </div>
  );
}
