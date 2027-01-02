#!/usr/bin/env node
// Mission Control CLI. A thin HTTP client since MC task bfe7213d: Mission Control and
// its Postgres database run on the app host, and every command goes through
// POST /api/mc/<action> (src/lib/mc-api.js) with INTERNAL_API_SECRET.
// Config: MC_API_URL / INTERNAL_API_SECRET from the env, the repo .env, or
// ~/.config/mc/env (server/src/lib/mc-config.js, keys in deploy/.env.example).
// `mc doctor` checks the whole setup (cli/doctor.js). `mc update` updates it (cli/update.js).
const { call, chatPrisma } = require('../server/src/lib/mc-client');
const { validModelId } = require('../server/src/lib/agent-model');
const { agyMode } = require('../server/src/lib/agent-record');
const { allOf, asks, runsOn } = require('../server/src/lib/agent-harness');

const args = process.argv.slice(2);
const command = args[0];

// Who is running this command. No default: every write must be attributed to
// the agent that made it. The server checks it against the known agents.
const agentId = (process.env.AGENT_ID || '').trim() || null;

// True when this command was started from inside the OpenClaw gateway: its processes
// carry OpenClaw's service marker and live in the gateway's cgroup. Work created from
// there for a coding agent always waits for the owner's approval (MC_OWNER_NAME).
function fromOpenClaw() {
    if (process.env.OPENCLAW_SERVICE_MARKER === 'openclaw') return true;
    try {
        return require('fs').readFileSync('/proc/self/cgroup', 'utf8').includes('openclaw-gateway.service');
    } catch {
        return false;
    }
}

function usageError(message) {
    const err = new Error(message);
    err.isUsage = true;
    return err;
}

const { ownerCall, signInCommand, signOutCommand } = require('./sign-in');
const mc = (action, body = {}) => ownerCall(`mc/${action}`, { actor: agentId, ...body });

function parseTaskArgs(taskArgs) {
    const parsed = {
        title: '',
        description: '',
        titleParts: [],
        agentId: null,
        priority: "medium",
        statuses: [],
    };

    for (let i = 0; i < taskArgs.length; i++) {
        const token = taskArgs[i];
        if (token === "--title" || token === "-t") {
            parsed.title = taskArgs[i + 1] || "";
            i += 1;
            continue;
        }
        if (token.startsWith("--title=")) {
            parsed.title = token.slice("--title=".length) || "";
            continue;
        }
        if (token === "--description" || token === "--desc" || token === "-d") {
            parsed.description = taskArgs[i + 1] || "";
            i += 1;
            continue;
        }
        if (token.startsWith("--description=")) {
            parsed.description = token.slice("--description=".length) || "";
            continue;
        }
        if (token.startsWith("--desc=")) {
            parsed.description = token.slice("--desc=".length) || "";
            continue;
        }
        if (token === "--agent" || token === "-a") {
            parsed.agentId = taskArgs[i + 1] || null;
            i += 1;
            continue;
        }
        if (token.startsWith("--agent=")) {
            parsed.agentId = token.slice("--agent=".length) || null;
            continue;
        }
        if (token === "--priority" || token === "-p") {
            parsed.priority = taskArgs[i + 1] || parsed.priority;
            i += 1;
            continue;
        }
        if (token.startsWith("--priority=")) {
            parsed.priority = token.slice("--priority=".length) || parsed.priority;
            continue;
        }
        if (["--idea", "--pending", "--active", "--blocked", "--stopped", "--completed", "--failed", "--deleted"].includes(token)) {
            parsed.statuses.push(token.slice(2));
            continue;
        }
        if (token === "--all") {
            parsed.statuses = [];
            continue;
        }
        parsed.titleParts.push(token);
    }

    return parsed;
}

async function createTask(allArgs) {
    // --harness / --model: for this task only; empty means the agent's default.
    const [harness, afterHarness] = takeFlag(allArgs, '--harness');
    if (harness !== null && !harness.trim()) throw usageError('--harness needs a harness');
    const [model, rawArgs] = takeFlag(afterHarness, '--model', '-m');
    if (model !== null && !model.trim()) throw usageError('--model needs a model id');
    const { titleParts, title: explicitTitle, description, agentId: assigneeId, priority } = parseTaskArgs(rawArgs);
    const title = (explicitTitle || titleParts.join(" ")).trim();

    if (!title) {
        console.log("Usage: AGENT_ID=<you> mc task add <title> [--description <desc>] [--agent <id>] [--priority low|medium|high] [--harness <harness>] [--model <id>]");
        return;
    }
    if (harness !== null && !assigneeId) throw usageError('--harness requires --agent: each agent has its own harnesses.');
    let validatedModel;
    if (model !== null) {
        // The server checks the model against the agent's live model list.
        if (!assigneeId) throw usageError('--model requires --agent so the model can be validated for that agent.');
        validatedModel = validModelId(model);
        if (!validatedModel) throw usageError(`"${model}" is not a valid model id`);
    }
    const { task } = await mc('task-add', { title, description, assignee: assigneeId, priority, harness: harness || undefined, model: validatedModel, fromOpenClaw: fromOpenClaw() });
    console.log("✅ Added task: " + task.title);
    console.log("   ID: " + task.id);
    console.log("   Priority: " + task.priority);
    console.log("   Assignee: " + (task.agentId || "Unassigned"));
    if (task.harness) console.log("   Harness: " + task.harness);
    if (validatedModel) console.log("   Model: " + validatedModel);
    if (task.approval === 'needed') console.log(`   Waiting for ${require('../server/src/lib/mc-config').ownerName()}'s approval (react with a check mark in #alerts or tap Approve in Mission Control)`);
}

