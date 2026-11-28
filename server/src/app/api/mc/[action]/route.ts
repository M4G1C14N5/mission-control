import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkInternalAuth } from "@/lib/internal-auth";
import { handleMc } from "@/lib/mc-api";

export const dynamic = "force-dynamic";

// The mc CLI on the agent host / laptop (thin client since MC task bfe7213d): tasks, task-add, task-park, claim, complete, log, notify, chat, agents,
// and since MC 9b986038 task-reassign/-block/-stop/-submit/-approve/-reject, idea-add, agent-list, migrate-ideas.
// Auth: Authorization: Bearer <INTERNAL_API_SECRET>.
export async function POST(req: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  if (!checkInternalAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { action } = await params;
  const body = await req.json().catch(() => ({}));
  try {
    const { status, body: out } = await handleMc(prisma, action, body);
    return NextResponse.json(out, { status });
  } catch (error) {
    console.error("[api/mc] " + action + " failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
