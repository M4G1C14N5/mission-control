import fs from "node:fs";
import { agentFile } from "@/lib/agent-install";

// GET /update.sh: the updater (deploy/update.sh). `mc update` fetches and runs it.
// Public like /install.sh: it holds no secret.
export const dynamic = "force-dynamic";

export async function GET() {
  const f = agentFile("update.sh");
  if (!f) return new Response("update.sh is not in this image (MC_AGENT_DIR)\n", { status: 404 });
  return new Response(fs.readFileSync(f.file), {
    headers: { "content-type": "text/x-shellscript; charset=utf-8", "cache-control": "no-store" },
  });
}
