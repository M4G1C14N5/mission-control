export interface HarnessInfo {
  readonly label: string;
  readonly bin: string | null;
}
export type AgyMode = "auto" | "accept-edits" | "plan";
export const HARNESSES: Readonly<Record<string, HarnessInfo>>;
export const HARNESS_IDS: readonly string[];
export const AGY_MODES: readonly AgyMode[];
export const DEFAULT_AGY_MODE: AgyMode;
export const PICTURES: readonly string[];
export const RECORD_FIELDS: readonly string[];
export function slugify(name: string): string;
export function freeId(slug: string, taken: Iterable<string>): string;
export function validId(id: unknown): boolean;
export function validateAgentFields(input: Record<string, unknown>): { data: Record<string, unknown>; error?: undefined } | { error: string; data?: undefined };
export function dispatchProblem(agent: { harness?: string | null; harnessConfig?: unknown } | null | undefined): string | null;
export function isDispatchable(agent: { harness?: string | null; harnessConfig?: unknown } | null | undefined): boolean;
export function isHeadless(agent: { harness?: string | null; harnessConfig?: unknown } | null | undefined): boolean;
export function agyMode(agent: { harness?: string | null; harnessConfig?: unknown } | null | undefined): AgyMode;
