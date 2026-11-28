import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkInternalAuth } from "@/lib/internal-auth";
import { handleWatcher } from "@/lib/mc-api";

export const dynamic = "force-dynamic";

// The agent-status watcher on the agent host: batch (queued writes of one pass) and query (named reads).
// Auth: Authorization: Bearer <INTERNAL_API_SECRET>.
export async function POST(req: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  if (!checkInternalAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { action } = await params;
  const body = await req.json().catch(() => ({}));
  try {
    const { status, body: out } = await handleWatcher(prisma, action, body);
    return NextResponse.json(out, { status });
  } catch (error) {
    console.error("[api/watcher] " + action + " failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
