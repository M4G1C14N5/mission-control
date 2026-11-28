'use strict';
// node --test test/  (no DB: an in-memory fake of the two Prisma calls used)
process.env.MC_DISCORD_NOTIFY_DRY_RUN = '1';
const test = require('node:test');
const assert = require('node:assert');
const { decideApproval } = require('../src/lib/mission-service');

function fakePrisma(rows) {
  const db = new Map(rows.map((r) => [r.id, { ...r }]));
  return {
    db,
    mission: {
      async updateMany({ where, data }) {
        const r = db.get(where.id);
        if (!r || r.approval !== where.approval) return { count: 0 };
        Object.assign(r, data);
        return { count: 1 };
      },
      async findUnique({ where }) {
        const r = db.get(where.id);
        return r ? { ...r } : null;
      },
    },
  };
}

const row = (id, approval = 'needed') => ({ id, title: `T ${id}`, agentId: 'claude', status: 'pending', approval });

test('approve: same fields as the Approve button, approvedBy phone', async () => {
  const p = fakePrisma([row('a')]);
  const r = await decideApproval(p, 'a', 'approve');
  assert.deepStrictEqual(r, { status: 200, body: { missionId: 'a', approval: 'approved' } });
  const m = p.db.get('a');
  assert.strictEqual(m.approvedBy, 'phone');
  assert.ok(m.approvedAt instanceof Date);
  assert.strictEqual(m.status, 'pending'); // dispatcher starts it
});

test('reject: mission failed with reason, nothing started', async () => {
  const p = fakePrisma([row('b')]);
  const r = await decideApproval(p, 'b', 'reject');
  assert.deepStrictEqual(r, { status: 200, body: { missionId: 'b', approval: 'rejected' } });
  const m = p.db.get('b');
  assert.strictEqual(m.status, 'failed');
  assert.strictEqual(m.approvedBy, 'phone');
  assert.match(m.result, /Rejected by phone/);
});

test('already decided -> 409 with the existing decision', async () => {
  const p = fakePrisma([row('c', 'approved'), row('d', 'rejected')]);
  assert.deepStrictEqual(await decideApproval(p, 'c', 'reject'), { status: 409, body: { approval: 'approved' } });
  assert.deepStrictEqual(await decideApproval(p, 'd', 'approve'), { status: 409, body: { approval: 'rejected' } });
  assert.strictEqual(p.db.get('c').approval, 'approved');
});

test('second decision after the first -> 409', async () => {
  const p = fakePrisma([row('e')]);
  await decideApproval(p, 'e', 'approve');
  assert.deepStrictEqual(await decideApproval(p, 'e', 'reject'), { status: 409, body: { approval: 'approved' } });
});

test('unknown mission and no-approval mission -> 404', async () => {
  const p = fakePrisma([row('f', null)]);
  assert.strictEqual((await decideApproval(p, 'zzz', 'approve')).status, 404);
  assert.strictEqual((await decideApproval(p, 'f', 'approve')).status, 404);
  assert.strictEqual(p.db.get('f').approval, null);
});

test('bad decision -> 400, no write', async () => {
  const p = fakePrisma([row('g')]);
  for (const d of [undefined, 'yes', 'APPROVE']) assert.strictEqual((await decideApproval(p, 'g', d)).status, 400);
  assert.strictEqual(p.db.get('g').approval, 'needed');
});

test('ownerHint reads the Owner line of a plan', () => {
  const { ownerHint } = require('../src/lib/mission-service');
  assert.equal(ownerHint('Plan:\n- x\nOwner: Claude\n'), 'claude');
  assert.equal(ownerHint('owner : agy'), 'agy');
  assert.equal(ownerHint('The owner: is unclear here'), null);
  assert.equal(ownerHint(''), null);
});
