import type { PrismaClient } from "@prisma/client";

export type MissionPriority = "low" | "medium" | "high" | string;

export function createMission(
  prisma: PrismaClient,
  input: {
    title: string;
    agentId?: string | null;
    harness?: string | null;
    model?: string | null;
    priority?: MissionPriority;
    description?: string;
    actorAgentId?: string | null;
    source?: string;
    createdBy?: string | null;
  },
): Promise<Awaited<ReturnType<PrismaClient["mission"]["create"]>>>;

export function approverId(prisma: PrismaClient): Promise<string>;
export function resetApproverCache(): void;

export function needsApproval(agentId: string | null | undefined, createdBy: string | null | undefined): boolean;
export function trustedCreator(by: string | null | undefined): boolean;
export function canAgentApprove(
  agentOrId: { id?: string | null; harness?: string | null; canApprove?: boolean | null; needsApproval?: boolean | null } | string | null | undefined,
  options?: { fromOpenClaw?: boolean },
): boolean;

export function approveMission(
  prisma: PrismaClient,
  taskId: string,
  options?: { by?: string; via?: string; agentId?: string | null },
): Promise<Awaited<ReturnType<PrismaClient["mission"]["update"]>>>;

export function rejectMission(
  prisma: PrismaClient,
  taskId: string,
  options?: { by?: string; via?: string; reason?: string },
): Promise<Awaited<ReturnType<PrismaClient["mission"]["update"]>>>;

export function claimMission(
  prisma: PrismaClient,
  taskId: string,
  agentId?: string | null,
  options?: { auto?: boolean; notify?: boolean },
): Promise<Awaited<ReturnType<PrismaClient["mission"]["update"]>>>;

export function completeMission(
  prisma: PrismaClient,
  taskId: string,
  agentId: string,
  options?: { notify?: boolean },
): Promise<Awaited<ReturnType<PrismaClient["mission"]["update"]>>>;

export function failMission(
  prisma: PrismaClient,
  taskId: string,
  agentId: string,
  error: unknown,
): Promise<Awaited<ReturnType<PrismaClient["mission"]["update"]>>>;

export function logAgentActivity(
  prisma: PrismaClient,
  agentId: string,
  message: string,
  taskName?: string | null,
): Promise<void>;

export function notifyLane(lane: string, message: string, attempt?: number): Promise<void>;

export function normalizePriority(priority: string): "low" | "medium" | "high";


export function decideApproval(
  prisma: PrismaClient,
  taskId: string,
  decision: unknown,
  options?: { by?: string; via?: string },
): Promise<{ status: number; body: Record<string, unknown> }>;

export function ownerHint(description: string | null | undefined): string | null;

export const APPROVAL_AGENTS: Set<string>;
export function approvalAgent(agentId: string | null | undefined): boolean;
export function forgetHarnesses(): void;

export function createIdea(
  prisma: PrismaClient,
  input: {
    title: string;
    description?: string;
    label?: string | null;
    priority?: MissionPriority;
    createdBy?: string | null;
    createdAt?: Date;
    notify?: boolean;
  },
): Promise<Awaited<ReturnType<PrismaClient["mission"]["create"]>>>;

export function submitIdea(
  prisma: PrismaClient,
  taskId: string,
  options: { by: string },
): Promise<Awaited<ReturnType<PrismaClient["mission"]["update"]>> | null>;