// Move a task back to Ideas: for work that's parked rather than done or failed.
// Same task, status "idea", unassigned (MC task 9b986038).
async function parkTask(rawArgs) {
    const taskId = rawArgs[0];
    let category = '';
    const i = rawArgs.indexOf('--category');
    if (i >= 0) category = rawArgs[i + 1] || category;
    if (!taskId) throw usageError(USAGE.task);
    const { task } = await mc('task-park', { taskId, category });
    console.log(`Moved to Ideas: ${task.title}`);
    console.log(`   Idea ID: ${task.id}`);
}

// Pull "--flag value" / "--flag=value" out of args; returns [value or null, rest].
function takeFlag(rawArgs, ...names) {
    const rest = [];
    let value = null;
    for (let i = 0; i < rawArgs.length; i++) {
        const a = rawArgs[i];
        const eq = names.find((n) => a.startsWith(`${n}=`));
        if (eq) { value = a.slice(eq.length + 1); continue; }
        if (names.includes(a)) { value = rawArgs[i + 1] || ''; i += 1; continue; }
        rest.push(a);
    }
    return [value, rest];
}

function printTask(verb, task) {
    console.log(`${verb}: ${task.title}`);
    console.log(`   ID: ${task.id}`);
    console.log(`   Status: ${task.status}${task.approval ? ` (approval ${task.approval})` : ''}`);
    console.log(`   Assignee: ${task.agentId || 'Unassigned'}`);
    if (task.note) console.log(`   Note: ${task.note}`);
}

// mc task reassign|block|stop|submit|approve|reject <id> ...
async function taskVerb(verb, rawArgs) {
    const [agent, rest] = takeFlag(rawArgs, '--agent', '-a');
    const taskId = rest[0];
    const reason = rest.slice(1).join(' ').trim();
    if (!taskId || taskId.startsWith('-')) throw usageError(USAGE.task);
    const body = { taskId, fromOpenClaw: fromOpenClaw() };
    if (verb === 'reassign') {
        if (!agent) throw usageError('Usage: AGENT_ID=<you> mc task reassign <id> --agent <id>');
        printTask('Reassigned', (await mc('task-reassign', { ...body, agent })).task);
    } else if (verb === 'block') {
        if (!reason) throw usageError('Usage: AGENT_ID=<you> mc task block <id> "reason"');
        printTask('Blocked', (await mc('task-block', { ...body, reason })).task);
    } else if (verb === 'stop') {
        const { task } = await mc('task-stop', { ...body, reason });
        printTask('Stopped', task);
        console.log('   The dispatcher stops its run (if any) within about 15 seconds.');
    } else if (verb === 'restart') {
        const { task } = await mc('task-restart', body);
        printTask('Restarted', task);
        console.log(`   The dispatcher starts ${task.agentId} on it again within about 15 seconds.`);
    } else if (verb === 'restore') {
        printTask('Restored', (await mc('task-restore', body)).task);
    } else if (verb === 'log') {
        if (!reason) throw usageError('Usage: AGENT_ID=<you> mc task log <id> "<text>"');
        await mc('task-log', { ...body, message: reason === '-' ? readStdin().trim() : reason });
        console.log(`Logged on ${taskId}`);
    } else if (verb === 'submit') {
        printTask('Submitted for approval', (await mc('task-submit', body)).task);
    } else if (verb === 'approve') {
        printTask('Approved', (await mc('task-approve', { ...body, agent })).task);
    } else if (verb === 'reject') {
        if (!reason) throw usageError('Usage: AGENT_ID=<you> mc task reject <id> "why"');
        printTask('Rejected', (await mc('task-reject', { ...body, reason })).task);
    }
}

// mc idea add <title> [--description <d>] [--label <l>] [--priority p]: a new unassigned idea.
async function addIdea(rawArgs) {
    const [label, rest] = takeFlag(rawArgs, '--label', '--category');
    const { titleParts, title: explicitTitle, description, priority } = parseTaskArgs(rest);
    const title = (explicitTitle || titleParts.join(' ')).trim();
    if (!title) throw usageError(USAGE.idea);
    const { task } = await mc('idea-add', { title, description, label, priority, fromOpenClaw: fromOpenClaw() });
    printTask('Added idea', task);
}

async function listAgents() {
    const { agents } = await call('mc/agent-list', {});
    console.table(agents.map((a) => ({
        ID: a.id, Nickname: a.name, Harness: allOf(a).map((x) => x.harness).join(', '), User: a.unixUser || '', Status: a.status,
        DefaultModel: a.defaultModel || '', Role: (a.role || '').slice(0, 40),
    })));
}

// mc agent show <id>: the whole record.
async function showAgent(id) {
    if (!id) throw usageError(USAGE.agent);
    const { agent, models } = await call('mc/agent-get', { agent: id });
    const cliHarness = ['claude-code', 'minimax-code', 'custom'].includes(agent.harness);
    const runMode = cliHarness
        ? (agent.harnessConfig && agent.harnessConfig.headless ? 'headless (systemd unit)' : 'interactive tmux (default)')
        : agent.harness === 'antigravity'
            ? `interactive tmux (as watcher's user; mode: ${agyMode(agent)}${!(agent.harnessConfig && agent.harnessConfig.mode) ? ', default' : ''})`
            : null;
    const rows = [
        ['id', agent.id], ['nickname', agent.name], ['role', agent.role], ['harness', agent.harness || '(none: board only, never dispatched)'],
        ['run mode', runMode], ['default model', agent.defaultModel || '(harness default)'], ['Unix user', agent.unixUser], ['working folder', agent.workdir],
        ['extra args', agent.extraArgs], ['harness config', agent.harnessConfig ? JSON.stringify(agent.harnessConfig) : null],
        ['host', agent.host], ['status', `${agent.status}${agent.statusReason ? ` (${agent.statusReason})` : ''}`],
    ];
    for (const [k, v] of rows) if (v) console.log(`${k.padEnd(15)} ${v}`);
    for (const a of allOf(agent).slice(1)) console.log(`${'also runs on'.padEnd(15)} ${harnessLine(agent, a)}`);
    if (agent.toolLock) console.log(`${'tools'.padEnd(15)} restricted by its default harness: every other harness asks the owner`);
    if (agent.instructions) console.log(`instructions\n${agent.instructions.split('\n').map((l) => `  ${l}`).join('\n')}`);
    if (models.length) console.log(`models (live)   ${models.map((m) => m.id).join(', ')}`);
}

