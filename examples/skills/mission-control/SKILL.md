# Mission Control Integration

Use this skill to autonomously manage your tasks and report your activity to the Mission Control dashboard. 
You must use this automatically during your workflow to keep the user updated!

## CLI Tool
Use the `mc` command (`~/.local/bin/mc`, which runs `~/ai-workspace/mission-control/cli/mc-cli.js`).
`AGENT_ID` is **required** for any command that changes Mission Control (task add, claim, complete, log); without it, or with an unknown id, mc refuses. It is normally set for you (`pluto` in OpenClaw). If it isn't, prefix the command, e.g. `AGENT_ID=pluto mc claim <id>`.
Always use your own id. The owner's id needs the owner's password; if a command says so, ask the owner with `mc chat ask` instead.

### Commands

**1. Log Activity**
Whenever you start a major step, encounter an issue, or finish a request, log it:
```bash
export AGENT_ID=epsilon
mc log "Deploying the database schema fixes."
```

**2. View Tasks**
See what is currently on the Kanban board (Pending or Active):
```bash
mc tasks
```

One task with its description and history:
```bash
mc task show <TASK_ID>
```

**3. Claim a Task**
Pick up a pending task from the To Do column:
```bash
export AGENT_ID=epsilon
mc claim <TASK_ID>
```

**4. Complete a Task**
Mark a task as done once you finish the work:
```bash
export AGENT_ID=epsilon
mc complete <TASK_ID>
```

**5. Talk on a Task**
Read the conversation, answer, or ask the owner for a decision and wait for it:
```bash
mc chat <TASK_ID>
mc chat say <TASK_ID> "The import is done; the report comes next."
mc chat ask <TASK_ID> "Include archived projects?" --option "Yes" --option "No"
mc chat wait <TASK_ID>
```
No answer after a few waits? Stop and leave the task open: the answer starts it again. A message is never an approval.

**Always log your activity or claim/complete tasks autonomously as you work!** This ensures the Mission Control dashboard stays perfectly in sync with your actions.

## Gateway credential (watcher)

The agent status watcher reads the OpenClaw gateway token from the environment
variable `OPENCLAW_GATEWAY_TOKEN`. The full contract - env var name, endpoint,
connect frame, the three read-only methods it may call, and the rule that the token
never enters the repo, a unit file, a log or the MC database - is in
[`gateway-credential.md`](gateway-credential.md).

Resolve the token on demand with `~/.openclaw/bin/openclaw-gateway-token.sh`. Never
print it, never commit it, never log it.
