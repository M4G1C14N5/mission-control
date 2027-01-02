import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { NewAgentForm } from "@/components/new-agent-form";
import { newAgentChoices } from "@/lib/new-agent";

export const dynamic = "force-dynamic";

export default async function NewAgentPage() {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-3 md:px-6 md:py-6">
      <Link href="/agents" className="inline-flex min-h-11 items-center gap-1 rounded-sm font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent"><ChevronLeft className="h-5 w-5" aria-hidden="true" />All agents</Link>
      <h1 className="mt-1 mb-6 text-2xl font-bold tracking-tight">Add a new agent</h1>
      <NewAgentForm {...(await newAgentChoices())} />
    </div>
  );
}
