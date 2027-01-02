# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Configuration rejects named pipes and other non-regular files instead of
  waiting for input; symbolic links to regular configuration files still work.

- `pgs budget` no longer cuts digits off a large balance in the `LEFT` column.
  An amount that is too long loses its unit, then its decimals, and then
  becomes compact, always rounded down: `$12,345`, `$1.2M`, `IDR 150K`. A pool
  with one meter names the unit under `METER`, for example `credits` for Copilot.

## [0.2.5] - 2027-01-02

New commands `pgs acp` and `pgs completion`, more in `pgs watch`, and limits of a
Claude plan that are also read when a token is set.

### Added

- `pgs acp` answers `initialize` and `quota/status` over stdio using the
  Quotas and Limits Draft. Try it with `--demo` to skip provider probes.
- `pgs mcp` negotiates the protocol version with the client. It now supports
  `2025-06-18` and `2025-11-25` alongside `2024-11-05`.
- MCP clients can now see a short title and a read-only hint for each of the
  three tools in `tools/list`.
- The three MCP tools share a provider reading for 30 seconds, so a plan
  requested just after a budget check needs no second round of probes.
- `pgs mcp` tells agents, in the `instructions` of its `initialize` answer, to
  check the quota once before they hand a large task to a coding agent.
- pgs says so when `ANTHROPIC_AUTH_TOKEN`, from your environment or a Claude Code
  settings file, makes `claude` run on something other than your plan. `plan`
  then uses the Claude plan only as a last resort.
- `pgs watch` shows the last three window resets and badge changes with the
  time. Add `--bell` to ring once per change.
- `pgs completion bash|zsh|fish` prints tab completions for both `pgs` and
  `poolguyswag`.
- In `pgs watch`, press `r` to refresh immediately and restart the interval.
- Manual pools can renew monthly. Set `balanceAsOf` with each balance so a
  previous month's reading is never used for a new grant.
- `pgs budget` names a tight pool or the first exhausted pool to have room
  again, with a countdown when the reset time is known.
- `pgs budget --pool <id>` shows one pool in the table, JSON or ACP snapshot.
- `pgs watch --pool <id>` shows the bars of one pool only; the route line
  still considers all pools, and reset/badge lines and `--bell` cover only
  the selected pool.
- The README shows the npm downloads of the last month, as a badge.
- The contributing guide says how to take an open task and how to work with a
  coding agent, and there is a template for pull requests.
- Settings for CodeRabbit, an automated reviewer that comments on pull requests.
- The contributing guide says when the checks on an outside pull request start, and
  when a pull request may be closed without a full review.
- The README shows the avatars of the people whose pull requests were merged. The
  row is drawn anew after every merge.
- Two automatic replies on GitHub, by fixed rules: one confirms or declines a claim
  on an open task, one reminds the author of a draft whose tests pass.

### Fixed

- GitHub Copilot usage is shown in AI credits when GitHub bills the account that
  way. Before, credits were labelled as premium requests.
- The limits of your Claude plan are also read when `ANTHROPIC_AUTH_TOKEN` points
  `claude` at a gateway. Before, the probe failed with "no plan limits".
- The test suite also works with Windows paths, Git for Windows and CRLF checkouts.
- `pgs watch` keeps the route visible in short terminals and shows how many
  pools are hidden as the terminal is resized.

## [0.2.4] - 2026-12-26

The commands work as in 0.2.3. This release brings the short README to npm.

### Added

- The website has a section on the npm package: the version, and the commands to
  try, install, check, update and remove it, each with a copy button.
- The website answers seven common questions, and gives search engines and
  assistants the same facts as structured data, `llms.txt`, `sitemap.xml` and
  `robots.txt`.

### Changed

- The website has a shorter title and description that name the tools pgs reads.
- The README is short. The full reference is now in `docs/`: commands, providers,
  routing, configuration, the ACP snapshot and privacy.

## [0.2.3] - 2026-12-26

### Added

- The website shows the pace of a quota window, `pgs handoff` and
  `--allow-edits`.
- The website links to the npm package and the latest release, and says what pgs
  keeps on your machine.

### Changed

- The website is more exact about limits: pgs cannot see how a CLI bills you,
  `--allow-edits` can allow more than edits, and masking in a handoff is best
  effort.
- The README says that a CLI installed as a `.cmd` file does not start on Windows,
  and links to the changelog and the security policy.
- The README has a section on installing, updating and removing the npm package,
  and its examples run the installed command. Its diagram is plain text, because
  npm shows a Mermaid diagram as code.