function harnessLine(agent, a) {
    const isDefault = a.harness === agent.harness;
    return [a.harness, isDefault ? '(default)' : asks(agent, a.harness) ? '(asks the owner each time)' : '(starts on its own)', `model ${a.defaultModel || 'of the harness'}`,
        `as ${a.unixUser || "the watcher's user"}`, `in ${a.workdir || '~'}`, a.extraArgs ? `args ${a.extraArgs}` : '', a.harnessConfig ? JSON.stringify(a.harnessConfig) : ''].filter(Boolean).join('  ');
}

// mc agent harness <id> | add|set|remove|default <id> <harness> ...: the harnesses it may use.
async function agentHarness(rawArgs) {
    const { parseFlags, fieldsFromFlags } = require('./agent-wizard');
    const f = parseFlags(rawArgs);
    const changing = ['add', 'set', 'remove', 'default'].includes(f._[0]);
    const [op, id, harness] = changing ? f._ : [null, f._[0]];
    if (!id || (changing ? !harness || f._.length > 3 : f._.length > 1)) throw usageError(USAGE.agent);
    if (!changing) {
        const { agent } = await call('mc/agent-get', { agent: id });
        if (!agent.harness) console.log(`${id} has no harness (board only)`);
        for (const a of allOf(agent)) console.log(harnessLine(agent, a));
        return;
    }
    const fields = fieldsFromFlags(f);
    if (rawArgs.includes('--clear-model')) fields.defaultModel = null;
    if (f.start !== undefined) fields.start = f.start;
    if (op === 'set' && fields.harnessConfig) {
        const { agent } = await call('mc/agent-get', { agent: id });
        const now = allOf(agent).find((a) => a.harness === harness);
        fields.harnessConfig = { ...((now && now.harnessConfig) || {}), ...fields.harnessConfig };
    }
    if (op === 'set' && !Object.keys(fields).length) throw usageError(USAGE.agent);
    const res = await mc('agent-harness', { agent: id, op, harness, fields, fromOpenClaw: fromOpenClaw() });
    console.log(`${res.message}.`);
    if (op === 'add') console.log(`   Try it: mc agent test ${id} --harness ${harness}\n   Use it: mc task add "..." --agent ${id} --harness ${harness}`);
}

// mc agent set <id> --role "..." [--harness ...] ...: change record fields.
async function setAgent(rawArgs) {
    const { parseFlags, fieldsFromFlags } = require('./agent-wizard');
    const f = parseFlags(rawArgs);
    const id = f._[0];
    if (!id || f._.length > 1) throw usageError(USAGE.agent);
    const fields = fieldsFromFlags(f);
    if (rawArgs.includes('--clear-model')) fields.defaultModel = null;
    for (const k of ['role', 'extraArgs', 'instructions', 'host', 'unixUser', 'workdir', 'emoji', 'picture']) if (fields[k] === '') fields[k] = null;
    if (fields.harnessConfig) {
        const { agent } = await call('mc/agent-get', { agent: id });
        const merged = { ...(agent.harnessConfig || {}), ...fields.harnessConfig };
        if (merged.headless === false) delete merged.headless;
        if (merged.mode === '' || merged.mode === null) delete merged.mode;
        fields.harnessConfig = Object.keys(merged).length ? merged : null;
    }
    const { agent } = await mc('agent-set', { agent: id, fields, fromOpenClaw: fromOpenClaw() });
    console.log(`Updated ${agent.id}: ${Object.keys(fields).join(', ')}`);
    console.log('   The watcher picks up the change on its next pass (about 15 s).');
}

// mc agent test <id> [--harness H]: the wizard's "reply ok" test run for a registered agent.
async function testAgent(rawArgs) {
    const [harness, rest] = takeFlag(rawArgs, '--harness');
    const id = rest[0];
    if (!id || rest.length > 1) throw usageError(USAGE.agent);
    const { agent: record } = await call('mc/agent-get', { agent: id });
    const agent = runsOn(record, harness);
    if (!agent) throw usageError(`${id} may not use ${harness}; add it with mc agent harness add ${id} ${harness}`);
    if (!agent.harness) throw usageError(`${id} has no harness (board only); set one with mc agent set ${id} --harness <harness>`);
    const h = require('../watcher/lib/harnesses');
    console.log(`Test run for ${agent.name} (${id}, ${agent.harness}${agent.unixUser ? ` as ${agent.unixUser}` : ''})...`);
    const res = await h.testRun(agent, { model: agent.defaultModel });
    const access = res.ok ? await h.checkMcAccess(id, agent.unixUser) : null;
    if (res.ok && access.ok) {
        console.log(`✔ passed: ${res.detail}; ${access.detail}`);
        return;
    }
    console.log(`✘ failed: ${res.ok ? access.detail : res.detail}`);
    if (res.output) console.log(res.output.trim().split('\n').slice(-12).join('\n'));
    if (res.hint) console.log(`fix: ${res.hint}`);
    process.exitCode = 1;
}

