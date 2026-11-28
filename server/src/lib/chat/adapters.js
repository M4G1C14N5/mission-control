/**
 * Chat adapters: the seam between the relay engine and the two agents it
 * talks to (a Claude Code agent and an OpenClaw gateway agent).
 *
 * Two interfaces, selected at runtime by the CHAT_ADAPTERS env var:
 *
 *   CHAT_ADAPTERS=mock   (default) -> canned replies, short delays, no
 *                                     external processes. Safe anywhere.
 *   CHAT_ADAPTERS=real              -> talks to the real claude CLI and the
 *                                     real OpenClaw gateway.
 *
 * Interfaces (documented as JSDoc typedefs, mirrored in adapters.d.ts):
 *
 *   ClaudeAdapter:
 *     start(task)              -> { sessionId, reply }
 *     resume(sessionId, msg)   -> { reply }
 *
 *   PlutoAdapter (OpenClaw adapter):
 *     send(message)            -> { reply }
 *
 * No Anthropic API key is used anywhere. The real Claude adapter shells out
 * to the `claude` CLI, which carries its own auth on the server.
 */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ---------------------------------------------------------------------- */
/* Mock adapters                                                          */
/* ---------------------------------------------------------------------- */

/**
 * Mock Claude. Returns canned replies after a short delay so the UI can be
 * watched updating live. `start` mints a fake session id; `resume` echoes
 * that it is iterating on the reviewer's feedback.
 */
