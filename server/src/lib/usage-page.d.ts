import type { LimitWindow } from "./usage-summary";

export type Range = "24 hours" | "7 days" | "30 days" | "90 days";
export type Bar = { label: string; full: string; byAgent: Record<string, number> };
export type ModelRow = { agentId: string; provider: string; model: string; calls: number; errors: number; limited: number; tokensIn: number; tokensOut: number; cacheRead: number; costUsd: number };
export type Pace = { pct: number; even: number; early: boolean; empty: boolean; resets: number; runsOut: number | null };
export const RANGES: Range[];
export const BLOCK_MS: number;
export const WEEK_MS: number;
export function pace(w: LimitWindow | null, length: number, now: number): Pace | null;
export function usageRanges(
  rows: { agentId: string; provider: string; model: string; hour: Date | number; calls: number; errors: number; limited: number; tokensIn: number; tokensOut: number; cacheRead: number; costUsd: number }[],
  opts: { now: number; timeZone: string },
): Record<Range, { bars: Bar[]; models: ModelRow[] }>;