// mc agent model <agent> [<model-id> | --clear]: read, set or clear an agent's default model.
async function agentCommand(rawArgs) {
    const sub = rawArgs[0];
    if (sub === 'add') return require('./agent-wizard').agentAdd(rawArgs.slice(1), { fromOpenClaw: fromOpenClaw() });
    if (sub === 'set') return setAgent(rawArgs.slice(1));
    if (sub === 'show') return showAgent(rawArgs[1]);
    if (sub === 'test') return testAgent(rawArgs.slice(1));
    if (sub === 'harness') return agentHarness(rawArgs.slice(1));
    if (sub !== 'model' || !rawArgs[1] || rawArgs[1].startsWith('-')) throw usageError(USAGE.agent);
    const agent = rawArgs[1];
    const rest = rawArgs.slice(2);
    const clear = rest.includes('--clear');
    const model = rest.filter((a) => a !== '--clear');
    if (model.length > 1 || (clear && model.length)) throw usageError(USAGE.agent);
    const body = { agent, fromOpenClaw: fromOpenClaw() };
    if (clear) {
        body.clear = true;
    } else if (model.length) {
        body.model = validModelId(model[0]);
        if (!body.model) throw usageError(`"${model[0]}" is not a valid model id`);
    }
    const res = await mc('agent-model', body);
    const m = res.agent.defaultModel;
    const verb = clear ? 'Cleared' : model.length ? 'Set' : 'Current';
    console.log(`${verb}: ${res.agent.id} default model = ${m || '(harness default)'}`);
}

const OPEN_STATUSES = ['pending', 'active', 'blocked'];

// mc tasks / mc task view: open tasks unless a status flag or --all says otherwise.
async function viewTasks(rawArgs) {
    const [search, rest1] = takeFlag(rawArgs, '--search', '-s');
    const [limitRaw, rest2] = takeFlag(rest1, '--limit', '-n');
    const json = rest2.includes('--json');
    const rest = rest2.filter((a) => a !== '--json');
    const { statuses, agentId: agent, titleParts } = parseTaskArgs(rest);
    if (titleParts.length) throw usageError(`Unknown option "${titleParts[0]}". ${USAGE.tasks}`);
    const limit = limitRaw === null ? undefined : Number(limitRaw);
    if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw usageError('--limit needs a number above 0');
    const all = rest.includes('--all');
    const { tasks, total } = await call('mc/tasks', { statuses: all ? [] : statuses.length ? statuses : OPEN_STATUSES, agent, search, limit });

    if (json) {
        console.log(JSON.stringify(tasks, null, 2));
        return;
    }
    if (!tasks.length) {
        console.log("No tasks found.");
        return;
    }

    console.table(tasks.map(t => ({
        ID: t.id,
        Title: t.title,
        Status: t.status,
        Priority: t.priority,
        Agent: t.agentId || "Unassigned",
        CompletedAt: t.completedAt ? new Date(t.completedAt).toISOString() : "",
    })));
    if (total > tasks.length) console.log(`Showing ${tasks.length} of ${total}.`);
}

const when = (d) => (d ? new Date(d).toISOString().slice(0, 16).replace('T', ' ') : '');
const oneLine = (v, max = 100) => {
    const s = v === null || v === undefined || v === '' ? '(none)' : String(v).replace(/\s+/g, ' ').trim();
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

function historyLine(h) {
    const changes = Object.entries(h.changes || {}).map(([k, c]) => `${k}: ${oneLine(c.from, 60)} -> ${oneLine(c.to, 60)}`).join('; ');
    return `  ${when(h.at)}  ${h.actor}  ${h.action}${[changes, h.text].filter(Boolean).map((x) => `  ${oneLine(x, 300)}`).join('')}`;
}

// mc task show <id> [--json]
async function showTask(rawArgs) {
    const json = rawArgs.includes('--json');
    const [id, ...extra] = rawArgs.filter((a) => a !== '--json');
    if (!id || extra.length || id.startsWith('-')) throw usageError(USAGE.task);
    const { task: t, history } = await call('mc/task-show', { taskId: id });
    if (json) {
        console.log(JSON.stringify({ task: t, history }, null, 2));
        return;
    }
    const rows = [
        ['ID', t.id], ['Status', `${t.status}${t.approval ? ` (approval ${t.approval}${t.approvedBy ? ` by ${t.approvedBy}` : ''})` : ''}`],
        ['Agent', t.agentId || 'Unassigned'], ['Harness', t.harness], ['Model', t.model], ['Priority', t.priority], ['Created', `${when(t.createdAt)} by ${t.createdBy || 'unknown'}`],
        ['Started', when(t.dispatchedAt)], ['Run', t.dispatchInfo], ['Completed', when(t.completedAt)], ['Note', t.note],
        ['Deleted', t.deletedAt ? `${when(t.deletedAt)} by ${t.deletedBy}${t.deleteReason ? `: ${t.deleteReason}` : ''} (was ${t.deletedFrom})` : null],
    ];
    console.log(t.title);
    for (const [k, v] of rows) if (v) console.log(`  ${k.padEnd(10)} ${v}`);
    if (t.description) console.log(`\nDescription\n${t.description.split('\n').map((l) => `  ${l}`).join('\n')}`);
    if (t.result) console.log(`\nResult\n${t.result.split('\n').map((l) => `  ${l}`).join('\n')}`);
    if (history.length) console.log(`\nHistory (UTC)\n${history.map(historyLine).join('\n')}`);
}

const readStdin = () => require('fs').readFileSync(0, 'utf8');

// mc task edit <id> [--title T] [--description D|-] [--priority P] [--agent A|none] [--harness H|default] [--model M|default]
async function editTask(rawArgs) {
    let rest = rawArgs;
    const fields = {};
    for (const [key, ...names] of [['title', '--title', '-t'], ['description', '--description', '--desc', '-d'], ['priority', '--priority', '-p'], ['agentId', '--agent', '-a'], ['harness', '--harness'], ['model', '--model', '-m']]) {
        const [value, left] = takeFlag(rest, ...names);
        rest = left;
        if (value !== null) fields[key] = value;
    }
    if (rest.length !== 1 || rest[0].startsWith('-') || !Object.keys(fields).length) throw usageError(USAGE.task);
    if (fields.description === '-') fields.description = readStdin().replace(/\n$/, '');
    if (fields.agentId !== undefined) {
        if (!fields.agentId) throw usageError('--agent needs an agent id, or "none"');
        if (fields.agentId === 'none') fields.agentId = null;
    }
    if (fields.harness !== undefined) {
        if (!fields.harness) throw usageError('--harness needs a harness, or "default"');
        if (fields.harness === 'default') fields.harness = null;
    }
    if (fields.model !== undefined) {
        if (fields.model === 'default') fields.model = null;
        else if (!validModelId(fields.model)) throw usageError(`"${fields.model}" is not a valid model id (use "default" for the agent's default)`);
    }
    const res = await mc('task-edit', { taskId: rest[0], fields, fromOpenClaw: fromOpenClaw() });
    const changed = Object.entries(res.changes || {});
    if (!changed.length) {
        console.log(`Nothing changed: ${res.task.title}`);
        return;
    }
    printTask('Edited', res.task);
    for (const [k, c] of changed) console.log(`   ${k}: ${oneLine(c.from)} -> ${oneLine(c.to)}`);
    if (res.droppedHarness) console.log(`   The new agent can't use ${res.droppedHarness}, so its default harness is used.`);
    if (res.droppedModel) console.log(`   The model ${res.droppedModel} isn't available there, so the default is used.`);
    if (res.approvalReset) console.log(`   This change needs ${require('../server/src/lib/mc-config').ownerName()}'s approval before the task can start.`);
}

async function confirm(question) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) return true; // scripts and agents; a delete can be undone
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((resolve) => rl.question(`${question} [y/N] `, resolve));
    rl.close();
    return /^y(es)?$/i.test(answer.trim());
}