- The website says how to update pgs and links to the npm package where it
  explains the install.

### Security

- `pgs handoff` lists copies of files that usually hold secrets by name only
  when the copy has a usual mark: `auth.json.1`, `auth (copy).json`,
  `auth.bak.json`, `#auth.json#`, and also `kubeconfig.prod`. Before, a change in
  one of them was part of the diff, with only the secrets pgs recognised masked.

## [0.2.2] - 2026-12-25

### Security

- With `--show-task`, the command line that `plan` and `exec` print hides
  secrets as well as the task text does. Before, a secret in single quotes, such
  as `password='...'`, or one with a single quote in it was masked in the task
  but readable in the command line, also in the `command` field of `--json`.
  Without `--show-task` neither is printed.
- `argv` in `--json --show-task` hides a secret that a command template splits
  into several arguments, such as `Bearer <token>`.
- A password is hidden in every output when it follows a second name, as in
  `secret: password: ...`, and to its end when a quote comes after its first 8
  characters, as in `password='horse-battery'\''s...'`. Before, some of this was
  readable, mostly in `--json` and `pgs mcp`.
- A task with several lines hides the same in the command line and in `--json` as
  in the printed task.
- `pgs handoff` hides a known secret with several short lines in the note, and a
  secret in a git error that is cut to 200 characters.
- `pgs_budget` in `pgs mcp` hides a secret in a pool URL when it has characters
  that a URL encodes, such as `{`.

### Fixed

- Quotes around a hidden value stay, so a masked command line keeps its quotes in
  pairs.

## [0.2.1] - 2026-12-25

### Changed

- The README and the website install pgs from npm instead of from GitHub.

### Security

- `pgs handoff` lists more files by name only, because they usually hold
  secrets: `.dev.vars`, `auth.json`, `kubeconfig`, `local.settings.json`,
  `_netrc`, `.s3cfg`, `.boto`, `.my.cnf`, `.mylogin.cnf`, `.databrickscfg`,
  `.terraformrc`, `terraform.rc`, `key.properties`, `keystore.properties`,
  `signing.properties`, `wp-config.php`, SSH host keys and service account
  files. Before, a change in one of them was part of the diff, with only the
  secrets pgs recognised masked.

## [0.2.0] - 2026-12-25

### Added

- `--allow-payg` for `plan` and `exec`, `allowPayg` in the config and
  `allow_payg` in the `pgs_plan` MCP tool: let pay-as-you-go pools be selected.
- `--allow-edits` for `plan` and `exec`: adds the CLI's own option for editing
  files to the built-in `claude`, `codex`, `gemini` and `copilot` commands.
  Without it, `exec` says that a one-shot run may refuse to edit files. Nothing
  is allowed by default.
- `pgs handoff ["<note>"]`: sums up the unfinished work in a git folder (branch,
  latest commits, changed files, diff of files changed in place) for the next
  agent. Files that usually hold secrets are listed by name only. With
  `--handoff`, `plan` and `exec` add the summary, without the diff, to the task.
  The agent skill explains it; `pgs skill --install <agent> --force` updates an
  installed copy.
- Pace: `budget` says how fast each quota window is being used, and whether it
  would be full before it resets. `plan` and `exec` warn when the chosen pool
  would be full within 5 hours. The choice itself does not change. Earlier
  readings are kept on your machine; `"history": false` turns that off.
- `complexTasks` on a manual pool: says whether it is strong enough for complex
  tasks. `false` keeps them away from it.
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
- Expiring credits go first only within `expiringWithinDays` of their end date
  (14 by default). Until then they wait behind the plans. Before, any end date,
  however far, put them first.
- A complex task goes to the plans before expiring credits, unless those run on
  Claude Code or Codex, or are marked `"complexTasks": true`.
- Pools that the route does not name are ordered by kind: plans, then prepaid
  credits, then pay as you go. Before, the least used one came first. Pools
  close to their end date still go first. Among pools whose quota is unknown,
  the route decides too.
- The pool ids `openrouter`, `copilot`, `gemini` and `cursor` are built in now.
  A config file with a manual pool of that name is rejected: rename the pool.
  Every default route except `image` now ends with these four pools.
- The package describes itself by what it does, and links to its website,
  source and issue tracker.
- The roadmap lists only what is still to come.
- The agent skill works from an installed package as well as from a checkout.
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
- When Claude Code's `/usage` returns only a session cost summary, the Claude
  probe says that no plan limits were returned and points to
  `claude auth status`, instead of "unrecognized /usage output".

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
