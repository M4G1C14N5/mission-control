'use strict';
// Projects collector: a live view of the workspace folder (MC_WORKSPACE_DIR) and each project's
// GitHub repo, for the Projects tab. Runs every 5 minutes. Local git state comes
// from the checkouts (no fetch); GitHub state from `gh api` (the watcher user's gh login).

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const { redact } = require('../lib/redact');

const run = promisify(execFile);
const ROOT = process.env.PROJECTS_ROOT || require('../../server/src/lib/mc-config').workspaceDir();
const EVERY_MS = 5 * 60 * 1000;

// summary.md: "# name", then a first paragraph that describes the project.
// Status and Coolify UUID lines are optional and written in several styles. Pure; unit-tested.
function parseSummary(text) {
  const out = { description: null, status: null, coolifyUuid: null };
  if (!text) return out;
  const lines = text.split('\n');
  let i = lines.findIndex((l) => /^#\s+/.test(l));
  i = i < 0 ? 0 : i + 1;
  const para = [];
  for (; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l) {
      if (para.length) break;
      continue;
    }
    if (/^#/.test(l)) break;
    para.push(l);
  }
  if (para.length) out.description = para.join(' ');
  let m;
  if ((m = /^\s*[-*]?\s*\**status\**\s*:\**\s*(.+)$/im.exec(text))) out.status = m[1].replace(/\*+/g, '').trim();
  if ((m = /(?:coolify[^\n:]*|app uuid)\**\s*:\**\s*`?([a-z0-9]{24})`?/i.exec(text))) out.coolifyUuid = m[1];
  return out;
}

// owner/name from a git remote URL (https or ssh); credentials never kept. Pure; unit-tested.
function parseRemote(url) {
  if (!url) return null;
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m) return null;
  return { fullName: `${m[1]}/${m[2]}`, url: `https://github.com/${m[1]}/${m[2]}` };
}

async function git(dir, args) {
  try {
    const { stdout } = await run('git', ['-C', dir, ...args], { timeout: 10000 });
    return stdout.trim();
  } catch {
    return null;
  }
}

async function gh(args) {
  try {
    const { stdout } = await run('gh', args, { timeout: 20000 });
    return stdout.trim();
  } catch {
    return null;
  }
}

async function inspect(name) {
  const dir = path.join(ROOT, name);
  const row = { id: name, name, path: dir, hasGit: false };
  try {
    Object.assign(row, parseSummary(fs.readFileSync(path.join(dir, 'summary.md'), 'utf8')));
  } catch {
    /* no summary.md */
  }
  if (!fs.existsSync(path.join(dir, '.git')) || !fs.statSync(path.join(dir, '.git')).isDirectory()) return row;
  row.hasGit = true;
  row.branch = await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const last = await git(dir, ['log', '-1', '--format=%cI%x1f%s%x1f%an']);
  if (last) {
    const [at, subject, author] = last.split('\x1f');
    row.lastCommitAt = Date.parse(at) || null;
    row.lastCommitSubject = subject;
    row.lastCommitAuthor = author;
  }
  const status = await git(dir, ['status', '--porcelain']);
  row.dirtyFiles = status === null ? null : status.split('\n').filter(Boolean).length;
  const ab = await git(dir, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
  if (ab && /^\d+\s+\d+$/.test(ab)) [row.ahead, row.behind] = ab.split(/\s+/).map(Number);
  const remote = parseRemote(await git(dir, ['remote', 'get-url', 'origin']));
  if (remote) {
    row.repoFullName = remote.fullName;
    row.repoUrl = remote.url;
    const repo = await gh(['api', `repos/${remote.fullName}`, '--jq', '[.private, .default_branch, .pushed_at, .open_issues_count] | @tsv']);
    if (repo) {
      const [priv, def, pushed, issuesAndPrs] = repo.split('\t');
      row.repoPrivate = priv === 'true';
      row.defaultBranch = def || null;
      row.lastPushAt = Date.parse(pushed) || null;
      const prs = await gh(['api', `repos/${remote.fullName}/pulls?state=open&per_page=100`, '--jq', 'length']);
      row.openPrs = prs !== null && /^\d+$/.test(prs) ? Number(prs) : null;
      // GitHub's open_issues_count includes open PRs.
      const total = Number(issuesAndPrs);
      row.openIssues = Number.isFinite(total) && row.openPrs !== null ? Math.max(0, total - row.openPrs) : null;
    }
  }
  return row;
}

class ProjectsCollector {
  constructor(mc, log) {
    this.mc = mc;
    this.log = log;
    this.lastRun = 0;
    this.running = false;
  }

  // Called every watcher pass; does real work every 5 minutes, in the background.
  tick() {
    if (this.running || Date.now() - this.lastRun < EVERY_MS) return;
    this.running = true;
    this.lastRun = Date.now();
    this.refresh()
      .catch((err) => {
        this.log(`projects: ${err.message}`);
        this.mc.heartbeat('projects', 'error', err.message, 'projects-v1');
      })
      .finally(() => {
        this.running = false;
      });
  }

  async refresh() {
    // No workspace folder yet (a new install): nothing to report, not an error.
    if (!fs.existsSync(ROOT)) {
      this.mc.saveProjects([]);
      this.mc.heartbeat('projects', 'ok', `0 projects (${ROOT} does not exist; set MC_WORKSPACE_DIR)`, 'projects-v1');
      return;
    }
    const names = fs.readdirSync(ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name)
      // Worktrees (".git" is a file) are working copies, not projects.
      .filter((n) => !(fs.existsSync(path.join(ROOT, n, '.git')) && fs.statSync(path.join(ROOT, n, '.git')).isFile()));
    const rows = await Promise.all(names.map(inspect));
    this.mc.saveProjects(rows);
    this.mc.heartbeat('projects', 'ok', `${rows.length} projects, ${rows.filter((r) => r.repoFullName).length} on GitHub`, 'projects-v1');
  }
}

// Throttles itself to every 5 min.
const collector = { name: 'projects', every: 1, create: (mc, log) => new ProjectsCollector(mc, log) };

module.exports = { ProjectsCollector, collector, parseSummary, parseRemote };
