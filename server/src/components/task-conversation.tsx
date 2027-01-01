import type { Mission, TaskMessage } from "@prisma/client";
import { RelativeTime } from "@/components/agent-board";
import { LinkifiedText } from "@/components/linkified-text";
import { MessageForm } from "@/components/message-form";
import { isRunning } from "@/lib/task-admin";
import { reopenCheck } from "@/lib/task-chat";

const KINDS: Record<string, string> = { question: "Question", answer: "Answer", update: "Update", result: "Result" };

type Block = { agentsOnly: boolean; rows: TaskMessage[] };

// The conversation on a task: the owner on the right, agents on the left. What agents say to
// each other is folded.
export function TaskConversation({ task, messages, ownerId, names, nowMs }: {
  task: Mission;
  messages: TaskMessage[];
  ownerId: string;
  names: Record<string, string>;
  nowMs: number;
}) {
  const name = (id: string | null) => (id ? (id === ownerId ? "you" : names[id] ?? id) : "nobody yet");
  const blocks: Block[] = [];
  for (const m of messages) {
    const agentsOnly = m.sender !== ownerId && m.to !== ownerId;
    const last = blocks.at(-1);
    if (agentsOnly && last?.agentsOnly) last.rows.push(m);
    else blocks.push({ agentsOnly, rows: [m] });
  }
  const open = ["pending", "active", "blocked"].includes(task.status);
  const asked = open && task.askedAt ? messages.findLast((m) => m.kind === "question") : undefined;
  const running = isRunning(task);
  const canRestart = !open && !reopenCheck(task);
  const agent = name(task.agentId);

  const row = (m: TaskMessage) => {
    const mine = m.sender === ownerId;
    return (
      <li key={m.id} className={`flex flex-col gap-1 ${mine ? "items-end" : "items-start"}`}>
        <p className="text-xs text-ink-2">
          <span className="font-semibold text-ink">{mine ? "You" : name(m.sender)}</span>
          {m.to !== ownerId && !(mine && m.to === task.agentId) ? ` to ${name(m.to)}` : ""}
          {KINDS[m.kind] ? ` · ${KINDS[m.kind]}` : ""} · <RelativeTime date={m.at} nowMs={nowMs} fallback="" />
        </p>
        <div className={`max-w-[92%] rounded-xl border px-3.5 py-2.5 text-sm leading-relaxed text-ink whitespace-pre-wrap break-words sm:max-w-[80%] ${
          mine ? "rounded-br-sm border-accent-border bg-accent-bg" : m === asked ? "rounded-bl-sm border-status-warn-border bg-status-warn-bg/60" : "rounded-bl-sm border-line bg-panel-muted/40"
        }`}>
          <LinkifiedText text={m.text} />
        </div>
        {mine && running && m.to && !m.readAt ? <p className="text-xs text-ink-3">{name(m.to)} has not read this yet</p> : null}
      </li>
    );
  };

  return (
    <section
      aria-labelledby="conversation"
      className={`space-y-4 rounded-lg border bg-panel p-5 md:p-6 ${asked ? "border-status-warn-border" : "border-line"}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="conversation" className="text-base font-semibold text-ink">Conversation</h2>
        {asked ? <span className="rounded-full border border-status-warn-border bg-status-warn-bg px-2.5 py-0.5 text-xs font-semibold text-status-warn-fg">{name(asked.sender)} waits for your answer</span> : null}
      </div>
      {messages.length ? (
        <ol className="space-y-4">
          {blocks.map((b) =>
            b.agentsOnly ? (
              <li key={b.rows[0].id}>
                <details className="rounded-md border border-line px-3.5 py-2 text-sm">
                  <summary className="cursor-pointer py-1 text-ink-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                    {b.rows.length} {b.rows.length === 1 ? "message" : "messages"} between agents ({[...new Set(b.rows.map((m) => name(m.sender)))].join(", ")})
                  </summary>
                  <ol className="space-y-4 py-3">{b.rows.map(row)}</ol>
                </details>
              </li>
            ) : row(b.rows[0])
          )}
        </ol>
      ) : (
        <p className="text-sm text-ink-2">No messages yet.</p>
      )}
      {task.status === "deleted" || task.status === "idea" ? null : task.agentId ? (
        <>
          <MessageForm taskId={task.id} agent={agent} options={asked && Array.isArray(asked.options) ? asked.options.map(String) : []} canRestart={canRestart} />
          <p className="text-xs text-ink-2">
            {canRestart
              ? `This task is ${task.status}. Send only keeps the message here; Send and start again also starts ${agent}.`
              : asked ? `${agent} goes on with your answer.` : running ? `${agent} reads this the next time they check for messages.` : `${agent} reads this when the task starts.`}{" "}
            A message never approves anything.
          </p>
        </>
      ) : (
        <p className="text-sm text-ink-2">Assign an agent to write to them here.</p>
      )}
    </section>
  );
}
