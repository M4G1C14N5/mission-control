type HarnessFields = {
  harness?: string | null;
  defaultModel?: string | null;
  unixUser?: string | null;
  workdir?: string | null;
  extraArgs?: string | null;
  harnessConfig?: unknown;
};
type WithHarnesses = HarnessFields & { id: string; harnesses?: unknown; toolLock?: boolean | null };
export type HarnessChoice = { harness: string; label: string; isDefault: boolean; asks: boolean; defaultModel: string | null; key: string };
export type HarnessOp = "add" | "set" | "remove" | "default";
export const STARTS: readonly string[];
export function label(harness: string): string;
export function runsOn<T extends WithHarnesses>(agent: T | null | undefined, harness: string | null | undefined): T | null;
export function allOf<T extends WithHarnesses>(agent: T | null | undefined): T[];
export function asks(agent: WithHarnesses | null | undefined, harness: string | null | undefined): boolean;
export function listKey(agent: { id: string; harness?: string | null }, harness: string | null | undefined): string;
export function harnessChoices(agent: WithHarnesses): HarnessChoice[];
export function checkHarness(agent: WithHarnesses | null | undefined, wanted: unknown): { harness: string | null; error?: undefined } | { error: string; harness?: undefined };