function createMockClaude({ peerName = "Reviewer" } = {}) {
  let turn = 0;
  return {
    async start(task) {
      await sleep(500);
      turn += 1;
      const sessionId = `mock-sess-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return {
        sessionId,
        reply:
          `Picking up the task: "${task}". Here is my first pass of a plan. ` +
          `${peerName}, does this approach work, or should I adjust?`,
      };
    },
    async resume(_sessionId, message) {
      await sleep(500);
      turn += 1;
      return {
        reply:
          `Thanks, taking your note into account: "${truncate(message, 80)}". ` +
          `Here is the revised approach (iteration ${turn}).`,
      };
    },
  };
}

/**
 * Mock OpenClaw reviewer. Replies with canned review feedback. On its THIRD reply within
 * a run it emits "TASK DONE" so the full happy-path flow can be tested end to
 * end. A fresh adapter is created per run (see createAdapters), so the
 * counter resets each time a relay starts or restarts.
 *
 * To exercise the "needs_input after 5 rounds" path instead, set
 * MOCK_PLUTO_DONE_ROUND=0 (or "off") and the mock never says TASK DONE.
 */
function createMockPluto() {
  let callCount = 0;
  const raw = process.env.MOCK_PLUTO_DONE_ROUND;
  const doneOnRound = raw === undefined ? 3 : /^(0|off|never)$/i.test(raw) ? Infinity : Number(raw) || 3;
  const notes = [
    `Looks reasonable. One concern: tighten the error handling before we commit.`,
    `Better. Now add a couple of tests around the edge cases and we're close.`,
    `Still a gap in the retry logic. Another pass, please.`,
    `Closer. Double-check the input validation and we're nearly there.`,
  ];
  return {
    async send(_message) {
      await sleep(600);
      callCount += 1;
      if (callCount >= doneOnRound) {
        return { reply: `Great, that covers everything. TASK DONE! Ship it.` };
      }
      const note = notes[(callCount - 1) % notes.length];
      return { reply: note };
    },
  };
}

/* ---------------------------------------------------------------------- */
/* Real adapters                                                          */
/* ---------------------------------------------------------------------- */
/*
 * Both CLIs run as the service user - no cross-user hop. Inputs are
 * passed as execFile ARG ARRAYS (never a shell string), so task/message text
 * can't inject shell commands. No Anthropic API key is read here.
 */

const { execFile } = require("child_process");
const { promisify } = require("util");
const execFileAsync = promisify(execFile);

/** Thrown when the target OpenClaw session already has a run in flight. */
class InFlightError extends Error {
  constructor(runId) {
    super(`openclaw: agent run ${runId} already in flight`);
    this.name = "InFlightError";
    this.runId = runId;
  }
}

/**
 * Real Claude adapter. Runs the `claude` CLI and parses its JSON output.
 *
 *   start(task):            claude -p "<task>" --output-format json
 *                             -> { session_id, result }
 *   resume(sessionId, msg): claude -p "<msg>" --resume <id> --output-format json
 *                             -> { result }
 *
 * Env: CLAUDE_BIN (default "claude"), CLAUDE_TIMEOUT_MS (default 180000).
 */
function createRealClaude() {
  const bin = process.env.CLAUDE_BIN || "claude";
  const timeout = Number(process.env.CLAUDE_TIMEOUT_MS) || 180000;
  const maxBuffer = 20 * 1024 * 1024;

  async function run(args) {
    let stdout;
    try {
      ({ stdout } = await execFileAsync(bin, args, { timeout, maxBuffer }));
    } catch (err) {
      const detail = (err && (err.stderr || err.message)) || String(err);
      throw new Error(`claude CLI failed: ${String(detail).slice(0, 300)}`);
    }
    try {
      return JSON.parse(stdout);
    } catch {
      throw new Error(`claude CLI did not return JSON (need --output-format json): ${String(stdout).slice(0, 200)}`);
    }
  }

  return {
    async start(task) {
      const json = await run(["-p", String(task), "--output-format", "json"]);
      const sessionId = json.session_id || json.sessionId;
      const reply = json.result ?? json.response ?? "";
      if (!sessionId) throw new Error("claude CLI JSON missing session_id");
      return { sessionId: String(sessionId), reply: String(reply) };
    },
    async resume(sessionId, message) {
      const json = await run(["-p", String(message), "--resume", String(sessionId), "--output-format", "json"]);
      return { reply: String(json.result ?? json.response ?? "") };
    },
  };
}

/**
 * Real OpenClaw adapter. Runs one scripted turn via the OpenClaw CLI and reads
 * its reply:
 *
 *   openclaw agent --agent <id> --message "<msg>" --json
 *
 * (`agent` is the documented scripted single-turn command; some installs call
 * it `chat` - override with OPENCLAW_AGENT_CMD.) With --json the reply text is
 * in payloads[].text; plain mode prints the reply on stdout. We tolerate both.
 *
 * Env: OPENCLAW_BIN (default "openclaw"), OPENCLAW_AGENT_CMD (default "agent"),
 *      OPENCLAW_AGENT_ID / PLUTO_AGENT_ID (default "main" - the gateway's default
 *      agent id), OPENCLAW_TIMEOUT_SEC (default 600),
 *      OPENCLAW_SESSION_KEY / PLUTO_SESSION_KEY (default "chat" - a dedicated
 *      session so relay turns never collide with the operator's own live session).
 */
function createRealPluto() {
  const bin = process.env.OPENCLAW_BIN || "openclaw";
  const sub = process.env.OPENCLAW_AGENT_CMD || "agent";
  const agentId = process.env.OPENCLAW_AGENT_ID || process.env.PLUTO_AGENT_ID || "main";
  const timeoutSec = Number(process.env.OPENCLAW_TIMEOUT_SEC) || 600;
  const sessionKey = process.env.OPENCLAW_SESSION_KEY || process.env.PLUTO_SESSION_KEY || "chat";
  const maxBuffer = 20 * 1024 * 1024;
  const inFlightWaitMs = Number(process.env.OPENCLAW_INFLIGHT_WAIT_MS || process.env.PLUTO_INFLIGHT_WAIT_MS) || 30000;

  function extractReply(stdout) {
    const text = String(stdout).trim();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return text; // plain-text mode: stdout is the reply
    }
    if (json.ok === false) {
      const e = json.error && (json.error.message || json.error.type);
      throw new Error(`openclaw error: ${e || "unknown"}`);
    }
    // A run that didn't finish (e.g. status "timeout") can still carry a payload with the gateway's own
    // "Request timed out…" text; that is an error, not the agent's reply.
    if (json.status && !["ok", "in_flight"].includes(json.status)) {
      const p = (json.payloads || (json.result && json.result.payloads) || []).map((x) => (x && x.text) || "").join(" ").trim();
      throw new Error(`openclaw: agent run status "${json.status}"${json.summary ? `: ${json.summary}` : ""}${p ? ` (${p.slice(0, 160)})` : ""}`);
    }
    if (json.status === "in_flight") {
      throw new InFlightError(json.runId || "(unknown)");
    }
    // openclaw >= 2026.6 prints the whole gateway response with --json, so the
    // reply lives at result.payloads[].text; older builds put payloads at the top.
    const payloads = Array.isArray(json.payloads)
      ? json.payloads
      : json.result && Array.isArray(json.result.payloads)
        ? json.result.payloads
        : null;
    if (payloads) {
      const joined = payloads.map((p) => (p && p.text) || "").filter(Boolean).join("\n").trim();
      if (/Request timed out before a response was generated/.test(joined) && joined.length < 400) throw new Error(`openclaw: ${joined.slice(0, 200)}`);
      if (joined) return joined;
    }
    if (typeof json.final === "string" && json.final.trim()) return json.final.trim();
    if (typeof json.text === "string" && json.text.trim()) return json.text.trim();
    if (typeof json.reply === "string" && json.reply.trim()) return json.reply.trim();
    if (json.status && json.status !== "ok") {
      throw new Error(`openclaw: agent run status "${json.status}"${json.summary ? `: ${json.summary}` : ""}`);
    }
    return text;
  }

  return {
    async send(message) {
      const args = [sub, "--agent", agentId, "--message", String(message), "--json", "--timeout", String(timeoutSec)];
      if (sessionKey) args.push("--session-key", sessionKey);

      // A session that already has a run going returns { status: "in_flight" }
      // instead of a reply. That happens when the relay's target session is
      // busy (e.g. the operator is chatting in it right now). Wait it out
      // rather than failing the whole relay.
      const deadline = Date.now() + inFlightWaitMs;
      for (;;) {
        let stdout;
        try {
          ({ stdout } = await execFileAsync(bin, args, { timeout: (timeoutSec + 30) * 1000, maxBuffer }));
        } catch (err) {
          if (err && err.stdout) {
            stdout = err.stdout; // openclaw exits 1 on error but may still print a JSON envelope
          } else {
            const detail = (err && (err.stderr || err.message)) || String(err);
            throw new Error(`openclaw ${sub} failed: ${String(detail).slice(0, 300)}`);
          }
        }

        let reply;
        try {
          reply = extractReply(stdout);
        } catch (err) {
          if (err instanceof InFlightError && Date.now() < deadline) {
            await sleep(2000);
            continue;
          }
          if (err instanceof InFlightError) {
            throw new Error(
              `openclaw: session ${sessionKey || "(default)"} was still busy after ${Math.round(inFlightWaitMs / 1000)}s`,
            );
          }
          throw err;
        }
        if (!reply) throw new Error("openclaw returned an empty reply");
        return { reply };
      }
    },
  };
}

/* ---------------------------------------------------------------------- */
/* Factory                                                                */
/* ---------------------------------------------------------------------- */

/**
 * Build a fresh { claude, pluto } adapter pair for one relay run.
 * Fresh instances keep per-run state (e.g. the mock round counter)
 * isolated between chats and between restarts of the same chat.
 */
function createAdapters(opts = {}) {
  const mode = (process.env.CHAT_ADAPTERS || "mock").toLowerCase();
  if (mode === "real") {
    return { claude: createRealClaude(), pluto: createRealPluto(), mode };
  }
  return { claude: createMockClaude(opts), pluto: createMockPluto(), mode: "mock" };
}

function truncate(s, n) {
  s = String(s || "");
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

module.exports = {
  createAdapters,
  createMockClaude,
  createMockPluto,
  createRealClaude,
  createRealPluto,
};
