/**
 * Does `claude` run on something other than the plan you signed in to?
 *
 * With ANTHROPIC_AUTH_TOKEN set, Claude Code sends that token instead of using
 * its own sign-in, usually to a gateway named by ANTHROPIC_BASE_URL. Both can
 * come from the environment or from the `env` block of a Claude Code settings
 * file, which wins over the environment. A custom address alone changes
 * nothing here: the sign-in is still used.
 *
 * Only these two variables are looked at. The token is checked for being set;
 * its value is never returned, and of the address only the host is.
 */
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const CLAUDE_TOKEN = 'ANTHROPIC_AUTH_TOKEN';
export const CLAUDE_BASE_URL = 'ANTHROPIC_BASE_URL';

/** Far above any real settings file. */
const MAX_SETTINGS_BYTES = 1024 * 1024;
/** The longest name DNS allows. */
const MAX_HOST_CHARS = 253;

function settingsEnv(file) {
  try {
    // A project can link this name to a device such as /dev/zero, and reading that never ends.
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > MAX_SETTINGS_BYTES) return {};
    const env = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))?.env;
    return env && typeof env === 'object' ? env : {};
  } catch {
    return {}; // missing, unreadable or not JSON: nothing we can say
  }
}

function hostOf(value) {
  try {
    const { protocol, hostname, host } = new URL(value);
    return /^https?:$/.test(protocol) && hostname.length <= MAX_HOST_CHARS ? host : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @param {{ env?: object, cwd?: string, home?: string }} [where]
 * @returns {{ from: string, host?: string }|null} Where the token is set and
 *          the host that gets it, or null when claude uses its own sign-in.
 */
export function readClaudeToken({ env = process.env, cwd = process.cwd(), home = homedir() } = {}) {
  const userDir = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const userName = env.CLAUDE_CONFIG_DIR ? '$CLAUDE_CONFIG_DIR/settings.json' : '~/.claude/settings.json';
  const places = [
    ['.claude/settings.local.json', settingsEnv(join(cwd, '.claude', 'settings.local.json'))],
    ['.claude/settings.json', settingsEnv(join(cwd, '.claude', 'settings.json'))],
    [userName, settingsEnv(join(userDir, 'settings.json'))],
    ['your environment', env],
  ];
  const find = (name) => places.find(([, vars]) => typeof vars[name] === 'string');
  const token = find(CLAUDE_TOKEN);
  if (!token || token[1][CLAUDE_TOKEN].trim() === '') return null;
  const host = hostOf(find(CLAUDE_BASE_URL)?.[1][CLAUDE_BASE_URL]);
  return { from: token[0], ...(host ? { host } : {}) };
}

/** One sentence for the table, the plan and the agent. Names the variable, never its value. */
export const offPlanText = ({ from, host }) =>
  `claude runs on ${CLAUDE_TOKEN} from ${from}${host ? ` and sends tasks to ${host}` : ''}, not on this plan's sign-in`;
