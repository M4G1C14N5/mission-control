/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: also loaded by node scripts on the host */
/**
 * Proof that the owner is the one acting. INTERNAL_API_SECRET only proves that a caller belongs to
 * this install, and every agent's mc has it; AGENT_ID is a claim. So once the owner chose a password
 * (Settings page), whatever counts as the owner's needs a session that was signed in with it: the
 * dashboard's cookie, or the one `mc sign-in` keeps. Until there is a password, nothing is asked.
 */
const { approverId, canAgentApprove } = require("./mission-service");
const { hasPassword, validSession } = require("./settings");

// Marks a request the app made itself after checking the cookie. A Symbol can't arrive in JSON.
const OWNER = Symbol("owner");

const refused = (error) => ({ status: 401, body: { usage: true, signIn: true, error } });

/** null when this request may act as the owner, else the refusal. */
async function notOwner(prisma, body) {
  if (body && body[OWNER]) return null;
  if (!(await hasPassword(prisma)) || (await validSession(prisma, body && body.session))) return null;
  const owner = await approverId(prisma);
  return refused(`That is ${owner}'s to do, and needs the settings password. ${owner}: use the dashboard, or run it in a terminal (mc sign-in). Agents: act under your own AGENT_ID, and ask with mc chat ask or mc task submit.`);
}

const mayApprove = (who, body) => canAgentApprove(who && (who.agent || who.id), { fromOpenClaw: Boolean(body && body.fromOpenClaw) });

/**
 * null when `who` may make the owner's decisions (approve, change agents), else the refusal.
 * With a password that is the owner, who proved it in actor(), and agents that the owner let
 * approve (canApprove = true); without one, every agent that isn't held back, as before.
 */
async function notDecider(prisma, who, body, error) {
  const owner = await approverId(prisma); // also warms the records canAgentApprove reads
  if (!mayApprove(who, body)) return { status: 403, body: { usage: true, error } };
  if (who.id === owner || (who.agent && who.agent.canApprove === true) || !(await hasPassword(prisma))) return null;
  return { status: 403, body: { usage: true, error } };
}

module.exports = { OWNER, notOwner, notDecider };
