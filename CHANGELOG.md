# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `--allow-payg` for `plan` and `exec`, `allowPayg` in the config and
  `allow_payg` in the `pgs_plan` MCP tool: let pay-as-you-go pools be selected.
- `pgs watch`: a live panel with bars, reset countdowns and the current route.
- `pgs statusline`: one line for Claude Code's status bar, served from a
  30-second cache.
- `pgs mcp`: a stdio MCP server with three read-only tools, `pgs_budget`,
  `pgs_plan` and `pgs_pools`.
- Live quota for OpenRouter and GitHub Copilot. Gemini CLI and Cursor are
  detected, without their quota.
- A website with the real router in the browser.
- `pgs statusline` keeps the 5-hour and weekly plan limits Claude Code passes
  to it. When `/usage` returns no plan limits, `budget`, `plan`, `exec`,
  `watch`, `statusline` and `mcp` use them, marked as reported and with their
  age.

### Changed

- Pay-as-you-go pools are locked by default. DeepSeek, OpenRouter and manual
  pools of kind `payg` are still shown, but no task goes to them, not even with
  `--pool`, until you pass `--allow-payg` or set `allowPayg`. Before, `bulk`
  tasks went to DeepSeek first. When every other pool is full, `plan` names the
  locked pool as an option. The "burn first" tips leave locked pools out.
- When no pool has room, `pgs_plan` now also returns the advice: how long to
  wait and what else is possible.
- The pool ids `openrouter`, `copilot`, `gemini` and `cursor` are built in now.
  A config file with a manual pool of that name is rejected: rename the pool.
  Every default route except `image` now ends with these four pools.
- The package describes itself by what it does, and links to its website,
  source and issue tracker.
- The roadmap lists only what is still to come.
- pgs now needs Node.js 22 or newer. Node 20 reached its end of life on
  2026-04-30 and is no longer tested. `.nvmrc` pins Node 26.15.1 for
  development, the version CI also uses.
- `--demo` sample data now shows four pools: Claude Max plan, Codex Plus,
  DeepSeek and Claude API credits. The Opus weekly, Codex credits and Codex
  reset credits sample pools are gone from `--demo` output; reserve-pool
  behaviour is still covered by tests on fixtures.
- New demo GIF in the README: `pgs budget --demo`, then `pgs plan` burning the
  expiring Claude API credits first.
- New website and logo. Every quota window is a swimming lane now: drag its
  water and the real router picks again. The page still loads nothing from other
  servers, and it can be read without JavaScript and with reduced motion.

### Fixed

- When OpenRouter or DeepSeek answers with something that is not JSON, such as
  a proxy's HTML page, pgs says that the request returned invalid JSON. It used
  to show the parser's message, which could quote part of the answer.
- The README, the security policy and the website now name both requests pgs
  makes itself (DeepSeek and OpenRouter) and every CLI it starts, including
  `gh` for Copilot. They used to say DeepSeek was the only one.
- A GitHub Copilot plan with no premium requests is shown as unavailable, not
  as 100% used, and no longer takes the usage slot in `pgs statusline`.
- When Claude Code's `/usage` returns only a session cost summary, the Claude
  probe says that no plan limits were returned and points to
  `claude auth status`, instead of "unrecognized /usage output".
- `pgs mcp --config <path>` uses the given file. It was ignored before, and a
  missing file went unnoticed; now the server stops with an error.
- `pgs mcp --demo` no longer reads config files unless `--config` is given,
  like the other commands.

### Security

- A secret from the environment is masked whole when it contains a status word
  such as `CALM`, or when it starts with another, shorter secret.

## [0.1.1] - 2026-12-14

### Added

- First-run hint when nothing is set up: `budget` lists next steps, and `plan`
  recommends setting up or trying `--demo`.
- README quickstart using `npx` straight from GitHub.
- CHANGELOG, SECURITY, CONTRIBUTING and issue templates.

### Changed

- README hero.

### Security

- Control characters, C1 controls and line/paragraph separators in config
  labels, pool names and messages are now escaped (`\n`, `\t`, `\xHH`,
  `\uHHHH`) in `budget`, `plan` and `exec` text output, so a config file
  cannot inject terminal escape sequences.
- Secret masking runs before escaping, so a credential split by a control
  character is still masked.

## [0.1.0] - 2026-12-14

First release.

### Added

- `budget`, `plan`, `exec` and `skill` commands.
- Live, zero-model-token probes for Claude Code, Codex and DeepSeek.
- Manual pools defined in the config file.
- Routing rules:
  - Expiring credits are used first on the code, review and research routes
    (bulk tasks try DeepSeek first; every route is configurable).
  - When pgs picks the pool, heavy tasks avoid 5-hour windows at 70% or more.
  - Switch pool, not model.
  - Reserve pools are used only with `--allow-reserve` or `allowReserve` in the
    config, and then rank after eligible normal pools and before pools whose quota is unknown.
- ACP Quotas and Limits Draft snapshot via `budget --acp`, and a
  `quota/status_update` notification via `--acp --jsonrpc`.
- JSON output.
- `exec` is a dry run by default.