// mc task delete <id> [--reason "..."] [--yes]
async function deleteTask(rawArgs) {
    const [reason, rest] = takeFlag(rawArgs, '--reason', '-r');
    const yes = rest.includes('--yes') || rest.includes('-y');
    const ids = rest.filter((a) => a !== '--yes' && a !== '-y');
    if (ids.length !== 1 || ids[0].startsWith('-')) throw usageError(USAGE.task);
    const { task: t } = await call('mc/task-show', { taskId: ids[0] });
    if (!yes && !(await confirm(`Delete "${t.title}" (${t.status})?`))) {
        console.log('Not deleted.');
        return;
    }
    const { task } = await mc('task-delete', { taskId: t.id, reason, fromOpenClaw: fromOpenClaw() });
    console.log(`Deleted: ${task.title}`);
    console.log(`   Undo: mc task restore ${task.id.slice(0, 8)}`);
}

// --- mc chat: the conversation on a task (server/src/lib/task-chat.js) -----------------
// Inside a run the dispatcher sets MC_TASK_ID, so the task id can be left out.

const RUN_TASK = (process.env.MC_TASK_ID || '').trim();
const looksLikeId = (s) => /^[0-9a-f]{8}(?:-?[0-9a-f-]{0,28})?$/i.test(s || '');

// [task id, the other words]. The id is the first word if it looks like one, else the run's task.
function chatTask(words) {
    if (looksLikeId(words[0])) return [words[0], words.slice(1)];
    if (RUN_TASK) return [RUN_TASK, words];
    throw usageError(`Which task? Give its id first.\n${USAGE.chat}`);
}

function printMessage(m) {
    const kind = m.kind === 'message' ? '' : ` (${m.kind})`;
    console.log(`[${when(m.at)}] ${m.sender} -> ${m.to || 'nobody yet'}${kind}`);
    console.log(String(m.text).split('\n').map((l) => `    ${l}`).join('\n'));
    for (const o of Array.isArray(m.options) ? m.options : []) console.log(`    - ${o}`);
}

async function showChat(rawArgs) {
    const json = rawArgs.includes('--json');
    const [taskId, extra] = chatTask(rawArgs.filter((a) => a !== '--json'));
    if (extra.length) throw usageError(USAGE.chat);
    let res;
    try {
        res = await mc('chat-show', { taskId, inRun: Boolean(RUN_TASK), fromOpenClaw: fromOpenClaw() });
    } catch (err) {
        if (err.status !== 404) throw err;
        return showOldChat(taskId, err);
    }
    if (json) {
        console.log(JSON.stringify(res, null, 2));
        return;
    }
    console.log(`# ${res.task.title} [${res.task.status}]`);
    if (!res.messages.length) console.log('No messages yet.');
    res.messages.forEach(printMessage);
}

// Chats from before conversations lived on tasks, and the OpenClaw relay's. Read only.
async function showOldChat(id, notFound) {
    const chat = await chatPrisma().chat.findUnique({ where: { id }, include: { messages: { orderBy: [{ round: 'asc' }, { createdAt: 'asc' }] } } });
    if (!chat) throw usageError(notFound.message);
    console.log(`# ${chat.title} [${chat.status}] (old chat, read only)`);
    for (const m of chat.messages) console.log(`  (r${m.round}) [${String(m.sender).toUpperCase()}] ${m.content}`);
}

