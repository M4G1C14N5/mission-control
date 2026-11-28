# Gateway credential contract (watcher)

Status: **v1, 2026-11-02.** Owner: Pluto. Consumer: the host collector of the agent
status watcher ([`docs/WATCHER_CONTRACT.md`](../../../docs/WATCHER_CONTRACT.md), PR #9).

This is the contract for how the watcher obtains the OpenClaw gateway token and how
it talks to the gateway WebSocket API. **This file contains no secret.**

## Environment variable

| Name | Meaning |
|---|---|
| `OPENCLAW_GATEWAY_TOKEN` | the shared gateway token, resolved on demand |

The token is never written into this repository, into a systemd unit file, into a log
line, or into the Mission Control database. It is resolved at runtime from Bitwarden
(item `<GATEWAY_TOKEN_ITEM>`) through the shared SecretRef resolver.

## Resolving the token

`~/.openclaw/bin/openclaw-gateway-token.sh` (mode 0700, outside this repo):

| Invocation | Effect |
|---|---|
| `openclaw-gateway-token.sh` | resolves and validates the token; prints nothing; exit 0 |
| `openclaw-gateway-token.sh --env-file PATH` | writes `OPENCLAW_GATEWAY_TOKEN=<token>` to `PATH` with mode `0600`; nothing on stdout |
| `openclaw-gateway-token.sh --print` | prints the token to stdout; only for an explicit ask |

Exit `1` with **no output** when there is no Bitwarden session (locked vault, no
session file) or the item cannot be read. Exit `2` on a usage error.

The unit file references the env file by path; the token itself is never in the unit:

```
EnvironmentFile=%h/.openclaw/watcher/gateway.env
```

`gateway.env` is mode 0600, owned by the watcher user, outside the repo. Regenerate it with:

```
openclaw-gateway-token.sh --env-file ~/.openclaw/watcher/gateway.env
```

## Endpoint

`ws://127.0.0.1:18789` — the gateway's loopback WebSocket. The gateway binds loopback
only (`gateway.bind: loopback`), so the endpoint is reachable from the host and from
nowhere else. Plain `ws://`, not `wss://`: the connection never leaves the host.

## Connect frame

The gateway sends a `connect.challenge` event first. Token-auth clients do not sign
it, but a client must tolerate it. The reply is one `connect` request:

```json
{
  "type": "req",
  "id": "c1",
  "method": "connect",
  "params": {
    "minProtocol": 4,
    "maxProtocol": 4,
    "client": {
      "id": "gateway-client",
      "version": "0.1.0",
      "platform": "linux",
      "mode": "backend"
    },
    "role": "operator",
    "scopes": ["operator.read"],
    "caps": [],
    "commands": [],
    "permissions": {},
    "auth": { "token": "<OPENCLAW_GATEWAY_TOKEN>" },
    "locale": "en-US",
    "userAgent": "mc-watcher/0.1.0"
  }
}
```

Field notes:

- `client.id` must be a canonical id (`cli`, `gateway-client`, `openclaw-control-ui`,
  `openclaw-probe`, ...); `client.mode` must be one of `webchat`, `cli`, `ui`,
  `backend`, `node`, `worker`, `probe`, `test`. Anything else is rejected with
  `INVALID_REQUEST`.
- `client.id: "gateway-client"` with `client.mode: "backend"` is the trusted local
  backend path: on a direct loopback connection it may omit `device`.
- `scopes: ["operator.read"]` — the watcher asks for read-only authority.
- Protocol v4: `minProtocol` and `maxProtocol` are both 4.

The gateway answers with `hello-ok`:

```json
{
  "type": "res",
  "id": "c1",
  "ok": true,
  "payload": {
    "type": "hello-ok",
    "protocol": 4,
    "auth": { "role": "operator", "scopes": ["operator.read"] }
  }
}
```

`hello-ok.auth.scopes` is the live authority for that socket and is what RPC dispatch
enforces. The watcher reads it and refuses to run if it is wider than `operator.read`.

## Methods the watcher may call

Read-only, and inside `operator.read`:

| Method | Returns | Watcher use |
|---|---|---|
| `health` | gateway health snapshot: plugins, config reload, channel lifecycle | gateway up/down, `degraded` |
| `channels.status` | built-in + bundled channel/plugin status summaries | Discord connected or not |
| `cron.list` | scheduled jobs: enabled, next/last run, last status | missed or failed job alert |

Nothing else. Every request the watcher sends is:

```json
{ "type": "req", "id": "<unique>", "method": "<one of the three above>", "params": {} }
```

The watcher never calls a write method (`chat.send`, `config.*`, `sessions.*`,
`exec.approvals.*`, `wizard.*`, `update.*`, ...).

## Rules

1. **The token never enters the repo, a unit file, a log or the MC database.** It is
   resolved at runtime, passed in the environment, and dropped. It is never committed,
   never pasted into a systemd `Environment=` line, never logged, never written to
   SQLite. Redact before writing, per the watcher writer rules.
2. **Host-only, loopback, read-only.** The collector runs on the agent host,
   connects to `127.0.0.1` only, and calls only the three read-only methods above.
3. **Compare, don't print.** When the token has to be checked, compare a hash prefix
   or a length, never echo the value.
4. **A missing token is a normal state.** If `openclaw-gateway-token.sh` exits 1, the
   watcher records "gateway not observable" and keeps the last known state; it does not
   retry in a tight loop.

## Note: token mode is full operator scope

The gateway runs `gateway.auth.mode: "token"`: one shared secret. **Token mode grants
full operator scope.** The connect frame asks for `operator.read` and the gateway
granted exactly `operator.read` (verified 2026-11-02: `hello-ok.auth.scopes =
["operator.read"]`), but the secret itself is an operator credential — the gateway
accepts it for any operator method, so the token must be handled as full operator
scope, never as a read-only credential.

This was accepted for M1 with three compensating controls: **host-only** (the collector
runs on the agent host), **loopback** (`127.0.0.1:18789`, gateway bound to
loopback), and **read-only use** (only `health`, `channels.status`, `cron.list`).
If any of the three ever stops being true, the token has to be rotated and the watcher
must stop.

## Verified

2026-11-02, agent host: one real connect to `ws://127.0.0.1:18789` with the token
from `openclaw-gateway-token.sh --print` (token never printed; length and sha256 prefix
only), then `health`. Result: `connect.challenge` received, `hello-ok` protocol 4,
role `operator`, scopes `["operator.read"]`, `health` returned `ok: true`.
