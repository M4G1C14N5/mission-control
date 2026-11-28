import Link from "next/link";
import {
  MessagesSquare,
  Square,
  Send,
  Plus,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  PauseCircle,
  MinusCircle,
  Sparkles,
  ArrowLeft,
} from "lucide-react";
import { prisma } from "@/lib/prisma";
import { AutoRefresh } from "@/components/AutoRefresh";
import { RelativeTime } from "@/components/agent-board";
import { startChatAction, continueChatAction, stopChatAction } from "./actions";

export const dynamic = "force-dynamic";

interface StatusMeta {
  label: string;
  cls: string;
  kind: "running" | "done" | "needs_input" | "error" | "stopped";
}

const STATUS_META: Record<string, StatusMeta> = {
  running: {
    label: "Running",
    cls: "border-status-active-border bg-status-active-bg text-status-active-fg",
    kind: "running",
  },
  done: {
    label: "Done",
    cls: "border-status-ok-border bg-status-ok-bg text-status-ok-fg",
    kind: "done",
  },
  needs_input: {
    label: "Needs input",
    cls: "border-status-warn-border bg-status-warn-bg text-status-warn-fg",
    kind: "needs_input",
  },
  error: {
    label: "Error",
    cls: "border-status-danger-border bg-status-danger-bg text-status-danger-fg",
    kind: "error",
  },
  stopped: {
    label: "Stopped",
    cls: "border-status-neutral-border bg-status-neutral-bg text-status-neutral-fg",
    kind: "stopped",
  },
};

