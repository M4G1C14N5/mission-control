'use strict';
// `mc update`: fetch the update script from the app (deploy/update.sh, served at /update.sh) and run
// it. The script does the work, so the one-line Docker form and this command cannot drift apart.
const { spawnSync } = require('node:child_process');

const DOCKER_LINE = 'docker run --rm --pull always ghcr.io/m4g1c14n5/mission-control update | sh';

async function runUpdate({ argv = [], env = process.env, apiUrl, binary = Boolean(globalThis.__MC_BINARY__), fetchImpl = fetch, run = spawnSync, log = console.error }) {
    if (!binary) {
        log('mc runs from a git checkout here: update the checkout (git pull) instead.');
        return 1;
    }
    const url = `${String(apiUrl || '').replace(/\/$/, '')}/update.sh`;
    let script;
    try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(30000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        script = await res.text();
        if (!script.startsWith('#!/bin/sh')) throw new Error('the answer is not the update script');
    } catch (err) {
        log(`Cannot get the update script from ${url} (${err.message}). Nothing was changed.`);
        log(`If the app is down or older, run this on the machine it runs on:\n  ${DOCKER_LINE}`);
        return 1;
    }
    const r = run('sh', ['-s', '--', ...argv], { input: script, stdio: ['pipe', 'inherit', 'inherit'], env });
    if (r.error) { log(`Cannot run sh: ${r.error.message}`); return 1; }
    return r.status === null ? 1 : r.status;
}

module.exports = { runUpdate };