async function sendChat(kind, rawArgs) {
    const options = [];
    let rest = [];
    for (let i = 0; i < rawArgs.length; i++) {
        if (rawArgs[i] === '--option') options.push(rawArgs[++i] || '');
        else if (rawArgs[i].startsWith('--option=')) options.push(rawArgs[i].slice('--option='.length));
        else rest.push(rawArgs[i]);
    }
    let to;
    [to, rest] = takeFlag(rest, '--to');
    const restart = rest.includes('--restart');
    const [taskId, words] = chatTask(rest.filter((a) => a !== '--restart'));
    if (kind === 'question' ? restart || to !== null : options.length) throw usageError(USAGE.chat);
    const text = words.length === 1 && words[0] === '-' ? readStdin().trim() : words.join(' ').trim();
    if (!text || (words[0] || '').startsWith('--')) throw usageError(USAGE.chat);
    const res = await mc('chat-send', { taskId, text, kind, to: to || undefined, options, restart, fromOpenClaw: fromOpenClaw() });
    const id = res.task.id.slice(0, 8);
    if (kind === 'question') {
        console.log(`Asked ${res.message.to}. Wait for the answer: mc chat wait ${id}`);
        console.log('   No answer after a few tries? Stop and leave the task open; the answer starts it again.');
        return;
    }
    console.log(`Sent to ${res.message.to || 'the task (nobody is assigned yet)'}.${!res.started ? '' : res.task.approval === 'needed' ? ' The task is back in the queue, but still needs approval.' : ' The task is being started again.'}`);
    if (!res.started && ['stopped', 'completed', 'failed'].includes(res.task.status)) console.log(`   The task is ${res.task.status}, so nobody reads it until it is started again (--restart).`);
}

// mc chat wait [<task-id>] [--timeout <seconds>]: short enough by default for an agent's shell tool.
async function waitChat(rawArgs) {
    const [raw, rest] = takeFlag(rawArgs, '--timeout');
    const seconds = raw === null ? 100 : Number(raw);
    if (!(seconds >= 0 && seconds <= 3600)) throw usageError('--timeout needs seconds, at most 3600');
    const [taskId, extra] = chatTask(rest);
    if (extra.length) throw usageError(USAGE.chat);
    const until = Date.now() + seconds * 1000;
    for (;;) {
        const left = until - Date.now();
        const res = await mc('chat-wait', { taskId, timeoutMs: Math.max(0, Math.min(left, 20000)) });
        if (res.messages.length) {
            res.messages.forEach(printMessage);
            return;
        }
        if (res.over) {
            console.log(`The task is ${res.status}; there is nothing to wait for.`);
            return;
        }
        if (Date.now() >= until) {
            console.log('No message yet.');
            return;
        }
    }
}

async function listChats(rawArgs) {
    if (rawArgs.includes('--old')) {
        const chats = await chatPrisma().chat.findMany({ orderBy: { updatedAt: 'desc' }, take: 50 });
        if (!chats.length) console.log('No old chats.');
        else console.table(chats.map((c) => ({ ID: c.id, Title: c.title, Status: c.status, Created: c.createdAt.toISOString() })));
        return;
    }
    const waiting = rawArgs.includes('--waiting');
    const { tasks } = await call('mc/chat-list', { waiting });
    if (rawArgs.includes('--json')) console.log(JSON.stringify(tasks, null, 2));
    else if (!tasks.length) console.log(waiting ? 'Nobody is waiting for an answer.' : 'No conversations yet. Older chats: mc chat list --old');
    else console.table(tasks.map((t) => ({ ID: t.id, Title: t.title, Status: t.status, Agent: t.agentId || 'Unassigned', Waiting: t.waiting ? 'for you' : '', Messages: t.messages, Last: when(t.lastAt) })));
}

async function handleChat(rawArgs) {
    const [sub, ...rest] = rawArgs;
    if (sub === 'say' || sub === 'reply') return sendChat('message', rest);
    if (sub === 'ask') return sendChat('question', rest);
    if (sub === 'wait') return waitChat(rest);
    if (sub === 'list' || sub === 'ls') return listChats(rest);
    if (sub === 'view' || sub === 'show') return showChat(rest);
    if (sub === 'new') throw usageError('mc chat new is gone: conversations live on tasks now. Start work with mc task add "<title>" --agent <id>, then mc chat say <task-id> "<text>".');
    if (sub === 'end' || sub === 'stop') throw usageError('mc chat end is gone: stop the work itself with mc task stop <task-id>.');
    if (looksLikeId(sub) || (!sub && RUN_TASK)) return showChat(rawArgs);
    throw usageError(USAGE.chat);
}

