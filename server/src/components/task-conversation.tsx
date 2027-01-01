import type { Mission, TaskMessage } from "@prisma/client";
import { RelativeTime } from "@/components/agent-board";
import { LinkifiedText } from "@/components/linkified-text";
import { MessageForm } from "@/components/message-form";
import { AgentPicture } from "@/components/robots";
import { ScrollToEnd } from "@/components/task-panel";
import type { Picture } from "@/lib/board";
import { isRunning } from "@/lib/task-admin";
import { reopenCheck } from "@/lib/task-chat";

const KINDS: Record<string, string> = { question: "question", answer: "answer", update: "update", result: "result" };

type Block = { agentsOnly: boolean; rows: TaskMessage[] };

// The conversation on a task: the owner on the right, agents on the left. What agents say to
// each other is folded.
export function TaskConversation({ task, messages, ownerId, names, pictures, people, nowMs }: {
  task: Mission;
  messages: TaskMessage[];
  ownerId: string;
  names: Record<string, string>;
  pictures: Record<string, Picture>;
  people: string[];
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
    const said = (
      <p className="text-sm text-ink-2">
        <span className="font-semibold text-ink">{mine ? "You" : name(m.sender)}</span>
        {m.to !== ownerId && !(mine && m.to === task.agentId) ? ` to ${name(m.to)}` : ""}
        {KINDS[m.kind] ? `, ${KINDS[m.kind]}` : ""} <RelativeTime date={m.at} nowMs={nowMs} fallback="" />
      </p>
    );
    if (mine) {
      return (
        <li key={m.id} className="flex flex-col items-end pl-10">
          {said}
          <div className="mt-1 rounded-2xl rounded-tr-sm bg-accent px-4 py-2.5 leading-relaxed whitespace-pre-wrap break-words text-panel [&_a]:text-panel [&_a]:underline">
            <LinkifiedText text={m.text} />
          </div>
          {running && m.to && !m.readAt ? <p className="mt-1 text-sm text-ink-2">{name(m.to)} has not read this yet</p> : null}
        </li>
      );
    }
    const box = m === asked ? "mt-1 rounded-2xl rounded-tl-sm bg-you px-4 py-2.5 font-semibold text-you-ink" : m.kind === "result" ? "mt-1 rounded-2xl rounded-tl-sm bg-done px-4 py-2.5" : "";
    return (
      <li key={m.id} className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-3">
        <AgentPicture picture={pictures[m.sender]} name={name(m.sender)} className="w-10" />
        <div className="min-w-0">
          {said}
          <div className={`leading-relaxed whitespace-pre-wrap break-words ${box}`}><LinkifiedText text={m.text} /></div>
        </div>
      </li>
    );
  };

  return (
    <div id="conversation" className="flex min-h-0 flex-1 flex-col">
      <ScrollToEnd on={messages.length}>
        {messages.length ? (
          <ol className="space-y-5">
            {blocks.map((b) => {
              if (!b.agentsOnly) return row(b.rows[0]);
              const senders = [...new Set(b.rows.map((m) => m.sender))];
              return (
                <li key={b.rows[0].id}>
                  <details className="group rounded-xl bg-field px-3.5">
                    <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2.5 text-ink-2 focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
                      <span className="flex -space-x-2">{senders.slice(0, 3).map((id) => <AgentPicture key={id} picture={pictures[id]} name={name(id)} className="w-7" />)}</span>
                      <span>{senders.map(name).join(" and ")}, {b.rows.length} {b.rows.length === 1 ? "message" : "messages"}</span>
                      <span className="ml-auto underline underline-offset-4 group-open:hidden">Show</span>
                      <span className="ml-auto hidden underline underline-offset-4 group-open:inline">Hide</span>
                    </summary>
                    <ol className="space-y-5 pt-2 pb-4">{b.rows.map(row)}</ol>
                  </details>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="text-ink-2">No messages yet.</p>
        )}
      </ScrollToEnd>
      {task.status === "deleted" || task.status === "idea" ? null : (
        <div className="space-y-2 border-t border-line px-4 pt-3 pb-4 md:px-6">
          {task.agentId && !people.includes(task.agentId) ? (
            <>
              <MessageForm taskId={task.id} agent={agent} options={asked && Array.isArray(asked.options) ? asked.options.map(String) : []} asks={Boolean(asked)} canRestart={canRestart} />
              <p className="text-sm text-ink-2">
                {canRestart
                  ? `This task is over. Send only leaves the message here; Send and start again also starts ${agent}.`
                  : asked ? `${agent} goes on with your answer.` : running ? `${agent} reads this at the next step.` : `${agent} reads this before starting.`}{" "}
                A message never approves anything.
              </p>
            </>
          ) : (
            <p className="text-ink-2">Give this task to an agent to write to them here.</p>
          )}
        </div>
      )}
    </div>
  );
}
