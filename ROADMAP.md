# Roadmap

poolguyswag answers one question: *which pool should this task burn?*
Everything below is planned, not promised. For what exists today, see the
[README](README.md) and the [changelog](https://github.com/rockaneroll/poolguyswag/blob/main/CHANGELOG.md).

## Next — verifiable execution receipts

Today `exec` trusts the agent's own word that a task succeeded. The plan is a
cross-vendor receipt, so "done" means the same thing on every pool:

- **The runner reruns the tests.** After the agent exits, poolguyswag runs the
  project's test command itself and records the real exit code.
- **Diff hash.** A hash of the working-tree diff the run produced, so a receipt
  is tied to exact changes.
- **Exit codes.** The agent's exit code and the verification exit code, side by
  side.
- **Hash-chained receipts.** Each receipt includes the hash of the previous
  one, so a local log cannot be edited quietly.
- **Verified vs agent-claimed.** Every field is labelled as verified by the
  runner or merely claimed by the agent; the two are never mixed.

## ACP

- **stdio `quota/status` responder.** A tiny JSON-RPC server that answers
  `quota/status` and sends `quota/status_update`, so ACP clients can read the
  snapshot directly. Today pgs only prints the snapshot shape.
- **Track the RFD.** "Quotas and Limits" is a Draft; field names may change and
  this tool will follow them.
- **`Quota exceeded` (-32003) data** for runs that fail on a limit.

## Native live probes

Today pgs reads Claude Code, Codex, GitHub Copilot, DeepSeek and OpenRouter.
Gemini CLI and Cursor are detected, without their quota. Everything else is a
manual pool: you type the balance and expiry into `poolguyswag.config.json`.
The goal is a native, zero-token, read-only probe for each of these, wherever
the tool offers a way to read usage without a model call:

- **xAI / Grok.**
- **Google Gemini CLI and Cursor.**
- **Meta Muse.**
- **More ACP-compatible harnesses**, read through the ACP quota methods once
  agents serve them.

Also planned for manual pools: monthly auto-renewing grants and spend caps.

## Watch mode

- `pgs watch` already refreshes on an interval. Next: say when a window resets
  or a pool crosses a threshold.

## Known gaps

- The budget footer only knows "Burn first"; it has no tip for tight or
  exhausted pools.
- Commands are spawned without a shell, so Windows `.cmd` shims do not start.
- The Claude probe parses the prose of `/usage`, which is not a stable schema.
  When the text changes, the probe reports "unrecognized /usage output" rather
  than guessing.
- The default `deepseek` command template is only an example; point it at the
  DeepSeek-capable CLI you actually use, for example DeepSeek Harness (`dsh`).
  poolguyswag does not start or detect `dsh` itself.
- The package is not on the npm registry yet; it runs with
  `npx github:rockaneroll/poolguyswag` or from a checkout.
