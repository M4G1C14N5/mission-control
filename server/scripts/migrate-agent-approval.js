/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: also run by entrypoint.sh */
'use strict';
/**
 * Idempotent data migration for per-agent approval settings (MC task ae63371b).
 *
 * Sets Tom's current behaviour on the existing `pluto` record (`needsApproval = true`,
 * `canApprove = false`) when those columns are still null, so upgrading an existing
 * install preserves its approval gate without hardcoding 'pluto' in runtime paths.
 * On a fresh install without a `pluto` record, this is a no-op.
 */

async function migrateAgentApprovalSettings(prisma) {
  if (!prisma || !prisma.agentState || typeof prisma.agentState.findUnique !== 'function') {
    return { updated: false };
  }
  const existing = await prisma.agentState.findUnique({
    where: { id: 'pluto' },
    select: { id: true, needsApproval: true, canApprove: true },
  });
  if (!existing) return { updated: false };

  const data = {};
  if (existing.needsApproval === null || existing.needsApproval === undefined) {
    data.needsApproval = true;
  }
  if (existing.canApprove === null || existing.canApprove === undefined) {
    data.canApprove = false;
  }
  if (!Object.keys(data).length) return { updated: false };

  await prisma.agentState.update({ where: { id: 'pluto' }, data });
  return { updated: true, id: 'pluto', data };
}

module.exports = { migrateAgentApprovalSettings };

if (require.main === module) {
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  migrateAgentApprovalSettings(prisma)
    .then((res) => {
      if (res.updated) console.log(`[migrate] updated ${res.id}: ${JSON.stringify(res.data)}`);
    })
    .catch((err) => {
      console.error(`[migrate] ${err.message}`);
    })
    .finally(() => prisma.$disconnect());
}
