"use client";

import { useActionState, useId, useState } from "react";
import { withOwner } from "@/components/owner-sign-in";
import { Pencil, RotateCcw, Square, Trash2 } from "lucide-react";
import {
  deleteTaskAction,
  editTaskAction,
  restoreTaskAction,
  stopTaskAction,
  type TaskActionState,
} from "@/app/missions/actions";
import { reconcileModelSelection, type AgentModelOption } from "@/lib/agent-model";
import type { HarnessChoice } from "@/lib/agent-harness";
import { HarnessOptions, harnessHelp, modelListKey } from "@/components/harness-options";

type AgentChoice = { id: string; name: string; harnesses: HarnessChoice[] };

export type EditableTask = {
  id: string;
  title: string;
  description: string;
  priority: string;
  agentId: string | null;
  harness: string | null;
  model: string | null;
  status: string;
  running: boolean;
};

const field =
  "w-full min-h-11 sm:min-h-10 rounded-md border border-line-strong bg-bg px-3 py-2 text-base text-ink outline-none focus:border-accent focus:ring-1 focus:ring-accent disabled:opacity-60";
const button =
  "inline-flex min-h-11 sm:min-h-10 items-center justify-center gap-1.5 rounded-md px-3.5 py-2 text-sm font-medium transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const quiet = `${button} border border-line-strong bg-panel text-ink hover:bg-panel-muted`;

function Status({ state }: { state: TaskActionState }) {
  return (
    <p role="status" aria-live="polite" className={`text-sm ${state?.ok ? "text-status-ok-fg" : "text-status-danger-fg"}`}>
      {state?.message}
    </p>
  );
}

// Edit and delete on the task page. Same rules as `mc task edit|delete`.
export function TaskAdminPanel({
  task,
  agents,
  modelsByAgent,
}: {
  task: EditableTask;
  agents: AgentChoice[];
  modelsByAgent: Readonly<Record<string, readonly AgentModelOption[]>>;
}) {
  const [mode, setMode] = useState<"closed" | "edit" | "delete">("closed");
  const [saved, setSaved] = useState<TaskActionState>(null);
  const [stopped, stop, stopping] = useActionState<TaskActionState, FormData>(withOwner(stopTaskAction), null);

  return (
    <section aria-label="Change this task" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={quiet} aria-expanded={mode === "edit"} onClick={() => { setSaved(null); setMode(mode === "edit" ? "closed" : "edit"); }}>
          <Pencil className="h-4 w-4" aria-hidden="true" />
          Edit
        </button>
        <button type="button" className={quiet} aria-expanded={mode === "delete"} onClick={() => { setSaved(null); setMode(mode === "delete" ? "closed" : "delete"); }}>
          <Trash2 className="h-4 w-4" aria-hidden="true" />
          Delete
        </button>
        {task.running ? (
          <form action={stop}>
            <input type="hidden" name="taskId" value={task.id} />
            <button type="submit" disabled={stopping} className={quiet}>
              <Square className="h-4 w-4" aria-hidden="true" />
              {stopping ? "Stopping..." : "Stop"}
            </button>
          </form>
        ) : null}
        <Status state={saved ?? stopped} />
      </div>
      {mode === "edit" ? (
        <EditForm task={task} agents={agents} modelsByAgent={modelsByAgent} onClose={() => setMode("closed")} onSaved={(s) => { setSaved(s); setMode("closed"); }} />
      ) : null}
      {mode === "delete" ? <DeleteForm task={task} onClose={() => setMode("closed")} /> : null}
    </section>
  );
}

