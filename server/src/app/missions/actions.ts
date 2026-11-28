"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { applyTaskModel, loadAgentModels } from "@/lib/agent-model";
import { restartCheck } from "@/lib/mc-api";
import {
  approverId,
  approveMission,
  claimMission,
  createMission,
  notifyLane,
  rejectMission,
} from "@/lib/mission-service";

export type AddMissionResult = { ok: boolean; error?: string };

export async function addMissionAction(
  formData: FormData
): Promise<AddMissionResult> {
  const title = String(formData.get("title") || "").trim();
  const description = String(formData.get("description") || "").trim();
  const agentId = String(formData.get("agentId") || "").trim();
  const priority = String(formData.get("priority") || "medium").trim();
  const model = String(formData.get("model") || "").trim();
  const source = String(formData.get("source") || "missions-page").trim();

  if (!title) return { ok: false, error: "Title is required." };

  const target = agentId ? await prisma.agentState.findUnique({ where: { id: agentId }, select: { harness: true } }) : null;
  const applied = applyTaskModel(description, agentId || null, model, model ? { harness: target?.harness, models: await loadAgentModels(prisma) } : {});
  if (!applied.ok) {
    return { ok: false, error: applied.error };
  }

  await createMission(prisma, {
    title,
    description: applied.description,
    agentId: agentId || null,
    priority,
    source,
    createdBy: await approverId(prisma),
  });

  revalidatePath("/missions");
  revalidatePath("/");
  return { ok: true };
}

export async function claimTaskAction(formData: FormData) {
  const taskId = String(formData.get("taskId") || "").trim();
  const agentId = String(formData.get("agentId") || "").trim();

  if (!taskId) return;

  const resolvedAgentId = agentId || (await approverId(prisma));
  await claimMission(prisma, taskId, resolvedAgentId, { auto: false });
  revalidatePath("/missions");
  revalidatePath(`/missions/${taskId}`);
  revalidatePath("/");
}

export async function approveTaskAction(formData: FormData) {
  const taskId = String(formData.get("taskId") || "").trim();

  if (!taskId) return;

  await approveMission(prisma, taskId, { by: await approverId(prisma), via: "ui" });
  revalidatePath("/missions");
  revalidatePath(`/missions/${taskId}`);
  revalidatePath("/");
}

export async function rejectTaskAction(formData: FormData) {
  const taskId = String(formData.get("taskId") || "").trim();

  if (!taskId) return;

  await rejectMission(prisma, taskId, { by: await approverId(prisma), via: "ui" });
  revalidatePath("/missions");
  revalidatePath(`/missions/${taskId}`);
  revalidatePath("/");
}

// Restart a task whose run ended without completing (MC task 769bc310); same rules as
// `mc task restart`. The dispatcher starts the agent again within ~15 s.
export async function restartTaskAction(formData: FormData) {
  const taskId = String(formData.get("taskId") || "").trim();
  if (!taskId) return;
  const t = await prisma.mission.findUnique({ where: { id: taskId } });
  if (!t || restartCheck(t)) return;
  const by = await approverId(prisma);
  const prev = t.dispatchInfo || (t.dispatchedAt ? "a run with no recorded outcome" : "no run");
  const at = t.dispatchedAt ? ` (started ${t.dispatchedAt.toISOString().slice(0, 16).replace("T", " ")} UTC)` : "";
  const task = await prisma.mission.update({
    where: { id: taskId },
    data: {
      status: "pending", dispatchedAt: null, dispatchInfo: null, completedAt: null,
      note: `Restarted by ${by} (dashboard). Previous run${at}: ${prev}`.slice(0, 500),
    },
  });
  await notifyLane("kanban", `\u{1F504} Task restarted by ${by} (dashboard): ${task.title} (agent ${task.agentId || "unassigned"}; previous run: ${prev.slice(0, 200)})`).catch(() => {});
  revalidatePath("/missions");
  revalidatePath(`/missions/${taskId}`);
  revalidatePath("/");
}
