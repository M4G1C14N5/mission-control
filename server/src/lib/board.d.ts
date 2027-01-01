import type { AgentState, Mission } from "@prisma/client";

export type Column = "idea" | "you" | "next" | "run" | "done";
export type Tone = "you" | "run" | "bad" | "";
export type Picture = "welder" | "painter" | "titan" | "scholar" | "lookout" | "tinker" | "operator";

export const COLUMNS: readonly Column[];
export const PICTURES: readonly Picture[];
export function taskColumn(t: Mission, c: { isToday: (d: Date) => boolean; nowMs: number }): Column | null;
export function cardLine(
  t: Mission,
  c: {
    column: Column;
    name: (id: string) => string;
    age: (d: Date) => string;
    time: (d: Date) => string;
    question?: string | null;
    agent?: Pick<AgentState, "harness"> | null;
    busy?: boolean;
    problem?: string | null;
  },
): string;
export function agentLine(
  agent: Pick<AgentState, "status">,
  c: {
    tasks?: { column: Column; asks: boolean; startedAt: Date | null }[];
    problem?: string | null;
    unwatched?: boolean;
    age: (d: Date) => string;
  },
): { tone: Tone; text: string };
export function agentPictures(
  agents: readonly { id: string; picture?: string | null; harness?: string | null; runtime?: string | null }[],
): Record<string, Picture>;
export function isAi(a: { harness?: string | null; runtime?: string | null }): boolean;
export function asked(t: Mission): boolean;
export function needsOk(t: Mission): boolean;
export function runOver(t: Mission): boolean;
