import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createMission } from "@/lib/mission-service";

export const dynamic = "force-dynamic";

function checkAuth(req: NextRequest): boolean {
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) return false;
  return req.headers.get("authorization") === `Bearer ${secret}`;
}

export async function GET() {
  const missions = await prisma.mission.findMany({
    where: { status: { not: "deleted" } },
    orderBy: [{ createdAt: "desc" }],
    take: 250,
  });

  return NextResponse.json({ missions });
}

export async function POST(req: NextRequest) {
  if (!checkAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  if (!title) {
    return NextResponse.json({ error: "title required" }, { status: 400 });
  }

  const mission = await createMission(prisma, {
    title,
    description: typeof body?.description === "string" ? body.description : "",
    agentId: typeof body?.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : null,
    priority: typeof body?.priority === "string" ? body.priority : "medium",
    actorAgentId: typeof body?.actorAgentId === "string" && body.actorAgentId.trim() ? body.actorAgentId.trim() : null,
    source: typeof body?.source === "string" && body.source.trim() ? body.source.trim() : "api",
    // API callers are agents/scripts, never Tom directly: work for Claude/Agy needs his approval.
    createdBy: "api",
  });

  return NextResponse.json({ mission }, { status: 201 });
}
