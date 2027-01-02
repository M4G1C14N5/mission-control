import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hasPassword } from "@/lib/settings";
import { captureAgentIntake } from "@/lib/intake";

export const dynamic = "force-dynamic";

/**
 * Agent state endpoint.
 *
 *   GET  /api/agents/state              -> list all agents
 *   POST /api/agents/state              -> upsert one agent's state
 *
 * OpenClaw agents call POST here every N seconds with their current status.
 * Auth: requires `Authorization: Bearer <INTERNAL_API_SECRET>` header so
 * random internet traffic can't write to your dashboard.
 */

function checkAuth(req: NextRequest): boolean {
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) return false;
  const auth = req.headers.get("authorization") || "";
  return auth === `Bearer ${secret}`;
}

export async function GET() {
  const agents = await prisma.agentState.findMany({ orderBy: { updatedAt: "desc" } });
  return NextResponse.json({ agents });
}

export async function POST(req: NextRequest) {
  if (!checkAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));
  const {
    id,
    name,
    emoji,
    role,
    status,
    tasksCompleted,
    totalCost,
    currentTask,
    recentActivity,
  } = body || {};

  if (!id || !name) {
    return NextResponse.json({ error: "id and name required" }, { status: 400 });
  }

  // Role Owner decides who approves, so this can't give it or take it away once there is a password.
  const was = (await prisma.agentState.findUnique({ where: { id: String(id) }, select: { role: true } }))?.role;
  const isOwner = (r: unknown) => /^\s*owner\s*$/i.test(String(r ?? ""));
  const keepRole = isOwner(role) !== isOwner(was) && (await hasPassword(prisma));

  const updated = await prisma.agentState.upsert({
    where: { id: String(id) },
    create: {
      id: String(id),
      name: String(name),
      emoji: emoji ? String(emoji) : null,
      role: role && !keepRole ? String(role) : null,
      status: status ? String(status) : "offline",
      lastActive: new Date(),
      tasksCompleted: Number.isFinite(tasksCompleted) ? Number(tasksCompleted) : 0,
      totalCost: Number.isFinite(totalCost) ? Number(totalCost) : 0,
      currentTask: currentTask ? String(currentTask) : null,
      recentActivity: Array.isArray(recentActivity) ? recentActivity : [],
    },
    update: {
      name: String(name),
      ...(emoji !== undefined && { emoji: emoji ? String(emoji) : null }),
      ...(role !== undefined && !keepRole && { role: role ? String(role) : null }),
      ...(status !== undefined && { status: String(status) }),
      lastActive: new Date(),
      ...(Number.isFinite(tasksCompleted) && { tasksCompleted: Number(tasksCompleted) }),
      ...(Number.isFinite(totalCost) && { totalCost: Number(totalCost) }),
      ...(currentTask !== undefined && { currentTask: currentTask ? String(currentTask) : null }),
      ...(Array.isArray(recentActivity) && { recentActivity }),
    },
  });

  const intake = await captureAgentIntake(body, String(id));

  return NextResponse.json({ agent: updated, intake });
}
