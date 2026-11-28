import fs from "node:fs";
import { agentFile } from "@/lib/agent-install";

// GET /install.sh: the agent box installer (deploy/install.sh), for
//   curl -fsSL <MC>/install.sh | sh -s -- --url <MC> --secret <secret> --owner <you>
// Public on purpose: it holds no secret, the caller passes --secret.
export const dynamic = "force-dynamic";

export async function GET() {
  const f = agentFile("install.sh");
  if (!f) return new Response("install.sh is not in this image (MC_AGENT_DIR)\n", { status: 404 });
  return new Response(fs.readFileSync(f.file), {
    headers: { "content-type": "text/x-shellscript; charset=utf-8", "cache-control": "no-store" },
  });
}
