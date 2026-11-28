import { NextResponse } from "next/server";
import { loadUsageSummary } from "@/lib/usage-data";

export const dynamic = "force-dynamic";

/**
 * GET /api/usage/limits -> usage per subscription (src/lib/usage-summary.d.ts):
 * 5-hour and weekly limits, today, last 7 days and models today. Read-only, no
 * secrets in it (same exposure as the /usage page). The voice-bridge hub polls it
 * for the phone's `limits` and `usage` topics.
 */
export async function GET() {
  try {
    return NextResponse.json(await loadUsageSummary(), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("[usage/limits] failed:", error);
    return NextResponse.json({ error: "usage summary failed" }, { status: 500 });
  }
}
