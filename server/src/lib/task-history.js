/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: shared by Next.js and the API handlers */
/** The task history (TaskChange rows): one writer, one reader. */

const { redactNotificationText } = require("./notifications");

const MAX_TEXT = 4000;

const row = ({ taskId, actor, via = "mc", action, changes = null, text = null }) => ({
  taskId, actor: actor || "unknown", via, action,
  ...(changes ? { changes } : {}),
  text: text ? redactNotificationText(text, MAX_TEXT) : null,
});

// For use inside a transaction, where the change and its record must succeed together.
const addChange = (tx, change) => tx.taskChange.create({ data: row(change) });

// After the fact: a missing history line must never undo or fail the action itself.
async function recordChange(prisma, change) {
  if (!prisma || !prisma.taskChange) return;
  try {
    await addChange(prisma, change);
  } catch (err) {
    console.error(`[task history] ${change.action} on ${change.taskId} not recorded:`, err && err.message ? err.message : err);
  }
}

// The newest `take` lines, oldest first.
async function taskHistory(prisma, taskId, take = 200) {
  const rows = await prisma.taskChange.findMany({ where: { taskId }, orderBy: { at: "desc" }, take });
  return rows.reverse();
}

module.exports = { addChange, recordChange, taskHistory };
