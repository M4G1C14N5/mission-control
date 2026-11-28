'use strict';
// Unit tests for per-agent model allowlist, API validation, and CLI rejection (MC task 718d073d).

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const {
  MODEL_AGENTS,
  AGENT_MODELS,
  getAllowedModels,
  getAllowedModelIds,
  isModelAllowedForAgent,
  validateModelForAgent,
  validModelId,
  modelHint,
  stripModelLine,
  applyTaskModel,
  reconcileModelSelection,
  resolveModel,
  setAgentDefaultModel,
} = require('../src/lib/agent-model');
const { handleMc } = require('../src/lib/mc-api');

const REPO = path.resolve(__dirname, '../..');
const CLI = path.join(REPO, 'cli/mc-cli.js');

process.env.MC_DISCORD_NOTIFY = '0';

test('config/agent-models.json has clean, verified per-agent allowlists and no retired MiniMax IDs', () => {
  assert.deepEqual([...MODEL_AGENTS].sort(), ['agy', 'claude', 'max']);

  for (const agentId of MODEL_AGENTS) {
    const models = getAllowedModels(agentId);
    assert.ok(models.length > 0, `${agentId} has allowed models`);
    const ids = new Set();
    for (const m of models) {
      assert.equal(typeof m.id, 'string');
      assert.equal(typeof m.label, 'string');
      assert.ok(m.label.trim().length > 0, `${agentId} model ${m.id} has label`);
      assert.equal(validModelId(m.id), m.id, `${agentId} model ${m.id} passes validModelId`);
      assert.ok(!ids.has(m.id), `${agentId} has no duplicate id ${m.id}`);
      ids.add(m.id);
    }
  }

  // Max models must use mcode's required provider/model format and exclude retired M2/M2.1/M2.5/M2.7.
  const maxIds = getAllowedModelIds('max');
  assert.ok(maxIds.includes('minimax/MiniMax-M3.1-Flash'));
  assert.ok(maxIds.includes('minimax/MiniMax-M3'));
  for (const id of maxIds) {
    assert.ok(id.includes('/'), `max id "${id}" must use provider/model format for mcode`);
    assert.ok(!/MiniMax-M2(\.|$|-)/i.test(id), `retired MiniMax M2.x model "${id}" must not appear`);
  }

  // Claude models include current Claude 5.x IDs and CLI aliases.
  const claudeIds = getAllowedModelIds('claude');
  assert.ok(claudeIds.includes('claude-opus-5-5'));
  assert.ok(claudeIds.includes('claude-sonnet-5-5'));
  assert.ok(claudeIds.includes('claude-fable-5-1'));
  assert.ok(claudeIds.includes('opus'));
  assert.ok(claudeIds.includes('sonnet'));

  // Agy models come from `agy models`.
  const agyIds = getAllowedModelIds('agy');
  assert.ok(agyIds.includes('gemini-4-neon-high'));
  assert.ok(agyIds.includes('gemini-3.8-flash-medium'));

  // Pluto and unknown agents have no MC allowlist.
  assert.deepEqual(getAllowedModels('pluto'), []);
  assert.deepEqual(getAllowedModels('unknown'), []);
  assert.ok(AGENT_MODELS.max.length > 0);
});

