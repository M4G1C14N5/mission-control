import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { MODEL_CONFIG_VERSION, loadAgentModels } from "@/lib/agent-model";

export const dynamic = "force-dynamic";

/**
 * GET /api/agents/models -> models per agent: the live lists the watcher and `mc agent add`
 * probed from each agent's harness (MC task 769bc310), over config/agent-models.json
 * (MC task 718d073d). Pass ?agent=<id> to fetch one agent's list.
 * Read-only, no secrets (same exposure as /api/usage/limits).
 */
export async function GET(req: NextRequest) {
  const agents = await loadAgentModels(prisma);
  const agentParam = req.nextUrl.searchParams.get("agent")?.trim();
  if (agentParam) {
    if (!agents[agentParam]) {
      return NextResponse.json(
        { error: `No model list for "${agentParam}" (agents without a harness, and openclaw agents, have none). Lists exist for: ${Object.keys(agents).join(", ")}.` },
        { status: 400 },
      );
    }
    return NextResponse.json(
      { version: MODEL_CONFIG_VERSION, agent: agentParam, models: agents[agentParam] },
      { headers: { "cache-control": "no-store" } },
    );
  }
  return NextResponse.json({ version: MODEL_CONFIG_VERSION, agents }, { headers: { "cache-control": "no-store" } });
}
