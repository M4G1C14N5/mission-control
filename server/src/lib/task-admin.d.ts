import type { Mission, PrismaClient } from "@prisma/client";

export type TaskActor = { id: string; isOwner: boolean; via: string; fromOpenClaw?: boolean; createdAs?: string };
export type TaskPatch = {
  title?: string;
  description?: string;
  priority?: string;
  agentId?: string | null;
  harness?: string | null;
  model?: string | null;
};
type Refused = { error: string; status: number; task?: undefined };

export function isRunning(t: Pick<Mission, "status" | "dispatchedAt" | "dispatchInfo">): boolean;
export function editTask(
  prisma: PrismaClient,
  task: Mission,
  patch: TaskPatch,
  who: TaskActor,
): Promise<Refused | { error?: undefined; task: Mission; unchanged?: boolean; approvalReset?: boolean; droppedModel?: string | null }>;
export function deleteTask(prisma: PrismaClient, task: Mission, who: TaskActor, reason?: string): Promise<Refused | { error?: undefined; task: Mission }>;
export function restoreTask(prisma: PrismaClient, task: Mission, who: TaskActor): Promise<Refused | { error?: undefined; task: Mission }>;
export function stopTask(prisma: PrismaClient, task: Mission, who: TaskActor, reason?: string): Promise<Refused | { error?: undefined; task: Mission }>;
