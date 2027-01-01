"use client";

import { useActionState, useState } from "react";
import { Plus, Terminal } from "lucide-react";
import { agentHarnessAction, type AgentRecordState } from "@/app/agents/actions";
import type { AgentModelOption } from "@/lib/agent-model";

type Added = {
  harness: string;
  label: string;
  asks: boolean;
  defaultModel: string | null;
  unixUser: string | null;
  workdir: string | null;
  extraArgs: string | null;
  models: readonly AgentModelOption[];
};

const field =
  "w-full min-h-11 sm:min-h-10 rounded-md border border-line-strong bg-bg px-3 py-2 text-sm text-ink outline-none focus:border-accent focus:ring-1 focus:ring-accent disabled:opacity-60";
const button =
  "inline-flex min-h-11 sm:min-h-10 items-center justify-center gap-1.5 rounded-md border border-line-strong bg-panel px-3.5 py-2 text-sm font-medium text-ink transition-colors hover:bg-panel-muted disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

// The harnesses an agent may use besides its default. Same rules as `mc agent harness`.
export function AgentHarnesses({
  agentId,
  toolLock,
  defaultLabel,
  added,
  available,
}: {
  agentId: string;
  toolLock: boolean;
  defaultLabel: string;
  added: Added[];
  available: { harness: string; label: string }[];
}) {
  const [state, action, pending] = useActionState<AgentRecordState, FormData>(agentHarnessAction, null);
  return (
    <section aria-labelledby={`harnesses-${agentId}`} className="space-y-3 border-t border-line pt-4">
      <div className="space-y-1">
        <h2 id={`harnesses-${agentId}`} className="flex items-center gap-1.5 text-sm font-semibold text-ink">
          <Terminal className="h-4 w-4 text-accent" aria-hidden="true" />
          Other harnesses
        </h2>
        <p className="text-sm text-ink-2">
          Tasks run on {defaultLabel} unless they name one of these.
          {toolLock ? " This agent's tools are restricted there, so every other harness asks you each time." : ""}
        </p>
      </div>

      {added.length ? (
        <ul className="divide-y divide-line rounded-md border border-line">
          {added.map((h) => (
            <Row key={h.harness} agentId={agentId} toolLock={toolLock} h={h} action={action} pending={pending} />
          ))}
        </ul>
      ) : null}

      {available.length ? (
        <form action={action} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="op" value="add" />
          <label htmlFor={`add-harness-${agentId}`} className="sr-only">Harness to add</label>
          <select id={`add-harness-${agentId}`} name="harness" className={`${field} sm:w-56`}>
            {available.map((h) => (
              <option key={h.harness} value={h.harness}>{h.label}</option>
            ))}
          </select>
          <button type="submit" disabled={pending} className={button}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add harness
          </button>
        </form>
      ) : null}
      <p role="status" aria-live="polite" className={`text-sm ${state && !state.ok ? "text-status-danger-fg" : "text-ink-2"}`}>
        {state ? state.message : available.length ? "A new one asks you each time until you change that." : ""}
      </p>
    </section>
  );
}

function Row({ agentId, toolLock, h, action, pending }: { agentId: string; toolLock: boolean; h: Added; action: (f: FormData) => void; pending: boolean }) {
  const [open, setOpen] = useState(false);
  const [sure, setSure] = useState(false);
  const id = `harness-${agentId}-${h.harness}`;
  const hidden = (op: string) => (
    <>
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="harness" value={h.harness} />
      <input type="hidden" name="op" value={op} />
    </>
  );
  return (
    <li className="space-y-3 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink">{h.label}</p>
          <p className="text-sm text-ink-2 break-words">
            {h.asks ? "Asks you each time" : "Starts on its own"}, {h.defaultModel ? `model ${h.defaultModel}` : "its default model"}
          </p>
        </div>
        <button type="button" aria-expanded={open} aria-controls={id} aria-label={`Change ${h.label}`} onClick={() => { setOpen(!open); setSure(false); }} className={button}>
          {open ? "Close" : "Change"}
        </button>
      </div>
      {open ? (
        <div id={id} className="space-y-3">
          <form action={action} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {hidden("set")}
            <div className="space-y-1.5">
              <label htmlFor={`${id}-start`} className="block text-sm font-medium text-ink">When a task uses it</label>
              <select id={`${id}-start`} name="start" defaultValue={h.asks ? "ask" : "auto"} disabled={toolLock} className={field}>
                <option value="ask">Ask me each time</option>
                <option value="auto">Start on its own</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label htmlFor={`${id}-model`} className="block text-sm font-medium text-ink">Model</label>
              {h.models.length ? (
                <select id={`${id}-model`} name="model" defaultValue={h.defaultModel ?? ""} className={field}>
                  <option value="">Harness default</option>
                  {h.defaultModel && !h.models.some((m) => m.id === h.defaultModel) ? <option value={h.defaultModel}>{h.defaultModel}</option> : null}
                  {h.models.map((m) => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))}
                </select>
              ) : (
                <input id={`${id}-model`} name="model" defaultValue={h.defaultModel ?? ""} placeholder="Harness default" className={field} />
              )}
            </div>
            <div className="space-y-1.5">
              <label htmlFor={`${id}-workdir`} className="block text-sm font-medium text-ink">Working folder</label>
              <input id={`${id}-workdir`} name="workdir" defaultValue={h.workdir ?? ""} className={`${field} font-mono`} />
            </div>
            {h.harness === "antigravity" ? null : (
              <div className="space-y-1.5">
                <label htmlFor={`${id}-user`} className="block text-sm font-medium text-ink">Unix user</label>
                <input id={`${id}-user`} name="unixUser" defaultValue={h.unixUser ?? ""} placeholder="The watcher's user" className={`${field} font-mono`} />
              </div>
            )}
            <div className="space-y-1.5">
              <label htmlFor={`${id}-args`} className="block text-sm font-medium text-ink">Extra arguments</label>
              <input id={`${id}-args`} name="extraArgs" defaultValue={h.extraArgs ?? ""} className={`${field} font-mono`} />
            </div>
            <div className="sm:col-span-2">
              <button type="submit" disabled={pending} className={button}>{pending ? "Saving..." : `Save ${h.label}`}</button>
            </div>
          </form>
          <div className="flex flex-wrap gap-2 border-t border-line pt-3">
            {toolLock ? null : (
              <form action={action}>
                {hidden("default")}
                <button type="submit" disabled={pending} className={button}>Make it the default</button>
              </form>
            )}
            {sure ? (
              <form action={action}>
                {hidden("remove")}
                <button type="submit" disabled={pending} className={`${button} text-status-danger-fg`}>Yes, remove {h.label}</button>
              </form>
            ) : (
              <button type="button" onClick={() => setSure(true)} className={button}>Remove</button>
            )}
          </div>
        </div>
      ) : null}
    </li>
  );
}
