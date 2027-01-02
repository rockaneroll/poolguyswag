# Commands

Every command with its options. Back to the [README](../README.md).

`pgs` is the short alias of `poolguyswag`. Common options: `--demo`,
`--config <path>`, `--no-color` (also `NO_COLOR`, or when not a terminal),
`-h, --help`, `-V, --version`. `handoff` and `skill` take no `--demo` or
`--config`. `pgs help <command>` shows one command's help.
Exit codes: 0 ok, 1 error, 2 usage error, 3 no eligible pool (`plan`, `exec`).

## budget

```sh
pgs budget                  # every pool: used, left, resets or expires
pgs budget --pool codex     # just the pool with id codex
pgs budget --json           # normalized pools with their status badge
pgs budget --acp            # ACP "Quotas and Limits" snapshot (Draft, unstable)
pgs budget --acp --jsonrpc  # the same, wrapped as a quota/status_update notification
```

Use `--pool <id>` with the table, `--json` or `--acp`. It filters the output
after the enabled probes run. An unknown id lists the known ids and exits with
code 2. Combining `--pool` with `--jsonrpc` also exits with code 2 because a
`quota/status_update` notification replaces the whole list of pools.

Status badges: `CALM`, `WARM` (>= 50% used), `TIGHT` (>= 85%, a window of
5 hours or less at >= 70%, or a credit balance below 2), `EXHAUSTED`, `EXPIRING` (a balance that expires
within 14 days), `UNKNOWN` (no data). A value the provider did not report is
shown as `—`, never as 0. An amount too long for the `LEFT` column loses its unit,
then its decimals, and then becomes compact (`$1.2M`), always rounded down; a long
currency name goes last. `--json` has the exact value. `--demo` uses built-in sample data with generic round
numbers; its countdowns are relative to the moment you run it.

Below the table, `PACE` says how fast each window is being used. "70% used" can
mean the last 12 minutes or the last 4 hours, so a line reads, for example,
`Claude plan, 5h window: +45% in the last 12m; at this pace it is full in 8m,
before it resets in 1h12m`. It compares with an earlier reading of the same
window. Without one that is old enough to compare with, it uses the average
since the window started and says so;
with too little to go on, it says nothing. The pace never changes the choice of
pool: `plan` and `exec` add a warning when the chosen pool would be full within
5 hours. `--demo` has no history, so it shows no pace.

## plan

Picks the pool for a task and explains why. Nothing is executed.

```sh
pgs plan "refactor the auth module and add tests" --type code --complexity complex --demo --no-color
```

<details>
<summary>Output of the command above (demo data)</summary>

```text
poolguyswag plan · code · complex (heavy) · demo data

Task  38 chars (text not shown; use --show-task)
Use   Claude API credits (claude-api) · EXPIRING
Run   claude (arguments not shown; use --show-task)

Why
  • expiring first: Claude API credits has $80.00 left and expires in 13d (hard
    expiry, no rollover) — spend it before pools that renew
  • pool switched, model kept: Claude Max plan has no room for this task, so it
    runs on another pool — never on a weaker model

Fallbacks, in order
  1. Codex Plus (codex) · CALM: next on the code route — 5h window 12% used,
     resets in 3h40m · 7d window 20% used, resets in 5d2h

Skipped
  - Claude Max plan (claude-plan): blocked: 5h window 74% used (>=70%) — heavy
    task moved (resets in 1h12m)
  - DeepSeek (deepseek): pay as you go — never used unless --allow-payg
```

</details>

