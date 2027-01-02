import type { PrismaClient } from "@prisma/client";

type Result = { status: number; body: Record<string, unknown> };

export function handleMc(prisma: PrismaClient, action: string, body: Record<string, unknown>, opts?: { owner?: boolean }): Promise<Result>;
export function handleWatcher(prisma: PrismaClient, action: string, body: Record<string, unknown>): Promise<Result>;
export const LANES: string[];
export function restartCheck(t: {
  agentId: string | null;
  status: string;
  approval: string | null;
  dispatchInfo: string | null;
  dispatchedAt: Date | number | null;
}): string | null;
export function cleanModels(list: unknown): { id: string; label: string }[];
