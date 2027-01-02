"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { mustSignIn } from "@/lib/owner-session";
import { setAgentDefaultModel } from "@/lib/agent-model";
import { approverId, forgetHarnesses, notifyLane } from "@/lib/mission-service";
import { saveHarnessChange } from "@/lib/agent-admin";
import { handleMc } from "@/lib/mc-api";
import type { HarnessOp } from "@/lib/agent-harness";
import { AGY_MODES, freeId, slugify, validateAgentFields, type AgyMode } from "@/lib/agent-record";

export type DefaultModelState = { ok: boolean; message: string; signIn?: boolean } | null;

// Set or clear an agent's default model from its page (MC tasks 401e8d2b, 718d073d).
export async function setDefaultModelAction(
  _prev: DefaultModelState,
  formData: FormData,
): Promise<DefaultModelState> {
  const agentId = String(formData.get("agentId") || "").trim();
  const clear = formData.get("intent") === "clear";
  const model = String(formData.get("model") || "").trim();
  const nextModel = clear || !model ? null : model;

  try {
    const no = await mustSignIn();
    if (no) return no;
    const res = await setAgentDefaultModel(prisma, agentId, nextModel);
    if (!res.agent) return { ok: false, message: res.error };
    const value = res.agent.defaultModel;
    const by = await approverId(prisma);
    await notifyLane(
      "agents",
      value ? `${by} set ${agentId}'s default model to ${value} (dashboard)` : `${by} reset ${agentId}'s default model to harness default (dashboard)`,
    ).catch(() => {});
    revalidatePath("/agents");
    return {
      ok: true,
      message: "Saved. New tasks use it.",
    };
  } catch {
    return { ok: false, message: "Could not save the default model. Try again." };
  }
}

// Which harnesses an agent may use, from its page. The dashboard is the owner's.
export async function agentHarnessAction(_prev: AgentRecordState, formData: FormData): Promise<AgentRecordState> {
  const agentId = String(formData.get("agentId") || "").trim();
  const op = String(formData.get("op") || "") as HarnessOp;
  const text = (k: string) => String(formData.get(k) || "").trim();
  const names = { start: "start", model: "defaultModel", workdir: "workdir", unixUser: "unixUser", extraArgs: "extraArgs" };
  const fields = Object.fromEntries(Object.entries(names).filter(([k]) => formData.has(k)).map(([k, field]) => [field, text(k)]));
  try {
    const no = await mustSignIn();
    if (no) return no;
    const res = await saveHarnessChange(prisma, agentId, { op, harness: text("harness"), fields }, await approverId(prisma));
    if (res.error !== undefined) return { ok: false, message: res.error };
    revalidatePath("/agents");
    revalidatePath("/missions");
    revalidatePath("/");
    return { ok: true, message: `${res.message}.` };
  } catch (error) {
    console.error("[agents] harness change failed:", error);
    return { ok: false, message: "That didn't work. Try again." };
  }
}

export type AgentRecordState = { ok: boolean; message: string; signIn?: boolean } | null;

// One field of the agent's record, from its panel. `mc agent set` and this share the same checks.
const FIELDS = ["name", "role", "harness", "host", "workdir", "unixUser", "extraArgs", "instructions"];
export async function setAgentFieldAction(prev: AgentRecordState, formData: FormData): Promise<AgentRecordState> {
  const agentId = String(formData.get("agentId") || "").trim();
  const field = String(formData.get("field") || "");
  const value = String(formData.get("value") || "").trim();
  if (field === "window" || field === "mode") {
    formData.set("mode", value);
    return field === "window" ? setAgentRunModeAction(prev, formData) : setAgyModeAction(prev, formData);
  }
  if (!FIELDS.includes(field)) return { ok: false, message: "That can't be changed here." };
  try {
    const no = await mustSignIn();
    if (no) return no;
    const res = await handleMc(prisma, "agent-set", { actor: await approverId(prisma), agent: agentId, fields: { [field]: value } }, { owner: true });
    if (res.status !== 200) return { ok: false, message: String(res.body.error ?? "That didn't work. Try again.") };
    revalidatePath("/", "layout");
    return { ok: true, message: "Saved." };
  } catch (error) {
    console.error("[agents] could not save:", error);
    return { ok: false, message: "That didn't work. Try again." };
  }
}

export type AddAgentState = { ok: false; message: string; signIn?: boolean } | null;

// Add a new agent from the Agents page; same record and checks as `mc agent add <id> --harness ...`.
export async function addAgentAction(_prev: AddAgentState, formData: FormData): Promise<AddAgentState> {
  const text = (k: string) => String(formData.get(k) || "").trim();
  const name = text("name");
  const harness = text("harness");
  if (!name) return { ok: false, message: "Give it a name." };
  if (!harness) return { ok: false, message: "Choose what it runs on." };
  if (harness === "custom" && !text("command")) return { ok: false, message: "Write the command that starts it." };
  let id = "";
  try {
    const no = await mustSignIn();
    if (no) return no;
    id = freeId(slugify(name), (await prisma.agentState.findMany({ select: { id: true } })).map((a) => a.id));
    const config = { ...(harness === "custom" ? { command: text("command") } : {}), ...(harness === "openclaw" && text("session") ? { session: text("session") } : {}) };
    const fields = {
      name, harness, role: text("role"), picture: text("picture"), host: text("host"), workdir: text("workdir"),
      unixUser: harness === "antigravity" || harness === "openclaw" ? "" : text("unixUser"),
      ...(Object.keys(config).length ? { harnessConfig: config } : {}),
    };
    const res = await handleMc(prisma, "agent-add", { id, fields }, { owner: true });
    if (res.status !== 200) return { ok: false, message: String(res.body.error ?? "That didn't work. Try again.") };
  } catch (error) {
    console.error("[agents] could not add:", error);
    return { ok: false, message: "That didn't work. Try again." };
  }
  revalidatePath("/", "layout");
  redirect(text("setup") ? "/setup?step=4" : `/agents?agent=${encodeURIComponent(id)}`);
}

