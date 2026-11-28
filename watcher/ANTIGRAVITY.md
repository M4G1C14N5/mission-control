# Observing Antigravity (`agy`) on the agent host

Status: **A0 discovery complete (2026-11-02).**
Author: Antigravity (Agy) for Claude Code (collector implementation).

This document specifies where Antigravity (`agy`) stores its state, transcripts, and logs on the agent host, how the Mission Control collector can determine whether Agy is busy, idle, or errored, how to read active model/project/token metrics, and what must never be read or stored.

---

## 1. Directory Layout and Data Sources

Antigravity's CLI (`~/.local/bin/agy` -> `~/.gemini/antigravity-cli/bin/agy`) keeps all runtime data under `~/.gemini/antigravity-cli/` and project configs under `~/.gemini/config/`.

### 1.1 Session Transcripts (JSONL): Primary Source for Steps, Tools, and Tokens

- **Path:**
  - Compact: `~/.gemini/antigravity-cli/brain/<conversation-id>/.system_generated/logs/transcript.jsonl`
  - Full: `~/.gemini/antigravity-cli/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl`
- **Format:** Append-only JSON Lines (`.jsonl`), one JSON object per trajectory step (`step_index` 0, 1, 2, ...).
- **Difference between compact and full:** `transcript.jsonl` truncates large text fields and adds `"truncated_fields": ["content", ...]`. Because the collector only needs metadata, token counts, and tool names (never full content), **always read `transcript.jsonl`**, not `transcript_full.jsonl`.
- **Safe fields per line:**
  ```json
  {
    "step_index": 5,
    "source": "MODEL",
    "type": "PLANNER_RESPONSE",
    "status": "DONE",
    "created_at": "2026-11-02T12:29:49Z",
    "input_tokens": 6148,
    "output_tokens": 293,
    "cache_read_tokens": 9621,
    "tool_calls": [
      {
        "id": "...",
        "name": "run_command",
        "args": {
          "CommandLine": "...",
          "WaitMsBeforeAsync": 5000,
          "toolSummary": "Inspect Antigravity directories and processes"
        }
      }
    ]
  }
  ```
  - `type` values observed:
    - `"USER_INPUT"` (`source: "USER_EXPLICIT"`): User prompt starting a turn.
    - `"PLANNER_RESPONSE"` (`source: "MODEL"`): Model response, optionally containing `tool_calls`, `thinking`, and token usage fields (`input_tokens`, `output_tokens`, `cache_read_tokens`).
    - `"GENERIC"` (`source: "MODEL"` or `"SYSTEM"`): Tool execution result returned to the model.
  - `status` values observed: `"DONE"`, `"ERROR"` (other in-flight values `[UNVERIFIED]`, as steps appear to be appended to `transcript.jsonl` as they complete or update).
- **Rotation:** One directory per `<conversation-id>` UUID; never rotated mid-conversation.

### 1.2 Per-Conversation SQLite Databases: Real-Time Step Execution State

- **Path:** `~/.gemini/antigravity-cli/conversations/<conversation-id>.db`
- **Format:** SQLite 3 in WAL mode (`<id>.db-wal` and `<id>.db-shm` exist while the conversation is open/active). Open **read-only** (`mode=ro`, short `busy_timeout`).
- **Key tables:**
  ```sql
  CREATE TABLE `trajectory_meta` (
    `trajectory_id` text,
    `cascade_id` text,
    `trajectory_type` integer,
    `source` integer,
    PRIMARY KEY (`trajectory_id`)
  );
  CREATE TABLE `steps` (
    `idx` integer,
    `step_type` integer NOT NULL DEFAULT 0,
    `status` integer NOT NULL DEFAULT 0,
    `has_subtrajectory` numeric NOT NULL DEFAULT false,
    `metadata` blob,
    `error_details` blob,
    `permissions` blob,
    `task_details` blob,
    `render_info` blob,
    `step_payload` blob,
    `step_format` integer NOT NULL DEFAULT 0,
    PRIMARY KEY (`idx`)
  );
  ```
