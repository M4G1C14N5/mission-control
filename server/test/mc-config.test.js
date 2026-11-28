'use strict';
// Run (in server/): node --test test/mc-config.test.js
const test = require('node:test');
const assert = require('node:assert');
const cfg = require('../src/lib/mc-config');

test('mc-config: env wins, trims, and blank counts as unset', () => {
  process.env.MC_TEST_KEY = '  value  ';
  assert.equal(cfg.get('MC_TEST_KEY'), 'value');
  assert.equal(cfg.where('MC_TEST_KEY'), 'env');
  process.env.MC_TEST_KEY = '   ';
  assert.equal(cfg.get('MC_TEST_KEY', 'fallback'), 'fallback');
  delete process.env.MC_TEST_KEY;
});

test('mc-config: required() fails fast naming the key and where to set it', () => {
  delete process.env.MC_TEST_MISSING;
  assert.throws(() => cfg.required('MC_TEST_MISSING', 'for a test'), (e) =>
    e instanceof cfg.ConfigError && e.isUsage && /MC_TEST_MISSING is not set \(for a test\)/.test(e.message) && /deploy\/.env.example/.test(e.message));
  assert.throws(() => cfg.requireAll(['MC_TEST_MISSING', 'MC_TEST_MISSING2']), /MC_TEST_MISSING, MC_TEST_MISSING2/);
});

test('mc-config: env-file parsing handles quotes, export and comments', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mccfg-')), 'env');
  fs.writeFileSync(f, '# comment\nA="x y"\nexport B=\'z\'\nC = plain \nlower=no\nA=last\n');
  assert.deepEqual(cfg.readEnvFile(f), { A: 'last', B: 'z', C: 'plain' });
});

test('mc-config: generic defaults, never one install', () => {
  for (const k of ['MC_WORKSPACE_DIR', 'MC_CLAUDE_USER', 'MC_CLAUDE_HOME', 'MC_CLAUDE_BIN', 'OPENCLAW_BIN', 'MC_MCODE_BIN']) delete process.env[k];
  cfg.reload();
  const os = require('node:os');
  if (!cfg.where('MC_WORKSPACE_DIR')) assert.equal(cfg.workspaceDir(), require('node:path').join(os.homedir(), 'ai-workspace'));
  if (!cfg.where('MC_CLAUDE_HOME')) assert.match(cfg.claudeHome(), /\/claude$/);
  if (!cfg.where('OPENCLAW_BIN')) assert.equal(cfg.openclawBin(), 'openclaw');
  process.env.MC_PUBLIC_URL = 'https://mc.example.org/';
  assert.equal(cfg.publicUrl(), 'https://mc.example.org');
  delete process.env.MC_PUBLIC_URL;
});