function StatusBadge({ status }: { status: string }) {
  const meta = STATUS_META[status] || STATUS_META.stopped;
  const iconCls = "h-3 w-3 flex-none";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${meta.cls}`}
    >
      {meta.kind === "running" ? (
        <Sparkles className={`${iconCls} animate-pulse`} aria-hidden="true" />
      ) : meta.kind === "done" ? (
        <CheckCircle2 className={iconCls} aria-hidden="true" />
      ) : meta.kind === "needs_input" ? (
        <PauseCircle className={iconCls} aria-hidden="true" />
      ) : meta.kind === "error" ? (
        <XCircle className={iconCls} aria-hidden="true" />
      ) : (
        <MinusCircle className={iconCls} aria-hidden="true" />
      )}
      <span>{meta.label}</span>
    </span>
  );
}

interface ParticipantMeta {
  key: string;
  label: string;
  emoji: string;
  harness?: string | null;
}

const KNOWN_SENDERS: Record<string, { label: string; emoji: string }> = {
  me: { label: "Me", emoji: "🧑" },
  claude: { label: "Claude", emoji: "✳️" },
  agy: { label: "Agy", emoji: "🚀" },
  max: { label: "Max", emoji: "🟣" },
};

function getSenderMeta(
  sender: string,
  agentsById?: Map<string, { name: string; emoji: string | null; harness: string | null }>,
): ParticipantMeta {
  const key = (sender || "").trim().toLowerCase();
  const rec = agentsById?.get(key);
  if (rec) {
    return {
      key,
      label: rec.name || key,
      emoji: rec.emoji || (rec.harness === "openclaw" ? "🪐" : "🤖"),
      harness: rec.harness,
    };
  }
  if (key in KNOWN_SENDERS) {
    return { key, ...KNOWN_SENDERS[key] };
  }
  const label = key ? key.charAt(0).toUpperCase() + key.slice(1) : "Agent";
  return { key: key || "agent", label, emoji: "🤖" };
}

function getParticipants(
  messages: Array<{ sender: string }>,
  agentsById?: Map<string, { name: string; emoji: string | null; harness: string | null }>,
): ParticipantMeta[] {
  const seen = new Set<string>();
  const participants: ParticipantMeta[] = [];
  for (const m of messages) {
    const meta = getSenderMeta(m.sender, agentsById);
    if (!seen.has(meta.key)) {
      seen.add(meta.key);
      participants.push(meta);
    }
  }
  return participants;
}

function ParticipantList({
  participants,
  compact = false,
}: {
  participants: ParticipantMeta[];
  compact?: boolean;
}) {
  if (participants.length === 0) {
    return <span className="text-xs text-ink-3">No participants yet</span>;
  }

  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      aria-label={`Participants: ${participants.map((p) => p.label).join(", ")}`}
    >
      {participants.map((p) => (
        <span
          key={p.key}
          className={`inline-flex items-center gap-1 rounded-sm border border-line bg-panel-muted text-ink-2 font-medium ${
            compact ? "px-1.5 py-0.5 text-xs" : "px-2 py-0.5 text-xs"
          }`}
        >
          <span aria-hidden="true">{p.emoji}</span>
          <span>{p.label}</span>
        </span>
      ))}
    </div>
  );
}

async function getData(selectedId?: string) {
  const now = new Date();
  try {
    const [chats, agents] = await Promise.all([
      prisma.chat.findMany({
        orderBy: { updatedAt: "desc" },
        take: 100,
        include: {
          messages: {
            select: { sender: true },
            orderBy: [{ round: "asc" }, { createdAt: "asc" }],
          },
        },
      }),
      prisma.agentState.findMany({
        select: { id: true, name: true, emoji: true, harness: true },
      }),
    ]);
    const selected =
      selectedId && chats.some((c) => c.id === selectedId)
        ? await prisma.chat.findUnique({
            where: { id: selectedId },
            include: {
              messages: { orderBy: [{ round: "asc" }, { createdAt: "asc" }] },
            },
          })
        : null;
    const agentsById = new Map(
      agents.map((a) => [a.id.toLowerCase(), { name: a.name, emoji: a.emoji, harness: a.harness }]),
    );
    return { chats, selected, agentsById, nowMs: now.getTime() };
  } catch {
    return { chats: [], selected: null, agentsById: new Map(), nowMs: now.getTime() };
  }
}

export default async function ChatPage({
  searchParams,
}: {
  searchParams: Promise<{ c?: string }>;
}) {
  const { c } = await searchParams;
  const { chats, selected, agentsById, nowMs } = await getData(c);
  const anyRunning = chats.some((chat) => chat.status === "running");

  return (
    <div className="h-[calc(100dvh-3.5rem)] md:h-dvh flex flex-col">
      {anyRunning ? (
        <AutoRefresh interval={2000} />
      ) : (
        <AutoRefresh interval={5000} />
      )}
      <div className="flex-1 min-h-0 flex">
        {/* Chat list */}
        <aside
          aria-label="Agent chats list"
          className={`${
            selected ? "hidden md:flex" : "flex"
          } w-full md:w-80 flex-none flex-col border-r border-line bg-panel min-h-0`}
        >
          <div className="p-4 border-b border-line space-y-3">
            <div className="flex items-center gap-2">
              <MessagesSquare
                className="h-4 w-4 text-accent flex-none"
                aria-hidden="true"
              />
              <h1 className="text-base font-semibold text-ink">Agent chats</h1>
            </div>
            <form action={startChatAction} className="flex flex-col gap-2">
              <input
                type="text"
                name="task"
                aria-label="Task description for new chat"
                placeholder="Describe a task to kick off..."
                required
                className="w-full rounded-md border border-line bg-bg px-3 py-2 text-sm text-ink placeholder:text-ink-3 outline-none focus:border-accent focus:ring-1 focus:ring-accent"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 rounded-md bg-ink px-3 py-2 text-sm font-medium text-panel hover:bg-ink-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>New chat</span>
              </button>
            </form>
          </div>

          <nav
            aria-label="Conversation history"
            className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5"
          >
            {chats.length === 0 ? (
              <p className="text-ink-3 text-sm p-4 text-center">
                No chats yet. Start one above.
              </p>
            ) : (
              chats.map((chat) => {
                const isSelected = selected?.id === chat.id;
                const participants = getParticipants(chat.messages, agentsById);
                return (
                  <Link
                    key={chat.id}
                    href={`/chat?c=${chat.id}`}
                    aria-current={isSelected ? "page" : undefined}
                    className={`block rounded-lg border px-3 py-2.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent space-y-2 ${
                      isSelected
                        ? "border-line-strong bg-panel-muted"
                        : "border-transparent hover:border-line hover:bg-panel-muted/50"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-medium text-ink truncate">
                        {chat.title}
                      </span>
                      <StatusBadge status={chat.status} />
                    </div>
                    <ParticipantList participants={participants} compact />
                    <div className="text-xs text-ink-3">
                      <RelativeTime
                        date={chat.updatedAt || chat.createdAt}
                        nowMs={nowMs}
                        fallback="just now"
                      />
                    </div>
                  </Link>
                );
              })
            )}
          </nav>
        </aside>

        {/* Conversation */}
        <section
          aria-label="Selected conversation"
          className={`${
            selected ? "flex" : "hidden md:flex"
          } flex-1 min-w-0 flex-col min-h-0 bg-bg`}
        >
          {!selected ? (
            <div className="flex-1 grid place-items-center text-ink-3 text-sm p-6 text-center">
              Select a chat, or start a new one to watch your agents collaborate.
            </div>
          ) : (
            <Conversation selected={selected} agentsById={agentsById} />
          )}
        </section>
      </div>
    </div>
  );
}

