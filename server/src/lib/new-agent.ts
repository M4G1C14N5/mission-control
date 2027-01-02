import { HARNESSES } from "@/lib/agent-record";
import { PICTURES, agentPictures, type Picture } from "@/lib/board";
import { prisma } from "@/lib/prisma";

export type HarnessChoice = { id: string; label: string; state: string };

/** What the form for a new agent offers: a free picture, the harnesses and what is known about them, and the boxes. */
export async function newAgentChoices(): Promise<{ pictures: readonly Picture[]; picture: Picture; harnesses: HarnessChoice[]; hosts: string[] }> {
  const [agents, health] = await Promise.all([
    prisma.agentState.findMany().catch(() => []),
    prisma.dataStore.findMany({ where: { key: { startsWith: "agent-health:" } } }).catch(() => []),
  ]);
  const taken = new Set(Object.values(agentPictures(agents)));
  const state = (harness: string) => {
    if (harness === "custom") return "Any command";
    const ids = new Set(agents.filter((a) => a.harness === harness).map((a) => a.id));
    const seen = health.filter((h) => ids.has(h.key.replace("agent-health:", ""))).map((h) => h.data as { installed?: boolean; loggedIn?: boolean | null });
    if (seen.some((s) => s.installed && s.loggedIn !== false)) return "Works here";
    if (seen.some((s) => s.installed)) return "Not signed in";
    return ids.size ? "In use" : "Not used yet";
  };
  return {
    pictures: PICTURES,
    picture: PICTURES.find((p) => !taken.has(p)) ?? PICTURES[0],
    harnesses: Object.entries(HARNESSES).map(([id, h]) => ({ id, label: id === "custom" ? "Your own" : id === "openclaw" ? "OpenClaw" : h.label, state: state(id) })),
    hosts: [...new Set(agents.flatMap((a) => (a.host ? [a.host] : [])))].sort(),
  };
}
