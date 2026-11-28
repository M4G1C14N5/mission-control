import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { decideApproval } from "@/lib/mission-service";

export const dynamic = "force-dynamic";

// Phone approve/reject (DESIGN 14.5), called by the voice-bridge hub.
// Gated by its own MC_APPROVAL_SECRET, not INTERNAL_API_SECRET: agents
// hold the internal secret, and they must not be able to approve their
// own work. Always recorded as approvedBy "phone".
function checkAuth(req: NextRequest): boolean {
  const secret = process.env.MC_APPROVAL_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") || "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!checkAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  try {
    const { status, body: out } = await decideApproval(prisma, id, body?.decision, { by: "phone", via: "the mobile app" });
    return NextResponse.json(out, { status });
  } catch (error) {
    console.error("[approval] failed:", error);
    return NextResponse.json({ error: "approval failed" }, { status: 500 });
  }
}
