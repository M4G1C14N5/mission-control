export interface LimitWindow {
  pct: number | null;
  resetsAt: string | null;
  rolledOver?: boolean;
}

export interface SubscriptionLimits {
  state: "ok" | "stale" | "unavailable";
  source: string | null;
  observedAt: string | null;
  block: LimitWindow | null;
  week: LimitWindow | null;
  error: string | null;
  model?: string | null;
}

export interface SubscriptionUsage {
  id: string;
  label: string;
  plan: string;
  providers: string[];
  limits: SubscriptionLimits;
  today: { tokens: number; tokensIn: number; output: number; cacheRead: number; messages: number; lastHour: number; costUsd: number };
  last7Days: { date: string; day: string; tokens: number }[];
  modelsToday: { label: string; models: string[]; tokens: number }[];
}

export interface UsageSummary {
  v: 1;
  generatedAt: string;
  timeZone: string;
  limitsUpdatedAt: string | null;
  subscriptions: SubscriptionUsage[];
}

export const SUBSCRIPTIONS: { id: string; label: string; plan: string; providers: string[] }[];
export const DEFAULT_TZ: string;
export function modelLabel(model: string): string;
export function dayKey(ms: number, timeZone: string): string;
export function summarizeUsage(
  rows: { provider: string; model: string; hour: Date | number | string; calls: number; tokensIn: number; tokensOut: number; cacheRead: number; costUsd: number }[],
  limitsRecord: { updatedAt?: string; subscriptions?: { id: string; limits: SubscriptionLimits }[] } | null,
  opts?: { now?: number; timeZone?: string; env?: Record<string, string | undefined> },
): UsageSummary;
