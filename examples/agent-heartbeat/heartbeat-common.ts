import axios from "axios";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

type HeartbeatSpec = {
  id: string;
  name: string;
  emoji: string;
  role: string;
  currentTask: string;
};

const REPO_ROOT = process.cwd();
const ENV_PATH = path.join(REPO_ROOT, ".env");
const API_URL = "http://localhost:3000/api/agents/state";
const execFileAsync = promisify(execFile);
const DISCORD_NOTIFY_SCRIPT = path.join(REPO_ROOT, "cli", "discord-notify-lane.sh");

function readEnvValue(key: string): string {
  try {
    const lines = fs.readFileSync(ENV_PATH, "utf8").split(/\r?\n/);
    for (const line of lines) {
      if (!line.startsWith(key + "=")) continue;
      const raw = line.slice(key.length + 1).trim();
      if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
        return raw.slice(1, -1);
      }
      return raw;
    }
  } catch {
    return "";
  }
  return "";
}

async function notifyDiscordHeartbeat(message: string) {
  if (process.env.MC_DISCORD_NOTIFY === "0") return;

  const args = [];
  if (process.env.MC_DISCORD_NOTIFY_DRY_RUN === "1") args.push("--dry-run");
  args.push("heartbeat", message);

  await execFileAsync(DISCORD_NOTIFY_SCRIPT, args, {
    env: { ...process.env, OPENCLAW_HOME: process.env.OPENCLAW_HOME || os.homedir() },
    timeout: 15000,
  });
}

export async function reportHeartbeat(spec: HeartbeatSpec) {
  const apiSecret = process.env.INTERNAL_API_SECRET || readEnvValue("INTERNAL_API_SECRET");
  if (!apiSecret) {
    console.error("Missing INTERNAL_API_SECRET in shell env or .env");
    return;
  }

  const state = {
    id: spec.id,
    name: spec.name,
    emoji: spec.emoji,
    role: spec.role,
    status: "online",
    currentTask: spec.currentTask,
  };
  const heartbeatMessage = `${spec.name} is online. currentTask=${spec.currentTask}`;

  try {
    await axios.post(API_URL, state, {
      headers: {
        Authorization: `Bearer ${apiSecret}`,
        "Content-Type": "application/json",
      },
    });
    console.log("Heartbeat reported");
  } catch (err) {
    console.error("Failed to report heartbeat:", err);
  }

  try {
    await notifyDiscordHeartbeat(heartbeatMessage);
    console.log("Heartbeat notified to Discord");
  } catch (err) {
    console.error("Failed to notify Discord heartbeat:", err);
  }
}
