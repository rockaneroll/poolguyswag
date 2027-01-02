# Providers

What pgs reads from each provider, how it reads it, and how to declare a pool that it cannot read. Back to the [README](../README.md).

From reading to running:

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

The rules are on the [routing](routing.md) page.

**Built-in live probes.** Zero model tokens, read-only.

| Provider | Harness | What is read | How it is read |
| --- | --- | --- | --- |
| Anthropic | Claude Code CLI | Plan 5-hour and weekly windows, plus one pool per model with its own weekly cap | `claude -p "/usage" --output-format json --no-session-persistence`, a local slash command. Its prose (for example "Current session: 5% used · resets 3pm") is parsed. |
| OpenAI | Codex CLI | Primary and secondary windows, the credit balance, emergency reset credits | `codex app-server` over stdio JSON-RPC: `initialize`, then one `account/rateLimits/read`. No other method is ever sent, so a reset credit cannot be redeemed. |
| DeepSeek | DeepSeek Harness (dsh) | Account balance, per currency | One `GET https://api.deepseek.com/user/balance` with `DEEPSEEK_API_KEY`. Without the key the pool is "not configured" and no request is made. |
| OpenRouter | `aider` (example command) | Key limit, usage and what is left, in USD | One `GET https://openrouter.ai/api/v1/key` with `OPENROUTER_API_KEY`. Without the key no request is made. |
| GitHub Copilot | Copilot CLI | AI credits used and left; premium requests on yearly plans still billed that way | `gh api /copilot_internal/user`, with the GitHub CLI's own sign-in. This is an internal GitHub endpoint and may change. |
| Google, Cursor | Gemini CLI, Cursor CLI | Nothing: detection only, no quota | Looks for `gemini`, `cursor` or `agent` on `PATH`, and for `GEMINI_API_KEY` or `CURSOR_API_KEY` being set. Nothing is started and no request is made. |

- Probes run in parallel, each under a timeout (15 s by default). A probe that
  fails shows up as `UNKNOWN` with a short reason; it never breaks the others.
- On ChatGPT plans where Codex and ChatGPT share one allowance, work in ChatGPT
  also uses up the windows shown for Codex.
- A CLI that is not on your `PATH` is shown as "not installed" and skipped.
- The `/usage` text is not a stable format. If it changes, the probe reports
  "unrecognized /usage output" instead of guessing. If Claude Code returns only
  its session cost, the probe says that no plan limits were returned.
- When `ANTHROPIC_AUTH_TOKEN` is set, in your environment or in the `env` block of
  a Claude Code settings file, `claude` uses that token instead of your sign-in,
  often with a gateway at `ANTHROPIC_BASE_URL`. pgs then asks `/usage` without your
  settings files and without the two variables, so you still see the limits of the
  plan you signed in to. It warns that tasks given to `claude` do not run on that
  sign-in, and [routing](routing.md) uses the plan last. pgs cannot see what the
  gateway does with a task. Managed settings, `apiKeyHelper` and cloud providers
  such as Bedrock are not checked, and a pool you declare yourself that runs
  `claude`, such as API credits, gets no warning. `pgs statusline` shows none either.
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

**Configurable today (manual pools).** Declared in [`poolguyswag.config.json`](configuration.md)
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
Muse, and more ACP-compatible harnesses. Not implemented yet; see [ROADMAP.md](../ROADMAP.md).
