/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: shared by Next.js and the API handlers */
/**
 * Editing, deleting and restoring tasks. One set of rules for `mc task edit|delete|restore`
 * and the buttons on the task page.
 *
 * `who`: { id, agent?, isOwner, fromOpenClaw?, via }. Results are { task, ... } or { error }.
 *
 *   - A task that is running must be stopped before it is deleted or given to another
 *     agent or model.
 *   - Deleting keeps the row (status "deleted"), so it can be restored. The owner deletes
 *     any task; an agent only one it created itself that never ran.
 *   - Editing can't go around approval: when anyone but the owner changes the text, agent or
 *     model of an approved task, it waits for approval again.
 */

const { asks, checkHarness } = require("./agent-harness");
const { checkTaskChoice, modelHint, stripModelLine, taskModel } = require("./agent-model");
const { approvalAgent, approverId, canAgentApprove, harnessApproval, needsApproval, normalizePriority, notifyLane } = require("./mission-service");
const { addChange, recordChange } = require("./task-history");

const PRIORITIES = ["low", "medium", "high"];
const ENDED = /^(run ended|launch failed|stopped:)/;
const MAX_TITLE = 300;

// Is an agent working on it, as far as Mission Control knows? Pure.
// "stopped" counts as over: the dispatcher ends that run by itself, also once it is deleted.
function isRunning(t) {
  if (ENDED.test(t.dispatchInfo || "")) return false;
  if (t.status === "active") return true;
  return ["pending", "blocked"].includes(t.status) && Boolean(t.dispatchedAt);
}

// Did anybody ever start it? Older rows have no firstStartedAt, so look at what a run leaves. Pure.
function everRan(t) {
  return Boolean(t.firstStartedAt || t.dispatchedAt || t.completedAt || ["active", "completed"].includes(t.status) || /^Restarted by /.test(t.note || ""));
}

// Why this actor can't delete it, or null. Pure.
function deleteCheck(t, who) {
  if (t.status === "deleted") return "Task is already deleted.";
  if (isRunning(t)) return "Task is running; stop it first (mc task stop <id>).";
  if (who.isOwner) return null;
  if (who.fromOpenClaw ? t.createdBy !== who.createdAs : t.createdBy !== who.id) return "Only the owner can delete a task somebody else created.";
  if (everRan(t)) return "Only the owner can delete a task that has already run.";
  return null;
}

// Approval after a change to the text, agent or model. undefined = unchanged. Pure apart from
// the cached agent records (callers warm them with approverId()).
function approvalAfterEdit(t, target, who, agentChanged) {
  if (!approvalAgent(target)) return undefined;
  if (!who.isOwner) {
    if (t.approval === "approved") return "needed";
    if (!canAgentApprove(who.agent || who.id, { fromOpenClaw: Boolean(who.fromOpenClaw) }) || needsApproval(target, who.id)) return "needed";
  }
  if (agentChanged && needsApproval(target, t.createdBy) && t.approval !== "approved") return "needed";
  return undefined;
}

const refuse = (error, status = 400) => ({ error, status });
const fresh = { approvedBy: null, approvedAt: null, approvalAlertId: null };

/**
 * patch: any of title, description, priority, agentId (null = unassigned), harness and model
 * (null = the agent's default). Missing keys stay as they are.
 */
