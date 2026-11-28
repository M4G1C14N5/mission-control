/**
 * Chat relay engine.
 *
 * Runs the coding-agent (`claude-code` harness) <-> OpenClaw-agent (`openclaw`
 * harness) loop for one Chat and persists every line to the DB (Chat + Message
 * tables). Sender ids and display names come from the registered `AgentState`
 * records for those harnesses (falling back to `"claude"` and `"openclaw"` when
 * no matching record is registered).
 *
 * Written as a CommonJS module, like src/lib/mission-service.js, so BOTH the
 * Next.js app (TS import) and the `mc` CLI (node require) can use the exact
 * same engine.
 *
 * Relay rules (from the spec):
 *   - Operator posts a task -> Claude.start(task) -> reply -> OpenClaw.send.
 *   - If the OpenClaw reply contains "TASK DONE"       -> status "done".
 *   - Otherwise feed the reply back to Claude.resume -> OpenClaw, and so on.
 *   - After MAX_ROUNDS (5) with no "TASK DONE"         -> status "needs_input",
 *     stop, and notify the operator (reuses notifyLane -> Discord).
 *   - Operator posts into a paused/finished chat       -> that message goes to
 *     Claude (resume) and the loop restarts with a fresh 5-round cap.
 *   - Stop ends a running loop immediately             -> status "stopped".
 *
 * Trigger boundary: only the operator starts or continues a chat (web server
 * actions, or the `mc chat` CLI). There is no HTTP route an agent can call to
 * trigger Claude.
 */

const path = require("path");
const { createAdapters } = require("./adapters");

const MAX_ROUNDS = 5;
const DONE_MARKER = "TASK DONE";

// In-memory registry of loops running IN THIS PROCESS. Used to prevent a
// second concurrent loop for the same chat and to signal an immediate stop.
// Cross-process stop (e.g. web "Stop" while a CLI loop runs) is handled by
// re-reading chat.status from the DB each iteration.
const runningChats = new Map();

function isRunning(chatId) {
  return runningChats.has(chatId);
}

function requestStop(chatId) {
  const handle = runningChats.get(chatId);
  if (handle) handle.cancelled = true;
}