// Toggle interactive tmux (default) vs headless execution for CLI harnesses on the agent page.
export async function setAgentRunModeAction(_prev: AgentRecordState, formData: FormData): Promise<AgentRecordState> {
  const agentId = String(formData.get("agentId") || "").trim();
  const wantHeadless = formData.get("mode") === "headless";
  try {
    const no = await mustSignIn();
    if (no) return no;
    const row = await prisma.agentState.findUnique({ where: { id: agentId } });
    if (!row) return { ok: false, message: `Unknown agent "${agentId}".` };
    if (!row.harness || !["claude-code", "minimax-code", "custom"].includes(row.harness)) {
      return { ok: false, message: `${agentId} does not use a CLI harness.` };
    }
    const current =
      row.harnessConfig && typeof row.harnessConfig === "object" && !Array.isArray(row.harnessConfig)
        ? { ...(row.harnessConfig as Record<string, unknown>) }
        : {};
    if (wantHeadless) current.headless = true;
    else delete current.headless;
    const checked = validateAgentFields({ harnessConfig: Object.keys(current).length ? current : null });
    if (checked.error !== undefined) return { ok: false, message: checked.error };
    const harnessConfig = (checked.data.harnessConfig as Prisma.InputJsonObject | null) ?? Prisma.DbNull;
    await prisma.agentState.update({ where: { id: agentId }, data: { harnessConfig } });
    forgetHarnesses();
    const by = await approverId(prisma);
    await notifyLane(
      "agents",
      `${by} set ${agentId}'s run mode to ${wantHeadless ? "headless" : "interactive tmux (default)"} (dashboard)`,
    ).catch(() => {});
    revalidatePath("/agents");
    return {
      ok: true,
      message: "Saved. New tasks start that way.",
    };
  } catch {
    return { ok: false, message: "Could not save the run mode. Try again." };
  }
}

// Change an Antigravity agent's CLI execution mode (--mode auto | accept-edits | plan).
export async function setAgyModeAction(_prev: AgentRecordState, formData: FormData): Promise<AgentRecordState> {
  const agentId = String(formData.get("agentId") || "").trim();
  const mode = String(formData.get("mode") || "").trim() as AgyMode;
  if (!AGY_MODES.includes(mode)) {
    return { ok: false, message: `Invalid mode. Choose one of: ${AGY_MODES.join(", ")}.` };
  }
  try {
    const no = await mustSignIn();
    if (no) return no;
    const row = await prisma.agentState.findUnique({ where: { id: agentId } });
    if (!row) return { ok: false, message: `Unknown agent "${agentId}".` };
    if (row.harness !== "antigravity") {
      return { ok: false, message: `${agentId} does not use the Antigravity harness.` };
    }
    const current =
      row.harnessConfig && typeof row.harnessConfig === "object" && !Array.isArray(row.harnessConfig)
        ? { ...(row.harnessConfig as Record<string, unknown>) }
        : {};
    current.mode = mode;
    const checked = validateAgentFields({ harnessConfig: current });
    if (checked.error !== undefined) return { ok: false, message: checked.error };
    const harnessConfig = (checked.data.harnessConfig as Prisma.InputJsonObject | null) ?? Prisma.DbNull;
    await prisma.agentState.update({ where: { id: agentId }, data: { harnessConfig } });
    forgetHarnesses();
    const by = await approverId(prisma);
    await notifyLane(
      "agents",
      `${by} set ${agentId}'s Agy mode to ${mode}${mode === "auto" ? " (default)" : ""} (dashboard)`,
    ).catch(() => {});
    revalidatePath("/agents");
    return {
      ok: true,
      message: "Saved. New tasks start that way.",
    };
  } catch {
    return { ok: false, message: "Could not save the Agy mode. Try again." };
  }
}

// Which robot an agent has as its picture; empty = picked for it.
export async function setAgentPictureAction(_prev: AgentRecordState, formData: FormData): Promise<AgentRecordState> {
  const agentId = String(formData.get("agentId") || "").trim();
  const checked = validateAgentFields({ picture: String(formData.get("picture") || "") });
  if (checked.error !== undefined) return { ok: false, message: checked.error };
  try {
    const no = await mustSignIn();
    if (no) return no;
    const { count } = await prisma.agentState.updateMany({ where: { id: agentId }, data: { picture: checked.data.picture as string | null } });
    if (!count) return { ok: false, message: `Unknown agent "${agentId}".` };
    revalidatePath("/", "layout");
    return { ok: true, message: "Saved." };
  } catch {
    return { ok: false, message: "Could not save the picture. Try again." };
  }
}
