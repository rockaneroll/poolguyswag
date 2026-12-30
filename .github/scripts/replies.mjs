#!/usr/bin/env node
// Decides and posts the two automatic replies of .github/workflows/replies.yml.
// Every text is fixed. The only values put into one are a login, an issue or
// pull request number and this repository's own links, never text that someone
// wrote. When a rule is not clearly met nothing is posted, and the reason goes
// to the summary of the run.
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ownWords, readsAsClaim, readsAsGivingUp } from './claims.mjs';

export const CLAIM_DAYS = 7; // CONTRIBUTING.md, "Pick a task"
const DAY = 86_400_000;
const REPEAT = 10 * 60_000; // a second claim this soon may cross the reply to the first
const OPEN_LABELS = ['help wanted', 'good first issue'];
const BOT = 'github-actions[bot]';
const DRAFT_MARKER = '<!-- replies: draft -->';
const claimMarker = (answer, login) => `<!-- replies: ${answer} ${login.toLowerCase()} -->`;

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const by = (login) => (item) => same(item.user?.login, login);
const time = (comment) => Date.parse(comment.created_at);
const nothing = (reason) => ({ reason });

/** The bot's last answer to this person on an issue, with `yours` true or false. */
function lastAnswer(comments, login) {
  const comment = comments.filter(by(BOT)).findLast(({ body }) => ['yours', 'declined'].some((answer) => body.includes(claimMarker(answer, login))));
  return comment && { id: comment.id, at: time(comment), yours: comment.body.includes(claimMarker('yours', login)) };
}

/** Whether a pull request 'closes' or 'mentions' an issue of this repository. */
function link(pull, number, slug) {
  const text = ownWords(`${pull.title}\n${pull.body}`);
  const name = slug.toLowerCase();
  const issue = `(?:(?<![\\w/&-])#|(?<![\\w/-])${name}#|https://github\\.com/${name}/issues/)${number}(?!\\d)`;
  const negated = "(?<!(?:\\b(?:not|never|cannot|no longer)|n't) (?:\\w+ ){0,3})";
  if (new RegExp(`${negated}\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\\s+${issue}`).test(text)) return 'closes';
  return new RegExp(issue).test(text) ? 'mentions' : undefined;
}

/**
 * Where this person stands on an issue:
 *   ready    their pull request for it is ready for review
 *   held     a draft that closes it, an assignment, or a claim that the bot confirmed
 *   claimed  a claim that nobody answered yet
 *   unclear  anything in between: they seem to have given it up, the maintainer
 *            wrote there, their pull request only mentions it, they said it again
 *            after a no, or they wrote anything else that nobody answered
 */
function standing(login, issue, pulls, { slug, owner, now }) {
  const own = issue.comments.filter(by(login));
  const claimed = own.findLastIndex((comment) => readsAsClaim(comment.body, issue.number));
  const answer = lastAnswer(issue.comments, login);
  const fresh = own.length > 0 && now - time(own.at(-1)) <= CLAIM_DAYS * DAY;
  const newest = issue.comments.filter(by(BOT)).findLast(({ body }) => body.includes('<!-- replies: yours '));
  const confirmed = fresh && answer?.yours && newest.id === answer.id;
  const links = pulls.filter(by(login)).map((pull) => ({ pull, how: link(pull, issue.number, slug) })).filter(({ how }) => how);
  const assigned = issue.assignees.some((assignee) => same(assignee.login, login));

  const active = links.length > 0 || assigned || fresh;

  if (active && own.slice(claimed + 1).some(({ body }) => readsAsGivingUp(body))) return 'unclear';
  if (links.some(({ pull, how }) => how === 'closes' && !pull.draft)) return 'ready';
  if (links.some(({ pull }) => !pull.draft) || (fresh && issue.comments.some(by(owner)))) return 'unclear';
  if (assigned || confirmed || links.some(({ how }) => how === 'closes')) return 'held';
  if (links.length) return 'unclear';
  if (!fresh) return undefined;
  if (claimed < 0 || answer?.id > own[claimed].id) {
    return answer?.id > own.at(-1).id ? undefined : 'unclear';
  }
  return answer && !answer.yours && now - answer.at <= CLAIM_DAYS * DAY ? 'unclear' : 'claimed';
}

