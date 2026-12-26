<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/rockaneroll/poolguyswag/main/docs/assets/logo-dark.svg">
  <img src="https://raw.githubusercontent.com/rockaneroll/poolguyswag/main/docs/assets/logo-light.svg" alt="pgs logo: the letters pgs with a round p cut by a waterline, above the name poolguyswag" width="360">
</picture>

<h1>poolguyswag</h1>

**One builder. A team of AI coding agents. Every pool in one view.**

**See what is left in your coding-agent plans, and send each task to the right
native CLI. No proxy. No config hacks.**

[![npm version](https://img.shields.io/npm/v/poolguyswag?color=cb3837)](https://www.npmjs.com/package/poolguyswag)
[![test](https://github.com/rockaneroll/poolguyswag/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/rockaneroll/poolguyswag/actions/workflows/test.yml)
![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D_22-339933)
![Zero Dependencies](https://img.shields.io/badge/Zero-Dependencies-2ea44f)
[![Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue)](LICENSE)
[![ACP Quota Draft](https://img.shields.io/badge/ACP-Quota_Draft-8A2BE2)](https://agentclientprotocol.com/rfds/quotas-and-limits)

[Website](https://rockaneroll.github.io/poolguyswag/) ·
[Install](#install) ·
[Demo](#5-second-demo) ·
[Why](#why-poolguyswag) ·
[Providers](#provider-support-matrix) ·
[Routing](#routing-rules) ·
[Commands](#commands) ·
[Configuration](#configuration) ·
[ACP](#acp-compatibility) ·
[Privacy](#privacy--security)

</div>

<p align="center"><img src="https://raw.githubusercontent.com/rockaneroll/poolguyswag/main/docs/assets/demo.gif" alt="Terminal demo on sample data: pgs budget --demo lists four pools (Claude Max plan, Codex Plus, DeepSeek and Claude API credits) with usage and time left, then pgs plan --demo --show-task picks the expiring Claude API credits first and prints the claude -p command to run" width="900"></p>

## The new job: routing agents across pools

One builder now runs a team of AI coding agents across several pools: Claude
Code plans, Codex plans, DeepSeek pay-as-you-go, API credits that expire.
Routing work across those pools is a new job. `pgs` is the bridge between
agent platforms: it speaks the Agent Client Protocol (ACP) quota format (a
Draft), so one view covers every pool and no single vendor locks you in.

```text
   agents                 pgs                   pools
                  +--------------------+   +--> Claude Code plan
Claude Code --+   | ACP quota snapshot |   +--> Codex plan
              +-->| (Draft)  +  router |---+--> DeepSeek balance
Codex --------+   +--------------------+   +--> expiring API credits
                                           +--> any CLI in your config
```

## 30-second quickstart

```bash
# Every pool in one view, on demo data, nothing to install
npx poolguyswag budget --demo
# Ask which pool should take a complex task
npx poolguyswag plan --demo "refactor auth across 40 files" \
  --type code --complexity complex
# The skill calls pgs, so put pgs on PATH first
npm install -g poolguyswag
# Claude Code now asks pgs plan --json before heavy work
pgs skill --install claude
```

## Install

| To | Run |
| --- | --- |
| try it without installing | `npx poolguyswag@latest budget --demo` |
| install `pgs` and `poolguyswag` | `npm install -g poolguyswag` |
| see the installed version | `pgs --version` |
| update | `npm install -g poolguyswag@latest` |
| remove | `npm uninstall -g poolguyswag` |

Needs Node.js 22 or newer. The [npm package](https://www.npmjs.com/package/poolguyswag)
has no dependencies and no install scripts. Removing it leaves your config, the
cached quota readings and an installed skill in place. In a checkout, `npm link`
puts both commands on PATH, and `node bin/poolguyswag.mjs` always works.

Tested on macOS and Linux. On Windows, a CLI that is installed as a `.cmd` file
does not start yet: pgs starts commands without a shell.

## 5-second demo

```sh
npx poolguyswag budget --demo --no-color
```

```text
poolguyswag · 4 pools · checked 18:29 · demo data

POOL                 METER   USED           LEFT       RESETS/EXPIRES  STATUS
Claude Max plan      5h      ██████░░  74%  26%        in 1h 12m       TIGHT
                     7d      ███░░░░░  41%  59%        in 3d 6h
Codex Plus           5h      █░░░░░░░  12%  88%        in 3h 40m       CALM
                     7d      ██░░░░░░  20%  80%        in 5d 2h
DeepSeek             balance —              CN¥150.00  —               CALM
Claude API credits   balance ██░░░░░░  20%  $80.00     expires in 13d  EXPIRING

Burn first: Claude API credits — $80.00 left, expires in 13d
```

`--demo` uses built-in sample data with generic round numbers: it probes
nothing and runs nothing. Countdowns are relative to the moment you run it.

Status badges: `CALM`, `WARM` (>= 50% used), `TIGHT` (>= 85%, or a window of
5 hours or less at >= 70%), `EXHAUSTED`, `EXPIRING` (a balance that expires
within 14 days), `UNKNOWN` (no data). A value the provider did not report is
shown as `—`, never as 0.

## Why poolguyswag

Most people who code with agents now pay for several pools of compute at once:
a Claude plan, a Codex plan, a pay-as-you-go balance, a grant of API credits
with an end date. Three things go wrong:

- **Every platform has its own meter.** Each 5-hour and weekly window, each
  balance, is checked separately, in a different place and a different format.
- **Expiring API credits quietly lapse.** Credits with a hard end date are easy
  to forget until they are gone.
- **A close limit means a weaker model.** When a window is nearly full, the
  usual move is to drop to a smaller model, and the quality of the work drops
  with it.

poolguyswag puts every pool in one table and tells you where the next task
should run, and why:

- **Zero-token live probes.** Usage is read by asking the CLIs you already
  use, plus one balance or key request each for DeepSeek and OpenRouter. None
  of them is a model call.
- **Expiring credits first, when it matters.** Credits that expire for good
  within 14 days are spent before pools that renew. A complex task is not
  pushed to a pool that may be too weak for it.
- **Pay as you go stays locked.** A metered balance is shown, but no task goes
  to it until you pass `--allow-payg`.
- **Switch pool, not model.** When quota is tight the task moves to another
  pool, or waits. A weaker model is never suggested.
- **ACP "Quotas and Limits" snapshot.** `budget --acp` prints the snapshot
  shape of the Agent Client Protocol Draft (the data behind `quota/status`).
  To our knowledge this is among the first open-source implementations of that
  shape. pgs only prints it: it is not an ACP agent server.

What is covered, precisely: built-in live probes for five providers, detection
only for Gemini CLI and Cursor, plus any other subscription, CLI or credit pool
that you declare by hand in a config file. Native probes for more providers are
on the [roadmap](ROADMAP.md).

### How it works

```text
 read                        normalize         decide       act

 claude -p "/usage" -----+
 codex app-server -------+                                  plan
 gh api (Copilot) -------+-> one list ---> routing -----+-> (advice)
 DeepSeek balance API ---+   of pools      rules 1-7    |
 OpenRouter key API -----+      |                       +-> exec
 pools in your config ---+      v                           (dry run
                             budget, also                   unless
                             as ACP JSON                    --yes)
```

Probes run in parallel, each under a timeout (15 s by default). A probe that
fails shows up as `UNKNOWN` with a short reason; it never breaks the others.

## Provider Support Matrix

**Built-in live probes.** Zero model tokens, read-only.

| Provider | Harness | What is read | How it is read |
| --- | --- | --- | --- |
| Anthropic | Claude Code CLI | Plan 5-hour and weekly windows, plus one pool per model with its own weekly cap | `claude -p "/usage" --output-format json --no-session-persistence`, a local slash command. Its prose (for example "Current session: 5% used · resets 3pm") is parsed. |
| OpenAI | Codex CLI | Primary and secondary windows, the credit balance, emergency reset credits | `codex app-server` over stdio JSON-RPC: `initialize`, then one `account/rateLimits/read`. No other method is ever sent, so a reset credit cannot be redeemed. |
| DeepSeek | DeepSeek Harness (dsh) | Account balance, per currency | One `GET https://api.deepseek.com/user/balance` with `DEEPSEEK_API_KEY`. Without the key the pool is "not configured" and no request is made. |
| OpenRouter | `aider` (example command) | Key limit, usage and what is left, in USD | One `GET https://openrouter.ai/api/v1/key` with `OPENROUTER_API_KEY`. Without the key no request is made. |
| GitHub Copilot | Copilot CLI | Premium requests used and left | `gh api /copilot_internal/user`, with the GitHub CLI's own sign-in. This is an internal GitHub endpoint and may change. |
| Google, Cursor | Gemini CLI, Cursor CLI | Nothing: detection only, no quota | Looks for `gemini`, `cursor` or `agent` on `PATH`, and for `GEMINI_API_KEY` or `CURSOR_API_KEY` being set. Nothing is started and no request is made. |

- A CLI that is not on your `PATH` is shown as "not installed" and skipped.
- The `/usage` text is not a stable format. If it changes, the probe reports
  "unrecognized /usage output" instead of guessing. If Claude Code returns only
  its session cost, the probe says that no plan limits were returned.
- When `/usage` gives no plan limits and you use `pgs statusline` in Claude
  Code, poolguyswag falls back to the 5-hour and weekly numbers Claude Code
  passes to its status line. They are marked `source: "reported"` and shown
  with their age. A window is dropped once it resets, and numbers older than
  5 hours are ignored. Claude Code sends them only for Pro, Max and Ultra
  plans, after the first reply in a session.
- The DeepSeek balance comes from the balance API, not from `dsh`: poolguyswag
  does not start or detect DeepSeek Harness. The shipped `deepseek`
  command template is an `aider` example; set `commands.deepseek` to your own
  `dsh` (or other DeepSeek-capable) command.

**Configurable today (manual pools).** Declared in `poolguyswag.config.json`
with a balance, an expiry and a command template. These are the values you
type in: nothing is probed live and nothing is estimated, so they are only as
fresh as your last edit.

| Pool | How to declare it |
| --- | --- |
| Anthropic API credits | `provider: "claude"`, `kind: "credits"`; runs `commands["claude-api"]` |
| OpenAI API credits | `provider: "codex"`, `kind: "credits"`; runs `commands.codex` unless the pool has its own `command` |
| xAI (Grok) | `provider: "manual"` with your own `command` |
| Google (Gemini CLI) | `provider: "manual"` with your own `command` |
| Meta (Muse) | `provider: "manual"` with your own `command` |
| Any other local CLI or API credit pool | `provider: "manual"` with your own `command` |

**Roadmap: native live probes.** xAI / Grok, Google Gemini CLI, Cursor, Meta
Muse, and more ACP-compatible harnesses. Not implemented yet; see [ROADMAP.md](ROADMAP.md).

## Routing Rules

Applied in order; every decision lists its reasons with the live numbers.

1. **An explicit `--pool <id>` wins**, even when tight; you get warnings, not a
   refusal. (An unknown id, or a pool that rule 3 locks, is an error.)
2. **Unusable pools are skipped**: cannot run the task type, not installed,
   exhausted, or a credit balance below `minCreditBalance`. Pools whose quota
   is unknown go last, with a warning.
3. **Pay as you go and reserves are locked.** A pool of kind `payg` (DeepSeek,
   OpenRouter) is never chosen unless you pass `--allow-payg` or set
   `allowPayg`; a reserve pool (emergency reset credits) never unless you pass
   `--allow-reserve` or set `allowReserve`. `--pool` does not open either lock,
   and poolguyswag never redeems a reserve. The lock goes by the pool's kind:
   pgs cannot see how a CLI it starts bills you. An API key in your environment,
   such as `GEMINI_API_KEY`, may make that CLI charge per use.
4. **Heavy tasks avoid hot short windows.** A task is heavy when it is
   `complex` or of type `bulk`. A pool whose 5-hour window is at or above 70%
   used is blocked for heavy tasks; normal tasks may use it until 100%.
5. **Expiring first, close to the date.** Credits with a usable balance that
   expire for good within 14 days (`expiringWithinDays`) go before pools that
   renew; the soonest expiry first. Credits that expire later wait behind your
   plans, but still go before pay-as-you-go pools that come later on the route.
   A `complex` task goes to expiring credits first only when they run on the
   same CLI as a plan (`provider` is `claude` or `codex`) or the pool says
   `"complexTasks": true`; other credits wait in the same way.
6. **Then the route** for the task type; ties go to the pool with lower usage.
7. **Change the pool, never the model.** When quota is tight the task moves to
   another pool, or waits. A weaker model is never suggested.

Default routes (`@expiring` = the credits that rule 5 puts first):

| Task type | Preference order |
| --- | --- |
| `code`, `research` | `@expiring`, `claude-plan`, `codex`, `deepseek`, `cursor`, `copilot`, `gemini`, `openrouter` |
| `review` | `@expiring`, `codex`, `claude-plan`, `deepseek`, `cursor`, `copilot`, `gemini`, `openrouter` |
| `bulk` | `deepseek`, `@expiring`, `codex`, `claude-plan`, `openrouter`, `gemini`, `copilot`, `cursor` |
| `image` | `codex` only |

`deepseek` and `openrouter` keep their place in these lists but are skipped
until you allow pay as you go (rule 3).

## Commands

`pgs` is the short alias of `poolguyswag`. Common options: `--demo`,
`--config <path>`, `--no-color` (also `NO_COLOR`, or when not a terminal),
`-h, --help`, `-V, --version`. `handoff` and `skill` take no `--demo` or
`--config`. `pgs help <command>` shows one command's help.
Exit codes: 0 ok, 1 error, 2 usage error, 3 no eligible pool (`plan`, `exec`).

### budget

```sh
pgs budget                  # every pool: used, left, resets or expires
pgs budget --json           # normalized pools with their status badge
pgs budget --acp            # ACP "Quotas and Limits" snapshot (Draft, unstable)
pgs budget --acp --jsonrpc  # the same, wrapped as a quota/status_update notification
```

Below the table, `PACE` says how fast each window is being used. "70% used" can
mean the last 12 minutes or the last 4 hours, so a line reads, for example,
`Claude plan, 5h window: +45% in the last 12m; at this pace it is full in 8m,
before it resets in 1h12m`. It compares with an earlier reading of the same
window. Without one that is old enough to compare with, it uses the average
since the window started and says so;
with too little to go on, it says nothing. The pace never changes the choice of
pool: `plan` and `exec` add a warning when the chosen pool would be full within
5 hours. `--demo` has no history, so it shows no pace.

### plan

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
task length); `--show-task` prints them, still with best-effort masking.

### exec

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
plan. With `--demo`, `--yes` is ignored and nothing runs.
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

The last line depends on your environment. The sample above was produced with
`ANTHROPIC_API_KEY` unset (`env -u ANTHROPIC_API_KEY` in front of the command), so
it warns that `--yes` would refuse to run on the API credit pool. With the key
set, that line is instead
`note: ANTHROPIC_API_KEY from your environment bills this run to Claude API credits`.

### handoff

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

### watch

```sh
pgs watch --demo               # live panel on sample data
pgs watch                      # your pools, refreshed every 60s
pgs watch --interval 30s       # 5s to 3600s; 2m works too
```

A live panel with bars, reset countdowns and the pool `plan` would pick for
`--type` / `--complexity` (never the reserve, and pay as you go only when
`allowPayg` is set). `q` or Ctrl-C quits and restores the terminal; when stdout
is not a terminal it prints one frame and exits.

### statusline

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

### mcp

```sh
pgs mcp                        # stdio MCP server, started by your agent
pgs mcp --demo                 # the same tools on sample data
```

Three read-only tools for any MCP client: `pgs_budget`, `pgs_plan` and
`pgs_pools`. No task is executed through them, and task text and command
arguments are left out of the answers. Like `budget`, they keep quota readings in
the cache folder, unless `"history"` is `false`. With `pgs` on PATH, add it to
your agent yourself:

```sh
claude mcp add pgs -- pgs mcp
codex mcp add pgs -- pgs mcp
```

### skill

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

## Configuration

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
  (ISO 4217 code or a lowercase unit), `expiresAt`, `canRun`, `complexTasks`,
  `command`, `note` and `url` are optional. A percentage is computed only when you give both
  `balance` and `granted`.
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

## ACP Compatibility

`pgs budget --acp` prints the snapshot shape of the Agent Client Protocol RFD
[Quotas and Limits](https://agentclientprotocol.com/rfds/quotas-and-limits):
`{ "pools": [QuotaPool…], "_meta": … }`.

Be aware of what this is and is not:

- The RFD is a **Draft and unstable**. Field names may change; this output will
  follow.
- poolguyswag is **not an ACP agent** server. It prints JSON; it does not
  answer `quota/status` over stdio (see the [roadmap](ROADMAP.md)).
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

## Privacy & Security

- **Runs on your machine.** No telemetry and no account. poolguyswag makes at
  most two kinds of request itself, each only when you set its key:
  `api.deepseek.com` for the balance (`DEEPSEEK_API_KEY`) and `openrouter.ai`
  for the key's limit and usage (`OPENROUTER_API_KEY`).
- **Your CLIs do the rest.** For the other numbers it starts your own `claude`,
  `codex` and `gh` (for Copilot). They use their own sign-in and talk to their
  own services. Gemini CLI and Cursor are only looked up on `PATH`: reading
  your quota never starts them.
- **Keys are not logged; output is minimal.** Environment values are never
  logged; task text and command arguments are not shown unless you pass
  `--show-task` (including `budget --json`). Masking of common secret formats
  (keys, tokens, credentials, emails) is best effort, not a guarantee, so do
  not put secrets in task text. The DeepSeek and OpenRouter keys are sent only
  to their own provider, in the `Authorization` header, and redirects are
  refused. The commands it starts inherit your environment, as from a shell,
  except that `ANTHROPIC_API_KEY` is removed for the Claude plan.
- **Read-only probes.** Reset credits are never redeemed.
- **Quota history.** To work out the pace, pgs keeps earlier readings of your
  quota windows: pool and window ids, percentages, reset times and when they
  were read. No account, task or balance is stored; after you sign in to another
  account in the same folder, or switch it with a variable such as `GH_TOKEN`,
  the first paces can mix the two (in a monthly window for about 6 days, or
  since the last reading if that is longer); delete the cache folder to start
  afresh. A window's readings go when it
  resets. They sit in the same private folder as the statusline cache below;
  `"history": false` in the config turns this off.
- **Statusline cache.** `pgs statusline` keeps its last printed line (labels,
  percentages, amounts, times; plain and colored) per workspace and config,
  and the Claude plan limits it was given (percentages and times), in
  `$XDG_CACHE_HOME/poolguyswag` (default `~/.cache/poolguyswag`). Nothing else
  from the status line input is stored.
  Files are `0600` in a `0700` folder on macOS and Linux; delete the folder
  to reset.
- **Handoff.** `pgs handoff` prints parts of your uncommitted code, and
  `exec --handoff` sends branch, commit titles and file names to the CLI it
  starts. Nothing is stored. Contents of files that usually hold secrets are
  left out by file name. What was copied or moved from them into another file is only
  masked, and masking is best effort, so read the summary before you paste it.
- **Safe exec.** A dry run by default; with `--yes` the command is spawned
  without a shell. It gets no extra permission to edit files unless you also
  pass `--allow-edits`.

## Contributing

Issues and pull requests are welcome. Before you send a change, run:

```sh
npm test    # node:test, no dependencies, no network, no real CLIs
```

Keep it dependency-free, and keep every sample in this README equal to real
`--demo` output (a test checks that). See [ROADMAP.md](ROADMAP.md) for what is
planned, the [changelog](https://github.com/rockaneroll/poolguyswag/blob/main/CHANGELOG.md)
for what changed, and the
[security policy](https://github.com/rockaneroll/poolguyswag/blob/main/SECURITY.md)
to report a vulnerability.

## Disclaimer

A personal-use tool. It is not affiliated with, endorsed by or supported by
Anthropic, OpenAI, DeepSeek, xAI, Google, Meta or Zed, nor by GitHub, Cursor or
OpenRouter. It only reads your own usage through the tools and keys you already
have; respect each provider's terms of service. Provided as is, with no warranty
of any kind.

## License

[Apache-2.0](LICENSE). Copyright 2026 The poolguyswag Authors.