Options: `--type code|review|research|bulk|image` (default `code`),
`--complexity complex|normal` (default `normal`), `--pool <id>`,
`--allow-payg`, `--allow-reserve`, `--allow-edits` (see [exec](#exec)),
`--handoff` (see [handoff](#handoff)),
`--json`, `--show-task`. Exit code 3 means no
pool has room; the output then says how long to wait. By default the task text
and command arguments are not printed (only the pool, the command name and the
task length); `--show-task` prints them, still with best-effort masking. How a pool
is chosen: [routing rules](routing.md).

## exec

Plans, then runs the chosen command. It is a dry run unless you pass `--yes`.

```sh
pgs exec "refactor the auth module and add tests" --complexity complex        # dry run
pgs exec "refactor the auth module and add tests" --complexity complex --yes  # really run
pgs exec "refactor the auth module and add tests" --complexity complex --yes --allow-edits  # and let it edit files
```

Without `--yes` (or with `-n, --dry-run`) it prints the decision and
the command name (use `--show-task` for the full
command), then stops. With `-y, --yes` it spawns the command directly (no shell;
the task is one argument) and exits with the command's exit code. For the
Claude subscription pool it removes `ANTHROPIC_API_KEY` from the child's
environment, because with that key set `claude` bills the API instead of your
plan. A set `ANTHROPIC_AUTH_TOKEN` stays, and pgs warns that `claude` uses it
instead of your plan's sign-in. With `--demo`, `--yes` is ignored and nothing runs.
`--expect <id>` refuses to run when the plan now chooses a different pool than
the one you approved. With a project-local `poolguyswag.config.json`, nothing
runs without `--yes --trust-project-config`, not even a built-in command. The
plan names the config file in use as the source of the command.

**Editing files.** `exec` starts a one-shot run with nobody there to approve
anything, so a CLI that asks before it edits a file refuses instead. pgs does
not loosen that on its own. `--allow-edits` adds the CLI's own option, for that
one run:

| Built-in command | Edits without the flag | `--allow-edits` adds | Also allowed by that option |
| --- | --- | --- | --- |
| `claude -p` | No, unless your settings allow it | `--permission-mode acceptEdits` | `mkdir`, `touch`, `rm`, `rmdir`, `mv`, `cp` and `sed` in the folder. Other commands, such as tests, still need an allow rule. |
| `codex exec` | Depends on your config and on whether you trust the folder; read-only when neither is set | `--sandbox workspace-write` | Commands inside the sandbox, and writing in the temp folders. Network stays off unless your config turns it on. |
| `gemini -p` | No, unless your settings allow it | `--approval-mode auto_edit` | Fetching web pages. |
| `copilot -p` | No, unless a saved approval or a variable such as `COPILOT_ALLOW_ALL` allows it | `--allow-tool=write` | Writing in the system temp folder. |

This follows each vendor's documentation and source as of December 2026.

- For `claude`, `codex` and `gemini` the option replaces the default mode in
  your settings for that run, whether yours is stricter or looser. For `copilot`
  it adds one allow rule.
- Your deny rules still apply in `claude`, `gemini` and `copilot`. In `codex`
  the option also replaces your permission profile (`default_permissions`),
  including its deny rules. If you use one, leave the flag out and put the
  command you want in `commands.codex`.
- `gemini` stops with an error in a folder it does not trust. `codex` still
  refuses edits in a project you marked as untrusted, unless your config sets
  `approval_policy`.
- `claude`, `codex` and `gemini` protect some files in the folder, such as their
  own settings; edits there are refused even with the flag. `claude` and `codex`
  also protect `.git`, so `codex` cannot commit.
- Any other command is never changed, and neither is a `command` you set on a
  pool: put the options you want in the template. A `commands` entry that repeats
  the built-in text counts as built in. `aider` edits files, and commits them,
  without this flag. For `agent`, check its own documentation.
- An exit code of 0 does not prove that files changed, so check `git diff`.

```sh
pgs exec "refactor the auth module and add tests" --type code --complexity complex --demo --no-color
```

<details>
<summary>Output of the command above (demo data, dry run)</summary>

```text
poolguyswag plan · code · complex (heavy) · demo data

Task  38 chars (text not shown; use --show-task)
Use   Claude API credits (claude-api) · EXPIRING
Run   claude (arguments not shown; use --show-task)

Why
  • expiring first: Claude API credits has $80.00 left and expires in 13d (hard
    expiry, no rollover) — spend it before pools that renew
  • pool switched, model kept: Claude Max plan has no room for this task, so it
    runs on another pool — never on a weaker model

Fallbacks, in order
  1. Codex Plus (codex) · CALM: next on the code route — 5h window 12% used,
     resets in 3h40m · 7d window 20% used, resets in 5d2h

Skipped
  - Claude Max plan (claude-plan): blocked: 5h window 74% used (>=70%) — heavy
    task moved (resets in 1h12m)
  - DeepSeek (deepseek): pay as you go — never used unless --allow-payg

note: claude may refuse to edit files in this run, because nobody is there to approve; --allow-edits lets it
warning: --yes would refuse to run — ANTHROPIC_API_KEY is not set, so claude would bill your subscription instead of Claude API credits — export the key, or choose another pool with --pool
dry run: nothing executed (pass --yes to run)
```

</details>

The line before the last depends on your environment. The sample above was produced with
`ANTHROPIC_API_KEY` unset (`env -u ANTHROPIC_API_KEY` in front of the command), so
it warns that `--yes` would refuse to run on the API credit pool. With the key
set, that line is instead
`note: ANTHROPIC_API_KEY from your environment bills this run to Claude API credits`.

## handoff

Switching to another tool loses the conversation. `handoff` sums up what the
folder shows, so that the next agent does not start from nothing:

```sh
pgs handoff "login works; the logout test still fails"          # Markdown, to paste
pgs exec "finish the logout flow" --handoff --yes --allow-edits  # or hand it over directly
```

It prints your note, the branch, the latest commits, the changed files and the
diff of files that were changed in place (long diffs are shortened). New,
renamed and deleted files are listed by name. pgs cannot read the conversation of
the agent that worked before, nor which files it read: put what is done, what is
left and what did not work in the note, or ask that agent to write it.

`--handoff` on `plan` and `exec` adds the same summary to the task, without the
diff: the next agent runs in the same folder and is told to look at it there.
Both need a git repository and only run git commands that read; like any
`git diff`, those run the clean filters your git config defines. Files that
usually hold secrets (`.env`, `*.pem`, names with "secret", "password" and the
like), and copies such as `auth.json.1`, are listed by name only, and so are
changes in a file that seems to hold a private key. Changed files without a
diff, such as merge conflicts, are named. Changes inside submodules, stashes,
and whether a merge or rebase is in progress are not included.

## watch

```sh
pgs watch --demo               # live panel on sample data
pgs watch                      # your pools, refreshed every 60s
pgs watch --interval 30s       # 5s to 3600s; 2m works too
pgs watch --pool codex         # bars for one pool; route uses all pools
pgs watch --bell               # ring once per change
```

A live panel with bars, reset countdowns and the pool `plan` would pick for
`--type` / `--complexity` (the reserve only when `allowReserve` is set in
the config, and pay as you go only when `allowPayg` is).

The last three window resets and badge changes appear below the panel with
the time of the fetch, newest first. A window resets when usage returns to
zero or its deadline passes and the next reading shows a new deadline.
A failed refresh leaves the last successful fetch in place. If one probe fails,
its next reading is compared with its last successful one. Other pools keep
updating. An older cached reading can appear on the panel
but won't trigger alerts or replace a newer reading for the next comparison.
Use `--bell` to ring once per change. With `--pool`, the reset/badge lines and the bell cover only the selected pool.
The first frame and countdown redraws are always silent.

Press `r` to refresh now. The next interval starts when the refresh finishes.
While a refresh is running and for 5 seconds after it finishes, `r` does
nothing, even if the refresh failed. This matches the shortest `--interval`.
In `--demo`, `r` reloads the sample data without starting automatic refreshes.

Press `q` or Ctrl-C to quit and restore the terminal. When stdout is not a
terminal, watch prints one frame and exits.

## statusline

```sh
pgs statusline --demo          # sample line, no cache
pgs statusline                 # what Claude Code runs
```

One line for Claude Code's status bar: the route, the tightest pool (used /
left) and its reset. It serves a 30-second cache and refreshes it in the
background, so the status bar never waits on a probe. The cache holds the last
line (plain and colored) per workspace and config, and the plan limits Claude
Code passes in; files are `0600` in a `0700` folder on macOS and Linux. pgs
does not edit your settings — add it to `~/.claude/settings.json` yourself:

```json
{
  "statusLine": { "type": "command", "command": "pgs statusline", "padding": 0 }
}
```

## acp

`pgs acp [--demo] [--config <path>]` reads JSON-RPC requests from stdin and
answers on stdout. See [ACP snapshot](acp.md) for the two supported methods
and an example exchange.

## mcp

```sh
pgs mcp                        # stdio MCP server, started by your agent
pgs mcp --demo                 # the same tools on sample data
```

During `initialize`, `pgs mcp` accepts `2024-11-05`, `2025-06-18` and
`2025-11-25`. When a client requests `2025-03-26`, the server offers
`2024-11-05` so clients from that release can still connect. The March
revision requires servers to accept JSON-RPC batches, and this server
accepts only individual JSON-RPC objects. For any other unsupported version
it offers `2025-11-25`.

Three read-only tools for any MCP client: `pgs_budget`, `pgs_plan` and
`pgs_pools`. No task is executed through them, and task text and command
arguments are left out of the answers. Like `budget`, they keep quota readings in
the cache folder, unless `"history"` is `false`.

The `initialize` answer carries a short `instructions` text: call `pgs_budget` once
before choosing which coding agent gets a large, long or unattended task, and skip
it for small ones. Whether an agent sees or follows it depends on the client.

Each server also shares one reading in memory for 30 seconds across the three
tools. Calls that overlap wait for the same reading. `pgs_budget` reports the
original `checkedAt` time. If a probe fails, the next call tries again. Demo
readings stay separate from real ones.

With `pgs` on PATH, add it to your agent yourself:

```sh
claude mcp add pgs -- pgs mcp
codex mcp add pgs -- pgs mcp
```

## completion

Load completions for `pgs` and `poolguyswag` in your current shell. Run only
the line for that shell. In Zsh, run `autoload -Uz compinit && compinit`
first if your shell hasn't already initialized completions.

```sh
eval "$(pgs completion bash)"   # Bash
source <(pgs completion zsh)    # Zsh
pgs completion fish | source    # Fish
```

Try Tab after `pgs plan --type ` or `poolguyswag skill --install `.
The script contains the commands, their options and fixed choices. Tab
doesn't run pgs, read your config or probe a provider. Pool IDs and other
local values aren't included. The command only prints the script. It never
edits startup files. Reload it after upgrading to pick up new options.

## skill

```sh
pgs skill --print              # show the SKILL.md
pgs skill --install claude     # ~/.claude/skills/poolguyswag/SKILL.md
pgs skill --install codex      # ~/.codex/skills/poolguyswag/SKILL.md
```

The skill tells an agent to run
`node bin/poolguyswag.mjs plan "<task>" … --json` before heavy work, to switch
pool rather than model, and never to touch pay-as-you-go balances or reserve
credits unless you ask. That path is relative to poolguyswag itself; from any other
directory the agent uses the absolute path or, when `pgs` is on PATH, `pgs plan`. An
existing, different file is not overwritten without `--force`; `--dest <dir>`
picks another directory.