- **Observed enum values in `steps`:**
  - `step_type`:
    - `14`: User input (`USER_INPUT`)
    - `15`: Model planner response (`PLANNER_RESPONSE`)
    - `132`: Tool call / tool output (`GENERIC`)
    - *(Other integer values `[UNVERIFIED]`)*
  - `status`:
    - `2`: In-progress / running (observed on the active tool step while `run_command` is executing)
    - `3`: Done / completed
    - *(Exact integer for errored/cancelled steps `[UNVERIFIED]`; check `length(error_details) > 0` as well)*

### 1.3 Conversation Summaries SQLite Database: Index of All Conversations

- **Path:** `~/.gemini/antigravity-cli/conversation_summaries.db` (SQLite 3, WAL mode).
- **Schema:**
  ```sql
  CREATE TABLE `conversation_summaries` (
    `conversation_id` text PRIMARY KEY,
    `title` text NOT NULL DEFAULT "",
    `preview` text NOT NULL DEFAULT "",
    `step_count` integer NOT NULL DEFAULT 0,
    `last_modified_time` datetime NOT NULL,
    `workspace_uris` text NOT NULL,
    `status` text NOT NULL DEFAULT "",
    `source` text NOT NULL DEFAULT "",
    `project_id` text NOT NULL DEFAULT "",
    `agent_name` text NOT NULL DEFAULT "",
    `parent_conversation_id` text NOT NULL DEFAULT "",
    `nesting_depth` integer NOT NULL DEFAULT 0,
    `battle_id` text NOT NULL DEFAULT "",
    `winning_conversation_id` text NOT NULL DEFAULT "",
    `not_fully_idle` numeric NOT NULL DEFAULT false,
    `killed` numeric NOT NULL DEFAULT false,
    `last_user_input_time` datetime NOT NULL,
    `last_user_input_step_index` integer NOT NULL DEFAULT -1,
    `app_data_dir` text NOT NULL DEFAULT "",
    `raw_summary` blob,
    `group_id` text NOT NULL DEFAULT ""
  );
  ```
- **Freshness caveat:** `conversation_summaries.db` is synced when a conversation starts, settles, or reconciles (`store_client.go: summary store: reconciliation complete`), **not** on every mid-turn step. During an active multi-step turn, `conversation_summaries.db` can still show `step_count = 1` and `status = 'CASCADE_RUN_STATUS_IDLE'` while `conversations/<id>.db` and `transcript.jsonl` are at step 16+. Use `conversation_summaries.db` for conversation discovery, titles, `project_id`, `workspace_uris`, and parent/subagent hierarchy (`parent_conversation_id`, `nesting_depth`), not as the sole indicator of mid-turn busy state.

### 1.4 CLI Logs and Rotation Caveat

- **Directory:** `~/.gemini/antigravity-cli/log/cli-YYYYMMDD_HHMMSS.log`
- **Symlink:** `~/.gemini/antigravity-cli/cli.log` -> `log/cli-YYYYMMDD_HHMMSS.log`
- **Format:** Google `glog` lines:
  ```text
  I1102 07:30:23.469073 1 model_config_manager.go:363] Propagating selected model override to backend: label="Gemini 4 Argon (Medium)"
  ```
- **Important rotation/concurrency caveat:** Every new `agy` invocation creates a fresh `log/cli-YYYYMMDD_HHMMSS.log` file and repoints the `cli.log` symlink to it, even if an existing `agy` session is still running and writing to its earlier `cli-YYYYMMDD_HHMMSS.log` file.
  - **Collector rule:** Do not tail only the `cli.log` symlink target. Instead, inspect the `log/cli-*.log` file(s) with recent `mtime` (or discover open `log/cli-*.log` file descriptors via `/proc/<pid>/fd` for running `agy` processes).
  - Automatic cleanup/deletion of old `cli-*.log` files is `[UNVERIFIED]` (7 log files totaling ~576 KB currently sit in `log/`).

### 1.5 Presence Locks and Cache Metadata

- **Presence lock files:** `~/.gemini/antigravity-cli/presence/<conversation-id>.lock`
  - 0-byte files. While an `agy` session is attached to `<conversation-id>`, the `agy` process holds an open write file descriptor / lock (`flock`) on `presence/<conversation-id>.lock`.
  - When `agy` exits, the 0-byte `.lock` file is **left behind on disk** (not unlinked). Always check whether a process holds the file open (`lsof` / `fuser` / `/proc/*/fd`), never mere file existence.
