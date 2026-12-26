# Contributing to poolguyswag

Thanks for your interest in pgs! Small, focused contributions are very welcome.

## Running the tests

```sh
npm test
```

The tests use `node:test` and need no dependencies, no network and no real
CLIs. Please test on Node 22, 24 and 26.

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

- [ ] `npm test` passes on Node 22, 24 and 26
- [ ] No new dependencies
- [ ] Tests added or updated, and none removed
- [ ] All files are at most 350 lines
- [ ] Samples in the README and `docs/` still match `--demo` output
- [ ] Probes make no model calls
- [ ] New text output goes through the control-character escaping
- [ ] No keys or secrets in code, tests or logs
- [ ] CHANGELOG.md updated under `[Unreleased]`

## More

- See [ROADMAP.md](ROADMAP.md) for planned work.
- See [SECURITY.md](SECURITY.md) to report a vulnerability. Please do not use
  public issues for security reports.
