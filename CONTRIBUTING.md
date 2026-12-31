# Contributing to poolguyswag

Thanks for your interest in pgs! Small, focused contributions are very welcome,
written by hand or with a coding agent.

## Pick a task

- [good first issue](https://github.com/rockaneroll/poolguyswag/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22):
  small, and needs no account with any provider.
- [help wanted](https://github.com/rockaneroll/poolguyswag/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22):
  everything that is free to take.

To take one, say so in a comment on the issue or open a draft pull request that
links it. You do not have to wait for an answer.

- Take one issue at a time, and solve one issue per pull request. An issue whose
  pull request is ready for review no longer counts.
- A claim with no visible progress for 7 days is free again. A comment on the
  issue or an open pull request counts as progress.
- `github-actions` answers a plain "I'll take this" by fixed rules: the issue is
  yours, somebody has it, or you are still on another one. When the rules do not
  settle it, it says nothing and leaves the answer to the maintainer.
- When two pull requests solve the same issue, the first complete one with
  passing tests is reviewed first.
- For a new feature that has no issue yet, open the issue first.

## Using a coding agent

Pull requests made with Claude Code, Codex, Copilot, Cursor or any other agent
are welcome. They follow the same rules and get the same review.

- Give the agent the issue and this file. Each issue says what done means.
- You are the author: read the whole diff and run the tests before you open the
  pull request, and be ready to answer questions about it.
- Let it work with `--demo` and the stand-ins in `test/helpers.mjs`. A change
  must not need a real account, and tests never start a real CLI.
- Paste only output that you really got. A claim about a provider's endpoint or
  output format needs a link to its source.
- Remove tokens, email addresses and account names from anything you post.

## Running the tests

```sh
npm test
```

The tests use `node:test` and need no dependencies, no network and no real
CLIs. pgs supports Node 22, 24 and 26. One of them on your machine is enough: the
checks on the pull request run all three.

## Rules

- Stay dependency-free.
- Every source and test file is at most 350 lines (a test checks this).
- Keep the samples in the README and in `docs/` equal to real `--demo` output (a
  test checks this).
- Keep the README short. Options, limits and exact rules belong in `docs/`.
- Add tests with every change, and never remove tests.
- Never call a model in probes. Probes must stay zero-token.
- Keep ACP claims within the Draft, and mark planned features as roadmap.
- Text output must pass through the control-character escaping.
- Docs and output are English only.

## Commits

Keep commits small, with descriptive messages.

## Pull request checklist

- [ ] `npm test` passes
- [ ] No new dependencies
- [ ] Tests added or updated, and none removed
- [ ] All files are at most 350 lines
- [ ] Samples in the README and `docs/` still match `--demo` output
- [ ] Probes make no model calls
- [ ] New text output goes through the control-character escaping
- [ ] No keys or secrets in code, tests or logs
- [ ] CHANGELOG.md updated under `[Unreleased]`

## Review

CodeRabbit, an automated reviewer, may comment on your pull request once it is
ready for review; it skips drafts. Its comments are suggestions: fix what is
right, and reply in a sentence where you disagree. If a pull request that is
ready gets no comments, ask with a comment that says only `@coderabbitai review`.

Checks on a pull request from outside the project start only after its changes
have been read, and again after each new push, so they may take a while to begin.

When the tests pass on a draft, `github-actions` reminds you once to mark it as
ready for review. The reminder is not a review.

A maintainer makes the decision to merge. Once your first pull request is merged,
your avatar joins the row in the README by itself.

A pull request may be closed without a full review when its author has not read
or tested it, when it does not do what its description says, or when it is one of
many opened at once. You are welcome to open a new one that follows this guide.

## More

- See [ROADMAP.md](ROADMAP.md) for planned work.
- See [SECURITY.md](SECURITY.md) to report a vulnerability. Please do not use
  public issues for security reports.
