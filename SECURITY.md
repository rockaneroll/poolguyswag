# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.2.x   | Yes       |
| 0.1.x   | No        |

## Reporting a vulnerability

Please use the private **Report a vulnerability** advisory form on the
repository's **Security** tab on GitHub.

- Do not open a public issue containing vulnerability details.
- If the form is unavailable, open an issue asking for a private channel,
  without including any details.

## Scope

Reports in these areas are especially welcome:

- Probe handling of the DeepSeek and OpenRouter API keys
- What the probes start and send: `claude`, `codex` and `gh`
- Process spawning in `exec`
- Masking of secrets in output
- Config parsing
- Terminal output (for example escape sequence injection)

## Design summary

- pgs runs locally and has no telemetry.
- pgs makes at most two kinds of request itself, each only when its key is set:
  `api.deepseek.com` (balance, `DEEPSEEK_API_KEY`) and `openrouter.ai` (key
  limit and usage, `OPENROUTER_API_KEY`). The key is sent only in the
  `Authorization` header, and redirects are refused.
- For the other quotas pgs starts your own `claude`, `codex` and `gh` (for
  Copilot). They use their own sign-in and contact their own services. Gemini
  CLI and Cursor are only looked up on `PATH`: reading quota never starts them.
- Commands that pgs starts inherit your environment. `ANTHROPIC_API_KEY` is
  removed when the Claude plan is probed or used by `exec`. A set
  `ANTHROPIC_AUTH_TOKEN` and its `ANTHROPIC_BASE_URL` are removed for the probe only.
- `exec` is a dry run by default. With `--yes`, the command is spawned without
  a shell.
- No task goes to a pay-as-you-go or reserve pool unless you allow it
  (`--allow-payg`, `--allow-reserve`, or the same setting in your config). This
  goes by the pool's kind: a CLI that finds an API key in your environment, such
  as `GEMINI_API_KEY`, may still charge per use.
- Reset credits are never redeemed.
- Masking of secrets is best effort. Please review output before sharing it.

## Response expectations

This project is maintained by volunteers on a best-effort basis. There is no
SLA and no bug bounty. Thank you for helping keep pgs safe.
