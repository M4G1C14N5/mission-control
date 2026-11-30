#!/usr/bin/env node
// Mission Control CLI. A thin HTTP client since MC task bfe7213d: Mission Control and
// its Postgres database run on the app host, and every command goes through
// POST /api/mc/<action> (src/lib/mc-api.js) with INTERNAL_API_SECRET.
// Config: MC_API_URL / INTERNAL_API_SECRET from the env, the repo .env, or
// ~/.config/mc/env (server/src/lib/mc-config.js, keys in deploy/.env.example).
// `mc doctor` checks the whole setup (cli/doctor.js).
const { call, chatPrisma } = require('../server/src/lib/mc-client');
const { validModelId } = require('../server/src/lib/agent-model');
const { agyMode } = require('../server/src/lib/agent-record');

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

const mc = (action, body = {}) => call(`mc/${action}`, { actor: agentId, ...body });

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
        if (["--idea", "--pending", "--active", "--blocked", "--stopped", "--completed", "--failed"].includes(token)) {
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
    // --model <id>: per-task model, stored as the description's "Model:" line (MC tasks 401e8d2b, 718d073d).
    const [model, rawArgs] = takeFlag(allArgs, '--model', '-m');
    if (model !== null && !model.trim()) throw usageError('--model needs a model id');
    const { titleParts, title: explicitTitle, description, agentId: assigneeId, priority } = parseTaskArgs(rawArgs);
    const title = (explicitTitle || titleParts.join(" ")).trim();

    if (!title) {
        console.log("Usage: AGENT_ID=<you> mc task add <title> [--description <desc>] [--agent <id>] [--priority low|medium|high] [--model <id>]");
        return;
    }
    let validatedModel;
    if (model !== null) {
        // The server checks the model against the agent's live model list.
        if (!assigneeId) throw usageError('--model requires --agent so the model can be validated for that agent.');
        validatedModel = validModelId(model);
        if (!validatedModel) throw usageError(`"${model}" is not a valid model id`);
    }
    const { task } = await mc('task-add', { title, description, assignee: assigneeId, priority, model: validatedModel, fromOpenClaw: fromOpenClaw() });
    console.log("✅ Added task: " + task.title);
    console.log("   ID: " + task.id);
    console.log("   Priority: " + task.priority);
    console.log("   Assignee: " + (task.agentId || "Unassigned"));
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
        ID: a.id, Nickname: a.name, Harness: a.harness || '', User: a.unixUser || '', Status: a.status,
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
    if (agent.instructions) console.log(`instructions\n${agent.instructions.split('\n').map((l) => `  ${l}`).join('\n')}`);
    if (models.length) console.log(`models (live)   ${models.map((m) => m.id).join(', ')}`);
}

