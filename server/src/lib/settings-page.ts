import type { Collector } from "@prisma/client";
import { RETIRED_AGENTS, collectorTrouble, formatAge, timeZone, watcherSilentSince } from "@/components/agent-board";
import { label } from "@/lib/agent-harness";
import cfg from "@/lib/mc-config";
import { prisma } from "@/lib/prisma";
import { KEYS, LANES, readSettings, refresh } from "@/lib/settings";
import pkg from "../../package.json";

export const SESSION_COOKIE = "mc-settings";
// The dispatcher also ends runs, so it is paused (Starting agents), never switched off.
export const COLLECTORS_FIXED = ["dispatcher"];

export type Setting = { key: string; value: string; saved: boolean; from: "settings" | "env" | null };
export type Lane = { id: string; name: string; what: string; where: string | null; channel: string; on: boolean; from: Setting["from"] };
export type CollectorRow = { id: string; name: string; what: string; on: boolean; fixed: boolean; trouble: string | null; seen: string };
export type Box = { host: string; lines: string[]; old: boolean; update: boolean };

const list = new Intl.ListFormat("en", { type: "conjunction" });
const LANE_TEXT: Record<string, [string, string]> = {
  alerts: ["Alerts", "Notifications, questions, approvals and alerts"],
  kanban: ["Tasks", "Tasks that were added, claimed and finished"],
  agents: ["Agents", "New and changed agents, and what agents say to each other"],
  heartbeat: ["Heartbeat", "Signs of life that agents send themselves"],
  general: ["General", "Anything an agent posts there"],
};
const COLLECTOR_TEXT: Record<string, [string, string]> = {
  dispatcher: ["Dispatcher", "Starts agents on their tasks. Its switch is under Starting agents."],
  limits: ["Usage limits", "How much of each subscription is left"],
  projects: ["Projects", "Folders, commits and pull requests"],
  host: ["Box health", "Disk, services and the gateway"],
  alerts: ["Alerts", "Turns what the others see into alerts"],
};

/** Everything the Settings page shows. Secrets only as "saved". */
export async function loadSettingsPage() {
  const now = new Date().getTime();
  await refresh(prisma, { force: true });
  const [own, agents, collectors, boxRows] = await Promise.all([
    readSettings(prisma).catch((): Record<string, string> => ({})),
    prisma.agentState.findMany({ orderBy: { name: "asc" } }).catch(() => []),
    prisma.collector.findMany({ orderBy: { id: "asc" } }).catch((): Collector[] => []),
    prisma.dataStore.findMany({ where: { key: { startsWith: "box:" } }, orderBy: { key: "asc" } }).catch(() => []),
  ]);
  const get = (key: string): Setting => {
    const value = cfg.get(key);
    return { key, value: KEYS[key]?.secret ? "" : value, saved: Boolean(value), from: key in own ? "settings" : value ? "env" : null };
  };
  const off = (key: string) => cfg.list(key);
  const team = agents.filter((a) => a.harness && !RETIRED_AGENTS.has(a.id.toLowerCase()));

  const lanes: Lane[] = LANES.map((id) => {
    const hook = get(`DISCORD_WEBHOOK_${id.toUpperCase()}`);
    const channel = get(`DISCORD_CHANNEL_${id.toUpperCase()}`);
    const bot = Boolean(cfg.get("DISCORD_BOT_TOKEN"));
    return {
      id, name: LANE_TEXT[id][0], what: LANE_TEXT[id][1], on: !off("MC_LANES_OFF").includes(id), channel: channel.value,
      where: hook.saved ? "Posts through a webhook" : channel.saved && bot ? `The bot posts in channel ${channel.value}` : null,
      from: hook.saved ? hook.from : channel.from,
    };
  });

  // What the boxes run. Some other rows only say when something last went well.
  const running = new Set(boxRows.flatMap((r) => (r.data as { collectors?: string[] } | null)?.collectors ?? []));
  const silent = watcherSilentSince(collectors, now);
  const rows: CollectorRow[] = collectors.map((c) => {
    const mine = team.filter((a) => a.harness === c.id).map((a) => a.name);
    const on = COLLECTORS_FIXED.includes(c.id) || !off("MC_COLLECTORS_OFF").includes(c.id);
    const [name, what] = COLLECTOR_TEXT[c.id] ?? [c.id === "openclaw" ? "OpenClaw" : ["claude-code", "antigravity", "minimax-code"].includes(c.id) ? label(c.id) : c.id, mine.length ? `What ${list.format(mine)} ${mine.length === 1 ? "is" : "are"} doing` : ["openclaw", "claude-code", "antigravity", "minimax-code"].includes(c.id) ? "No agent runs on it" : "Added on this install"];
    return { id: c.id, name, what, on, fixed: COLLECTORS_FIXED.includes(c.id) || !running.has(c.id), trouble: on ? collectorTrouble(c, now) : null, seen: formatAge(c.observedAt, now) ?? "" };
  }).sort((a, b) => Number(Boolean(b.trouble)) - Number(Boolean(a.trouble)) || a.name.localeCompare(b.name));

  const build = process.env.MC_VERSION && process.env.MC_VERSION !== "dev" ? process.env.MC_VERSION : null;
  const boxes: Box[] = boxRows.flatMap((r) => {
    const d = r.data as { host?: string; user?: string; version?: string | null; checkout?: boolean; at?: number } | null;
    if (!d?.host || !d.at) return [];
    const here = team.filter((a) => a.host === d.host || (!a.host && boxRows.length === 1)).map((a) => a.name);
    const update = Boolean(build && d.version && !d.checkout && d.version !== build);
    return [{
      host: d.host, old: now - d.at > 5 * 60 * 1000, update,
      lines: [`Seen ${formatAge(new Date(d.at), now)}${d.user ? `, as ${d.user}` : ""}.`, ...(here.length ? [`Runs ${list.format(here)}.`] : []), ...(d.version ? [`mc ${d.version}${update ? `, the app has ${build}. Run mc update there.` : "."}`] : [])],
    }];
  });
  const trouble = silent ? 1 : rows.filter((r) => r.trouble).length;
  return { get, lanes, collectors: rows, boxes, silent: silent ? formatAge(silent, now) : null, seenWithoutName: !boxes.length && collectors.length > 0 && !silent, trouble, timeZone: timeZone(), version: pkg.version, build };
}
