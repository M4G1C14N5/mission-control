"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  Filter,
  Info,
  KeyRound,
  ListTodo,
  MessageSquare,
  Radio,
  Search,
  ServerCrash,
  ShieldAlert,
  Timer,
  VolumeX,
  XCircle,
  Zap,
} from "lucide-react";
import { RelativeTime, formatEasternTime } from "@/components/agent-board";
import { LinkifiedText } from "@/components/linkified-text";

export type AlertSeverity = "error" | "warn";
export type NotificationSeverity = "info" | "success" | "warn" | "error";

export interface SerializedNotification {
  id: string;
  agentId: string;
  agentName: string;
  agentEmoji: string | null;
  lane: string;
  severity: NotificationSeverity;
  text: string;
  tsMs: number;
  taskId: string | null;
  taskTitle: string | null;
}
export type AlertState = "open" | "holding" | "recovered";
export type AlertCategory =
  | "guard"
  | "quota"
  | "gateway"
  | "turn"
  | "secrets"
  | "collector";

export interface SerializedIncident {
  id: string;
  key: string;
  title: string;
  detail: string;
  severity: AlertSeverity;
  state: AlertState;
  category: AlertCategory;
  ruleType: "state" | "event";
  agentId: string | null;
  agentName: string | null;
  agentEmoji: string | null;
  provider: string | null;
  sinceMs: number;
  lastTrueMs: number;
  alertedAtMs: number | null;
  recoveredAtMs: number | null;
  durationMs: number;
  holdMs: number;
  recoveryWindowMs: number;
  count: number;
  muted: boolean;
}

export interface MonitoredRuleStatus {
  id: string;
  label: string;
  keyPattern: string;
  category: AlertCategory;
  severity: AlertSeverity;
  ruleDesc: string;
  holdLabel: string;
  recoverLabel: string;
  status: "healthy" | "open" | "holding";
  openCount: number;
}

function formatDurationShort(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  if (min < 90) return `${min} min`;
  const hr = min / 60;
  if (hr < 48) return `${hr.toFixed(1)} hr`;
  return `${Math.round(hr / 24)} d`;
}

function CategoryBadge({ category }: { category: AlertCategory }) {
  const meta: Record<
    AlertCategory,
    { label: string; Icon: typeof ShieldAlert }
  > = {
    guard: { label: "Forbidden launch", Icon: ShieldAlert },
    quota: { label: "Quota & rate limit", Icon: Zap },
    gateway: { label: "Gateway", Icon: ServerCrash },
    turn: { label: "Agent turn / run", Icon: Timer },
    secrets: { label: "Secrets & vault", Icon: KeyRound },
    collector: { label: "Collector", Icon: Radio },
  };
  const item = meta[category] || meta.turn;
  const Icon = item.Icon;

  return (
    <span className="inline-flex items-center gap-1 rounded-sm border border-line bg-panel px-2 py-0.5 text-xs font-medium text-ink-2">
      <Icon className="h-3 w-3 flex-none text-ink-3" aria-hidden="true" />
      <span>{item.label}</span>
    </span>
  );
}

export function IncidentSeverityBadge({
  severity,
}: {
  severity: AlertSeverity;
}) {
  if (severity === "error") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-status-danger-border bg-status-danger-bg px-2.5 py-0.5 text-xs font-semibold text-status-danger-fg">
        <XCircle className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
        <span>Error</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-status-warn-border bg-status-warn-bg px-2.5 py-0.5 text-xs font-semibold text-status-warn-fg">
      <AlertTriangle className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
      <span>Warning</span>
    </span>
  );
}

export function IncidentStateBadge({ state }: { state: AlertState }) {
  if (state === "open") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-status-danger-border bg-status-danger-bg px-2.5 py-0.5 text-xs font-semibold text-status-danger-fg">
        <span
          className="h-2 w-2 rounded-full bg-status-danger-dot animate-pulse"
          aria-hidden="true"
        />
        <span>Open</span>
      </span>
    );
  }
  if (state === "holding") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-status-warn-border bg-status-warn-bg px-2.5 py-0.5 text-xs font-semibold text-status-warn-fg">
        <Clock className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
        <span>Holding (debounce)</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-status-ok-border bg-status-ok-bg px-2.5 py-0.5 text-xs font-semibold text-status-ok-fg">
      <CheckCircle2 className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
      <span>Recovered</span>
    </span>
  );
}