function Conversation({
  selected,
  agentsById,
}: {
  selected: NonNullable<Awaited<ReturnType<typeof getData>>["selected"]>;
  agentsById: Awaited<ReturnType<typeof getData>>["agentsById"];
}) {
  const running = selected.status === "running";
  const participants = getParticipants(selected.messages, agentsById);
  const agentParticipants = participants.filter((p) => p.key !== "me");
  const workingLabel =
    agentParticipants.length > 0
      ? `${agentParticipants.map((p) => p.label).join(" and ")} ${
          agentParticipants.length === 1 ? "is" : "are"
        } working.`
      : "Agents are working.";

  return (
    <>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-4 border-b border-line bg-panel">
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Link
              href="/chat"
              className="md:hidden inline-flex items-center gap-1 text-xs font-medium text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm flex-none"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Chats</span>
            </Link>
            <h2 className="font-semibold text-base text-ink truncate">
              {selected.title}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-ink-3">Participants:</span>
            <ParticipantList participants={participants} />
          </div>
        </div>
        <div className="flex-none">
          <StatusBadge status={selected.status} />
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
        {selected.messages.map((m, i, arr) => {
          const senderMeta = getSenderMeta(m.sender, agentsById);
          const mine = senderMeta.key === "me";
          const showRound = i === 0 || arr[i - 1].round !== m.round;
          return (
            <div key={m.id}>
              {showRound ? (
                <div className="flex items-center gap-2 my-3">
                  <div className="flex-1 h-px bg-line" />
                  <span className="text-xs uppercase tracking-wider text-ink-3 font-medium">
                    Round {m.round}
                  </span>
                  <div className="flex-1 h-px bg-line" />
                </div>
              ) : null}
              <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                <div className="max-w-[85%] md:max-w-[75%]">
                  <div
                    className={`flex items-center gap-1.5 mb-1 text-xs text-ink-3 ${
                      mine ? "justify-end" : ""
                    }`}
                  >
                    <span aria-hidden="true">{senderMeta.emoji}</span>
                    <span className="font-medium text-ink-2">
                      {senderMeta.label}
                    </span>
                  </div>
                  <div
                    className={`px-3.5 py-2.5 rounded-xl text-sm leading-relaxed whitespace-pre-wrap break-words border ${
                      mine
                        ? "bg-accent-bg border-accent-border text-ink rounded-br-sm"
                        : senderMeta.harness === "openclaw"
                        ? "bg-panel border-status-active-border text-ink rounded-bl-sm"
                        : "bg-panel border-line text-ink rounded-bl-sm"
                    }`}
                  >
                    {m.content}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
        {running ? (
          <div className="flex items-center gap-2 text-xs text-status-active-fg pl-1 pt-1">
            <AlertTriangle
              className="h-3.5 w-3.5 animate-pulse"
              aria-hidden="true"
            />
            <span>Relay running...</span>
          </div>
        ) : null}
      </div>

      {/* Composer */}
      <div className="p-4 border-t border-line bg-panel">
        {running ? (
          <form action={stopChatAction} className="flex items-center gap-3">
            <input type="hidden" name="chatId" value={selected.id} />
            <span className="text-xs text-ink-2 flex-1">
              {workingLabel} Stop to take over.
            </span>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-md border border-status-danger-border bg-status-danger-bg px-4 py-2 text-sm font-medium text-status-danger-fg hover:opacity-90 transition-opacity focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Stop</span>
            </button>
          </form>
        ) : (
          <form action={continueChatAction} className="flex items-center gap-2">
            <input type="hidden" name="chatId" value={selected.id} />
            <input
              type="text"
              name="content"
              aria-label="Reply message"
              placeholder={
                selected.status === "needs_input"
                  ? "Add guidance to restart the relay..."
                  : "Reply to restart the relay..."
              }
              required
              className="flex-1 rounded-md border border-line bg-bg px-3 py-2 text-sm text-ink placeholder:text-ink-3 outline-none focus:border-accent focus:ring-1 focus:ring-accent"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-md bg-ink px-4 py-2 text-sm font-medium text-panel hover:bg-ink-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              <span>Send</span>
            </button>
          </form>
        )}
      </div>
    </>
  );
}