const SIGN_IN_USAGE = 'Usage: mc sign-in | mc sign-out   (for the owner: asks for the settings password once in 30 days, to approve tasks and change agents from this terminal)';
const USAGE = {
    log: 'Usage: AGENT_ID=<you> mc log <message>',
    tasks: 'Usage: mc tasks [--agent <id>|none] [--search <text>] [--limit <n>] [--json]   (open tasks)\n' +
        '       [--all|--idea|--pending|--active|--blocked|--stopped|--completed|--failed|--deleted]',
    task: 'Usage: mc task show <task-id> [--json]                      (one task with its history)\n' +
        '       mc task view [same options as mc tasks]\n' +
        '       AGENT_ID=<you> mc task add <title> [--description <desc>] [--agent <id>] [--priority low|medium|high]\n' +
        '            [--harness <harness>] [--model <id>]                (for this task only)\n' +
        '       AGENT_ID=<you> mc task park <task-id> [--category <name>]   (back to an unassigned idea)\n' +
        '       AGENT_ID=<you> mc task edit <task-id> [--title <t>] [--description <d>|-] [--priority low|medium|high]\n' +
        '            [--agent <id>|none] [--harness <h>|default] [--model <id>|default]   (- reads the description from stdin)\n' +
        '       AGENT_ID=<you> mc task delete <task-id> [--reason "why"] [--yes]   (hidden, not gone)\n' +
        '       AGENT_ID=<you> mc task restore <task-id>                (undo a delete)\n' +
        '       AGENT_ID=<you> mc task log <task-id> "<text>"           (a line in the task\'s history)\n' +
        '       AGENT_ID=<you> mc task reassign <task-id> --agent <id>\n' +
        '       AGENT_ID=<you> mc task block <task-id> "reason"\n' +
        '       AGENT_ID=<you> mc task stop <task-id> ["reason"]        (the dispatcher kills its run)\n' +
        '       AGENT_ID=<you> mc task restart <task-id>                (run ended without finishing, or stopped: start it again)\n' +
        '       AGENT_ID=<you> mc task submit <task-id>                 (idea -> waiting for the owner\'s approval)\n' +
        '       AGENT_ID=<you> mc task approve <task-id> [--agent <id>] (the owner or an approver agent)\n' +
        '       AGENT_ID=<you> mc task reject <task-id> "why"           (idea back to unassigned with the note)',
    idea: 'Usage: AGENT_ID=<you> mc idea add <title> [--description <desc>] [--label <label>] [--priority low|medium|high]',
    agents: 'Usage: mc agents',
    agent: 'Usage: mc agent add                     (wizard: add an AI agent; harness, model, name, role, user, test run)\n' +
        '       mc agent add <id> --harness claude-code|minimax-code|antigravity|openclaw|custom [--model M] [--name N]\n' +
        '            [--role R] [--user U] [--workdir W] [--args A] [--command T] [--agy-mode auto|accept-edits|plan] [--instructions I] [--headless|--tmux] [--no-test]   (scripts)\n' +
        '       mc agent add <id> [--name N] [--role R]  (board-only record, e.g. the owner: --role Owner)\n' +
        '       mc agent show <id> | mc agent test <id> [--harness H]  (the record / a "reply ok" test run)\n' +
        '       mc agent set <id> [--role R] [--name N] [--harness H] [--model M|--clear-model] [--user U] [--workdir W]\n' +
        '            [--args A] [--command T] [--project P] [--session S] [--agy-mode auto|accept-edits|plan] [--headless|--tmux] [--instructions I|--instructions-file F] [--host H] [--tool-lock true|false] [--picture P]\n' +
        '       mc agent harness <id>                                   (every harness it may use)\n' +
        '       AGENT_ID=<owner> mc agent harness add|set <id> <harness> [--start ask|auto] [--model M] [--user U] [--workdir W] [--args A]\n' +
        '            [--agy-mode M] [--headless|--tmux] [--command T]   (ask, the default: the owner approves each task that uses it)\n' +
        '       AGENT_ID=<owner> mc agent harness remove|default <id> <harness>\n' +
        '       mc agent model <agent> [<model-id> | --clear]   (its default model, used when a task names none)',
    chat: 'Usage: mc chat <task-id> [--json]                              (the conversation on a task)\n' +
        '       AGENT_ID=<you> mc chat say <task-id> "<text>"|- [--to <agent>] [--restart]   (--restart: the owner starts the task again with it)\n' +
        '       AGENT_ID=<you> mc chat ask <task-id> "<question>"|- [--option "<answer>"]...  (an agent asks the owner)\n' +
        '       AGENT_ID=<you> mc chat wait <task-id> [--timeout <seconds>]   (the next message for you; default 100 s)\n' +
        '       mc chat list [--waiting|--old] [--json]\n' +
        'Inside a run the task id can be left out. A message is never an approval.',
    claim: 'Usage: AGENT_ID=<you> mc claim <task-id>',
    complete: 'Usage: AGENT_ID=<you> mc complete <task-id>',
    doctor: 'Usage: mc doctor [--send]   (checks config, API, secret, collector heartbeats, alert delivery; --send posts a test to #alerts)',
    'sign-in': SIGN_IN_USAGE,
    'sign-out': SIGN_IN_USAGE,
    update: 'Usage: mc update [--no-backup]   (updates the app and mc, whichever are on this machine; backs up the database first)',
    notify: 'Usage: AGENT_ID=<you> mc notify <lane> [--title <title>] [--severity info|success|warn|error] [--task <task-id>] <message>\n       lanes: alerts, agents, kanban, heartbeat, general',
};

