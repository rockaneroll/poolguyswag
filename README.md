<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/rockaneroll/poolguyswag/main/docs/assets/logo-dark.svg">
  <img src="https://raw.githubusercontent.com/rockaneroll/poolguyswag/main/docs/assets/logo-light.svg" alt="pgs logo: the letters pgs with a round p cut by a waterline, above the name poolguyswag" width="360">
</picture>

<h1>poolguyswag</h1>

**See what is left in your coding-agent plans, and send each task to the right
native CLI. No proxy. No config hacks.**

[![npm version](https://img.shields.io/npm/v/poolguyswag?color=cb3837)](https://www.npmjs.com/package/poolguyswag)
[![npm downloads](https://img.shields.io/npm/dm/poolguyswag?color=cb3837)](https://www.npmjs.com/package/poolguyswag)
[![test](https://github.com/rockaneroll/poolguyswag/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/rockaneroll/poolguyswag/actions/workflows/test.yml)
![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D_22-339933)
![Zero Dependencies](https://img.shields.io/badge/Zero-Dependencies-2ea44f)
[![Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue)](LICENSE)
[![ACP Quota Draft](https://img.shields.io/badge/ACP-Quota_Draft-8A2BE2)](https://agentclientprotocol.com/rfds/quotas-and-limits)

[Website](https://rockaneroll.github.io/poolguyswag/) ·
[Quickstart](#quickstart) ·
[Providers](#providers) ·
[Routing](#how-it-picks-a-pool) ·
[Commands](#commands) ·
[Privacy](#privacy--security) ·
[Docs](#documentation)

</div>

<p align="center"><img src="https://raw.githubusercontent.com/rockaneroll/poolguyswag/main/docs/assets/demo.gif" alt="Terminal demo on sample data: pgs budget --demo lists four pools (Claude Max plan, Codex Plus, DeepSeek and Claude API credits) with usage and time left, then pgs plan --demo --show-task picks the expiring Claude API credits first and prints the claude -p command to run" width="900"></p>

People who code with agents often pay for several plans at once. Each has its own
5-hour, weekly or monthly limit, credits quietly expire, and pay-as-you-go
balances cost money. `pgs` puts them in one table and tells you which one should
take the next task, and why.

- **Not a proxy or a gateway.** `pgs` starts the native CLI, which signs in and
  talks to its provider itself, and it changes no agent settings.
- **Checking is not a model call.** It asks the CLIs and services for their usage
  numbers and sends no prompt to a model.
- **Expiring credits first.** Credits that lapse within 14 days normally go before
  plans that renew.
- **Pay as you go stays locked** until you allow it.
- **Another pool, never a weaker model.** When a pool has no room, `pgs` names
  another one or tells you to wait.

## Quickstart

```bash
# Every pool in one view, on demo data, nothing to install
npx poolguyswag budget --demo
# Ask which pool should take a complex task
npx poolguyswag plan --demo "refactor auth across 40 files" --complexity complex
# Install it, then see your own pools
npm install -g poolguyswag
pgs budget
```

`budget --demo` prints this. The numbers are samples: nothing is probed and
nothing is run.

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

`TIGHT` means 85% used, 70% of a window of 5 hours or less, or a balance that is
almost gone. A value the provider
did not report is shown as `—`, never as 0. `UNKNOWN` means there is no reading,
and the row says why, such as not installed or not configured. All badges are in the
[command reference](https://github.com/rockaneroll/poolguyswag/blob/main/docs/commands.md#budget).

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

## Providers

| Provider | What is read | Through |
| --- | --- | --- |
| Claude Code | 5-hour and weekly windows, weekly caps per model | your `claude` CLI |
| Codex | rate-limit windows, credit balance, reset credits | your `codex` CLI |
| GitHub Copilot | AI credits (or premium requests) used and left | your `gh` CLI, from an internal endpoint that may change |
| DeepSeek | account balance | its API, with `DEEPSEEK_API_KEY` |
| OpenRouter | limit and usage of the key | its API, with `OPENROUTER_API_KEY` |
| Gemini CLI, Cursor | detected only, no quota | `PATH` and key variables |

Everything else is declared by hand in `poolguyswag.config.json`, also API credits
with an end date, such as the Claude API credits in the demo. `pgs` shows the numbers
you typed and does not update them. Details: [providers](https://github.com/rockaneroll/poolguyswag/blob/main/docs/providers.md) and
[configuration](https://github.com/rockaneroll/poolguyswag/blob/main/docs/configuration.md).

## How it picks a pool

1. A pool you name with `--pool` wins, even when it is tight.
2. Pools that are used up, not installed or not fit for the task type are skipped.
   Pools whose quota is unknown, such as Gemini CLI, go last, with a warning.
3. Pay-as-you-go pools and reserve credits stay locked, also for `--pool`, until
   you pass `--allow-payg` or `--allow-reserve` or allow them in the config.
4. A heavy task (`complex` or `bulk`) avoids a 5-hour window that is 70% used or
   more.
5. Credits that expire within 14 days normally go first. A complex task goes to
   them first only when they are Claude or Codex credits, or when you mark the
   pool as fit.
6. Then comes the order set for the task type.
7. When no pool is left, the answer is to wait, not to use a weaker model.

`pgs` cannot see how a CLI bills you: an API key in your environment, such as
`GEMINI_API_KEY`, may make that CLI charge per use. Exact rules and default
orders: [routing](https://github.com/rockaneroll/poolguyswag/blob/main/docs/routing.md).

## Commands

| Command | What it does |
| --- | --- |
| `pgs budget` | Shows every pool: used, left, reset or expiry, and pace. `--json` and `--acp` print JSON. |
| `pgs plan "<task>"` | Names the pool for a task and says why. Never runs the task. |
| `pgs exec "<task>"` | The same choice as a dry run. `--yes` starts the native CLI; `--allow-edits` lets it change files, and [can allow more than edits](https://github.com/rockaneroll/poolguyswag/blob/main/docs/commands.md#exec). |
| `pgs handoff "<note>"` | Sums up unfinished work in a git repository, for the next agent. |
| `pgs watch` | A live panel with bars and countdowns. |
| `pgs completion` | Prints a tab completion script for Bash, Zsh or Fish. |
| `pgs statusline` | One cached line for Claude Code's status bar. |
| `pgs mcp` | A read-only MCP server, so that an agent can ask for the budget or a plan. |
| `pgs acp` | Answers `quota/status` over stdio (ACP Draft). |
| `pgs skill` | Prints or installs a skill that tells an agent to ask `pgs` before heavy work. |

`pgs` is short for `poolguyswag`. `pgs help <command>` lists the options; the
[command reference](https://github.com/rockaneroll/poolguyswag/blob/main/docs/commands.md) has examples and limits.

### Let your agent ask pgs

Install `pgs` first: these call it by name.

```sh
claude mcp add pgs -- pgs mcp     # Claude Code, over MCP
codex mcp add pgs -- pgs mcp      # Codex, over MCP
pgs skill --install claude        # or as a skill; also: codex
```

None of the MCP tools runs a task.

## Privacy & Security

- **No telemetry and no account.** `pgs` makes at most two kinds of request itself:
  `api.deepseek.com` when `DEEPSEEK_API_KEY` is set, and `openrouter.ai` when
  `OPENROUTER_API_KEY` is set.
- **Your CLIs do the rest.** It starts your own `claude`, `codex` and `gh`, which
  use their own sign-in and talk to their own services.
- **Dry run by default.** Without `--yes`, `exec` starts no task. Reset credits are
  never redeemed.
- **Little is kept.** Quota readings and the last status line stay in a private
  cache folder on your machine.
- **Masking is best effort.** Task text is hidden unless you pass `--show-task`, but
  do not put secrets in it, and read a handoff before you paste it.

What is requested, printed and stored, in full: [privacy](https://github.com/rockaneroll/poolguyswag/blob/main/docs/privacy.md).

## Documentation

| Page | What is in it |
| --- | --- |
| [Commands](https://github.com/rockaneroll/poolguyswag/blob/main/docs/commands.md) | every command, its options and sample output |
| [Providers](https://github.com/rockaneroll/poolguyswag/blob/main/docs/providers.md) | how each quota is read, and pools you declare |
| [Routing](https://github.com/rockaneroll/poolguyswag/blob/main/docs/routing.md) | the exact rules and default orders |
| [Configuration](https://github.com/rockaneroll/poolguyswag/blob/main/docs/configuration.md) | the config file, with an example |
| [ACP snapshot](https://github.com/rockaneroll/poolguyswag/blob/main/docs/acp.md) | the JSON in the shape of the Agent Client Protocol draft |
| [Privacy](https://github.com/rockaneroll/poolguyswag/blob/main/docs/privacy.md) | requests, output and stored files |
| [Changelog](https://github.com/rockaneroll/poolguyswag/blob/main/CHANGELOG.md) · [Roadmap](ROADMAP.md) | what changed, and what is planned |

`pgs budget --acp` and `pgs acp` follow the ACP proposal
[Quotas and Limits](https://agentclientprotocol.com/rfds/quotas-and-limits), which
is a **Draft and unstable**. `pgs` is not an ACP agent. It reads quotas without starting a session.

## Contributing

Pick an [open task](https://github.com/rockaneroll/poolguyswag/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22):
each one says what done means. Pull requests made with a coding agent are welcome
too. Run `npm test` before you send one. See
[CONTRIBUTING.md](https://github.com/rockaneroll/poolguyswag/blob/main/CONTRIBUTING.md), and the
[security policy](https://github.com/rockaneroll/poolguyswag/blob/main/SECURITY.md) to report a vulnerability.

<a href="https://github.com/rockaneroll/poolguyswag/graphs/contributors"><img src="https://rockaneroll.github.io/poolguyswag/contributors.svg" alt="Avatars of the people whose pull requests are part of pgs"></a>

## Disclaimer

A personal-use tool. It is not affiliated with, endorsed by or supported by
Anthropic, OpenAI, DeepSeek, xAI, Google, Meta or Zed, nor by GitHub, Cursor or
OpenRouter. It only reads your own usage through the tools and keys you already
have; respect each provider's terms of service. Provided as is, with no warranty
of any kind.

## License

[Apache-2.0](LICENSE). Copyright 2026 The poolguyswag Authors.