function EditForm({
  task,
  agents,
  modelsByAgent,
  onClose,
  onSaved,
}: {
  task: EditableTask;
  agents: AgentChoice[];
  modelsByAgent: Readonly<Record<string, readonly AgentModelOption[]>>;
  onClose: () => void;
  onSaved: (s: TaskActionState) => void;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<TaskActionState, FormData>(async (prev, formData) => {
    const next = await withOwner(editTaskAction)(prev, formData);
    if (next?.ok) onSaved(next);
    return next;
  }, null);
  // Controlled, so a refused save keeps what was typed (React resets forms after an action).
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [priority, setPriority] = useState(task.priority);
  const [agentId, setAgentId] = useState(task.agentId ?? "");
  const [model, setModel] = useState(task.model ?? "");
  const [harness, setHarness] = useState(task.harness ?? "");
  const choices = agents.find((a) => a.id === agentId)?.harnesses ?? [];
  const models = modelsByAgent[modelListKey(choices, harness)] ?? [];
  // The model stays only if the new agent or harness has it.
  const choose = (nextAgent: string, nextHarness: string) => {
    const next = agents.find((a) => a.id === nextAgent)?.harnesses ?? [];
    setAgentId(nextAgent);
    setHarness(nextHarness);
    setModel(reconcileModelSelection(modelListKey(next, nextHarness), model, modelsByAgent).model);
  };
  const canAssign = !task.running && task.status !== "idea" && task.status !== "completed";

  return (
    <form action={action} className="space-y-4 rounded-xl bg-field p-4">
      <input type="hidden" name="taskId" value={task.id} />
      <div className="space-y-1.5">
        <label htmlFor={`${id}-title`} className="block text-sm font-medium text-ink">Title</label>
        <input id={`${id}-title`} name="title" required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} className={field} autoFocus />
      </div>
      <div className="space-y-1.5">
        <label htmlFor={`${id}-description`} className="block text-sm font-medium text-ink">Description</label>
        <textarea id={`${id}-description`} name="description" rows={10} value={description} onChange={(e) => setDescription(e.target.value)} className={field} />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label htmlFor={`${id}-priority`} className="block text-sm font-medium text-ink">Priority</label>
          <select id={`${id}-priority`} name="priority" value={priority} onChange={(e) => setPriority(e.target.value)} className={field}>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <label htmlFor={`${id}-agent`} className="block text-sm font-medium text-ink">Agent</label>
          <select
            id={`${id}-agent`}
            name="agentId"
            value={agentId}
            disabled={!canAssign}
            onChange={(e) => choose(e.target.value, "")}
            className={field}
          >
            <option value="">Unassigned</option>
            {agentId && !agents.some((a) => a.id === agentId) ? <option value={agentId}>{agentId}</option> : null}
            {agents.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </div>
        {choices.length > 1 || harness ? (
          <div className="space-y-1.5">
            <label htmlFor={`${id}-harness`} className="block text-sm font-medium text-ink">Harness</label>
            <select id={`${id}-harness`} name="harness" value={harness} disabled={task.running} onChange={(e) => choose(agentId, e.target.value)} className={field} aria-describedby={`${id}-harness-help`}>
              <HarnessOptions choices={choices} value={harness} />
            </select>
            <p id={`${id}-harness-help`} className="text-xs text-ink-2">{harnessHelp(choices, harness)}</p>
          </div>
        ) : (
          <input type="hidden" name="harness" value="" disabled={task.running} />
        )}
        <div className="space-y-1.5">
          <label htmlFor={`${id}-model`} className="block text-sm font-medium text-ink">Model</label>
          <select id={`${id}-model`} name="model" value={model} disabled={task.running || !agentId} onChange={(e) => setModel(e.target.value)} className={field}>
            <option value="">Agent default</option>
            {model && !models.some((m) => m.id === model) ? <option value={model}>{model}</option> : null}
            {models.map((m) => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
          </select>
        </div>
      </div>
      {task.running ? (
        <p className="text-sm text-ink-2">
          This task is running, so its agent, harness and model can&apos;t be changed. The agent may not see changes to the text until its next start.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={pending} className={`${button} bg-accent text-panel hover:bg-accent-hover`}>
          {pending ? "Saving..." : "Save changes"}
        </button>
        <button type="button" onClick={onClose} className={quiet}>Cancel</button>
        {state && !state.ok ? <Status state={state} /> : null}
      </div>
    </form>
  );
}

function DeleteForm({ task, onClose }: { task: EditableTask; onClose: () => void }) {
  const id = useId();
  const [state, action, pending] = useActionState<TaskActionState, FormData>(withOwner(deleteTaskAction), null);
  const [reason, setReason] = useState("");
  return (
    <form action={action} className="space-y-3 rounded-lg border border-status-danger-border bg-panel p-4 md:p-5">
      <input type="hidden" name="taskId" value={task.id} />
      <p className="text-sm text-ink">
        {task.running
          ? "This task is running. Stop it first, then you can delete it."
          : "The task disappears from every list. You can bring it back under All tasks, Deleted."}
      </p>
      {task.running ? null : (
        <div className="space-y-1.5">
          <label htmlFor={`${id}-reason`} className="block text-sm font-medium text-ink">Reason (optional)</label>
          <input id={`${id}-reason`} name="reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className={field} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {task.running ? null : (
          <button type="submit" disabled={pending} className={`${button} border border-status-danger-border bg-status-danger-bg text-status-danger-fg hover:opacity-90`}>
            {pending ? "Deleting..." : "Delete task"}
          </button>
        )}
        <button type="button" onClick={onClose} className={quiet}>Cancel</button>
        {state && !state.ok ? <Status state={state} /> : null}
      </div>
    </form>
  );
}

export function RestoreTaskForm({ taskId }: { taskId: string }) {
  const [state, action, pending] = useActionState<TaskActionState, FormData>(withOwner(restoreTaskAction), null);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="taskId" value={taskId} />
      <button type="submit" disabled={pending} className={quiet}>
        <RotateCcw className="h-4 w-4" aria-hidden="true" />
        {pending ? "Restoring..." : "Restore"}
      </button>
      {state && !state.ok ? <Status state={state} /> : null}
    </form>
  );
}