- **Annotations:** `~/.gemini/antigravity-cli/annotations/<conversation-id>.pbtxt`
  - Small text-proto containing the human-readable conversation title, e.g. `title:"Documenting Antigravity Observability for Mission Control"`.
- **Workspace -> Conversation mapping:** `~/.gemini/antigravity-cli/cache/last_conversations.json`
  - JSON object mapping workspace path to most recent conversation UUID:
    ```json
    {
      "/home/agent": "f29f8c61-a3f0-4de8-88d0-30e98a6bd29f",
      "/home/agent/ai-workspace": "77c8e3b0-6532-4f34-8dbc-fe68edfcfa77",
      "/home/agent/ai-workspace/mission-control": "bf54ae7b-33a6-4e8a-b0e1-81f56dc826bf"
    }
    ```
- **Project registry:** `~/.gemini/config/projects/<project-id>.json`
  - Maps project UUID (e.g. `da5fa25c-e395-4920-9d3d-211604f9bbc6`) to project `"name"` (`"ai-workspace"`) and `"folderUri"` (`"file:///home/agent/ai-workspace"`).

---

## 2. Determining Status: Busy vs Idle vs Errored

### 2.1 Process Architecture

Two kinds of `agy` processes run on the agent host:

1. **Background remote-control daemon (always running):**
   - Managed by systemd user unit `antigravity-cli-daemon.service` (`systemctl --user is-active antigravity-cli-daemon.service`).
   - Command line: `~/.local/bin/agy remote-control serve`
   - Purpose: Keeps the host registered for remote control. **Its presence does NOT mean Agy is running a task.** If this daemon is down and no interactive `agy` process is running, Agy can be considered `offline` (or `idle` with daemon stopped).
   - Telemetry heartbeat file: `~/.gemini/antigravity-cli/remote-control-serve-telemetry.json` (`{"success":{"last":"2026-11-02T07:07:58...-05:00","suppressed":0}}`).

2. **Active session process (one per live CLI session):**
   - Command line: `agy ...` (e.g. `agy --remote-control --project <uuid> --mode accept-edits --add-dir ... -i ...` or interactive `agy`).
   - Holds an open write lock (`FD 79uW`) on `~/.gemini/antigravity-cli/presence/<conversation-id>.lock`.
   - Internally spawns a localhost language server thread/child (`server.go:1897] Starting language server process with pid ...`).

### 2.2 Mapping to Mission Control Status (`docs/WATCHER_CONTRACT.md` appendix §5)

For an active `<conversation-id>` (identified via open lock in `presence/<id>.lock` or `mtime` < 60 s on `conversations/<id>.db-wal` / `transcript.jsonl`):

| MC Status | How to Detect for Antigravity |
|---|---|
| `offline` | `antigravity-cli-daemon.service` is inactive **and** no `agy` session process is running. |
| `idle` | No `agy` session process holds a lock on `presence/*.lock`, **or** a session process is open in interactive TUI mode and the latest step in `transcript.jsonl` is `type == "PLANNER_RESPONSE"` with empty/no `tool_calls` and `status == "DONE"` (and `steps.status == 3` in `conversations/<id>.db`). |
| `thinking` | A session process is active, and any of:<br>1. Latest entry in `transcript.jsonl` is `type == "USER_INPUT"` or `type == "GENERIC"` (tool result returned, waiting for next `PLANNER_RESPONSE`).<br>2. Latest `log/cli-*.log` shows `http_helpers.go:359] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse` with no completed step yet.<br>3. `conversations/<id>.db` has a latest `steps` row with `step_type == 15` (`PLANNER_RESPONSE`) and `status == 2`. |
| `tool` | A session process is active, and either:<br>1. `conversations/<id>.db` has a latest `steps` row with `step_type == 132` and `status == 2` (tool currently executing).<br>2. Latest entry in `transcript.jsonl` is `type == "PLANNER_RESPONSE"` with non-empty `tool_calls` array and no subsequent `GENERIC` result step yet.<br>Extract tool name from `tool_calls[].name` (e.g. `run_command`, `read_file`, `edit_file`, `write_file`, `invoke_subagent`) and optional short label from `tool_calls[].args.toolSummary` (passed through `watcher/redact.js`). |
| `waiting` | Tool call is `schedule` or `manage_task` / backgrounded `run_command` waiting on an async notification. |
| `stuck` | An `agy` session process holds `presence/<id>.lock` and the turn is not complete (last step is not a final `PLANNER_RESPONSE`), but `transcript.jsonl`, `conversations/<id>.db-wal`, and the process's `log/cli-*.log` have had **no writes for > 5 minutes**. |
| `error` | Any of:<br>1. Latest step in `transcript.jsonl` has `"status": "ERROR"`.<br>2. Latest row in `conversations/<id>.db` `steps` has `length(error_details) > 0`.<br>3. `conversation_summaries.db` has `killed = 1` for the active conversation.<br>4. Repeated `E` lines in `log/cli-*.log` without subsequent recovery (e.g. `You are not logged into Antigravity` when no `loadCodeAssist` succeeds afterward). *(Note: transient `You are not logged into Antigravity` lines appear during the first ~400 ms of startup before `auth_store.go` finishes loading credentials; only flag auth error if not followed by `Propagating selected model override` or `loadCodeAssist` within 5 s.)* |

