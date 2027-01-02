"use client";

import { startTransition, useActionState, useId, useRef } from "react";
import { withOwner } from "@/components/owner-sign-in";
import { RotateCcw, Send } from "lucide-react";
import { sendMessageAction, type TaskActionState } from "@/app/missions/actions";

const button =
  "inline-flex min-h-11 sm:min-h-10 items-center justify-center gap-1.5 rounded-md px-3.5 py-2 text-sm font-medium transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

// Write to the task's agent. `options` are an agent's suggested answers: one press sends one.
export function MessageForm({ taskId, agent, options, asks, canRestart }: { taskId: string; agent: string; options: string[]; asks: boolean; canRestart: boolean }) {
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [state, send, sending] = useActionState(async (prev: TaskActionState, data: FormData) => {
    const res = await withOwner(sendMessageAction)(prev, data);
    // The text stays in the box when sending failed.
    if (res?.ok && !data.has("option") && box.current) box.current.value = "";
    return res;
  }, null);

  return (
    <div className="space-y-3">
      {options.length ? (
        <div role="group" aria-label="Suggested answers" className="flex flex-wrap gap-2">
          {options.map((o) => (
            <form key={o} action={send} className="max-w-full">
              <input type="hidden" name="taskId" value={taskId} />
              <input type="hidden" name="text" value={o} />
              <input type="hidden" name="option" value="1" />
              <button type="submit" disabled={sending} className={`${button} max-w-full break-words border border-accent-border bg-accent-bg text-left text-ink hover:border-accent`}>{o}</button>
            </form>
          ))}
        </div>
      ) : null}
      <form
        onSubmit={(e) => {
          // onSubmit, not action: React would empty the box even when sending fails.
          e.preventDefault();
          const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
          startTransition(() => send(data));
        }}
        className="space-y-2"
      >
        <input type="hidden" name="taskId" value={taskId} />
        <label htmlFor={id} className="block text-sm font-medium text-ink">{options.length ? "Or write your own answer" : asks ? "Your answer" : `Message ${agent}`}</label>
        <textarea
          ref={box}
          id={id}
          name="text"
          rows={2}
          maxLength={8000}
          required
          className="w-full rounded-md border border-line-strong bg-bg px-3 py-2 text-base text-ink outline-none focus:border-accent focus:ring-1 focus:ring-accent"
        />
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={sending} className={`${button} bg-accent text-panel hover:bg-accent-hover`}>
            <Send className="h-4 w-4" aria-hidden="true" />
            Send
          </button>
          {canRestart ? (
            <button type="submit" name="restart" value="1" disabled={sending} className={`${button} border border-line-strong bg-panel text-ink hover:bg-panel-muted`}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Send and start again
            </button>
          ) : null}
          <p role="status" aria-live="polite" className={`text-sm ${state?.ok ? "text-status-ok-fg" : "text-status-danger-fg"}`}>{state?.message}</p>
        </div>
      </form>
    </div>
  );
}