/**
 * The reply to a claim. `issue` and `others` (all other open issues) are GitHub
 * API objects with their list of `comments`; `pulls` are the open pull requests.
 * Only comments older than this one count, so the order in which two runs
 * finish does not matter.
 */
export function claimReply({ comment, issue, pulls, others, owner, repo, now }) {
  const { login } = comment.user;
  const { number } = issue;
  const slug = `${owner}/${repo}`;
  const context = { slug, owner, now };
  const current = issue.comments.find(({ id }) => id === comment.id);
  if (!current || !readsAsClaim(current.body, number)) return nothing('the comment was deleted or changed');
  if (issue.state !== 'open') return nothing('the issue is closed');
  if (!issue.labels.some((label) => OPEN_LABELS.includes(label.name))) return nothing(`the issue has neither of the labels ${OPEN_LABELS.join(', ')}`);
  const before = (item) => ({ ...item, comments: item.comments.filter(({ id }) => id < comment.id) });
  const here = before(issue);

  if (here.comments.some(by(owner))) return nothing('the maintainer is in the conversation');
  const answer = lastAnswer(issue.comments, login);
  const recent = answer && now - answer.at <= CLAIM_DAYS * DAY;
  if (recent && answer.yours) return nothing('the issue was already confirmed for this person');
  if (issue.assignees.some((assignee) => same(assignee.login, login))) return nothing('the issue is assigned to this person');
  if (pulls.some((pull) => by(login)(pull) && link(pull, number, slug))) return nothing('this person has a pull request for it');
  if (here.comments.some((item) => by(login)(item) && time(comment) - time(item) < REPEAT && readsAsClaim(item.body, number))) {
    return nothing('this person said the same a moment ago');
  }

  const links = `https://github.com/${slug}`;
  const note = `<sub>Automatic reply. Questions here go to the maintainer. [How claims work](${links}/blob/main/CONTRIBUTING.md#pick-a-task)</sub>`;
  const decline = (reason, text) => (recent
    ? nothing(`${reason}, and this person was already told no here`)
    : { reason, body: `Thanks for the interest, @${login}. ${text}\n\n${note}\n${claimMarker('declined', login)}` });

  const people = new Set([...here.comments.filter(({ user }) => user?.type === 'User'), ...pulls].map(({ user }) => user?.login)
    .concat(issue.assignees.map((assignee) => assignee.login)).filter((name) => name && !same(name, login)));
  const states = [...people].map((name) => standing(name, here, pulls, context));
  if (states.includes('unclear')) return nothing('it is unclear whether someone else is on the issue');
  if (states.some(Boolean)) {
    return decline('someone else is on the issue', 'Someone else is already on this issue. '
      + `Any [open task](${links}/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) that nobody has taken is free.`);
  }

  // One at a time. A pull request that is ready waits for the maintainer, so it does not count.
  const elsewhere = others.map((other) => ({ number: other.number, state: standing(login, before(other), pulls, context) }));
  const busy = elsewhere.find(({ state }) => state === 'held');
  if (busy && pulls.some((pull) => by(login)(pull) && !pull.draft && !others.some((other) => link(pull, other.number, slug)))) {
    return nothing('this person has a pull request that names no open issue, perhaps for the other one');
  }
  if (busy) {
    return decline(`this person is on issue ${busy.number}`, `You are already on #${busy.number}, and tasks here go one at a time. `
      + 'Once its pull request is ready for review, you are welcome to take this one if it is still free.');
  }
  if (elsewhere.some(({ state }) => ['claimed', 'unclear'].includes(state))) return nothing('this person may be on another issue');

  return {
    reason: 'the issue is free',
    body: `Thanks, @${login}. This one is yours.\n\nPlease open a pull request that says \`Closes #${number}\`; a draft is fine. `
      + `After ${CLAIM_DAYS} days with no visible progress the issue is free again.\n\n${note}\n${claimMarker('yours', login)}`,
  };
}

