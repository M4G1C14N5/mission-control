'use strict';
// node --test test/agent-install.test.js: the agent install command and the files the app serves (MC 60f65239).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ai = require('../src/lib/agent-install');

test('installCommand: URL, secret and owner filled in; owner defaults to the Linux user', () => {
  assert.equal(
    ai.installCommand({ url: 'http://10.0.0.5:3000/', secret: 'ab12', owner: 'alice' }),
    'curl -fsSL http://10.0.0.5:3000/install.sh | sh -s -- --url http://10.0.0.5:3000 --secret ab12 --owner alice',
  );
  assert.match(ai.installCommand({ url: 'http://h:3000', secret: 's' }), /--owner "\$\(id -un\)"$/);
  assert.equal(ai.shq("it's"), `'it'\\''s'`);
  assert.equal(ai.shq('<x>'), `'<x>'`);
});

test('banner: shows a generated secret, hides an operator-set one', () => {
  assert.match(ai.banner({ INTERNAL_API_SECRET: 'gen123', MC_SECRET_GENERATED: '1' }), /--secret gen123 /);
  const b = ai.banner({ INTERNAL_API_SECRET: 'prod-secret', MC_PUBLIC_URL: 'https://mc.example' });
  assert.ok(!b.includes('prod-secret'));
  assert.match(b, /curl -fsSL https:\/\/mc\.example\/install\.sh .*--secret '<INTERNAL_API_SECRET>'/);
});

test('agentFile: only the two scripts and the mc binaries, nothing else from MC_AGENT_DIR', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-agent-'));
  for (const f of ['install.sh', 'update.sh', 'mc-linux-x64.gz', 'secret.txt']) fs.writeFileSync(path.join(dir, f), 'x');
  process.env.MC_AGENT_DIR = dir;
  try {
    assert.equal(ai.agentFile('install.sh').size, 1);
    assert.ok(ai.agentFile('update.sh'));
    assert.ok(ai.agentFile('mc-linux-x64.gz'));
    assert.equal(ai.agentFile('mc-linux-arm64.gz'), null, 'not built');
    assert.equal(ai.agentFile('secret.txt'), null);
    assert.equal(ai.agentFile('../etc/passwd'), null);
    assert.deepEqual(ai.binaries(), ['x64']);
  } finally {
    delete process.env.MC_AGENT_DIR;
    fs.rmSync(dir, { recursive: true });
  }
});
