"use client";

import { useActionState, useState } from "react";
import { AlertTriangle, ChevronDown, Cpu } from "lucide-react";
import { setDefaultModelAction, type DefaultModelState } from "@/app/agents/actions";
import type { AgentModelOption } from "@/lib/agent-model";

// Default model picker on an agent's page (claude, agy, max). MC tasks 401e8d2b, 718d073d.
export function DefaultModelForm({
  agentId,
  defaultModel,
  models,
}: {
  agentId: string;
  defaultModel: string | null;
  models: AgentModelOption[];
}) {
  const [state, action, pending] = useActionState<DefaultModelState, FormData>(setDefaultModelAction, null);
  const savedValue = defaultModel ?? "";
  const [syncedSaved, setSyncedSaved] = useState(savedValue);
  const [selected, setSelected] = useState(savedValue);

  if (savedValue !== syncedSaved) {
    setSyncedSaved(savedValue);
    setSelected(savedValue);
  }

  const selectId = `default-model-${agentId}`;
  const isAllowedSaved = !savedValue || models.some((m) => m.id === savedValue);
  const currentOption = models.find((m) => m.id === savedValue) ?? null;
  const selectedOption = models.find((m) => m.id === selected) ?? null;
  const isUnchanged = selected === savedValue;
  const isSelectingLegacy = Boolean(selected) && !models.some((m) => m.id === selected);

  return (
    <form action={action} className="border-t border-line pt-4 space-y-2.5">
      <input type="hidden" name="agentId" value={agentId} />
      <label
        htmlFor={selectId}
        className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-2"
      >
        <Cpu className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
        <span>Default model</span>
      </label>
      <p className="text-xs text-ink-3">
        Used for dispatched tasks without a Model line. Now:{" "}
        {savedValue ? (
          <>
            <span className="font-medium text-ink">{currentOption ? currentOption.label : savedValue}</span>
            {currentOption ? (
              <span className="ml-1 font-mono text-ink-2">({currentOption.id})</span>
            ) : null}
          </>
        ) : (
          <span className="font-medium text-ink">Harness default</span>
        )}
      </p>

      {!isAllowedSaved ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-status-warn-border bg-status-warn-bg px-3 py-2 text-xs text-status-warn-fg"
        >
          <AlertTriangle className="h-4 w-4 flex-none mt-0.5" aria-hidden="true" />
          <div className="min-w-0">
            Saved default <code className="font-mono font-medium">{savedValue}</code> is not in {agentId}&apos;s
            current allowlist. Choose an allowed model or Harness default to update it.
          </div>
        </div>
      ) : null}

      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative min-w-0 flex-1">
          <select
            id={selectId}
            name="model"
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
            disabled={pending}
            className="w-full min-h-11 sm:min-h-10 appearance-none rounded-md border border-line bg-panel-muted py-2 pl-3 pr-9 text-sm text-ink transition-colors hover:border-line-strong disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <option value="">Harness default</option>
            {!isAllowedSaved ? (
              <option value={savedValue} disabled>
                {savedValue} (not in allowlist)
              </option>
            ) : null}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          <ChevronDown
            className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3"
            aria-hidden="true"
          />
        </div>
        <button
          type="submit"
          disabled={pending || isUnchanged || isSelectingLegacy}
          className="min-h-11 sm:min-h-10 rounded-md border border-accent bg-accent px-4 py-2 text-sm font-medium text-panel transition-colors hover:bg-accent-hover disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {pending ? "Saving..." : "Save"}
        </button>
      </div>

      {selectedOption ? (
        <p className="text-xs text-ink-3">
          Model ID: <code className="font-mono text-ink-2">{selectedOption.id}</code>
        </p>
      ) : null}

      {state ? (
        <p
          role="status"
          aria-live="polite"
          className={`text-xs ${state.ok ? "text-status-ok-fg" : "text-status-danger-fg"}`}
        >
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
