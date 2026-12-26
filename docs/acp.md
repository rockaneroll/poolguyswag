# ACP snapshot

What `pgs budget --acp` prints. Back to the [README](../README.md).

`pgs budget --acp` prints the snapshot shape of the Agent Client Protocol RFD
[Quotas and Limits](https://agentclientprotocol.com/rfds/quotas-and-limits):
`{ "pools": [QuotaPool…], "_meta": … }`.

Be aware of what this is and is not:

- The RFD is a **Draft and unstable**. Field names may change; this output will
  follow.
- poolguyswag is **not an ACP agent** server. It prints JSON; it does not
  answer `quota/status` over stdio (see the [roadmap](../ROADMAP.md)).
  `--acp --jsonrpc` only wraps the snapshot as a `quota/status_update`
  notification.
- ACP has no field for expiry or reserves, so those, and the badge, live only
  in `_meta.poolguyswag`. A snapshot has no timestamp, so that is in `_meta`
  too. Unknown values are omitted, never sent as 0.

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
      "version": "0.2.3",
      "spec": "ACP RFD Quotas and Limits (Draft, unstable)",
      "specUrl": "https://agentclientprotocol.com/rfds/quotas-and-limits",
      "generatedAt": "2026-12-15T23:29:32.441Z"
    }
  }
}
```

</details>

`pgs budget --json` prints poolguyswag's own normalized pools with their badge.