---

## 3. Active Model, Project, Conversation, and Usage / Quota

### 3.1 Active Model
- **Source:** `~/.gemini/antigravity-cli/log/cli-YYYYMMDD_HHMMSS.log`
- **Log pattern:**
  ```text
  I1102 07:30:23.469073 1 model_config_manager.go:363] Propagating selected model override to backend: label="Gemini 4 Argon (Medium)"
  ```
  Parse `label="([^"]+)"` from the most recent `Propagating selected model override to backend` line in the active session's log.
- **Internal safety monitor model:** Before executing shell commands with unquoted operators (`agy_tool_safety`), Agy runs an internal safety check using Flash Lite:
  ```text
  I1102 07:30:22.054705 4152 llm_monitor.go:712] LLM Monitor sir_flash_lite: Calling LLM (model: MODEL_TIER_FLASH_LITE)
  ```
  The collector should distinguish main planner LLM calls from `llm_monitor.go` (`sir_flash_lite`) safety monitor calls so the displayed agent model does not flicker to `MODEL_TIER_FLASH_LITE`.

### 3.2 Active Conversation and Project
- **Conversation ID:**
  - From open lock file `~/.gemini/antigravity-cli/presence/<conversation-id>.lock` held by a running `agy` PID, or the newest `brain/<conversation-id>/.system_generated/logs/transcript.jsonl` by `mtime`.
- **Conversation Title:**
  - `SELECT title FROM conversation_summaries WHERE conversation_id = ?` in `conversation_summaries.db`, or parse `title:"..."` from `~/.gemini/antigravity-cli/annotations/<conversation-id>.pbtxt`.
- **Project ID and Name:**
  - From `--project <id>` CLI flag on the `agy` process, or `project_id` in `conversation_summaries.db`.
  - Resolve human-readable project name via `~/.gemini/config/projects/<project_id>.json` (`name`, e.g. `"ai-workspace"`).
