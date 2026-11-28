import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseEventsQuery, sortEvents, toWire } from "@/lib/agent-events";

export const dynamic = "force-dynamic";

/**
 * GET /api/agents/events -> recent AgentEvent rows, oldest first (src/lib/agent-events.js).
 *   ?since=<epoch ms|ISO>  rows with ts >= since (the caller dedupes by id), up to ?limit
 *   (no since)             the newest ?perAgent rows of each agent
 *   ?agents=a,b            only these agents; ?include=model_call to get model_call rows too
 * Read-only, same exposure as the /agents pages (details are already redacted summaries).
 * The voice-bridge hub polls it for the phone's `feed` topic.
 */
export async function GET(req: NextRequest) {
  const q = parseEventsQuery(req.nextUrl.searchParams);
  if ("error" in q) return NextResponse.json({ error: q.error }, { status: 400 });
  try {
    const base = {
      kind: { notIn: q.exclude },
      ...(q.agents && { agentId: { in: q.agents } }),
    };
    let rows;
    if (q.since !== null) {
      rows = await prisma.agentEvent.findMany({
        where: { ...base, ts: { gte: new Date(q.since) } },
        orderBy: [{ ts: "asc" }, { id: "asc" }],
        take: q.limit,
      });
    } else {
      const ids = q.agents ?? (await prisma.agentEvent.groupBy({ by: ["agentId"], where: base })).map((g) => g.agentId);
      const perAgent = await Promise.all(
        ids.map((agentId) =>
          prisma.agentEvent.findMany({
            where: { ...base, agentId },
            orderBy: [{ ts: "desc" }, { id: "desc" }],
            take: q.perAgent,
          }),
        ),
      );
      rows = perAgent.flat();
    }
    const events = sortEvents(rows.map(toWire));
    return NextResponse.json(
      { v: 1, generatedAt: new Date().toISOString(), events },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    console.error("[agents/events] failed:", error);
    return NextResponse.json({ error: "events query failed" }, { status: 500 });
  }
}
