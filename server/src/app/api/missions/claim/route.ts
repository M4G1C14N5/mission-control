import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { claimMission } from "@/lib/mission-service";

export const dynamic = "force-dynamic";

function checkAuth(req: NextRequest): boolean {
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) return false;
  return req.headers.get("authorization") === `Bearer ${secret}`;
}

export async function POST(req: NextRequest) {
  if (!checkAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const taskId = typeof body?.taskId === "string" ? body.taskId.trim() : "";
  const agentId = typeof body?.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : undefined;

  if (!taskId) {
    return NextResponse.json({ error: "taskId required" }, { status: 400 });
  }

  try {
    const mission = await claimMission(prisma, taskId, agentId);
    return NextResponse.json({ mission });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "claim failed" }, { status: 400 });
  }
}
