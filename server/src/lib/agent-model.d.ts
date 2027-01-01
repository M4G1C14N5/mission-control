import type { AgentState, PrismaClient } from "@prisma/client";

export interface AgentModelOption {
  readonly id: string;
  readonly label: string;
}

export const MODEL_AGENTS: readonly string[];
export const MODEL_CONFIG_VERSION: number;
export const AGENT_MODELS: Readonly<Record<string, readonly AgentModelOption[]>>;

export function validModelId(id: unknown): string | null;
export function getAllowedModels(agentId: string): AgentModelOption[];
export function getAllowedModelIds(agentId: string): string[];
export function getModelLabel(agentId: string, modelId: string | null | undefined): string | null;
export function isModelAllowedForAgent(agentId: string, modelId: unknown): string | null;
export interface ModelOpts {
  harness?: string | null;
  models?: Readonly<Record<string, readonly AgentModelOption[]>>;
  key?: string;
}
export const LIVE_PREFIX: string;
export function modelSettable(agentId: string, harness?: string | null): boolean;
export function loadAgentModels(prisma: PrismaClient): Promise<Record<string, AgentModelOption[]>>;
export function validateModelForAgent(
  agentId: string,
  modelId: unknown,
  opts?: ModelOpts,
): { ok: true; model: string; error?: undefined } | { ok: false; error: string; model?: undefined };
export function modelHint(description: string | null | undefined): string | null;
export function withModelLine(description: string | null | undefined, model: string): string;
export function stripModelLine(description: string | null | undefined): string;
export function taskModel(task: { model?: string | null; description?: string | null } | null | undefined): string | null;
export function checkTaskChoice(
  prisma: PrismaClient,
  agent: AgentState | null,
  choice: { harness?: string | null; model?: string | null },
): Promise<{ harness: string | null; model: string | null; error?: undefined } | { error: string; harness?: undefined; model?: undefined }>;
export function reconcileModelSelection(
  nextAgentId: string | null | undefined,
  currentModel: string | null | undefined,
  modelsByAgent?: Readonly<Record<string, readonly AgentModelOption[]>>,
): { models: AgentModelOption[]; enabled: boolean; model: string };
export function resolveModel(
  task: { agentId?: string | null; harness?: string | null; model?: string | null; description?: string | null },
  agents?: Record<string, { defaultModel?: string | null; harness?: string | null } | undefined>,
): { model: string | null; from: "task" | "agent default" | "harness default" };
export function setAgentDefaultModel(
  prisma: PrismaClient,
  agentId: string,
  model: string | null,
): Promise<
  | { agent: { id: string; defaultModel: string | null }; error?: undefined; status?: undefined }
  | { agent?: undefined; error: string; status: number }
>;
