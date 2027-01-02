"use client";

import { useActionState } from "react";
import { withOwner } from "@/components/owner-sign-in";
import { setAgentPictureAction, type AgentRecordState } from "@/app/agents/actions";
import { AgentPicture } from "@/components/robots";
import type { Picture } from "@/lib/board";

// Pick the agent's robot. Same as `mc agent set <id> --picture`.
export function PictureForm({ agentId, current, pictures }: { agentId: string; current: Picture | null; pictures: readonly Picture[] }) {
  const [state, action, pending] = useActionState<AgentRecordState, FormData>(withOwner(setAgentPictureAction), null);
  return (
    <details className="open:basis-full">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center rounded-lg bg-field px-4 font-semibold hover:bg-field-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">Change picture</summary>
      <form action={action} className="mt-3">
        <input type="hidden" name="agentId" value={agentId} />
        <div role="group" aria-label="Pictures" className="grid grid-cols-4 gap-2.5">
          {pictures.map((p) => (
            <button key={p} type="submit" name="picture" value={p} disabled={pending} aria-pressed={p === current} aria-label={p[0].toUpperCase() + p.slice(1)} title={p[0].toUpperCase() + p.slice(1)} className={`rounded-[14%] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent ${p === current ? "outline-3 outline-offset-2 outline-ink" : "hover:opacity-85"}`}>
              <AgentPicture picture={p} className="w-full" />
            </button>
          ))}
        </div>
        <p role="status" className={`mt-2 text-sm ${state?.ok ? "text-ink-2" : "text-bad"}`}>{state?.message}</p>
      </form>
    </details>
  );
}
