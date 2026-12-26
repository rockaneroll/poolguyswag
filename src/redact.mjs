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

// Each rule reads the text as it was given and only marks what to hide, so none can take a word another one needs.
// The credential is matched in the lookahead: it is read again, because "Bearer token: …" starts a pair as well.
// No `i` flag: the Basic lookahead must tell lowercase prose from base64, so the scheme words spell out both cases.
const AUTH_SCHEME_RE =
  /\b(?:[Bb][Ee][Aa][Rr][Ee][Rr]|[Bb][Aa][Ss][Ii][Cc](?=\s+[a-z]*[A-Z0-9._~+/=-]))\s+(?=([A-Za-z0-9._~+/=-]{4,}))/g;
/** Tokens that start with "sk-", GitHub tokens, Slack tokens, AWS access key ids and Google API keys. */
const TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{6,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[bpas]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}\b|AIza[\w-]{35,})/g;
// The name is looked at once and then taken whole, so a long run of secret-like words stays cheap.
const SECRET_PAIR_RE =
  /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*(?:api[_-]?key|token|secret|password))[A-Za-z0-9_-]+["']?\s*[=:]\s*/gi;
/** Shorter values are left alone: too many false hits. */
const SECRET_VALUE_RE = /["']?[^\s"',;]{8}/y;
const VALUE_END_RE = /[\s,;]|$/g;
// Also matches a word without an address, which is no hit: each word is then read only once, or twice behind an "@".
const EMAIL_RE = /[A-Za-z0-9._%+-]+(?=(@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)?)/g;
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

/** The parts of a text to hide, as [start, end, label]. */
function secretSpans(text) {
  const spans = [];
  for (const match of text.matchAll(AUTH_SCHEME_RE)) {
    const start = match.index + match[0].length;
    spans.push([start, start + match[1].length, REDACTED]);
  }
  for (const { index, 0: token } of text.matchAll(TOKEN_RE)) spans.push([index, index + token.length, REDACTED]);
  for (const { index, 0: word, 1: domain } of text.matchAll(EMAIL_RE)) {
    if (domain) spans.push([index, index + word.length + domain.length, REDACTED_EMAIL]);
  }
  let wordEnd = -1;
  let end = -1;
  for (const { index, 0: pair } of text.matchAll(SECRET_PAIR_RE)) {
    const start = index + pair.length;
    SECRET_VALUE_RE.lastIndex = start;
    if (!SECRET_VALUE_RE.test(text)) continue; // else lastIndex is behind the first 8 characters
    // Several pairs can share one word, as in secret:password=…: its end is looked for once.
    if (start >= wordEnd) {
      VALUE_END_RE.lastIndex = start;
      wordEnd = VALUE_END_RE.exec(text).index;
      end = valueEnd(text, wordEnd);
    }
    spans.push([/["']/.test(text[start]) ? start + 1 : start, Math.max(end, SECRET_VALUE_RE.lastIndex), REDACTED]);
  }
  return spans.sort((a, b) => a[0] - b[0]);
}

/**
 * Where a value ends in a word that ends at `wordEnd`. It goes on through quotes,
 * since they may be part of it, but closing quotes at the end of the word stay:
 * they can belong to the text or the shell command around it.
 */
function valueEnd(text, wordEnd) {
  let end = wordEnd;
  for (let i = wordEnd - 1; i >= 0 && /["'\\)\]}>.:!?]/.test(text[i]); i -= 1) {
    if (/["']/.test(text[i]) || (text[i] === '\\' && end === i + 1)) end = i;
  }
  return end;
}

/** Replace the spans; those that touch or overlap become one. */
function hideSpans(text, spans) {
  let out = '';
  let at = 0;
  for (let i = 0; i < spans.length; ) {
    const [start, , label] = spans[i];
    let end = start;
    for (; i < spans.length && spans[i][0] <= end; i += 1) end = Math.max(end, spans[i][1]);
    out += text.slice(at, start) + label;
    at = end;
  }
  return out + text.slice(at);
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
  // Again until nothing changes: a hidden address can make a value long enough to count as one.
  for (let before; before !== out; ) {
    before = out;
    out = hideSpans(out, secretSpans(out));
  }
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

const BREAKS = '\t\n\v\f\r\u2028\u2029';

/**
 * Mask a text as it is masked when it is printed. There a line break is shown as
 * the two characters "\\n", so a value goes on behind it. With this, JSON and the
 * command line hide the same as the printed task. The line breaks that are left stay.
 * @param {string} text
 * @param {(text: string) => string} mask
 * @returns {string}
 */
export function maskAsPrinted(text, mask) {
  const marked = mask(text).replace(/[\t-\r\u2028\u2029]/g, (ch) => `\uE001${String.fromCharCode(0xe010 + BREAKS.indexOf(ch))}`);
  return mask(marked).replace(/\uE001([\uE010-\uE016])/g, (_, ch) => BREAKS[ch.charCodeAt(0) - 0xe010]);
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