/** The reminder on a draft whose tests pass. `run` is the finished workflow run. */
export function draftReply({ run, pull, comments, reviews, owner }) {
  if (pull.state !== 'open' || !pull.draft) return nothing('the pull request is not an open draft');
  if (pull.user?.type !== 'User' || by(owner)(pull)) return nothing('the author is the maintainer or a bot');
  if (comments.some((comment) => by(BOT)(comment) && comment.body.includes(DRAFT_MARKER))) return nothing('the author was already reminded');
  // A run keeps the time of its push, also when it is approved or repeated later.
  const pushed = Date.parse(run.created_at);
  const spoke = [...comments.map((item) => ({ ...item, at: item.created_at })), ...reviews.map((item) => ({ ...item, at: item.submitted_at }))]
    .some((item) => by(owner)(item) && Date.parse(item.at) >= pushed);
  if (spoke) return nothing('the maintainer wrote something after the last push');
  return {
    reason: 'the tests pass on a draft',
    body: 'The tests pass on this draft. If you have finished it, please mark it as ready for review: a draft is not merged. '
      + `If you are still working on it, there is nothing to do.\n\n<sub>Automatic reply, sent once. It is not a review.</sub>\n${DRAFT_MARKER}`,
  };
}

async function list(api, path) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const batch = await api('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    items.push(...batch);
    if (batch.length < 100) return items;
  }
}

/** Reads what the rules need, decides, and posts at most one comment. */
export async function handle({ event, payload, api, now = Date.now() }) {
  const { owner: { login: owner }, name: repo } = payload.repository;
  const base = `/repos/${owner}/${repo}`;
  const post = async (number, decision) => {
    if (decision.body) await api('POST', `${base}/issues/${number}/comments`, { body: decision.body });
    return decision;
  };

  if (event === 'issue_comment') {
    const { comment, issue: { number, pull_request: isPull } } = payload;
    if (isPull || comment.user.type !== 'User' || same(comment.user.login, owner)) return nothing('the comment is on a pull request, or from a bot or the maintainer');
    if (!readsAsClaim(comment.body, number)) return nothing('the comment does not read as a claim');
    const [issue, comments, pulls, open] = await Promise.all([
      api('GET', `${base}/issues/${number}`),
      list(api, `${base}/issues/${number}/comments`),
      list(api, `${base}/pulls?state=open`),
      list(api, `${base}/issues?state=open`),
    ]);
    const others = await Promise.all(open.filter((item) => !item.pull_request && item.number !== number)
      .map(async (item) => ({ ...item, comments: item.comments ? await list(api, `${base}/issues/${item.number}/comments`) : [] })));
    return post(number, claimReply({ comment, issue: { ...issue, comments }, pulls, others, owner, repo, now }));
  }

  const run = payload.workflow_run;
  if (run.event !== 'pull_request' || run.conclusion !== 'success') return nothing('not a passing run of a pull request');
  // GitHub leaves run.pull_requests empty for a fork, so the head commit finds it.
  const found = (await list(api, `${base}/pulls?state=open`)).filter((pull) => pull.head.sha === run.head_sha);
  if (found.length !== 1) return nothing(`${found.length} open pull requests have this commit`);
  const [pull] = found;
  const [comments, reviews] = await Promise.all([
    list(api, `${base}/issues/${pull.number}/comments`),
    list(api, `${base}/pulls/${pull.number}/reviews`),
  ]);
  return post(pull.number, draftReply({ run, pull, comments, reviews, owner }));
}

async function githubApi(method, path, body) {
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      'user-agent': 'poolguyswag-replies',
      'x-github-api-version': '2022-11-28',
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status}`);
  return response.json();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const payload = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const { body, reason } = await handle({ event: process.env.GITHUB_EVENT_NAME, payload, api: githubApi });
  const line = `${body ? 'Replied' : 'No reply'}: ${reason}.\n`;
  process.stdout.write(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line);
}