- **Subagents:**
  - If `parent_conversation_id != ""` or `nesting_depth > 0` in `conversation_summaries.db` (or `invoke_subagent` tool call in parent's `transcript.jsonl`), the conversation is a subagent spawned by Agy.

### 3.3 Usage and Quota
- **Token usage (verified, exact):**
  - Every `PLANNER_RESPONSE` entry in `brain/<conversation-id>/.system_generated/logs/transcript.jsonl` includes:
    - `input_tokens` (integer)
    - `output_tokens` (integer)
    - `cache_read_tokens` (integer)
  - The collector can track incremental token consumption per step by recording the highest `step_index` seen per `<conversation-id>`.
- **API request count:**
  - Every streaming generation request logs to `log/cli-*.log`:
    ```text
    I1102 07:30:22.139642 3613 http_helpers.go:359] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse Trace: 0x1b0e68cb7c3015f3 ResponseID: RoLoav3jGOrgytMPyaib2AM
    ```
- **Quota / rate limits (`[UNVERIFIED]` on disk):**
  - `log/cli-*.log` logs `quota_manager.go:45] doRefreshQuota: starting reload` and caches `retrieveUserQuotaSummary` in memory, but no plaintext quota file exists under `~/.gemini/antigravity-cli/`.
  - If quota is exhausted or a 429/402 occurs, `errorreport.go` or `http_helpers.go` will log an `E` line in `log/cli-*.log` (exact 429 log format for Agy is `[UNVERIFIED]` as no 429 occurred in the existing logs on this host).

---

## 4. Privacy & Security: What Must NEVER Be Read or Stored

Per `CLAUDE.md` and the redaction rule in `docs/WATCHER_CONTRACT.md` ("Rules for writers"), the collector must never touch credential files and must store only redacted short summaries:

1. **Credential and Secret Files (DO NOT OPEN OR READ):**
   - `~/.gemini/antigravity-cli/antigravity-oauth-token` (OAuth bearer/refresh token, mode `0600`)
   - `~/.config/antigravity/plugin-secrets.json` (file-based secret store referenced by `auth_store.go`)
   - `~/.gemini/config/config.json` (mode `0600`)

2. **Process Command Line (`ps` / `/proc/<pid>/cmdline`):**
   - When `agy` is invoked non-interactively with `-i "<prompt>"`, the **entire prompt text** is visible in `/proc/<pid>/cmdline`.
   - **Rule:** Parse only known safe flags (`--project <id>`, `--mode <mode>`, `--add-dir <dir>`, `remote-control serve`). Immediately strip everything after `-i` or `--prompt` before logging or storing anything from `cmdline`.

3. **Transcripts, Steps, and Databases (Metadata Only):**
   - In `brain/<id>/.system_generated/logs/transcript.jsonl`:
     - **Read only:** `step_index`, `source`, `type`, `status`, `created_at`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `tool_calls[].name`, and `tool_calls[].args.toolSummary`.
     - **Never store:** `content`, `thinking`, `tool_calls[].args.CommandLine`, `tool_calls[].args.Content`, `tool_calls[].args.Replacement`, or any other raw tool arguments.
   - Never read `brain/<id>/.system_generated/logs/transcript_full.jsonl` or `brain/<id>/.system_generated/steps/*/output.txt` (raw command output dumps).
   - In `conversations/<id>.db`:
     - **Read only:** `idx`, `step_type`, `status`, `has_subtrajectory`, `length(error_details)`.
     - **Never read/store blob columns:** `step_payload`, `metadata`, `render_info`, `task_details`.
   - In `conversation_summaries.db`:
     - **Never store:** `preview` or `raw_summary` (contains raw user prompt text). Pass `title` through `watcher/redact.js`.
   - In `~/.gemini/antigravity-cli/history.jsonl`:
     - Contains raw user prompt history in `display`. Do not read or store in Mission Control.

---

## 5. Unverified Items (`[UNVERIFIED]`)

1. **`[UNVERIFIED]` Full enum tables in `conversations/<id>.db`:**
   - Only `step_type` values `14` (user input), `15` (planner response), `132` (tool call/result) and `status` values `2` (in-progress), `3` (done) were directly observed. The integer codes for `ERROR` or `CANCELLED` in `steps.status`, and how `steps.error_details` protobuf blob is structured, have not been triggered on this host yet.
2. **`[UNVERIFIED]` Exact 429 / quota-exhausted log line in `log/cli-*.log`:**
   - No rate-limit or quota exhaustion error appears in the existing 7 CLI log files (`log/cli-20261101_*` through `log/cli-20261102_*`). Until a real 429 occurs, matching `E.*(quota|rate.?limit|429|RESOURCE_EXHAUSTED)` on `log/cli-*.log` is recommended as a defensive heuristic.
3. **`[UNVERIFIED]` Local language server HTTP/gRPC introspection:**
   - Each `agy` process starts a local language server on random localhost ports (`server.go:744] Language server listening on random port at <port> for HTTPS (gRPC)` and `server.go:752] ... at <port> for HTTP`). Whether this local endpoint exposes quota or live state without auth tokens is unverified; reading the SQLite DBs and `transcript.jsonl` on disk is simpler, zero-risk, and requires no network calls.
4. **`[UNVERIFIED]` Automatic log & lock file cleanup:**
   - Stale 0-byte `presence/<id>.lock` files and old `log/cli-*.log` files remain on disk after `agy` exits. Whether `agy` garbage-collects them after a retention period is unknown.
5. **`[UNVERIFIED]` Binary summary protobuf files (`agyhub_summaries_proto.pb`, `jetbox_summaries_proto.pb`):**
   - Updated alongside `conversation_summaries.db`; appear to be serialized protobuf caches of the same summary records and do not need to be parsed by the collector.