test('validateModelForAgent accepts per-agent allowed IDs and rejects cross-agent, retired, and invalid IDs', () => {
  assert.deepEqual(validateModelForAgent('max', 'minimax/MiniMax-M3'), { ok: true, model: 'minimax/MiniMax-M3' });
  assert.deepEqual(validateModelForAgent('claude', ' claude-sonnet-5-5 '), { ok: true, model: 'claude-sonnet-5-5' });
  assert.deepEqual(validateModelForAgent('agy', 'gemini-4-neon-high'), { ok: true, model: 'gemini-4-neon-high' });

  assert.equal(isModelAllowedForAgent('max', 'minimax/MiniMax-M3.1-Flash'), 'minimax/MiniMax-M3.1-Flash');
  assert.equal(isModelAllowedForAgent('max', 'claude-sonnet-5-5'), null);

  // Cross-agent rejection
  const cross = validateModelForAgent('max', 'claude-sonnet-5-5');
  assert.equal(cross.ok, false);
  assert.match(cross.error, /not allowed for max/i);
  assert.match(cross.error, /minimax\/MiniMax-M3/);

  // Retired MiniMax IDs rejected
  for (const retired of ['MiniMax-M2', 'MiniMax-M2.1', 'minimax/MiniMax-M2', 'minimax/MiniMax-M2.1', 'MiniMax-M3']) {
    const res = validateModelForAgent('max', retired);
    assert.equal(res.ok, false, `expected ${retired} to be rejected for max`);
    assert.match(res.error, /not allowed for max/i);
  }

  // Shell injection and traversal rejected
  assert.equal(validateModelForAgent('claude', 'opus; rm -rf /').ok, false);
  assert.equal(validateModelForAgent('agy', '../etc/passwd').ok, false);

  // OpenClaw and unknown agents rejected
  const pluto = validateModelForAgent('pluto', 'opus', { harness: 'openclaw' });
  assert.equal(pluto.ok, false);
  assert.match(pluto.error, /OpenClaw/i);

  const ghost = validateModelForAgent('ghost', 'opus');
  assert.equal(ghost.ok, false);
});

test('setAgentDefaultModel and handleMc enforce per-agent allowlist while allowing reset to harness default', async () => {
  const agents = new Map([
    ['claude', { id: 'claude', name: 'Claude', defaultModel: null }],
    ['agy', { id: 'agy', name: 'Agy', defaultModel: 'gemini-4-neon-high' }],
    ['max', { id: 'max', name: 'Max', defaultModel: 'minimax/MiniMax-M3.1-Flash' }],
    ['pluto', { id: 'pluto', name: 'Pluto', defaultModel: null }],
    ['tom-laptop', { id: 'tom-laptop', name: 'Tom', defaultModel: null }],
  ]);
  const missions = [];

  const fakePrisma = {
    agentState: {
      findUnique: async ({ where }) => agents.get(where.id) || null,
      findMany: async () => [...agents.values()],
      update: async ({ where, data }) => {
        const cur = agents.get(where.id);
        const next = { ...cur, ...data };
        agents.set(where.id, next);
        return { id: next.id, defaultModel: next.defaultModel };
      },
      upsert: async ({ where, create, update }) => {
        const cur = agents.get(where.id);
        const next = cur ? { ...cur, ...update } : { ...create };
        agents.set(where.id, next);
        return next;
      },
    },
    mission: {
      create: async ({ data }) => {
        const row = {
          id: `00000000-0000-4000-8000-${String(missions.length + 1).padStart(12, '0')}`,
          createdAt: new Date(),
          completedAt: null,
          approval: null,
          ...data,
        };
        missions.push(row);
        return row;
      },
    },
  };

  // Existing defaults still resolve cleanly.
  const existingMap = Object.fromEntries([...agents.entries()]);
  assert.deepEqual(resolveModel({ agentId: 'max', description: 'routine' }, existingMap), {
    model: 'minimax/MiniMax-M3.1-Flash',
    from: 'agent default',
  });
  assert.deepEqual(resolveModel({ agentId: 'agy', description: 'ui work' }, existingMap), {
    model: 'gemini-4-neon-high',
    from: 'agent default',
  });

  // Setting valid model works.
  const setOk = await setAgentDefaultModel(fakePrisma, 'max', 'minimax/MiniMax-M3');
  assert.deepEqual(setOk, { agent: { id: 'max', defaultModel: 'minimax/MiniMax-M3' } });

  // Setting invalid/cross-agent model fails with 400 and clear message.
  const setBad = await setAgentDefaultModel(fakePrisma, 'max', 'claude-opus-5-5');
  assert.equal(setBad.status, 400);
  assert.match(setBad.error, /not allowed for max/i);

  // Clearing to harness default works.
  const clrOk = await setAgentDefaultModel(fakePrisma, 'max', null);
  assert.deepEqual(clrOk, { agent: { id: 'max', defaultModel: null } });

  // mc agent-model via handleMc rejects invalid IDs as usage error (400 + usage: true).
  const apiBadModel = await handleMc(fakePrisma, 'agent-model', {
    actor: 'tom-laptop',
    agent: 'claude',
    model: 'MiniMax-M2',
  });
  assert.equal(apiBadModel.status, 400);
  assert.equal(apiBadModel.body.usage, true);
  assert.match(apiBadModel.body.error, /not allowed for claude/i);

  // mc task-add --model validates against assignee's allowlist.
  const taskOk = await handleMc(fakePrisma, 'task-add', {
    actor: 'tom-laptop',
    title: 'Valid model task',
    description: 'Do work',
    assignee: 'claude',
    model: 'claude-sonnet-5-5',
  });
  assert.equal(taskOk.status, 200);
  assert.equal(taskOk.body.task.description, 'Do work\nModel: claude-sonnet-5-5');

  const taskCross = await handleMc(fakePrisma, 'task-add', {
    actor: 'tom-laptop',
    title: 'Wrong model for agent',
    assignee: 'claude',
    model: 'minimax/MiniMax-M3',
  });
  assert.equal(taskCross.status, 400);
  assert.equal(taskCross.body.usage, true);
  assert.match(taskCross.body.error, /not allowed for claude/i);

  const taskNoAgent = await handleMc(fakePrisma, 'task-add', {
    actor: 'tom-laptop',
    title: 'Model without agent',
    model: 'opus',
  });
  assert.equal(taskNoAgent.status, 400);
  assert.equal(taskNoAgent.body.usage, true);
  assert.match(taskNoAgent.body.error, /requires --agent/i);
});

