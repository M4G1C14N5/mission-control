'use strict';
// node --test cli/test/update.test.js: `mc update` and deploy/update.sh, against a fake docker and curl.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runUpdate } = require('../update');

const SCRIPT = fs.readFileSync(path.join(__dirname, '../../deploy/update.sh'), 'utf8');
const INSTALL = path.join(__dirname, '../../deploy/install.sh');

// One fake machine: HOME, a compose folder, and docker/curl that write down what they were asked.
function box(t, { app = true, agent = true, fail = '', same = false, image = 'ghcr.io/x/mission-control:latest', running = image, services = 'db\nmission-control', ids = 'c1', installer = '# --update\necho "installer ran: $*"' } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc update '));
    t.after(() => fs.rmSync(root, { recursive: true }));
    const dir = path.join(root, 'my compose'), bin = path.join(root, 'bin'), home = path.join(root, 'home'), log = path.join(root, 'log');
    for (const d of [dir, bin, home]) fs.mkdirSync(d);
    fs.writeFileSync(log, '');
    fs.writeFileSync(path.join(root, 'install.sh'), installer);
    const exe = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    exe('docker', `echo "docker $*" >>"$T/log"
case "$*" in
  *"${fail || 'no such call'}"*) echo "boom" >&2; exit 1 ;;
  "ps "*) printf '%s\\n' ${app ? `"${ids}"` : ''} ;;
  *project.working_dir*) echo "$T/my compose" ;;
  *project.config_files*) echo "$T/my compose/a.yaml,$T/my compose/b.yaml" ;;
  *compose.project*) echo mission-control ;;
  "inspect -f {{.Config.Image}}"*) echo "${running}" ;;
  "inspect -f {{.Image}}"*) echo sha256:old ;;
  "image inspect"*) echo sha256:${same ? 'old' : 'new'} ;;
  *"config --images"*) printf 'postgres:17-alpine\\n%s\\n' "${image}" ;;
  *"config --services"*) printf '%s\\n' "${services}" ;;
  *pg_dump*) cat >/dev/null; echo "-- dump" ;;
  *"exec -T mission-control"*) echo v9 ;;
esac`);
    exe('curl', 'echo "curl $*" >>"$T/log"; cat "$T/install.sh"');
    if (agent) {
        fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true });
        fs.writeFileSync(path.join(home, '.local/bin/mc'), '', { mode: 0o755 });
        fs.mkdirSync(path.join(home, '.config/mc'), { recursive: true });
        fs.writeFileSync(path.join(home, '.config/mc/env'), 'MC_API_URL="http://app:3000/"\nINTERNAL_API_SECRET="s3cret"\n');
    }
    const run = (...args) => {
        // On stdin, as `| sh` does: a command that reads stdin would swallow the rest of the script.
        const r = spawnSync('sh', ['-s', '--', ...args], { input: SCRIPT, encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, T: root } });
        const calls = fs.readFileSync(log, 'utf8');
        const backups = fs.existsSync(path.join(dir, 'backups')) ? fs.readdirSync(path.join(dir, 'backups')) : [];
        return { code: r.status, out: r.stdout + r.stderr, calls, backups, dir };
    };
    return run;
}

test('app and mc on one machine: pull, back up, restart, then mc', (t) => {
    const r = box(t)();
    assert.equal(r.code, 0, r.out);
    const order = ['pull -q mission-control', 'pg_dump', 'docker tag sha256:old ghcr.io/x/mission-control:before-update', 'up -d --wait', '/install.sh'].map((s) => r.calls.indexOf(s));
    assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1])), `${order}\n${r.calls}`);
    assert.match(r.calls, /compose -p mission-control -f .*my compose\/a\.yaml -f .*my compose\/b\.yaml pull/);
    assert.equal(r.backups.length, 1);
    assert.match(r.backups[0], /\.sql\.gz$/);
    assert.equal(fs.statSync(path.join(r.dir, 'backups', r.backups[0])).mode & 0o077, 0, 'only the owner can read the backup');
    assert.match(r.out, /installer ran: --update/);
    assert.match(r.out, /both up to date/);
    assert.ok(!r.out.includes('s3cret') && !r.calls.includes('s3cret'));
});

test('already the newest: no backup, nothing tagged, mc still checked', (t) => {
    const r = box(t, { same: true })();
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /already has the newest version/);
    assert.ok(!/pg_dump|docker tag/.test(r.calls));
    assert.match(r.out, /installer ran/);
});

