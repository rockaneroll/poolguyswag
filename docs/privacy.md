# Privacy and security

What pgs requests, starts, prints and keeps. To report a vulnerability, see the [security policy](../SECURITY.md). Back to the [README](../README.md).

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
  except that `ANTHROPIC_API_KEY` is removed for the Claude plan. A set
  `ANTHROPIC_AUTH_TOKEN` and its `ANTHROPIC_BASE_URL` are removed only when that
  plan's limits are read.
- **Claude Code settings.** To tell whether `claude` runs on your plan, pgs looks
  for those last two variables in the `env` block of your Claude Code settings
  (user, project and local). It prints the file's name and the host of the address,
  also to agents over MCP; the token itself is never printed, stored or sent.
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
