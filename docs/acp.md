# ACP snapshot

Reading quotas with `pgs budget --acp` and `pgs acp`. Back to the [README](../README.md).

`pgs budget --acp` prints the snapshot shape of the Agent Client Protocol RFD
[Quotas and Limits](https://agentclientprotocol.com/rfds/quotas-and-limits):
`{ "pools": [QuotaPool…], "_meta": … }`.

Be aware of what this is and is not:

- The RFD is a **Draft and unstable**. Field names may change; this output will
  follow.
- poolguyswag is **not an ACP agent**. It has no sessions, runs no tasks
  and makes no model calls. `pgs budget --acp --jsonrpc` prints a single
  `quota/status_update` notification. The stdio responder never pushes updates.
- ACP has no field for expiry or reserves, so those, and the badge, live only
  in `_meta.poolguyswag`. A snapshot has no timestamp, so that is in `_meta`
  too. Unknown values are omitted, never sent as 0.

## Read a snapshot over stdio

Run `pgs acp --demo` and send these two lines to stdin. Each JSON-RPC 2.0
request fits on one line (at most 64 KiB). Each reply is one line on stdout.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}
{"jsonrpc":"2.0","id":2,"method":"quota/status","params":{}}
```

Initialize once per connection. The first result advertises protocol version
1 and `"agentCapabilities":{"quota":{}}`. The second result has the snapshot
shape below. No session ID is needed. Only the optional `_meta` object is
accepted in `quota/status` params. Close stdin to exit.

Omit `--demo` for the same probes as `pgs budget`. Use `--config <path>`
to select a config. The responder reuses successful readings for 30 seconds
and removes credentials, query strings and fragments from pool URLs.

<details>
<summary>Full output of <code>pgs budget --acp --demo</code></summary>

```json
{
  "pools": [
    {
      "poolId": "claude-plan",
      "label": "Claude Max plan",
      "url": "https://claude.ai/settings/usage",
      "state": "available",
      "meters": [
        {
          "meterId": "five_hour",
          "label": "5-hour limit",
          "usedPercent": 74,
          "window": "PT5H",
          "resetsAt": "2026-12-16T00:42:02.441Z",
          "status": "ok"
        },
        {
          "meterId": "seven_day",
          "label": "Weekly limit",
          "usedPercent": 41,
          "window": "P7D",
          "resetsAt": "2026-12-19T05:30:02.441Z",
          "status": "ok"
        }
      ],
      "_meta": {
        "poolguyswag": {
          "badge": "TIGHT",
          "provider": "claude",
          "kind": "subscription",
          "source": "demo",
          "checkedAt": "2026-12-15T23:29:32.441Z"
        }
      }
    },
    {
      "poolId": "codex",
      "label": "Codex Plus",
      "url": "https://chatgpt.com/settings/usage",
      "state": "available",
      "meters": [
        {
          "meterId": "primary",
          "label": "5-hour limit",
          "usedPercent": 12,
          "window": "PT5H",
          "resetsAt": "2026-12-16T03:10:02.000Z",
          "status": "ok"
        },
        {
          "meterId": "secondary",
          "label": "Weekly limit",
          "usedPercent": 20,
          "window": "P7D",
          "resetsAt": "2026-12-21T01:30:02.000Z",
          "status": "ok"
        }
      ],
      "_meta": {
        "poolguyswag": {
          "badge": "CALM",
          "provider": "codex",
          "kind": "subscription",
          "source": "demo",
          "checkedAt": "2026-12-15T23:29:32.441Z"
        }
      }
    },
    {
      "poolId": "deepseek",
      "label": "DeepSeek",
      "url": "https://platform.deepseek.com/usage",
      "state": "available",
      "meters": [
        {
          "meterId": "balance",
          "label": "Balance",
          "remaining": 150,
          "unit": "CNY",
          "status": "ok"
        }
      ],
      "_meta": {
        "poolguyswag": {
          "badge": "CALM",
          "provider": "deepseek",
          "kind": "payg",
          "source": "demo",
          "checkedAt": "2026-12-15T23:29:32.441Z"
        }
      }
    },
    {
      "poolId": "claude-api",
      "label": "Claude API credits",
      "description": "Monthly API credits, no rollover",
      "state": "available",
      "meters": [
        {
          "meterId": "balance",
          "label": "Balance",
          "usedPercent": 20,
          "limit": 100,
          "remaining": 80,
          "unit": "USD",
          "status": "ok"
        }
      ],
      "_meta": {
        "poolguyswag": {
          "badge": "EXPIRING",
          "provider": "claude",
          "kind": "credits",
          "source": "demo",
          "checkedAt": "2026-12-15T23:29:32.441Z",
          "expiresAt": "2026-12-28T23:30:02.441Z"
        }
      }
    }
  ],
  "_meta": {
    "poolguyswag": {
      "version": "0.2.4",
      "spec": "ACP RFD Quotas and Limits (Draft, unstable)",
      "specUrl": "https://agentclientprotocol.com/rfds/quotas-and-limits",
      "generatedAt": "2026-12-15T23:29:32.441Z"
    }
  }
}
```

</details>

`pgs budget --json` prints poolguyswag's own normalized pools with their badge.