test('a failed download or backup stops before the restart', (t) => {
    for (const fail of ['pull -q', 'pg_dump']) {
        const r = box(t, { fail })();
        assert.equal(r.code, 1);
        assert.match(r.out, /Nothing was changed/);
        assert.ok(!/ up -d|install\.sh/.test(r.calls), r.calls);
        assert.deepEqual(r.backups, [], 'no broken backup left behind');
    }
});

test('an app that does not come up: says where the backup is and leaves mc alone', (t) => {
    const r = box(t, { fail: 'up -d' })();
    assert.equal(r.code, 1);
    assert.match(r.out, /did not become healthy/);
    assert.match(r.out, /Your data is safe in .*\.sql\.gz/);
    assert.ok(!r.calls.includes('install.sh'));
});

test('only one half here: updates it and says where the other one goes', (t) => {
    const agent = box(t, { app: false })();
    assert.equal(agent.code, 0, agent.out);
    assert.match(agent.out, /The app \(http:\/\/app:3000\) is not on this machine[\s\S]*docker run --rm --pull always/);
    const host = box(t, { agent: false })();
    assert.equal(host.code, 0, host.out);
    assert.match(host.out, /run {2}mc update {2}on each agent box/);
    const none = box(t, { app: false, agent: false })();
    assert.equal(none.code, 1);
    assert.match(none.out, /no Mission Control found here/);
});

test('leaves alone what it cannot update safely', (t) => {
    for (const [o, says] of [
        [{ running: 'mission-control:local' }, /built from a checkout/],
        [{ services: 'mission-control' }, /--no-backup/],
        [{ ids: 'c1\nc2' }, /more than one/],
    ]) {
        const r = box(t, o)();
        assert.equal(r.code, 1);
        assert.match(r.out, says);
        assert.ok(!r.calls.includes(' up -d'));
    }
    const ext = box(t, { services: 'mission-control' })('--no-backup');
    assert.equal(ext.code, 0, ext.out);
    assert.match(box(t, { image: 'ghcr.io/x/mission-control:0.2.0' })().out, /stays on that version/);
});

test('no right to use Docker: says so; an older app: says to update it first', (t) => {
    const r = box(t, { fail: 'ps -aq' })();
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /may not use Docker/);
    const only = box(t, { fail: 'ps -aq', agent: false })();
    assert.equal(only.code, 1);
    const old = box(t, { app: false, installer: 'echo old' })();
    assert.equal(old.code, 1);
    assert.match(old.out, /Update the app first/);
});

test('half a script does nothing', () => {
    const r = spawnSync('/bin/sh', { input: SCRIPT.slice(0, SCRIPT.lastIndexOf('main "$@"')), encoding: 'utf8', env: { PATH: '/nowhere' } });
    assert.equal(r.stdout + r.stderr, '');
});

test('install.sh --update: needs an install, and leaves a checkout watcher alone', (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-inst-'));
    t.after(() => fs.rmSync(home, { recursive: true }));
    const run = () => spawnSync('sh', [INSTALL, '--update'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
    assert.match(run().stderr, /install first/);
    fs.mkdirSync(path.join(home, '.config/mc'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config/mc/env'), 'MC_API_URL="http://127.0.0.1:9"\nINTERNAL_API_SECRET="x"\n');
    fs.mkdirSync(path.join(home, '.config/systemd/user'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config/systemd/user/agent-status-watcher.service'), 'ExecStart=node /x/watcher/agent-status-watcher.js\n');
    const r = run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Nothing was changed/);
});

test('mc update: runs the script the app serves and passes its exit code on', async () => {
    const said = [], calls = [];
    const o = { apiUrl: 'http://app:3000/', binary: true, log: (s) => said.push(s), run: (...a) => { calls.push(a); return { status: 3 }; } };
    const page = (body, ok = true) => async () => ({ ok, status: ok ? 200 : 404, text: async () => body });
    assert.equal(await runUpdate({ ...o, argv: ['--no-backup'], fetchImpl: page('#!/bin/sh\nx') }), 3);
    assert.deepEqual(calls[0].slice(0, 2), ['sh', ['-s', '--', '--no-backup']]);
    assert.equal(await runUpdate({ ...o, fetchImpl: page('', false) }), 1);
    assert.equal(await runUpdate({ ...o, fetchImpl: page('<html>login</html>') }), 1, 'a login page is never run');
    assert.match(said.join('\n'), /Nothing was changed[\s\S]*docker run/);
    assert.equal(await runUpdate({ ...o, binary: false, fetchImpl: page('#!/bin/sh') }), 1);
    assert.equal(calls.length, 1);
});