// mc agent set <id> --role "..." [--harness ...] ...: change record fields.
async function setAgent(rawArgs) {
    const { parseFlags, fieldsFromFlags } = require('./agent-wizard');
    const f = parseFlags(rawArgs);
    const id = f._[0];
    if (!id || f._.length > 1) throw usageError(USAGE.agent);
    const fields = fieldsFromFlags(f);
    if (rawArgs.includes('--clear-model')) fields.defaultModel = null;
    for (const k of ['role', 'extraArgs', 'instructions', 'host', 'unixUser', 'workdir', 'emoji']) if (fields[k] === '') fields[k] = null;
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

// mc agent test <id>: the wizard's "reply ok" test run for a registered agent.
async function testAgent(id) {
    if (!id) throw usageError(USAGE.agent);
    const { agent } = await call('mc/agent-get', { agent: id });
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
    if (sub === 'test') return testAgent(rawArgs[1]);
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

async function viewTasks(rawArgs) {
    const { statuses } = parseTaskArgs(rawArgs);
    const { tasks } = await call('mc/tasks', { statuses });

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
}

// --- Agent chat relay ---------------------------------------------------
//
// NOTE ON TRUST: these commands start/continue a chat relay. The relay itself
// (Claude and OpenClaw CLIs) runs here on the agent host; only the Chat/Message rows go
// through the API. Anything that can run `mc` on this box can trigger Claude here.
// If you need these locked to the operator only, set MC_CHAT_TOKEN in the
// environment and pass --token <t> (see the check below).

function requireChatToken(rawArgs) {
    const expected = process.env.MC_CHAT_TOKEN;
    if (!expected) return rawArgs; // no lock configured
    const idx = rawArgs.indexOf('--token');
    const provided = idx >= 0 ? rawArgs[idx + 1] : process.env.MC_CHAT_TOKEN_ARG;
    if (provided !== expected) {
        console.error('Refused: MC_CHAT_TOKEN is set; pass --token <token> to start/continue a chat.');
        process.exit(3);
    }
    return idx >= 0 ? rawArgs.filter((_, i) => i !== idx && i !== idx + 1) : rawArgs;
}

function printRelayEvent(evt) {
    if (evt.type === 'message') {
        console.log(`  [${String(evt.message.sender).toUpperCase()}] ${evt.message.content}`);
    } else if (evt.type === 'status') {
        console.log(`  (status: ${evt.status}${evt.error ? ` - ${evt.error}` : ''})`);
    }
}

async function handleChat(rawArgs) {
    const sub = rawArgs[0];
    const prisma = chatPrisma();
    const relay = () => require('../server/src/lib/chat/relay');

    if (sub === 'new') {
        const args = requireChatToken(rawArgs.slice(1));
        let title = null;
        const titleIdx = args.indexOf('--title');
        let taskParts = args;
        if (titleIdx >= 0) {
            title = args[titleIdx + 1] || null;
            taskParts = args.filter((_, i) => i !== titleIdx && i !== titleIdx + 1);
        }
        const task = taskParts.join(' ').trim();
        if (!task) {
            console.log('Usage: mc chat new <task> [--title "..."]');
            return;
        }
        const { createChat, runRelay } = relay();
        const chat = await createChat(prisma, { task, title });
        console.log(`Started chat ${chat.id}: ${chat.title}`);
        console.log('Relaying chat...');
        const status = await runRelay(prisma, chat.id, { onEvent: printRelayEvent });
        console.log(`Chat ${chat.id} finished: ${status}`);
    } else if (sub === 'say' || sub === 'continue' || sub === 'reply') {
        const args = requireChatToken(rawArgs.slice(1));
        const chatId = args[0];
        const message = args.slice(1).join(' ').trim();
        if (!chatId || !message) {
            console.log(`Usage: mc chat ${sub} <chatId> <message>`);
            return;
        }
        const { postOperatorMessage, runRelay } = relay();
        await postOperatorMessage(prisma, chatId, message);
        console.log(`Continuing chat ${chatId} (fresh 5-round cap)...`);
        const status = await runRelay(prisma, chatId, { onEvent: printRelayEvent });
        console.log(`Chat ${chatId} finished: ${status}`);
    } else if (sub === 'end' || sub === 'stop') {
        const chatId = rawArgs[1];
        if (!chatId) {
            console.log('Usage: mc chat end <chatId>');
            return;
        }
        await relay().stopChat(prisma, chatId);
        console.log(`Stopped chat ${chatId}`);
    } else if (sub === 'list' || sub === 'ls') {
        const chats = await prisma.chat.findMany({ orderBy: { updatedAt: 'desc' }, take: 50 });
        if (!chats.length) {
            console.log('No chats yet.');
            return;
        }
        console.table(chats.map((c) => ({
            ID: c.id,
            Title: c.title,
            Status: c.status,
            Created: c.createdAt.toISOString(),
        })));
    } else if (sub === 'view' || sub === 'show') {
        const chatId = rawArgs[1];
        if (!chatId) {
            console.log('Usage: mc chat view <chatId>');
            return;
        }
        const chat = await prisma.chat.findUnique({
            where: { id: chatId },
            include: { messages: { orderBy: [{ round: 'asc' }, { createdAt: 'asc' }] } },
        });
        if (!chat) {
            console.log(`Chat not found: ${chatId}`);
            return;
        }
        console.log(`# ${chat.title} [${chat.status}]`);
        for (const m of chat.messages) {
            console.log(`  (r${m.round}) [${String(m.sender).toUpperCase()}] ${m.content}`);
        }
    } else {
        console.log('Usage: mc chat [new <task> | say <id> <msg> | end <id> | list | view <id>]');
    }
}

const USAGE = {
    log: 'Usage: AGENT_ID=<you> mc log <message>',
    tasks: 'Usage: mc tasks',
    task: 'Usage: mc task view [--all|--idea|--pending|--active|--blocked|--stopped|--completed|--failed]\n' +
        '       AGENT_ID=<you> mc task add <title> [--description <desc>] [--agent <id>] [--priority low|medium|high] [--model <id>]\n' +
        '       AGENT_ID=<you> mc task park <task-id> [--category <name>]   (back to an unassigned idea)\n' +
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
        '       mc agent show <id> | mc agent test <id>  (the record / a "reply ok" test run)\n' +
        '       mc agent set <id> [--role R] [--name N] [--harness H] [--model M|--clear-model] [--user U] [--workdir W]\n' +
        '            [--args A] [--command T] [--project P] [--session S] [--agy-mode auto|accept-edits|plan] [--headless|--tmux] [--instructions I|--instructions-file F] [--host H]\n' +
        '       mc agent model <agent> [<model-id> | --clear]   (its default model, used when a task has no Model line)',
    claim: 'Usage: AGENT_ID=<you> mc claim <task-id>',
    complete: 'Usage: AGENT_ID=<you> mc complete <task-id>',
    doctor: 'Usage: mc doctor [--send]   (checks config, API, secret, collector heartbeats, alert delivery; --send posts a test to #alerts)',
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
const GENERAL_USAGE = "Usage: AGENT_ID=<you> mc [log <msg> | tasks | task [add/view/park/reassign/block/stop/restart/submit/approve/reject] | idea add <title> | agents | agent add|set|show|test|model | claim <id> | complete <id> | notify <lane> <msg> | chat [new|say|end|list|view] | doctor [--send]]";

async function main() {
    // --help / -h anywhere prints usage and never runs the command, so asking for
    // help can't create a task titled "--help" or claim/complete anything.
    if (command !== 'chat' && args.some((a) => a === '--help' || a === '-h')) {
        console.log(USAGE[command] || GENERAL_USAGE);
        return;
    }
    if (command === 'log') {
        const message = args.slice(1).join(' ');
        await mc('log', { message });
        console.log(`Logged: ${message}`);
    } else if (command === 'tasks') {
        await viewTasks(["--pending", "--active"]);
    } else if (command === 'task') {
        const subcommand = args[1];
        if (subcommand === 'add') {
            await createTask(args.slice(2));
        } else if (subcommand === 'park') {
            await parkTask(args.slice(2));
        } else if (subcommand === 'view' || subcommand === 'list') {
            await viewTasks(args.slice(2));
        } else if (['reassign', 'block', 'stop', 'restart', 'submit', 'approve', 'reject'].includes(subcommand)) {
            await taskVerb(subcommand, args.slice(2));
        } else {
            console.log("Usage: mc task [add <title> | view [--all|--pending|--active|--completed] | park | reassign | block | stop | restart | submit | approve | reject]  (mc task --help)");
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
    } else if (command === 'doctor') {
        // Reports its own failures (exit 1); never pages #alerts. Loading the collectors
        // pulls in node:sqlite; its ExperimentalWarning is noise here.
        process.removeAllListeners('warning');
        process.on('warning', (w) => { if (w.name !== 'ExperimentalWarning') console.warn(w); });
        const { ok } = await require('./doctor').runDoctor({ argv: args.slice(1) });
        if (!ok) process.exitCode = 1;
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
