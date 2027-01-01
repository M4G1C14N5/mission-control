/**
 * Talks to an OpenClaw gateway agent for cli/claude-pluto-chat.cjs: one message, one reply.
 * Input is passed as an execFile argument array (never a shell string), so message text
 * can't inject shell commands. Runs on the agent host as the service user.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

module.exports = { createRealPluto };