function truncate(s, n) {
  s = String(s || "");
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

async function resolveRelayParticipants(prisma) {
  let claudeSender = "claude";
  let openclawSender = "openclaw";
  let openclawName = "Reviewer";
  if (prisma && prisma.agentState && typeof prisma.agentState.findMany === "function") {
    try {
      const rows = await prisma.agentState.findMany({
        select: { id: true, name: true, harness: true },
        orderBy: { id: "asc" },
      });
      const claudeRec = rows.find((r) => r.harness === "claude-code") || rows.find((r) => r.id === "claude");
      const ocRec = rows.find((r) => r.harness === "openclaw");
      if (claudeRec) claudeSender = claudeRec.id;
      if (ocRec) {
        openclawSender = ocRec.id;
        openclawName = ocRec.name || ocRec.id;
      }
    } catch {
      /* fallback when agentState is unavailable (e.g. chatPrisma on CLI) */
    }
  }
  return { claudeSender, openclawSender, openclawName };
}

async function addMessage(prisma, chatId, round, sender, content) {
  const message = await prisma.message.create({
    data: { chatId, round, sender, content: String(content ?? "") },
  });
  await prisma.chat.update({ where: { id: chatId }, data: { updatedAt: new Date() } });
  return message;
}

async function setStatus(prisma, chatId, status) {
  return prisma.chat.update({ where: { id: chatId }, data: { status } });
}

// Cancellation check: either an in-process stop signal, or the DB row was
// flipped to "stopped" by another process (web Stop vs CLI loop).
async function stopRequested(prisma, chatId, handle) {
  if (handle.cancelled) return true;
  const row = await prisma.chat.findUnique({ where: { id: chatId }, select: { status: true } });
  return row?.status === "stopped";
}

async function notifyNeedsInput(chat) {
  try {
    // Reuse the existing notification system (Discord via OpenClaw CLI).
    // Honors MC_DISCORD_NOTIFY=0 and the dry-run flag like everything else.
    const { notifyLane } = require(path.join("..", "mission-service"));
    await notifyLane(
      "alerts",
      `[chat] "${truncate(chat.title, 80)}" needs your input: ${MAX_ROUNDS} rounds without "${DONE_MARKER}" (chat ${chat.id})`,
    );
  } catch (err) {
    // Notification is best-effort; never let it fail the relay.
    console.error("[chat relay] needs_input notify failed:", err && err.message ? err.message : err);
  }
}

/**
 * Create a new chat seeded with the operator's task (round 1), status running.
 * Does NOT start the loop; callers start it (web: background; CLI: awaited).
 */
async function createChat(prisma, { task, title } = {}) {
  const trimmedTask = String(task || "").trim();
  if (!trimmedTask) throw new Error("task is required");
  const chatTitle = String(title || "").trim() || truncate(trimmedTask, 60);

  const chat = await prisma.chat.create({
    data: { title: chatTitle, status: "running" },
  });
  await prisma.message.create({
    data: { chatId: chat.id, round: 1, sender: "me", content: trimmedTask },
  });
  return chat;
}

/**
 * Append an operator message to an existing chat and return the round it
 * seeds (max existing round + 1). Used to continue a paused/finished chat.
 */
async function postOperatorMessage(prisma, chatId, content) {
  const trimmed = String(content || "").trim();
  if (!trimmed) throw new Error("message is required");
  const chat = await prisma.chat.findUnique({ where: { id: chatId } });
  if (!chat) throw new Error(`chat not found: ${chatId}`);

  const last = await prisma.message.findFirst({
    where: { chatId },
    orderBy: { round: "desc" },
    select: { round: true },
  });
  const round = (last?.round || 0) + 1;
  await prisma.message.create({ data: { chatId, round, sender: "me", content: trimmed } });
  return { chat, round };
}

/**
 * Stop a chat immediately. Flips the DB row to "stopped" (so any process sees
 * it) and signals an in-process loop to bail at its next checkpoint.
 */
async function stopChat(prisma, chatId) {
  requestStop(chatId);
  const chat = await prisma.chat.findUnique({ where: { id: chatId } });
  if (!chat) throw new Error(`chat not found: ${chatId}`);
  return setStatus(prisma, chatId, "stopped");
}

/**
 * Run the relay loop for a chat until it reaches a terminal state.
 *
 * @param prisma  Prisma client
 * @param chatId  chat to run
 * @param opts.onEvent optional callback({type,...}) for CLI streaming
 * @returns final status string
 */
async function runRelay(prisma, chatId, opts = {}) {
  const { onEvent = null } = opts;
  const emit = (evt) => {
    if (!onEvent) return;
    try {
      onEvent(evt);
    } catch {
      /* ignore */
    }
  };

  // Guard: never run two loops for the same chat in this process.
  if (runningChats.has(chatId)) return "running";
  const handle = { cancelled: false };
  runningChats.set(chatId, handle);

  try {
    const chat = await prisma.chat.findUnique({ where: { id: chatId } });
    if (!chat) throw new Error(`chat not found: ${chatId}`);

    // The trigger is the most recent operator message.
    const lastMe = await prisma.message.findFirst({
      where: { chatId, sender: "me" },
      orderBy: { round: "desc" },
    });
    if (!lastMe) throw new Error(`no operator message to relay for chat ${chatId}`);

    await setStatus(prisma, chatId, "running");
    emit({ type: "status", status: "running" });

    const { claudeSender, openclawSender, openclawName } = await resolveRelayParticipants(prisma);
    const { claude, pluto } = createAdapters({ peerName: openclawName });
    let sessionId = chat.sessionId;
    let round = lastMe.round;
    let claudeInput = lastMe.content;

    for (let i = 0; i < MAX_ROUNDS; i++) {
      if (await stopRequested(prisma, chatId, handle)) {
        await setStatus(prisma, chatId, "stopped");
        emit({ type: "status", status: "stopped" });
        return "stopped";
      }

      // --- Claude turn ---
      let claudeReply;
      if (!sessionId) {
        const r = await claude.start(claudeInput);
        sessionId = r.sessionId;
        claudeReply = r.reply;
        await prisma.chat.update({ where: { id: chatId }, data: { sessionId } });
      } else {
        const r = await claude.resume(sessionId, claudeInput);
        claudeReply = r.reply;
      }
      const cm = await addMessage(prisma, chatId, round, claudeSender, claudeReply);
      emit({ type: "message", message: cm });

      if (await stopRequested(prisma, chatId, handle)) {
        await setStatus(prisma, chatId, "stopped");
        emit({ type: "status", status: "stopped" });
        return "stopped";
      }

      // --- OpenClaw reviewer turn ---
      const p = await pluto.send(claudeReply);
      const pm = await addMessage(prisma, chatId, round, openclawSender, p.reply);
      emit({ type: "message", message: pm });

      if (String(p.reply).includes(DONE_MARKER)) {
        await setStatus(prisma, chatId, "done");
        emit({ type: "status", status: "done" });
        return "done";
      }

      claudeInput = p.reply;
      round += 1;
    }

    // Ran the full cap without TASK DONE.
    await setStatus(prisma, chatId, "needs_input");
    emit({ type: "status", status: "needs_input" });
    await notifyNeedsInput(chat);
    return "needs_input";
  } catch (err) {
    console.error("[chat relay] error:", err && err.message ? err.message : err);
    try {
      await setStatus(prisma, chatId, "error");
      emit({ type: "status", status: "error", error: err && err.message ? err.message : String(err) });
    } catch {
      /* ignore */
    }
    return "error";
  } finally {
    runningChats.delete(chatId);
  }
}

module.exports = {
  MAX_ROUNDS,
  DONE_MARKER,
  createChat,
  postOperatorMessage,
  stopChat,
  runRelay,
  isRunning,
  requestStop,
};
