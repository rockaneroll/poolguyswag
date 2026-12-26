/**
 * Redaction helpers. Anything that comes from outside the process (stderr of
 * a CLI, an HTTP error, an exception message, a config value echoed in an
 * error) passes through here before it can reach the terminal or JSON output.
 *
 * What gets masked:
 *   - explicit secret values the caller knows about (e.g. an API key from env)
 *   - "Bearer …" / "Basic …" credentials
 *   - key-like tokens that start with "sk-"
 *   - NAME=value / "name": value pairs whose name looks secret (api_key, token…)
 *   - email addresses
 *   - the user's home directory (collapsed to "~")
 */
import { homedir } from 'node:os';
import { STATUSES } from './model.mjs';

export const REDACTED = '<redacted>';
export const REDACTED_EMAIL = '<redacted-email>';

// No `i` flag: the Basic lookahead must tell lowercase prose from base64, so the scheme words spell out both cases.
const AUTH_SCHEME_RE =
  /\b([Bb][Ee][Aa][Rr][Ee][Rr]|[Bb][Aa][Ss][Ii][Cc](?=\s+[a-z]*[A-Z0-9._~+/=-]))\s+[A-Za-z0-9._~+/=-]{4,}/g;
const SK_TOKEN_RE = /\bsk-[A-Za-z0-9_-]{6,}/g;
/** GitHub tokens, Slack tokens, AWS access key ids and Google API keys. */
const VENDOR_TOKEN_RE =
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[bpas]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}\b|AIza[\w-]{35})/g;
// The name is looked at once and then taken whole, so a long run of secret-like words stays cheap.
// Quotes around the value go with it, but only as a pair: a single one may belong to the shell command around it.
// The value goes on until the word ends, through any quotes inside it, as in secret: password='...'.
const ASSIGNMENT_RE =
  /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*(?:api[_-]?key|token|secret|password))([A-Za-z0-9_-]+)["']?(\s*[=:]\s*)(?:(["'])[^\s"',;]{8,}\3(?:\w[^\s"',;]*(?:["']+[^\s"',;]+)*)?|(["']?)[^\s"',;]{8,}(?:["']+[^\s"',;]+)*)(?:(?<=\b(?:bearer|basic))\s+[A-Za-z0-9._~+/=-]{4,})?/gi;
// Also matches a word without an address, which stays as it is: each word is then read only once.
const EMAIL_RE = /[A-Za-z0-9._%+-]+(@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)?/g;
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
const SECRET_NAME_RE = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;

/** Secrets shorter than this are not masked literally: too many false hits. */
const MIN_SECRET_LENGTH = 6;
/** Lines of a secret with several lines are masked on their own from this length on. */
const MIN_SECRET_LINE = 16;

function safeHome() {
  try {
    return homedir();
  } catch {
    return '';
  }
}

/**
 * Mask the given literal values wherever they appear, also across several lines.
 * @param {unknown} text
 * @param {unknown[]} [secrets]
 * @returns {string}
 */
export function hideSecrets(text, secrets = []) {
  let out = String(text ?? '');
  // Longest first, so a secret that contains a shorter secret is masked whole.
  secrets = (Array.isArray(secrets) ? secrets : []).filter((s) => typeof s === 'string').slice().sort((a, b) => b.length - a.length);
  const statusWords = Object.values(STATUSES).filter(
    (word) => typeof word === 'string' && word.length > 0,
  );
  if (statusWords.length > 0) {
    const statusPattern = new RegExp(
      `(?<![A-Za-z0-9_])(?:${statusWords.join('|')})(?![A-Za-z0-9_])`,
      'g',
    );
    // A secret that contains a standalone status word would be split by the placeholders below, so mask it first.
    for (const secret of secrets) {
      if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH || statusWords.includes(secret)) continue;
      if (statusWords.some((word) => secret.includes(word))) out = out.split(secret).join(REDACTED);
    }
    out = out.replace(statusPattern, (word) => `\uE000${statusWords.indexOf(word)}\uE000`);
  }
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH) {
      out = out.split(secret).join(REDACTED);
    }
  }
  out = out.replace(/\uE000(\d+)\uE000/g, (match, index) => statusWords[Number(index)] ?? match);
  return out;
}

/**
 * Mask secrets and personal data in a piece of text.
 * @param {unknown} text
 * @param {{ secrets?: unknown[], home?: string }} [options]
 *        `secrets`: literal values to mask wherever they appear.
 *        `home`: directory to collapse to "~" (defaults to the OS home dir).
 * @returns {string}
 */
export function redact(text, { secrets = [], home = safeHome() } = {}) {
  let out = hideSecrets(text, secrets);
  out = out
    .replace(ASSIGNMENT_RE, `$1$2$4${REDACTED}`) // first: the others could take the name and leave the value
    .replace(AUTH_SCHEME_RE, `$1 ${REDACTED}`)
    .replace(SK_TOKEN_RE, REDACTED)
    .replace(VENDOR_TOKEN_RE, REDACTED)
    .replace(EMAIL_RE, (word, domain) => (domain ? REDACTED_EMAIL : word));
  if (typeof home === 'string' && home.length > 1) out = out.split(home).join('~');
  return out;
}

/**
 * Mask every string value (and string array item) of plain JSON-like data.
 * Keys are left alone and the input is not mutated.
 * @param {unknown} value
 * @param {{ secrets?: unknown[], home?: string }} [options]  As for redact().
 * @returns {unknown} A masked copy.
 */
export function redactDeep(value, options) {
  if (typeof value === 'string') return redact(value, options);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, options));
  if (value === null || typeof value !== 'object') return value;
  if (typeof value.toJSON === 'function') return redactDeep(value.toJSON(), options);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item, options)]));
}

/**
 * Values of environment variables whose NAME looks secret. Pass the result as
 * `secrets` so an env value can never leak through an error message.
 * The values are only ever used for masking; they are never printed.
 */
export function secretsFromEnv(env = {}) {
  return Object.entries(env ?? {})
    .filter(([name, value]) => SECRET_NAME_RE.test(name) && typeof value === 'string')
    .flatMap(([, value]) => [value, ...(/\n/.test(value.trim()) ? value.split('\n').filter((line) => line.trim().length >= MIN_SECRET_LINE) : [])])
    .map((value) => value.trim())
    .filter((value) => value.length >= MIN_SECRET_LENGTH);
}

/**
 * Turn an error (or any text from the outside world) into one short, safe line:
 * ANSI/control characters stripped, secrets masked, whitespace collapsed,
 * truncated to `maxLength`.
 * @param {unknown} error
 * @param {{ secrets?: unknown[], home?: string, maxLength?: number }} [options]
 * @returns {string}
 */
export function sanitizeError(error, { maxLength = 160, ...redactOptions } = {}) {
  let raw;
  if (error instanceof Error) raw = error.message;
  else if (typeof error === 'string') raw = error;
  else raw = error === undefined || error === null ? '' : String(error);

  const line = redact(raw.replace(ANSI_RE, '').replace(CONTROL_RE, ' '), redactOptions)
    .replace(/\s+/g, ' ')
    .trim();
  if (!line) return 'unknown error';
  return line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line;
}