test('mc CLI rejects invalid models for mc agent model and mc task add --model with exit code 2', () => {
  function runCli(args) {
    try {
      execFileSync(process.execPath, [CLI, ...args], {
        cwd: REPO,
        env: { ...process.env, AGENT_ID: 'agy', MC_DISCORD_NOTIFY: '0' },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      assert.fail(`Expected CLI to fail for: ${args.join(' ')}`);
    } catch (err) {
      return { status: err.status, stderr: String(err.stderr || '') };
    }
  }

  // The CLI only checks the id's syntax; the server checks it against the agent's (live) list.
  const r1 = runCli(['agent', 'model', 'max', 'opus; rm -rf /']);
  assert.equal(r1.status, 2);
  assert.match(r1.stderr, /not a valid model id/i);

  const r3 = runCli(['task', 'add', 'Bad model task', '--agent', 'agy', '--model', '../etc/passwd']);
  assert.equal(r3.status, 2);
  assert.match(r3.stderr, /not a valid model id/i);

  const r4 = runCli(['task', 'add', 'Missing agent task', '--model', 'opus']);
  assert.equal(r4.status, 2);
  assert.match(r4.stderr, /requires --agent/i);
});

test('applyTaskModel and stripModelLine support dashboard per-task model overrides (MC task 6e40f275)', () => {
  // Agent default (empty or whitespace) leaves override empty and description untouched.
  const defRes = applyTaskModel('Investigate logs', 'max', '');
  assert.deepEqual(defRes, { ok: true, description: 'Investigate logs', model: null });
  assert.equal(modelHint(defRes.description), null);

  const blankRes = applyTaskModel('', 'max', '   ');
  assert.deepEqual(blankRes, { ok: true, description: '', model: null });
  assert.equal(modelHint(blankRes.description), null);

  // Non-default max model writes the Model line and overrides agent default when resolved.
  const maxOverride = applyTaskModel('Run smoke test', 'max', 'minimax/MiniMax-M3');
  assert.deepEqual(maxOverride, {
    ok: true,
    description: 'Run smoke test\nModel: minimax/MiniMax-M3',
    model: 'minimax/MiniMax-M3',
  });
  assert.equal(modelHint(maxOverride.description), 'minimax/MiniMax-M3');
  assert.equal(stripModelLine(maxOverride.description), 'Run smoke test');

  const agents = { max: { defaultModel: 'minimax/MiniMax-M3.1-Flash' } };
  assert.deepEqual(
    resolveModel({ agentId: 'max', description: maxOverride.description }, agents),
    { model: 'minimax/MiniMax-M3', from: 'task' },
  );
  assert.deepEqual(
    resolveModel({ agentId: 'max', description: defRes.description }, agents),
    { model: 'minimax/MiniMax-M3.1-Flash', from: 'agent default' },
  );

  // Empty description with model override produces clean Model line and empty snippet.
  const modelOnly = applyTaskModel('', 'claude', 'claude-haiku-5-5');
  assert.deepEqual(modelOnly, {
    ok: true,
    description: 'Model: claude-haiku-5-5',
    model: 'claude-haiku-5-5',
  });
  assert.equal(stripModelLine(modelOnly.description), '');

  // Replacing an existing Model line leaves only one Model line.
  const replaced = applyTaskModel('Task body\nModel: opus\nMore context', 'claude', 'claude-sonnet-5-5');
  assert.equal(replaced.ok, true);
  assert.equal(replaced.description, 'Task body\nMore context\nModel: claude-sonnet-5-5');
  assert.equal(stripModelLine(replaced.description), 'Task body\nMore context');

  // Validation rejects missing agent, pluto, cross-agent models, and retired models.
  const noAgent = applyTaskModel('Task', null, 'minimax/MiniMax-M3');
  assert.equal(noAgent.ok, false);
  assert.match(noAgent.error, /choose an agent/i);

  const pluto = applyTaskModel('Task', 'pluto', 'opus', { harness: 'openclaw' });
  assert.equal(pluto.ok, false);
  assert.match(pluto.error, /OpenClaw/i);

  const crossAgent = applyTaskModel('Task', 'max', 'claude-sonnet-5-5');
  assert.equal(crossAgent.ok, false);
  assert.match(crossAgent.error, /not allowed for max/i);

  const retired = applyTaskModel('Task', 'max', 'minimax/MiniMax-M2.5');
  assert.equal(retired.ok, false);
  assert.match(retired.error, /not allowed for max/i);
});

test('reconcileModelSelection clears disallowed models on agent switch and disables for unassigned/pluto', () => {
  // Unassigned disables the model picker and clears any previous model.
  const unassigned = reconcileModelSelection('', 'minimax/MiniMax-M3');
  assert.deepEqual(unassigned, { models: [], enabled: false, model: '' });

  // Pluto disables the model picker and clears any previous model.
  const pluto = reconcileModelSelection('pluto', 'claude-sonnet-5-5');
  assert.deepEqual(pluto, { models: [], enabled: false, model: '' });

  // Switching from max (MiniMax M3) to claude clears the model and refreshes to claude's allowlist.
  const maxToClaude = reconcileModelSelection('claude', 'minimax/MiniMax-M3');
  assert.equal(maxToClaude.enabled, true);
  assert.equal(maxToClaude.model, '');
  assert.deepEqual(
    maxToClaude.models.map((m) => m.id),
    getAllowedModelIds('claude'),
  );
  assert.ok(maxToClaude.models.some((m) => m.id === 'claude-fable-5-1'));

  // Switching from claude (claude-fable-5-1) to max clears the model and refreshes to max's allowlist.
  const claudeToMax = reconcileModelSelection('max', 'claude-fable-5-1');
  assert.equal(claudeToMax.enabled, true);
  assert.equal(claudeToMax.model, '');
  assert.deepEqual(
    claudeToMax.models.map((m) => m.id),
    getAllowedModelIds('max'),
  );

  // Keeping or switching to an agent whose allowlist includes the current model preserves it.
  const customMap = {
    a: [{ id: 'shared-model', label: 'Shared' }],
    b: [
      { id: 'shared-model', label: 'Shared' },
      { id: 'other-model', label: 'Other' },
    ],
  };
  const kept = reconcileModelSelection('b', 'shared-model', customMap);
  assert.equal(kept.enabled, true);
  assert.equal(kept.model, 'shared-model');
  assert.deepEqual(
    kept.models.map((m) => m.id),
    ['shared-model', 'other-model'],
  );

  const cleared = reconcileModelSelection('a', 'other-model', customMap);
  assert.equal(cleared.enabled, true);
  assert.equal(cleared.model, '');
  assert.deepEqual(
    cleared.models.map((m) => m.id),
    ['shared-model'],
  );
});
