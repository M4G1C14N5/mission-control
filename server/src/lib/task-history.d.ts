import type { PrismaClient, TaskChange } from "@prisma/client";

export function recordChange(
  prisma: PrismaClient,
  change: { taskId: string; actor: string; via?: string; action: string; changes?: object | null; text?: string | null },
): Promise<void>;
export function taskHistory(prisma: PrismaClient, taskId: string, take?: number): Promise<TaskChange[]>;
