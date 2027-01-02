"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { mustSignIn } from "@/lib/owner-session";
import { checkTaskChoice } from "@/lib/agent-model";
import { restartCheck } from "@/lib/mc-api";
import { deleteTask, editTask, restoreTask, stopTask, type TaskActor, type TaskPatch } from "@/lib/task-admin";
import { recordChange } from "@/lib/task-history";
import { sendMessage } from "@/lib/task-chat";
import {
  approverId,
  approveMission,
  claimMission,
  createMission,
  notifyLane,
  rejectMission,
} from "@/lib/mission-service";

export type AddMissionResult = { ok: boolean; error?: string; signIn?: boolean };

export async function addMissionAction(
  formData: FormData
): Promise<AddMissionResult> {
  const title = String(formData.get("title") || "").trim();
  const description = String(formData.get("description") || "").trim();
  const agentId = String(formData.get("agentId") || "").trim();
  const priority = String(formData.get("priority") || "medium").trim();
  const harness = String(formData.get("harness") || "").trim();
  const model = String(formData.get("model") || "").trim();
  const source = String(formData.get("source") || "missions-page").trim();

  if (!title) return { ok: false, error: "Title is required." };
  const no = await mustSignIn();
  if (no) return { ok: false, error: no.message, signIn: true };

  const target = agentId ? await prisma.agentState.findUnique({ where: { id: agentId } }) : null;
  const choice = await checkTaskChoice(prisma, target, { harness, model });
  if (choice.error !== undefined) return { ok: false, error: choice.error };

  await createMission(prisma, {
    title,
    description,
    agentId: agentId || null,
    harness: choice.harness,
    model: choice.model,
    priority,
    source,
    createdBy: await approverId(prisma),
  });

  revalidatePath("/missions");
  revalidatePath("/");
  return { ok: true };
}

export async function claimTaskAction(_prev: TaskActionState, formData: FormData): Promise<TaskActionState> {
  return asOwner(formData, async (task, who) => {
    await claimMission(prisma, task.id, String(formData.get("agentId") || "").trim() || who.id, { auto: false });
    return {};
  });
}

// Restart a task whose run ended without completing (MC task 769bc310); same rules as
// `mc task restart`. The dispatcher starts the agent again within ~15 s.
export async function restartTaskAction(_prev: TaskActionState, formData: FormData): Promise<TaskActionState> {
  return asOwner(formData, async (t, who) => {
    const refused = restartCheck(t);
    if (refused) return { error: refused };
    const prev = t.dispatchInfo || (t.dispatchedAt ? "a run with no recorded outcome" : "no run");
    const at = t.dispatchedAt ? ` (started ${t.dispatchedAt.toISOString().slice(0, 16).replace("T", " ")} UTC)` : "";
    const task = await prisma.mission.update({
      where: { id: t.id },
      data: {
        status: "pending", dispatchedAt: null, dispatchInfo: null, completedAt: null,
        note: `Restarted by ${who.id} (dashboard). Previous run${at}: ${prev}`.slice(0, 500),
      },
    });
    await recordChange(prisma, { taskId: t.id, actor: who.id, via: "web", action: "restart" });
    await notifyLane("kanban", `\u{1F504} Task restarted by ${who.id} (dashboard): ${task.title} (agent ${task.agentId || "unassigned"}; previous run: ${prev.slice(0, 200)})`).catch(() => {});
    return {};
  });
}

// The conversation on the task page: the same rules as `mc chat say` (src/lib/task-chat.js).
export async function sendMessageAction(_prev: TaskActionState, formData: FormData): Promise<TaskActionState> {
  return asOwner(formData, async (task, who) => {
    const text = String(formData.get("text") || "").replace(/\r\n/g, "\n");
    if (!text.trim()) return { error: "Write a message first." };
    const res = await sendMessage(prisma, task, who, { text, restart: formData.get("restart") === "1" });
    if (res.error !== undefined) return { error: res.error };
    if (!res.started) return { message: "Sent." };
    return { message: task.approval === "needed" ? "Sent. The task is back in the queue, but still needs your approval." : "Sent. The task is starting again." };
  });
}

// Edit, delete and restore: the same rules as `mc task edit|delete|restore` (src/lib/task-admin.js).
// The dashboard is the owner's.
export type TaskActionState = { ok: boolean; message: string; signIn?: boolean } | null;

async function asOwner(
  formData: FormData,
  run: (task: NonNullable<Awaited<ReturnType<typeof prisma.mission.findUnique>>>, who: TaskActor) => Promise<{ error?: string; message?: string }>
): Promise<TaskActionState> {
  const taskId = String(formData.get("taskId") || "").trim();
  try {
    const no = await mustSignIn();
    if (no) return no;
    const task = taskId ? await prisma.mission.findUnique({ where: { id: taskId } }) : null;
    if (!task) return { ok: false, message: "This task no longer exists." };
    const res = await run(task, { id: await approverId(prisma), isOwner: true, via: "web" });
    if (res.error) return { ok: false, message: res.error };
    revalidatePath("/missions");
    revalidatePath(`/missions/${taskId}`);
    revalidatePath("/");
    return { ok: true, message: res.message || "Saved." };
  } catch (error) {
    console.error("[tasks] action failed:", error);
    return { ok: false, message: "That didn't work. Try again." };
  }
}

export async function editTaskAction(_prev: TaskActionState, formData: FormData): Promise<TaskActionState> {
  return asOwner(formData, async (task, who) => {
    // Fields the form left out (agent and model of a running task) stay as they are.
    const text = (k: string) => (formData.has(k) ? String(formData.get(k)) : undefined);
    const patch: TaskPatch = {
      title: text("title"),
      description: text("description")?.replace(/\r\n/g, "\n"),
      priority: text("priority"),
      ...(formData.has("agentId") ? { agentId: text("agentId") || null } : {}),
      ...(formData.has("harness") ? { harness: text("harness") || null } : {}),
      ...(formData.has("model") ? { model: text("model") || null } : {}),
    };
    const res = await editTask(prisma, task, patch, who);
    if (res.error) return { error: res.error };
    return { message: "unchanged" in res && res.unchanged ? "Nothing changed." : "Saved." };
  });
}

export async function deleteTaskAction(_prev: TaskActionState, formData: FormData): Promise<TaskActionState> {
  return asOwner(formData, async (task, who) => {
    const res = await deleteTask(prisma, task, who, String(formData.get("reason") || ""));
    return res.error ? { error: res.error } : { message: "Task deleted." };
  });
}

export async function restoreTaskAction(_prev: TaskActionState, formData: FormData): Promise<TaskActionState> {
  return asOwner(formData, async (task, who) => {
    const res = await restoreTask(prisma, task, who);
    return res.error ? { error: res.error } : { message: "Task restored." };
  });
}

// Approve or reject, from the board and from the task.
export async function decideTaskAction(_prev: TaskActionState, formData: FormData): Promise<TaskActionState> {
  const approve = formData.get("decision") === "approve";
  return asOwner(formData, async (task, who) => {
    const done = await (approve ? approveMission : rejectMission)(prisma, task.id, { by: who.id, via: "ui" });
    if (!done) return { error: "This task no longer waits for approval." };
    return { message: approve ? "Approved." : "Rejected." };
  });
}

export async function stopTaskAction(_prev: TaskActionState, formData: FormData): Promise<TaskActionState> {
  return asOwner(formData, async (task, who) => {
    const res = await stopTask(prisma, task, who);
    return res.error !== undefined ? { error: res.error } : { message: "Stopped. You can start it again here." };
  });
}