// Save a notification in Mission Control (and post to Discord if configured).
async function notify(rawArgs) {
    const lane = rawArgs[0];
    const lanes = ['alerts', 'agents', 'kanban', 'heartbeat', 'general'];
    if (!lanes.includes(lane)) throw usageError(`Unknown lane "${lane || ''}". ${USAGE.notify}`);
    let title = '';
    let severity = 'info';
    let taskId = null;
    const words = [];
    for (let i = 1; i < rawArgs.length; i++) {
        const arg = rawArgs[i];
        if (arg === '--title') { title = rawArgs[++i] || ''; continue; }
        if (arg.startsWith('--title=')) { title = arg.slice('--title='.length); continue; }
        if (arg === '--severity') { severity = rawArgs[++i] || 'info'; continue; }
        if (arg.startsWith('--severity=')) { severity = arg.slice('--severity='.length) || 'info'; continue; }
        if (arg === '--task') {
            taskId = (rawArgs[++i] || '').trim();
            if (!taskId) throw usageError('--task needs a task id');
            continue;
        }
        if (arg.startsWith('--task=')) {
            taskId = arg.slice('--task='.length).trim();
            if (!taskId) throw usageError('--task needs a task id');
            continue;
        }
        words.push(arg);
    }
    const message = words.join(' ').trim();
    if (!message) throw usageError(USAGE.notify);
    if (!['info', 'success', 'warn', 'error'].includes(severity)) throw usageError(`Unknown severity "${severity}". ${USAGE.notify}`);
    const payload = { lane, title, severity, message };
    if (taskId !== null) payload.taskId = taskId;
    const res = await mc('notify', payload);
    const taskNote = res && res.taskId ? ` (task ${String(res.taskId).slice(0, 8)})` : '';
    if (res && res.delivered) {
        console.log(`Posted to #${lane}${taskNote}`);
    } else if (res && res.discordError) {
        console.log(`Saved notification for #${lane}${taskNote} (Discord delivery failed: ${res.discordError})`);
    } else {
        console.log(`Saved notification for #${lane}${taskNote} (Discord not configured)`);
    }
}
const GENERAL_USAGE = "Usage: AGENT_ID=<you> mc [log <msg> | tasks | task [add/show/view/edit/delete/restore/log/park/reassign/block/stop/restart/submit/approve/reject] | idea add <title> | agents | agent add|set|show|test|model | claim <id> | complete <id> | notify <lane> <msg> | chat [<id>|say|ask|wait|list] | sign-in | sign-out | doctor [--send] | update]";

async function main() {
    // --help / -h anywhere prints usage and never runs the command, so asking for
    // help can't create a task titled "--help" or claim/complete anything.
    if (args.some((a) => a === '--help' || a === '-h')) {
        console.log(USAGE[command] || GENERAL_USAGE);
        return;
    }
    if (command === 'log') {
        const message = args.slice(1).join(' ');
        await mc('log', { message, taskId: process.env.MC_TASK_ID || undefined });
        console.log(`Logged: ${message}`);
    } else if (command === 'tasks') {
        await viewTasks(args.slice(1));
    } else if (command === 'task') {
        const subcommand = args[1];
        if (subcommand === 'add') {
            await createTask(args.slice(2));
        } else if (subcommand === 'park') {
            await parkTask(args.slice(2));
        } else if (subcommand === 'show') {
            await showTask(args.slice(2));
        } else if (subcommand === 'edit') {
            await editTask(args.slice(2));
        } else if (subcommand === 'delete') {
            await deleteTask(args.slice(2));
        } else if (subcommand === 'view' || subcommand === 'list') {
            await viewTasks(args.slice(2));
        } else if (['reassign', 'block', 'stop', 'restart', 'restore', 'log', 'submit', 'approve', 'reject'].includes(subcommand)) {
            await taskVerb(subcommand, args.slice(2));
        } else {
            console.log("Usage: mc task [add <title> | show <id> | view | edit | delete | restore | log | park | reassign | block | stop | restart | submit | approve | reject]  (mc task --help)");
        }
    } else if (command === 'idea') {
        if (args[1] === 'add') await addIdea(args.slice(2));
        else console.log(USAGE.idea);
    } else if (command === 'agents') {
        await listAgents();
    } else if (command === 'agent') {
        await agentCommand(args.slice(1));
    } else if (command === 'claim') {
        const { task } = await mc('claim', { taskId: args[1] });
        console.log(`✅ Claimed task: ${task.title}`);
    } else if (command === 'complete') {
        const { task } = await mc('complete', { taskId: args[1] });
        console.log(`✅ Completed task: ${task.title}`);
    } else if (command === 'notify') {
        await notify(args.slice(1));
    } else if (command === 'chat') {
        await handleChat(args.slice(1));
    } else if (command === 'sign-in') {
        await signInCommand({ fromOpenClaw: fromOpenClaw() });
    } else if (command === 'sign-out') {
        signOutCommand();
    } else if (command === 'doctor') {
        // Reports its own failures (exit 1); never pages #alerts. Loading the collectors
        // pulls in node:sqlite; its ExperimentalWarning is noise here.
        process.removeAllListeners('warning');
        process.on('warning', (w) => { if (w.name !== 'ExperimentalWarning') console.warn(w); });
        const { ok } = await require('./doctor').runDoctor({ argv: args.slice(1) });
        if (!ok) process.exitCode = 1;
    } else if (command === 'update') {
        // Says itself what went wrong; never pages #alerts.
        process.exitCode = await require('./update').runUpdate({ argv: args.slice(1), apiUrl: require('../server/src/lib/mc-config').get('MC_API_URL') });
    } else {
        console.log(GENERAL_USAGE);
    }
}

// A failed command pages #alerts, from the host's own webhooks when it has them
// (the host checkout's repo .env), otherwise through the API.
async function reportFailure(error) {
    const text = `[mc] command failed for ${agentId || 'unknown agent'}: ${args.join(' ')} error=${error.message || error}`;
    try {
        const { notifyLane } = require('../server/src/lib/lane-notify.js');
        const res = await notifyLane('alerts', text);
        if (res && res.ok) return;
    } catch {
        /* no local webhooks (e.g. a laptop) */
    }
    if (agentId) await call('mc/notify', { actor: agentId, lane: 'alerts', severity: 'error', message: text }).catch(() => {});
}

main().catch(async error => {
    process.exitCode = 1;
    if (error && error.isUsage) {
        // Caller mistake, not a system failure: explain and don't page #alerts.
        console.error(`mc: ${error.message}`);
        process.exitCode = 2;
        return;
    }
    console.error(`mc: ${error && error.message ? error.message : error}`);
    await reportFailure(error);
});
