import type { PrismaClient } from "@prisma/client";

export function handleImport(prisma: PrismaClient, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }>;
export const ORDER: string[];
