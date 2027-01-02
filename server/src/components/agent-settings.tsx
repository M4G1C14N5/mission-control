"use client";

import { useActionState, useState, type ReactNode } from "react";
import { withOwner } from "@/components/owner-sign-in";
import { setAgentFieldAction, setDefaultModelAction, type AgentRecordState } from "@/app/agents/actions";

type Option = { value: string; label: string };
const ring = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
export const inputClass = `min-h-11 w-full min-w-0 flex-1 rounded-lg border border-line-strong bg-bg px-3 py-2 text-base text-ink placeholder:text-ink-3 ${ring}`;

/** One setting of an agent: what it is now, and a field for it after Change. */
export function SettingRow({ agentId, name, label, value, shown, options, hint, long = false }: { agentId: string; name: string; label: string; value: string; shown?: ReactNode; options?: Option[]; hint?: string; long?: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<AgentRecordState, FormData>(async (prev, form) => {
    const res = await withOwner(name === "model" ? setDefaultModelAction : setAgentFieldAction)(prev, form);
    if (res?.ok) setOpen(false);
    return res;
  }, null);
  const id = `${agentId}-${name}`;
  const gone = options && value && !options.some((o) => o.value === value);
  return (
    <li className="py-2">
      <div className="grid min-h-11 grid-cols-[6rem_minmax(0,1fr)_auto] items-center gap-3">
        <span className="text-ink-2">{label}</span>
        <span className="font-medium break-words whitespace-pre-line">{shown ?? (options?.find((o) => o.value === value)?.label || value || "Not set")}</span>
        <button type="button" aria-expanded={open} aria-controls={id} aria-label={open ? `Cancel ${label}` : `Change ${label}`} onClick={() => setOpen(!open)} className={`min-h-11 rounded-md font-semibold underline underline-offset-4 ${ring}`}>{open ? "Cancel" : "Change"}</button>
      </div>
      {open ? (
        <form id={id} action={action} className="pt-1 pb-2">
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="field" value={name} />
          <div className="flex items-start gap-2">
            {options ? (
              <select name={name === "model" ? "model" : "value"} aria-label={label} defaultValue={value} autoFocus className={inputClass}>
                {gone ? <option value={value}>{value}</option> : null}
                {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : long ? (
              <textarea name="value" aria-label={label} defaultValue={value} autoFocus rows={5} className={inputClass} />
            ) : (
              <input name="value" aria-label={label} defaultValue={value} autoFocus autoComplete="off" className={inputClass} />
            )}
            <button type="submit" disabled={pending} className={`min-h-11 rounded-lg bg-accent px-4 font-semibold text-panel hover:bg-accent-hover disabled:opacity-50 ${ring}`}>{pending ? "Saving" : "Save"}</button>
          </div>
          {hint ? <p className="mt-1.5 text-sm text-ink-2">{hint}</p> : null}
        </form>
      ) : null}
      <p role="status" className={`text-sm ${state?.ok ? "text-ink-2" : "text-bad"}`}>{state?.message}</p>
    </li>
  );
}
