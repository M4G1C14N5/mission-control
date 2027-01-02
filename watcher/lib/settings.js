'use strict';
// What the owner changed on Mission Control's Settings page, and what this box tells it about itself.

const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { apply } = require('../../server/src/lib/settings');
const cfg = require('../../server/src/lib/mc-config');

const PULL_EVERY_MS = 10 * 1000;

/**
 * pull(): read the settings and use them from here on. Mission Control being away, or too old to
 * know them, changes nothing: the last ones stay, else this box's own config.
 */
function createSettings(mc, log = () => {}, now = Date.now) {
  let last = -Infinity;
  let said = '';
  return {
    async pull() {
      if (now() - last < PULL_EVERY_MS) return;
      last = now();
      try {
        apply(await mc.query('settings'));
        said = '';
      } catch (err) {
        if (said !== err.message) log(`settings: ${err.message}`);
        said = err.message;
      }
    },
  };
}

/* global __MC_VERSION__ */
function version() {
  if (typeof __MC_VERSION__ === 'string') return __MC_VERSION__;
  try {
    return execFileSync('git', ['-C', path.resolve(__dirname, '../..'), 'describe', '--tags', '--always'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

const thisBox = (collectors) => ({ host: os.hostname(), user: os.userInfo().username, version: version(), checkout: !cfg.isBinary(), collectors });

module.exports = { createSettings, thisBox };
