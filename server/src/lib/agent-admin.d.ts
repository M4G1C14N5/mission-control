import type { AgentState, PrismaClient } from "@prisma/client";
import type { HarnessOp } from "./agent-harness";

export function saveHarnessChange(
  prisma: PrismaClient,
  agentId: string,
  change: { op: HarnessOp; harness: string; fields?: Record<string, unknown> },
  by: string,
): Promise<{ agent: AgentState; message: string; error?: undefined } | { error: string; agent?: undefined; message?: undefined }>;
