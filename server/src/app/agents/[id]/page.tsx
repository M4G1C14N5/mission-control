import { redirect } from "next/navigation";

// An agent's own address, as used in older links: opens it beside the other agents.
export default async function AgentPage({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/agents?agent=${encodeURIComponent(decodeURIComponent((await params).id))}`);
}
