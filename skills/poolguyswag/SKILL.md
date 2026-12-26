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

`node bin/poolguyswag.mjs` in this file is relative to the root of poolguyswag
itself, a checkout or an installed package. Your working directory is usually
another project, so use one of these instead:

- `pgs plan ...`, when `pgs` is on `PATH` (a global install, or `npm link` in a
  checkout);
- the absolute path: `node /path/to/poolguyswag/bin/poolguyswag.mjs plan ...`.

If `pgs` is not on `PATH` and you do not know where poolguyswag is, ask the
user. Do not install it or fetch it from the npm registry yourself.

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
- A one-shot run may refuse to edit files. `--allow-edits` lets the built-in
  `claude`, `codex`, `gemini` and `copilot` commands change files without
  asking. Add it to `exec` only when the user agrees to that for this task.

## Handing the work over

When unfinished work moves to another pool, the next agent does not see this
conversation. Before you switch, write a note with what is done, what is left,
what you tried that did not work, and which files matter. Then either:

- `node bin/poolguyswag.mjs handoff "<note>"` prints a summary (note, branch,
  changed files, diff) for the user to paste; or
- `node bin/poolguyswag.mjs exec "<task and note>" --handoff ...` adds the
  summary, without the diff, to the task. The agreement rules above still apply.

Keep secrets out of the note.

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
