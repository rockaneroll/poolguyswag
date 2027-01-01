/**
 * Per-command help pages, shown by `poolguyswag <command> --help` and
 * `poolguyswag help <command>`. The general page lives in cli.mjs.
 */
import { NAME } from './version.mjs';

const DATA = `  --demo               built-in sample data: probes nothing, runs nothing
  --config <path>      config file (default: ./poolguyswag.config.json, then
                       ~/.config/poolguyswag/config.json)
  --no-color           plain output (also NO_COLOR, or when not a terminal)`;

const ROUTING = `  --type <code|review|research|bulk|image>   task type (default: code)
  --complexity <complex|normal>              default: normal; complex = heavy
  --pool <id>          use this pool, even when tight; a pay-as-you-go or
                       reserve pool also needs its --allow flag
  --allow-payg         let pay-as-you-go pools be selected (this spends money)
  --allow-reserve      let emergency reserve credits be selected
  --allow-edits        let the built-in claude, codex, gemini or copilot
                       command change files without asking
  --handoff            add a summary of the unfinished work in this folder to
                       the task (see: ${NAME} handoff --help)
  --json               print the decision as JSON
  --show-task          print the task text and command arguments (masked,
                       best effort)`;

export const COMMAND_HELP = Object.freeze({
  budget: `Usage: ${NAME} budget [--pool <id>] [--json | --acp] [options]

Show every pool: what is used, what is left, when it resets or expires, and how
fast each window is being used (from earlier readings kept in the cache folder;
"history": false in the config turns that off). Reading usage costs zero model
tokens.

Options
  --pool <id>          show only this pool (all enabled probes still run)
  --json               normalized pools with their status badge
  --acp                ACP "Quotas and Limits" snapshot (Draft, unstable)
  --jsonrpc            with --acp: wrap all pools in a quota/status_update
                       notification (cannot be used with --pool)
  --show-task          with --json: include command templates (masked)
${DATA}

Example: ${NAME} budget --demo
`,
  plan: `Usage: ${NAME} plan "<task>" [options]

Pick the pool for a task and explain why. Nothing is executed.
Exit code 3 means no pool has room; the output says how long to wait. It warns
when the chosen pool would be full within 5 hours at the present pace.

Options
${ROUTING}
${DATA}

Example: ${NAME} plan "refactor the auth module" --complexity complex --demo
`,
  exec: `Usage: ${NAME} exec "<task>" [options] [--dry-run] [--yes] [--expect <id>]
       [--trust-project-config]

Plan, then run the chosen command. A dry run unless --yes is given; with
--yes the exit code is the one of the command that ran.

Options
  -y, --yes            really run the command (never with --demo)
  -n, --dry-run        print the plan and the command, run nothing
  --expect <id>        refuse to run unless the plan chooses this pool
  --trust-project-config
                       allow --yes to run a command from a project-local
                       config (./poolguyswag.config.json)
${ROUTING}
${DATA}

Example: ${NAME} exec "fix the flaky test" --type code --yes
`,
  handoff: `Usage: ${NAME} handoff ["<note>"]

Sum up the unfinished work in this folder for the next coding agent: branch,
latest commits, changed files and the diff of files changed in place, as
Markdown. It only runs git commands that read. ${NAME} cannot read the
conversation of the agent that worked before, nor which files it read: say in
the note what is done, what is left and what did not work.

Files that usually hold secrets (.env, *.pem, "credentials" and the like) are
listed by name only. Masking of keys in other files is best effort: read the
summary before you paste it anywhere.

plan and exec take --handoff to add the summary, without the diff, to a task.

A note that starts with a dash goes after --: ${NAME} handoff -- "- login works"

Example: ${NAME} handoff "login works; the logout test still fails" | pbcopy
`,
  watch: `Usage: ${NAME} watch [--interval <s>] [--pool <id>] [options]

A live panel with bars, resets and the route. Countdowns tick every second.
Press r to refresh and restart the interval. It is ignored during a refresh
and for 5s afterwards. Press q or Ctrl-C to quit and restore the terminal.
When stdout is not a terminal, watch prints one frame and exits.

Options
  --interval <s>       5s to 3600s (also 30s, 2m); default 60s
  --bell               ring once per window reset or badge change (off by default)
  --type <code|review|research|bulk|image>   route shown (default: code)
  --complexity <complex|normal>              route shown (default: normal)
  --pool <id>          show only this pool; the route still uses all pools
${DATA}

Example: ${NAME} watch --demo
`,
  statusline: `Usage: ${NAME} statusline [--demo] [options]

Print one line for Claude Code's status bar: route, tightest pool used / left,
reset. It serves a 30s cache in your cache dir and refreshes it in the
background, so it never waits on a probe. The plan limits Claude Code passes in
are kept there too, for when /usage returns none.

Options
  --demo               built-in sample data: probes nothing, uses no cache
  --config <path>      config file (default: ./poolguyswag.config.json, then
                       ~/.config/poolguyswag/config.json)
  --no-color           plain output (also NO_COLOR, or TERM=dumb)

Setup: add this to ~/.claude/settings.json
  {
    "statusLine": { "type": "command", "command": "pgs statusline", "padding": 0 }
  }

Example: ${NAME} statusline --demo
`,
  skill: `Usage: ${NAME} skill --print
       ${NAME} skill --install <claude|codex> [--dest <dir>] [--force]

Print the agent skill (SKILL.md), or install it for Claude Code or Codex.

Options
  --print              write SKILL.md to stdout
  --install <target>   claude: ~/.claude/skills/${NAME}/SKILL.md
                       codex:  ~/.codex/skills/${NAME}/SKILL.md
  --dest <dir>         install to <dir>/SKILL.md instead
  --force              overwrite an existing, different SKILL.md
`,
  completion: `Usage: ${NAME} completion bash|zsh|fish

Print a completion script for pgs and poolguyswag. No startup files are edited.
Load it in the current session with one of these commands:

  bash: eval "$(pgs completion bash)"
  zsh:  source <(pgs completion zsh)  (after compinit)
  fish: pgs completion fish | source
`,
  acp: `Usage: ${NAME} acp [--demo] [--config <path>]

Answer initialize and quota/status over stdio using the ACP Quotas and
Limits Draft. One JSON-RPC request per line. No sessions or pushed updates.

  --demo               use sample data without probing providers
  --config <path>      config file for the same pools as budget

Example: ${NAME} acp --demo
`,
  mcp: `Usage: ${NAME} mcp [--demo] [--config <path>]

Run a zero-dependency MCP server on stdio (JSON-RPC 2.0 over stdin/stdout).
It exposes three read-only tools: pgs_budget, pgs_plan and pgs_pools. Like
budget, they keep quota readings in the cache folder (config: "history").

Options
  --demo               built-in sample data by default: probes nothing
  --config <path>      config file (default: ./poolguyswag.config.json, then
                       ~/.config/poolguyswag/config.json)

Example: ${NAME} mcp --demo
`,
});

/** The help page for `topic`, or `general` when there is no page for it. */
export function helpFor(topic, general) {
  return typeof topic === 'string' && Object.hasOwn(COMMAND_HELP, topic) ? COMMAND_HELP[topic] : general;
}
