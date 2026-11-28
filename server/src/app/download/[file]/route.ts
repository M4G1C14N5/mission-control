import fs from "node:fs";
import { Readable } from "node:stream";
import { agentFile } from "@/lib/agent-install";

// GET /download/mc-linux-<arch>.gz: the single mc binary built into this image
// (cli/build-binary.sh), fetched by install.sh. Same version as the app.
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const f = agentFile(file);
  if (!f) return new Response(`no such download: ${file}\n`, { status: 404 });
  const body = Readable.toWeb(fs.createReadStream(f.file)) as ReadableStream;
  return new Response(body, {
    headers: {
      "content-type": "application/gzip",
      "content-length": String(f.size),
      "cache-control": "no-store",
    },
  });
}
