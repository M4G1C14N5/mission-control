import type { Mission, PrismaClient, TaskMessage } from "@prisma/client";
import type { TaskActor } from "./task-admin";

export const MAX_TEXT: number;
export function reopenCheck(t: Mission): string | null;
export function conversation(prisma: PrismaClient, taskId: string, take?: number): Promise<TaskMessage[]>;
export function sendMessage(
  prisma: PrismaClient,
  task: Mission,
  who: TaskActor,
  input: { text: string; to?: string; restart?: boolean },
): Promise<{ error: string; status: number; message?: undefined; started?: undefined } | { error?: undefined; message: TaskMessage; started: boolean }>;
