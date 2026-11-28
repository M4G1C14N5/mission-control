'use strict';
// Entry point of the single `mc` binary (cli/build-binary.sh bundles this file and
// everything it requires into one Node single executable). One binary, three jobs:
//   mc watcher     the agent status watcher (systemd user unit agent-status-watcher)
//   mc watchdog    one watchdog pass (agent-status-watchdog.timer)
//   mc version     the build version
//   mc <anything>  the CLI (cli/mc-cli.js): tasks, claim, complete, doctor, ...
// In a checkout you run the same code with node directly (cli/mc-cli.js, watcher/*.js).

globalThis.__MC_BINARY__ = true; // mc-config.js: no repo .env, only env + ~/.config/mc/env

// node:sqlite (two collectors) prints an ExperimentalWarning on load; it is noise here.
const emitWarning = process.emitWarning;
process.emitWarning = function (warning, ...rest) {
  const type = typeof rest[0] === 'string' ? rest[0] : rest[0] && rest[0].type;
  if (type === 'ExperimentalWarning' || (warning && warning.name === 'ExperimentalWarning')) return;
  return emitWarning.call(process, warning, ...rest);
};

/* global __MC_VERSION__ */
const VERSION = typeof __MC_VERSION__ === 'string' ? __MC_VERSION__ : 'dev';
const cmd = process.argv[2];

if (cmd === 'version' || cmd === '--version' || cmd === '-v') {
  console.log(`mc ${VERSION} (node ${process.version})`);
} else if (cmd === 'watcher') {
  require('../watcher/agent-status-watcher.js');
} else if (cmd === 'watchdog') {
  require('../watcher/watchdog.js').main().catch((err) => {
    console.error(`[watchdog] ${err.message}`);
    process.exit(1);
  });
} else {
  require('./mc-cli.js');
}
