---
name: poolguyswag
description: Check live quota across Claude Code, Codex, DeepSeek and expiring API credits, and pick the right paid pool before starting heavy work. Use before large refactors, long reviews, bulk jobs, or whenever a rate limit is close.
---

# poolguyswag: route the task before you hit a wall

Before starting heavy work (a large refactor, a long review, a bulk job), ask
the router where it should run:

```sh
node bin/poolguyswag.mjs plan "<task>" --type <code|review|research|bulk|image> --complexity <complex|normal> --json
```

## Running the CLI

poolguyswag is not on the npm registry yet; it runs from a checkout of its
repository. `node bin/poolguyswag.mjs` in this file is relative to the root of
that checkout. Your working directory is usually another project, so use one
of these instead:

- the absolute path to the checkout:
  `node /path/to/poolguyswag/bin/poolguyswag.mjs plan ...`
- `pgs plan ...`, once `npm link` has been run in the checkout (it puts `pgs`
  on `PATH`).

If `pgs` is not on `PATH` and you do not know where the checkout is, ask the
user. Do not fetch poolguyswag from the npm registry.

## Reading the decision

- `chosen`: the pool to use (`poolId`, `label`, `status`). `null` means no pool
  has room: read `recommendation` / `waitUntil`, tell the user, and wait. The
  exit code is 3 in that case.
- `command`: by default `plan` and `exec` do not print `command`, `argv` or
  the task text; they print `commandName` and `taskLength`. Add `--show-task`
  to `plan ... --json` when the user wants to see the command, then show it
  to the user; run it only if they agree, naming the pool they approved (the
  `poolId` from the plan):
  `node bin/poolguyswag.mjs exec "<task>" ... --yes --expect <chosen.poolId>`.
  If exec refuses because the plan now chooses another pool, run `plan` again
  and ask the user again. A command from a project-local config needs the
  user's review and `--trust-project-config`; never add that flag without the
  user's agreement.
- `reasons`: why, with live numbers. Quote them when you explain the choice.
- `fallbackChain`: where to go next, in order, if the chosen pool fails.
- `skipped` and `warnings`: what was ruled out and what to watch.

## Rules

1. Never use reserve credits or a pay-as-you-go balance on your own. Do not
   pass `--allow-payg` or `--allow-reserve` (`allow_payg` or `allow_reserve` in
   the MCP tool) unless the user explicitly asks for it in this conversation.
   When a plan names one of them as an option, tell the user and let them decide.
2. Switch pool, not model. When quota is tight, move the task to another pool;
   never drop to a weaker model to save quota.
3. Do not override the router with `--pool` unless the user names a pool.
4. Never print API keys or other environment variable values. Task text and
   arguments are hidden by default; masking of common secret formats is best
   effort, not a guarantee, so do not paste secrets into tasks.

For an overview of every pool, run `node bin/poolguyswag.mjs budget` (add
`--json` for machine-readable output).