async function editTask(prisma, t, patch, who) {
  if (t.status === "deleted") return refuse("Task is deleted; restore it first.");
  await approverId(prisma); // warms the agent records the approval rules read
  const next = { title: t.title, description: t.description, priority: t.priority, agentId: t.agentId };
  const oldModel = taskModel(t);
  const oldText = stripModelLine(t.description);

  if (patch.title !== undefined) {
    next.title = String(patch.title).trim();
    if (!next.title) return refuse("The title can't be empty.");
    if (next.title.length > MAX_TITLE) return refuse(`The title can be at most ${MAX_TITLE} characters.`);
  }
  if (patch.priority !== undefined) {
    if (!PRIORITIES.includes(patch.priority)) return refuse(`Unknown priority "${patch.priority}". Use ${PRIORITIES.join(", ")}.`);
    next.priority = normalizePriority(patch.priority);
  }
  if (patch.agentId !== undefined) next.agentId = patch.agentId || null;
  const agentChanged = next.agentId !== t.agentId;
  if (agentChanged && t.status === "idea") return refuse("Ideas stay unassigned until approved.");
  let target = null;
  if (next.agentId) {
    target = await prisma.agentState.findUnique({ where: { id: next.agentId } });
    if (!target && agentChanged) return refuse(`Unknown agent "${next.agentId}".`);
  }

  // Older tasks keep their model in the description's "Model:" line; an edit moves it to its field.
  let text = oldText;
  let model = oldModel;
  if (patch.description !== undefined) {
    const given = String(patch.description);
    text = stripModelLine(given);
    if (modelHint(given)) model = modelHint(given);
  }
  if (patch.model !== undefined) model = patch.model ? String(patch.model).trim() : null;
  const oldHarness = t.harness || null;
  let harness = oldHarness;
  let droppedHarness = null;
  if (patch.harness !== undefined || (agentChanged && harness)) {
    const check = checkHarness(target, patch.harness !== undefined ? patch.harness : harness);
    if (check.error && patch.harness !== undefined) return refuse(check.error);
    harness = check.harness || null;
    if (check.error) droppedHarness = oldHarness;
  }
  const harnessChanged = harness !== oldHarness;
  let droppedModel = null;
  if (model && (model !== oldModel || agentChanged || harnessChanged)) {
    const check = await checkTaskChoice(prisma, target, { harness, model });
    if (!check.error) model = check.model;
    else if (model === oldModel) {
      droppedModel = model; // another harness's model means nothing to this one
      model = null;
    } else return refuse(check.error);
  }
  const modelChanged = model !== oldModel;
  const textChanged = text !== oldText;
  const moved = textChanged || modelChanged;
  if (moved) next.description = text;

  const changes = {};
  if (next.title !== t.title) changes.title = { from: t.title, to: next.title };
  if (textChanged) changes.description = { from: oldText, to: text };
  if (next.priority !== t.priority) changes.priority = { from: t.priority, to: next.priority };
  if (agentChanged) changes.agent = { from: t.agentId, to: next.agentId };
  if (harnessChanged) changes.harness = { from: oldHarness, to: harness };
  if (modelChanged) changes.model = { from: oldModel, to: model };
  if (!Object.keys(changes).length) return { task: t, changes, unchanged: true };

  const running = isRunning(t);
  if ((agentChanged || harnessChanged || modelChanged) && running) return refuse("Task is running; stop it before changing its agent, harness or model (mc task stop <id>).");
  if (agentChanged && t.status === "completed") return refuse("Task is completed; its agent can't be changed.");

  const data = { title: next.title, description: next.description, priority: next.priority, agentId: next.agentId, ...(harnessChanged ? { harness } : {}), ...(moved ? { model } : {}) };
  const sensitive = Boolean(changes.title || changes.description || changes.agent || changes.harness || changes.model);
  let approvalReset = false;
  if (sensitive && t.status === "idea") {
    // Submitted ideas were announced with the old text: an approval must not cover the new one.
    if (t.approval === "needed" && !who.isOwner) {
      Object.assign(data, { approval: null, ...fresh });
      approvalReset = true;
    }
  } else if (sensitive && t.status !== "completed") {
    // A harness that asks the owner each time: the owner choosing it is their OK.
    const picked = who.isOwner && (harnessChanged || agentChanged);
    const own = asks(target, harness) && t.approval !== "approved" ? harnessApproval(target, harness, picked, t.approval) : {};
    if (approvalAfterEdit(t, next.agentId, who, agentChanged) === "needed" || (own.approval === "needed" && t.approval !== "needed" && !who.isOwner)) {
      if (running) return refuse("This agent can't change the text of a running task; stop it first.", 403);
      if (t.approval !== "rejected" || agentChanged) {
        // A new alert goes out with the new text; a reaction on the old one no longer counts.
        Object.assign(data, { approval: "needed", ...fresh });
        approvalReset = true;
      }
    } else if (picked && own.approval === "approved") Object.assign(data, own, { approvedBy: who.id });
  }
  // A new assignee gets a fresh start from the dispatcher.
  if (agentChanged && t.status === "pending") Object.assign(data, { dispatchedAt: null, dispatchInfo: null });

  const task = await prisma.$transaction(async (tx) => {
    // Only if nobody started, approved or edited it in between.
    const { count } = await tx.mission.updateMany({
      where: { id: t.id, status: t.status, approval: t.approval, dispatchedAt: t.dispatchedAt, title: t.title, description: t.description, agentId: t.agentId, harness: t.harness, model: t.model },
      data,
    });
    if (!count) return null;
    await addChange(tx, { taskId: t.id, actor: who.id, via: who.via, action: "edit", changes });
    return tx.mission.findUnique({ where: { id: t.id } });
  });
  if (!task) return refuse("The task changed in the meantime; look at it again and retry.", 409);
  await notifyLane("kanban", {
    title: "\u270F\uFE0F Task edited",
    severity: "info",
    fields: [["Task", task.title], ["Changed", Object.keys(changes).join(", ")], ["By", who.id], ...(approvalReset ? [["Approval", "needed again"]] : []), ["ID", task.id]],
  });
  return { task, changes, approvalReset, droppedModel, droppedHarness };
}

