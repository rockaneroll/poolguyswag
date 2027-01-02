# Routing rules

How `pgs plan` and `pgs exec` pick a pool. Back to the [README](../README.md).

Applied in order; every decision lists its reasons with the live numbers.

1. **An explicit `--pool <id>` wins**, even when tight; you get warnings, not a
   refusal. (An unknown id, or a pool that rule 3 locks, is an error.)
2. **Unusable pools are skipped**: cannot run the task type, not installed,
   exhausted, or a credit balance below `minCreditBalance`. Pools whose quota
   is unknown go last, with a warning. So does the Claude plan while
   `ANTHROPIC_AUTH_TOKEN` makes `claude` run on something else, even when the
   plan's own limits are used up ([providers](providers.md)).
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
