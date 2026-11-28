import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkInternalAuth } from "@/lib/internal-auth";
import { handleImport } from "@/lib/import";

export const dynamic = "force-dynamic";

// One-off SQLite -> Postgres import (MC task bfe7213d). Off unless MC_IMPORT_ENABLED=1.
export async function POST(req: NextRequest) {
  if (process.env.MC_IMPORT_ENABLED !== "1") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!checkInternalAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));
  try {
    const { status, body: out } = await handleImport(prisma, body);
    return NextResponse.json(out, { status });
  } catch (error) {
    console.error("[import] failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