async function deleteTask(prisma, t, who, reason = "") {
  const why = deleteCheck(t, who);
  if (why) return refuse(why, /^Only the owner/.test(why) ? 403 : 400);
  const text = String(reason || "").trim() || null;
  const task = await prisma.$transaction(async (tx) => {
    const { count } = await tx.mission.updateMany({
      where: { id: t.id, status: t.status, dispatchedAt: t.dispatchedAt },
      data: { status: "deleted", deletedAt: new Date(), deletedBy: who.id, deletedFrom: t.status, deleteReason: text },
    });
    if (!count) return null;
    await addChange(tx, { taskId: t.id, actor: who.id, via: who.via, action: "delete", text });
    return tx.mission.findUnique({ where: { id: t.id } });
  });
  if (!task) return refuse("The task changed in the meantime; look at it again and retry.", 409);
  await notifyLane("kanban", { title: "\u{1F5D1}\uFE0F Task deleted", severity: "info", fields: [["Task", task.title], ["By", who.id], ["Reason", text || "-"], ["Undo", `mc task restore ${task.id.slice(0, 8)}`], ["ID", task.id]] });
  return { task };
}

async function restoreTask(prisma, t, who) {
  if (t.status !== "deleted") return refuse(`Task is ${t.status}, not deleted.`);
  if (!who.isOwner && (t.deletedBy !== who.id || (who.fromOpenClaw && t.createdBy !== who.createdAs))) {
    return refuse("Only the owner, or the agent that deleted it, can restore a task.", 403);
  }
  const task = await prisma.$transaction(async (tx) => {
    const { count } = await tx.mission.updateMany({
      where: { id: t.id, status: "deleted" },
      data: { status: t.deletedFrom || "stopped", deletedAt: null, deletedBy: null, deletedFrom: null, deleteReason: null },
    });
    if (!count) return null;
    await addChange(tx, { taskId: t.id, actor: who.id, via: who.via, action: "restore" });
    return tx.mission.findUnique({ where: { id: t.id } });
  });
  if (!task) return refuse("The task changed in the meantime; look at it again and retry.", 409);
  await notifyLane("kanban", { title: "\u21A9\uFE0F Task restored", severity: "info", fields: [["Task", task.title], ["By", who.id], ["Status", task.status], ["ID", task.id]] });
  return { task };
}

// Statuses a task can be stopped or blocked from (not finished ones).
const OPEN_STATUSES = ["idea", "pending", "active", "blocked"];

// The dispatcher kills the task's run within one pass.
async function stopTask(prisma, t, who, reason = "") {
  // "resume": stopped only for the moment, to start again with the owner's answer.
  if (!OPEN_STATUSES.includes(t.status) && !(t.status === "stopped" && t.resume)) return refuse(`Task is ${t.status}; only open tasks can be stopped.`);
  const text = String(reason || "").trim();
  const task = await prisma.mission.update({
    where: { id: t.id },
    data: { status: "stopped", askedAt: null, answeredAt: null, resume: false, note: `Stopped by ${who.id}${text ? `: ${text}` : "."}` },
  });
  await recordChange(prisma, { taskId: t.id, actor: who.id, via: who.via, action: "stop", text });
  await notifyLane("kanban", { title: "\u{1F6D1} Task stopped", severity: "info", fields: [["Task", task.title], ["By", who.id], ["Agent", task.agentId || "unassigned"], ["Reason", text || "-"], ["Run", task.dispatchedAt ? "the dispatcher stops it within ~15 s" : "none started"], ["ID", task.id]] });
  return { task };
}

module.exports = { OPEN_STATUSES, isRunning, everRan, deleteCheck, approvalAfterEdit, editTask, deleteTask, restoreTask, stopTask };
