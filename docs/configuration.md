# Configuration

Where pgs looks for its config file and what can be set in it. The words `@expiring`,
route and lock are explained in the [routing rules](routing.md). Back to the [README](../README.md).

Looked up in this order: `--config <path>`, `./poolguyswag.config.json`,
`$XDG_CONFIG_HOME/poolguyswag/config.json`, `~/.config/poolguyswag/config.json`,
built-in defaults. Your file is deep-merged over the defaults and validated;
mistakes are reported as `<path>: <reason>`. With `--demo`, config files are
ignored unless `--config` is given.

<details>
<summary>Example <code>poolguyswag.config.json</code></summary>

```json
{
  "thresholds": { "warm": 50, "tight": 85, "shortWindowBlockHeavy": 70, "expiringWithinDays": 14, "minCreditBalance": 2 },
  "probes": { "claude": true, "codex": true, "deepseek": true, "openrouter": true, "copilot": true, "gemini": true, "cursor": true },
  "probeTimeoutMs": 15000,
  "allowPayg": false,
  "allowReserve": false,
  "history": true,
  "pools": [
    {
      "id": "claude-api",
      "label": "Claude API credits",
      "provider": "claude",
      "kind": "credits",
      "balance": 80,
      "granted": 100,
      "unit": "USD",
      "expiresAt": "2027-01-31T00:00:00Z",
      "note": "Monthly API credits, no rollover"
    },
    {
      "id": "grok-credits",
      "label": "xAI (Grok) credits",
      "provider": "manual",
      "kind": "credits",
      "balance": 25,
      "unit": "USD",
      "expiresAt": "2027-01-31T00:00:00Z",
      "command": "your-grok-cli {task}"
    }
  ],
  "routes": { "review": ["@expiring", "codex", "claude-plan", "deepseek"] },
  "commands": {
    "claude-plan": "claude -p {task}",
    "claude-api": "claude -p {task}",
    "codex": "codex exec {task}",
    "deepseek": "aider --model deepseek --message {task}"
  }
}
```

</details>

`your-grok-cli` is a placeholder: use the command of the CLI you actually have.

- `pools[]`: `id` is required, must be unique and cannot reuse a built-in id
  (`claude-plan`, `codex`, `codex-credits`, `codex-reset-credits`, `deepseek`,
  `openrouter`, `copilot`, `gemini`, `cursor`).
  `label`, `provider` (`claude`, `codex`, `deepseek`, `openrouter`, `copilot`,
  `gemini`, `cursor`, `manual`), `kind`
  (`credits`, `payg`, `subscription`, `reserve`), `balance`, `granted`, `unit`
  (ISO 4217 code or a lowercase unit), `expiresAt`, `renews`, `balanceAsOf`, `canRun`, `complexTasks`,
  `command`, `note` and `url` are optional. A percentage is computed only when you give both
  `balance` and `granted`.
- For a monthly grant, set `"renews": "monthly"` and give one period's end
  in `expiresAt`. For example, `"2027-01-31T12:30:00Z"` renews at 12:30 UTC
  on January 31, February 28 and March 31. Shorter months use their last day.
  Use `YYYY-MM-DD` or a timestamp with `T` between the date and time. Times
  without an offset use UTC. Without `renews`, the pool expires once as usual.
- If a monthly pool has a `balance`, also set `balanceAsOf` to the time you
  read it, for example `"2027-01-10T09:00:00Z"`. At renewal the old balance
  becomes unknown (—). Update both fields when you check the new balance.
  pgs keeps the original `granted` amount and never assumes it is all available.
- `history` (default `true`): keep earlier quota readings on this machine, so
  that `budget` can tell how fast a window is being used.
- `kind` defaults to `credits`: a prepaid balance that tasks may use. Set
  `kind: "payg"` on a metered pool, or the pay-as-you-go lock does not cover it.
- A pool with `expiresAt` and a known balance is part of `@expiring` once it
  expires within `expiringWithinDays`, unless the route names it: a named pool
  keeps its place. A pool that is not named on a route is still considered,
  after the pools that are: plans, then credits, then pay as you go. Credits with an
  `expiresAt` that have to wait come after your plans that have room, and before
  every pay-as-you-go pool that the route does not put earlier than those.
- `complexTasks` says whether a pool is strong enough for `complex` tasks.
  `true`: it may go first while it is expiring. `false`: it never gets one,
  unless you name it with `--pool`. Left out: a complex task goes to your plans
  first, except for expiring credits of provider `claude` or `codex`.
- `commands`: `{task}` must be its own word; it is replaced by the task as a
  single argument. Credentials are read from the environment, never from the
  command line. The `deepseek` template is an example: use the CLI you have.