function NotificationSeverityBadge({
  severity,
}: {
  severity: NotificationSeverity;
}) {
  if (severity === "error") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-status-danger-border bg-status-danger-bg px-2 py-0.5 text-xs font-medium text-status-danger-fg">
        <XCircle className="h-3 w-3 flex-none" aria-hidden="true" />
        <span>Error</span>
      </span>
    );
  }
  if (severity === "warn") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-status-warn-border bg-status-warn-bg px-2 py-0.5 text-xs font-medium text-status-warn-fg">
        <AlertTriangle className="h-3 w-3 flex-none" aria-hidden="true" />
        <span>Warning</span>
      </span>
    );
  }
  if (severity === "success") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-status-ok-border bg-status-ok-bg px-2 py-0.5 text-xs font-medium text-status-ok-fg">
        <CheckCircle2 className="h-3 w-3 flex-none" aria-hidden="true" />
        <span>Success</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-status-neutral-border bg-status-neutral-bg px-2 py-0.5 text-xs font-medium text-status-neutral-fg">
      <Info className="h-3 w-3 flex-none" aria-hidden="true" />
      <span>Info</span>
    </span>
  );
}

export function AlertsView({
  incidents,
  notifications = [],
  rules,
  nowMs,
}: {
  incidents: SerializedIncident[];
  notifications?: SerializedNotification[];
  rules: MonitoredRuleStatus[];
  nowMs: number;
}) {
  const [stateFilter, setStateFilter] = useState<
    "all" | "open" | "recovered"
  >("all");
  const [severityFilter, setSeverityFilter] = useState<
    "all" | "error" | "warn"
  >("all");
  const [categoryFilter, setCategoryFilter] = useState<"all" | AlertCategory>(
    "all"
  );
  const [query, setQuery] = useState("");
  const [notifyScope, setNotifyScope] = useState<"all" | "general" | "task">(
    "all"
  );
  const [notifyLane, setNotifyLane] = useState<string>("all");

  const notifyStats = useMemo(() => {
    let general = 0;
    let task = 0;
    const lanes = new Set<string>();
    for (const n of notifications) {
      if (n.taskId) task++;
      else general++;
      if (n.lane) lanes.add(n.lane);
    }
    return {
      all: notifications.length,
      general,
      task,
      lanes: [...lanes].sort(),
    };
  }, [notifications]);

  const filteredNotifications = useMemo(() => {
    return notifications.filter((n) => {
      if (notifyScope === "general" && n.taskId) return false;
      if (notifyScope === "task" && !n.taskId) return false;
      if (notifyLane !== "all" && n.lane !== notifyLane) return false;
      return true;
    });
  }, [notifications, notifyScope, notifyLane]);

  const counts = useMemo(() => {
    let open = 0;
    let recovered = 0;
    let errorCount = 0;
    let warnCount = 0;
    for (const inc of incidents) {
      if (inc.state === "open" || inc.state === "holding") open++;
      else recovered++;
      if (inc.severity === "error") errorCount++;
      else warnCount++;
    }
    return { all: incidents.length, open, recovered, errorCount, warnCount };
  }, [incidents]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return incidents.filter((inc) => {
      if (
        stateFilter === "open" &&
        inc.state !== "open" &&
        inc.state !== "holding"
      ) {
        return false;
      }
      if (stateFilter === "recovered" && inc.state !== "recovered") {
        return false;
      }
      if (severityFilter !== "all" && inc.severity !== severityFilter) {
        return false;
      }
      if (categoryFilter !== "all" && inc.category !== categoryFilter) {
        return false;
      }
      if (q) {
        const hay = [
          inc.title,
          inc.detail,
          inc.key,
          inc.agentId,
          inc.agentName,
          inc.provider,
          inc.category,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [incidents, stateFilter, severityFilter, categoryFilter, query]);

  const activeIncidents = useMemo(
    () =>
      incidents.filter(
        (inc) => inc.state === "open" || inc.state === "holding"
      ),
    [incidents]
  );

  return (
    <div className="space-y-8">
      {/* Live Open Incidents Banner */}
      <section aria-label="Active incidents status">
        {activeIncidents.length === 0 ? (
          <div className="rounded-lg border border-status-ok-border bg-status-ok-bg/60 p-4 md:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start sm:items-center gap-3">
              <div className="grid h-9 w-9 flex-none place-items-center rounded-md border border-status-ok-border bg-panel text-status-ok-fg">
                <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-ink">
                  All monitored conditions clear
                </h2>
                <p className="text-xs text-ink-2">
                  No open or holding incidents across OpenClaw, Claude Code,
                  Antigravity, or host collectors.
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 self-start sm:self-center rounded-full border border-status-ok-border bg-panel px-3 py-1 text-xs font-semibold text-status-ok-fg">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>0 open alerts</span>
            </span>
          </div>
        ) : (
          <div className="rounded-lg border border-status-danger-border bg-status-danger-bg/40 p-4 md:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-status-danger-fg">
                <Bell className="h-4 w-4 flex-none" aria-hidden="true" />
                <span>
                  {activeIncidents.length} active incident
                  {activeIncidents.length === 1 ? "" : "s"} requiring attention
                </span>
              </div>
              <span className="text-xs text-ink-2">
                Debounced to Discord #alerts (1 message on open, 1 on recovery)
              </span>
            </div>
          </div>
        )}
      </section>

      {/* Agent notifications (stored from mc notify, with or without Discord) */}
      <section aria-label="Agent notifications" className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-ink">
              Agent notifications
            </h2>
            <p className="text-xs text-ink-2">
              Messages sent with <code className="font-mono">mc notify</code>{" "}
              are saved here whether or not Discord is configured.
            </p>
          </div>

          {notifications.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Filter notifications by task link"
                className="inline-flex flex-wrap items-center gap-1 rounded-md border border-line bg-panel-muted/60 p-1"
              >
                {(
                  [
                    { id: "all", label: "All", count: notifyStats.all },
                    {
                      id: "general",
                      label: "General",
                      count: notifyStats.general,
                    },
                    {
                      id: "task",
                      label: "Task-linked",
                      count: notifyStats.task,
                    },
                  ] as const
                ).map((tab) => {
                  const active = notifyScope === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setNotifyScope(tab.id)}
                      aria-pressed={active}
                      className={`inline-flex items-center gap-1.5 rounded-sm px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                        active
                          ? "bg-panel text-ink shadow-xs"
                          : "text-ink-2 hover:text-ink"
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span className="rounded-full bg-panel-muted px-1.5 text-[11px] font-semibold text-ink-3 tabular-nums">
                        {tab.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {notifyStats.lanes.length > 1 ? (
                <div className="inline-flex items-center gap-1.5">
                  <label htmlFor="notify-lane-filter" className="sr-only">
                    Filter notifications by lane
                  </label>
                  <select
                    id="notify-lane-filter"
                    value={notifyLane}
                    onChange={(e) => setNotifyLane(e.target.value)}
                    className="rounded-md border border-line bg-panel px-2.5 py-1.5 text-xs font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <option value="all">All lanes</option>
                    {notifyStats.lanes.map((lane) => (
                      <option key={lane} value={lane}>
                        #{lane}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {filteredNotifications.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line bg-panel p-6 text-center space-y-1">
            <div className="text-sm font-medium text-ink">
              {notifications.length === 0
                ? "No agent notifications yet"
                : "No notifications match this filter"}
            </div>
            <div className="text-xs text-ink-3">
              {notifications.length === 0
                ? "Summaries and standalone alerts from mc notify will appear here."
                : "Switch the filter to view all saved notifications."}
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredNotifications.map((n) => (
              <article
                key={n.id}
                className="rounded-lg border border-line bg-panel p-4 space-y-2.5"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <Link
                      href={`/agents/${encodeURIComponent(n.agentId)}`}
                      className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel-muted/70 px-2 py-0.5 text-xs font-medium text-ink hover:border-accent hover:text-accent transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      <span aria-hidden="true">{n.agentEmoji || "🤖"}</span>
                      <span>{n.agentName}</span>
                    </Link>
                    <span className="inline-flex items-center gap-1 rounded-sm border border-line bg-panel-muted/60 px-2 py-0.5 font-mono text-xs text-ink-2">
                      <MessageSquare
                        className="h-3 w-3 flex-none text-ink-3"
                        aria-hidden="true"
                      />
                      <span>#{n.lane}</span>
                    </span>
                    <NotificationSeverityBadge severity={n.severity} />
                    {n.taskId ? (
                      <Link
                        href={`/missions/${encodeURIComponent(n.taskId)}`}
                        className="inline-flex items-center gap-1 rounded-sm border border-line bg-panel px-2 py-0.5 text-xs font-medium text-accent hover:underline max-w-full sm:max-w-xs truncate focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                        title={n.taskTitle || n.taskId}
                      >
                        <ListTodo
                          className="h-3 w-3 flex-none"
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          {n.taskTitle || `Task ${n.taskId.slice(0, 8)}`}
                        </span>
                      </Link>
                    ) : (
                      <span className="rounded-sm border border-line bg-panel-muted/40 px-2 py-0.5 text-xs text-ink-3">
                        General
                      </span>
                    )}
                  </div>

                  <div className="text-xs text-ink-3 whitespace-nowrap flex-none">
                    <RelativeTime
                      date={new Date(n.tsMs).toISOString()}
                      nowMs={nowMs}
                      fallback="just now"
                    />
                  </div>
                </div>

                <div className="rounded-md border border-line bg-panel-muted/35 px-3 py-2 text-sm leading-relaxed text-ink whitespace-pre-wrap break-words">
                  <LinkifiedText text={n.text} showExternalIcon />
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Filter Bar + Incident List */}
      <section aria-label="Incidents and alert log" className="space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 rounded-lg border border-line bg-panel p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* State filter pills */}
            <div
              role="group"
              aria-label="Filter by incident state"
              className="inline-flex flex-wrap items-center gap-1 rounded-md border border-line bg-panel-muted/60 p-1"
            >
              {(
                [
                  { id: "all", label: "All", count: counts.all },
                  { id: "open", label: "Open", count: counts.open },
                  {
                    id: "recovered",
                    label: "Recovered",
                    count: counts.recovered,
                  },
                ] as const
              ).map((tab) => {
                const active = stateFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStateFilter(tab.id)}
                    aria-pressed={active}
                    className={`inline-flex items-center gap-1.5 rounded-sm px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                      active
                        ? "bg-panel text-ink shadow-xs"
                        : "text-ink-2 hover:text-ink"
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className="rounded-full bg-panel-muted px-1.5 py-0.2 text-[11px] font-semibold text-ink-3 tabular-nums">
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Severity filter pills */}
            <div
              role="group"
              aria-label="Filter by severity"
              className="inline-flex flex-wrap items-center gap-1 rounded-md border border-line bg-panel-muted/60 p-1"
            >
              {(
                [
                  { id: "all", label: "Any severity" },
                  {
                    id: "error",
                    label: `Errors (${counts.errorCount})`,
                  },
                  {
                    id: "warn",
                    label: `Warnings (${counts.warnCount})`,
                  },
                ] as const
              ).map((tab) => {
                const active = severityFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSeverityFilter(tab.id)}
                    aria-pressed={active}
                    className={`rounded-sm px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                      active
                        ? "bg-panel text-ink shadow-xs"
                        : "text-ink-2 hover:text-ink"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Category select */}
            <div className="inline-flex items-center gap-1.5">
              <Filter
                className="h-3.5 w-3.5 text-ink-3 flex-none"
                aria-hidden="true"
              />
              <label htmlFor="alert-category-filter" className="sr-only">
                Filter by category
              </label>
              <select
                id="alert-category-filter"
                value={categoryFilter}
                onChange={(e) =>
                  setCategoryFilter(e.target.value as "all" | AlertCategory)
                }
                className="rounded-md border border-line bg-panel px-2.5 py-1.5 text-xs font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <option value="all">All categories</option>
                <option value="quota">Quota &amp; rate limit</option>
                <option value="gateway">Gateway</option>
                <option value="turn">Stuck / long / error turns</option>
                <option value="secrets">Secrets &amp; Bitwarden</option>
                <option value="guard">Forbidden launch guard</option>
                <option value="collector">Collector health</option>
              </select>
            </div>
          </div>

          {/* Search input */}
          <div className="relative w-full lg:w-64">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-3"
              aria-hidden="true"
            />
            <label htmlFor="alert-search-input" className="sr-only">
              Search alerts by title, key, agent, or detail
            </label>
            <input
              id="alert-search-input"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search agent, rule, or detail..."
              className="w-full rounded-md border border-line bg-panel pl-8 pr-3 py-1.5 text-xs text-ink placeholder:text-ink-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            />
          </div>
        </div>

        {/* Incidents list */}
        {filtered.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line bg-panel p-8 text-center space-y-1.5">
            <div className="text-sm font-medium text-ink">
              No incidents match the current filters
            </div>
            <div className="text-xs text-ink-3">
              {incidents.length === 0
                ? "No alert incidents have been recorded yet in DataStore or the 14-day event feed."
                : "Try switching the state or severity filter to view all recorded incidents."}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {filtered.map((inc) => {
              const isOpen = inc.state === "open" || inc.state === "holding";
              const cardBorder = isOpen
                ? inc.severity === "error"
                  ? "border-status-danger-border ring-1 ring-status-danger-border/40"
                  : "border-status-warn-border ring-1 ring-status-warn-border/40"
                : "border-line";

              return (
                <article
                  key={inc.id}
                  className={`rounded-lg border bg-panel p-4 md:p-5 transition-colors ${cardBorder}`}
                >
                  <div className="flex flex-col gap-3">
                    {/* Top row: State badge, Severity badge, Title, Category, Rule key */}
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <IncidentStateBadge state={inc.state} />
                          <IncidentSeverityBadge severity={inc.severity} />
                          <CategoryBadge category={inc.category} />
                          <code className="rounded-sm border border-line bg-panel-muted px-1.5 py-0.5 font-mono text-xs text-ink-2">
                            {inc.key}
                          </code>
                          {inc.muted ? (
                            <span className="inline-flex items-center gap-1 rounded-sm border border-status-warn-border bg-status-warn-bg px-1.5 py-0.5 text-xs font-medium text-status-warn-fg">
                              <VolumeX
                                className="h-3 w-3 flex-none"
                                aria-hidden="true"
                              />
                              <span>Muted (hourly cap)</span>
                            </span>
                          ) : null}
                        </div>

                        <h3 className="text-base font-semibold text-ink break-words">
                          {inc.title}
                        </h3>
                      </div>

                      {/* Agent & Provider chips */}
                      <div className="flex flex-wrap items-center gap-1.5 flex-none">
                        {inc.agentId ? (
                          <Link
                            href={`/agents/${encodeURIComponent(inc.agentId)}`}
                            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel-muted/70 px-2.5 py-1 text-xs font-medium text-ink hover:border-accent hover:text-accent transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                          >
                            <span aria-hidden="true">
                              {inc.agentEmoji || "🤖"}
                            </span>
                            <span>{inc.agentName || inc.agentId}</span>
                          </Link>
                        ) : null}
                        {inc.provider ? (
                          <span className="inline-flex items-center rounded-md border border-line bg-panel-muted/50 px-2.5 py-1 font-mono text-xs font-medium text-ink-2">
                            {inc.provider}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {/* Detail box */}
                    {inc.detail ? (
                      <div className="rounded-md border border-line bg-panel-muted/50 px-3 py-2 text-xs text-ink-2 break-words font-mono">
                        {inc.detail}
                      </div>
                    ) : null}

                    {/* Footer timeline metadata */}
                    <dl className="flex flex-wrap items-center gap-x-5 gap-y-1.5 pt-1 text-xs text-ink-3">
                      <div className="inline-flex items-center gap-1.5">
                        <dt className="font-medium text-ink-3">Started:</dt>
                        <dd className="text-ink-2 font-medium">
                          <RelativeTime
                            date={new Date(inc.sinceMs).toISOString()}
                            nowMs={nowMs}
                            fallback="just now"
                          />
                        </dd>
                      </div>

                      {inc.state === "recovered" && inc.recoveredAtMs ? (
                        <div className="inline-flex items-center gap-1.5">
                          <dt className="font-medium text-status-ok-fg">
                            Recovered:
                          </dt>
                          <dd className="text-status-ok-fg font-semibold">
                            <RelativeTime
                              date={new Date(inc.recoveredAtMs).toISOString()}
                              nowMs={nowMs}
                              fallback="just now"
                            />
                          </dd>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1.5">
                          <dt className="font-medium text-ink-3">
                            Last observed:
                          </dt>
                          <dd className="text-ink-2 font-medium">
                            <RelativeTime
                              date={new Date(inc.lastTrueMs).toISOString()}
                              nowMs={nowMs}
                              fallback="just now"
                            />
                          </dd>
                        </div>
                      )}

                      <div className="inline-flex items-center gap-1.5">
                        <dt className="font-medium text-ink-3">Duration:</dt>
                        <dd className="text-ink-2 font-medium tabular-nums">
                          {formatDurationShort(inc.durationMs)}
                        </dd>
                      </div>

                      {inc.count > 1 ? (
                        <div className="inline-flex items-center gap-1.5">
                          <dt className="font-medium text-ink-3">
                            Occurrences:
                          </dt>
                          <dd className="rounded-sm border border-line bg-panel-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ink tabular-nums">
                            {inc.count}x
                          </dd>
                        </div>
                      ) : null}

                      {inc.alertedAtMs ? (
                        <div
                          className="inline-flex items-center gap-1.5"
                          title={
                            formatEasternTime(new Date(inc.alertedAtMs)) ||
                            undefined
                          }
                        >
                          <dt className="font-medium text-ink-3">
                            Discord #alerts:
                          </dt>
                          <dd className="text-ink-2">
                            posted{" "}
                            <RelativeTime
                              date={new Date(inc.alertedAtMs).toISOString()}
                              nowMs={nowMs}
                              fallback="just now"
                            />
                          </dd>
                        </div>
                      ) : inc.state === "holding" ? (
                        <div className="inline-flex items-center gap-1.5">
                          <dt className="font-medium text-status-warn-fg">
                            Hold window:
                          </dt>
                          <dd className="text-status-warn-fg">
                            {formatDurationShort(inc.holdMs)} before paging
                            #alerts
                          </dd>
                        </div>
                      ) : null}
                    </dl>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Monitored Alert Rules Contract Table */}
      <section aria-label="Monitored alert rules" className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-ink">
              Monitored Alert Rules
            </h2>
            <p className="text-xs text-ink-2">
              Evaluated every 15 seconds by the watcher alerts collector. One
              Discord message is sent when an incident opens, and one when it
              recovers.
            </p>
          </div>
          <span className="text-xs text-ink-3">
            Rate cap: max 20 posts / hour
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {rules.map((rule) => {
            const isHealthy = rule.status === "healthy";
            return (
              <div
                key={rule.id}
                className={`rounded-lg border p-3.5 flex flex-col justify-between gap-2.5 ${
                  rule.status === "open"
                    ? "border-status-danger-border bg-status-danger-bg/30"
                    : rule.status === "holding"
                    ? "border-status-warn-border bg-status-warn-bg/30"
                    : "border-line bg-panel"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-ink">
                        {rule.label}
                      </span>
                      <code className="rounded-sm border border-line bg-panel-muted px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
                        {rule.keyPattern}
                      </code>
                    </div>
                    <p className="text-xs text-ink-2">{rule.ruleDesc}</p>
                  </div>

                  <div className="flex items-center gap-1.5 flex-none">
                    {isHealthy ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-status-ok-border bg-status-ok-bg px-2 py-0.5 text-xs font-medium text-status-ok-fg">
                        <CheckCircle2
                          className="h-3 w-3 flex-none"
                          aria-hidden="true"
                        />
                        <span>Clear</span>
                      </span>
                    ) : rule.status === "holding" ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-status-warn-border bg-status-warn-bg px-2 py-0.5 text-xs font-semibold text-status-warn-fg">
                        <Clock
                          className="h-3 w-3 flex-none"
                          aria-hidden="true"
                        />
                        <span>Holding</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full border border-status-danger-border bg-status-danger-bg px-2 py-0.5 text-xs font-semibold text-status-danger-fg">
                        <XCircle
                          className="h-3 w-3 flex-none"
                          aria-hidden="true"
                        />
                        <span>Open ({rule.openCount})</span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-[11px] text-ink-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <span>
                      <strong className="font-medium text-ink-2">Hold:</strong>{" "}
                      {rule.holdLabel}
                    </span>
                    <span>
                      <strong className="font-medium text-ink-2">
                        Recovers:
                      </strong>{" "}
                      {rule.recoverLabel}
                    </span>
                  </div>
                  <IncidentSeverityBadge severity={rule.severity} />
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
