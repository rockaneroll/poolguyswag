// The two automatic replies on GitHub, against a stand-in for its API.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readsAsClaim, readsAsGivingUp } from '../.github/scripts/claims.mjs';
import { CLAIM_DAYS, handle } from '../.github/scripts/replies.mjs';
import { ROOT } from './helpers.mjs';

const NOW = Date.parse('2027-01-20T12:00:00Z');
const ago = (days) => new Date(NOW - days * 86_400_000).toISOString();
const OWNER = 'maintainer';
const BASE = `/repos/${OWNER}/tool`;
const repository = { name: 'tool', owner: { login: OWNER } };
const user = (login) => ({ login, type: login.endsWith('[bot]') ? 'Bot' : 'User' });
const HELP = [{ name: 'help wanted' }];

let nextId = 1;
const say = (login, body, days = 0) => ({ id: nextId++, user: user(login), body, created_at: ago(days) });
const told = (answer, login, days) => say('github-actions[bot]', `<!-- replies: ${answer} ${login.toLowerCase()} -->`, days);
const pull = (number, login, body, extra = {}) => ({ number, user: user(login), title: 'A change', body, draft: true, state: 'open', head: { sha: `sha${number}` }, ...extra });

/** GitHub with these issues ({ number: { comments, labels, … } }) and open pull requests. */
function github({ issues = {}, pulls = [], reviews = [] }) {
  const posted = [];
  const calls = [];
  const issue = (number) => {
    const { comments = [], ...rest } = issues[number];
    return { number: Number(number), state: 'open', labels: HELP, assignees: [], ...rest, comments: comments.length };
  };
  const api = async (method, path, body) => {
    calls.push(`${method} ${path}`);
    const [route, query = ''] = path.split('?');
    const page = Number(new URLSearchParams(query).get('page') ?? 1);
    const slice = (items) => items.slice((page - 1) * 100, page * 100);
    const [, number, sub] = /\/issues(?:\/(\d+))?(\/comments)?$/.exec(route) ?? [];
    if (method === 'POST' && sub) {
      posted.push({ number: Number(number), body: body.body });
      issues[number].comments = [...(issues[number].comments ?? []), say('github-actions[bot]', body.body)];
      return {};
    }
    assert.equal(method, 'GET', path);
    if (sub) return slice(issues[number].comments ?? []);
    if (number) return issue(number);
    if (route === `${BASE}/issues`) return slice(Object.keys(issues).map(issue).filter((item) => item.state === 'open'));
    if (route === `${BASE}/pulls`) return slice(pulls);
    if (/\/pulls\/\d+\/reviews$/.test(route)) return slice(reviews);
    throw new Error(`unexpected ${path}`);
  };
  const answer = (number, comment, extra) => handle({ event: 'issue_comment', payload: { repository, comment, issue: { number, ...extra } }, api, now: NOW });
  const claim = async (number, login, body = "I'll take this.") => {
    const comment = say(login, body);
    issues[number].comments = [...(issues[number].comments ?? []), comment];
    return answer(number, comment);
  };
  const finish = (run) => handle({
    event: 'workflow_run',
    payload: { repository, workflow_run: { event: 'pull_request', conclusion: 'success', head_sha: 'sha9', created_at: ago(1), ...run } },
    api,
    now: NOW,
  });
  return { posted, calls, claim, handle: answer, finish };
}

test('a comment counts as a claim only when it plainly says so', () => {
  const claims = [
    'I’ll take this. I’ll test the three filtered formats with `--demo`, keep JSON-RPC snapshots complete and check that unknown IDs list the available pools.',
    'I’ll take this with Codex. I’ll cover the exhausted and tight cases with the stand-in pools.',
    "I'd like to work on this", "Hi! I'd love to work on this issue.", 'Can I take this?', 'Hey @maintainer, can I work on this issue?', "I'm on it",
    "I'm working on this.", 'Working on this now', 'Could you assign this to me?', 'Please assign me', '/take', "I'll pick this up", 'I can take it, thanks!',
    'Is this still free? I can take it.', "I'll take #7", 'Please assign me to #7', "I'll take this if nobody is on it", "I'll take this on.", 'I will fix this by Friday',
    'I will take care of this', "I'll tackle this tonight", "I'll take this and open a pull request tomorrow.", "Hi!\n\nI'll take this. Thanks!",
  ];
  for (const body of claims) assert.equal(readsAsClaim(body, 7), true, body);
  const others = [
    '', null, 'Is anyone working on this?', 'Someone should take this.', 'Is this still open?', 'You can take this.', 'Thanks, it’s yours!',
    // Taken back, or only under a condition.
    "I can't take this one after all", "I'd love to work on this, but I have too much on my plate.", "I'll take this\n\nEDIT: no time, sorry", "I'll take this. But only if it stays small.",
    "I'd like to work on this when I have time", "If you agree, I'll take this", 'I might take this', "I'll take this and start once the scope is agreed.", "I'll take this, provided the scope stays small.", "Otherwise I'll take it.", "I'll take this if node 26 is supported.",
    "I'll take this with Codex if you agree.", "Hi when I'm back from vacation I'll take this", "Hi, Bo already started on it. I can take it.", "I'll take this. I'll wait for the maintainer to say yes first.", "I'll take this and open a PR if the maintainers agree.", "I'll take this if nobody picks it up by March.", "I'd love to take this. Sadly my laptop is broken.", "I'll take this! Just kidding.",
    "I'd like to take this. Not now, maybe in March.", 'I can take it. @bo do you want it?', "I'll take this. I'll be too busy this month.", 'I want to fix this. How do I downgrade?', 'Same here. I want to fix this!',
    // Another issue, or another person.
    "I'll take #8", 'Please assign me to #8', "I'll take #7 and #8", "I'll take it: https://github.com/x/y/issues/8", "I'll take this. I'll build on https://github.com/x/y/pull/8.", 'Can you assign me something easier?', '@bo can you take this?', 'Can I work on something else?',
    // Not the author's own words.
    "> I'll take this\n\nGreat!", "`I'll take this`", "```\nI'll take this\n```", "<!-- I'll take this -->", '@bo said "I\'ll take this" last week.',
    // The same verbs with another meaning.
    "I'll do that, thanks!", 'Can I do this on Windows?', 'I can fix this by restarting the daemon.', 'Can I fix this by editing the config?', 'I can handle this with curl.', "I'll take it up with the Codex team.",
    "I'll take this into account", "I'll take this opportunity to say thanks", 'Working on this, I noticed a typo.', 'Taking this on is a lot of work.', 'Fixing this with a regex is fragile.', 'I can reproduce this',
    "I'll take this, but should the flag be repeatable?", 'Whoever takes this: mind the reset.', `I'll take this. I'll test${' x'.repeat(3000)}`,
  ];
  for (const body of others) assert.equal(readsAsClaim(body, 7), false, String(body).slice(0, 60));
});

test('giving an issue up is noticed in plain words, and an update is not', () => {
  for (const body of ['Sorry, no time for this after all.', "I don't have time for this anymore.", "I'm giving this up.", 'Please unassign me.', 'Feel free to take it.', "I can't finish this.", 'I have to step back.', 'I’m no longer working on this.', 'I have to drop this.', 'No, go ahead!', 'All yours.', "I'm swamped this month.", "This is too big for me, it's up for grabs again."]) {
    assert.equal(readsAsGivingUp(body), true, body);
  }
  for (const body of ['The parser is done, tests are next.', 'Draft is up.', 'Is the reset time in UTC?', "I'll take this.", "> I can't finish this\n\nAny news?", "Prints `can't get a reading` now."]) assert.equal(readsAsGivingUp(body), false, body);
});

test('a claim on a free issue is confirmed once, and nothing from the comment is repeated', async () => {
  const hub = github({ issues: { 7: {} } });
  await hub.claim(7, 'Ada', "I'll take this. I'll follow [my page](https://example.com/x) @someone $(id) ${{ github.token }}");
  assert.deepEqual(hub.posted, [{
    number: 7,
    body: 'Thanks, @Ada. This one is yours.\n\nPlease open a pull request that says `Closes #7`; a draft is fine. After 7 days with no visible progress the issue is free again.\n\n'
      + '<sub>Automatic reply. Questions here go to the maintainer. [How claims work](https://github.com/maintainer/tool/blob/main/CONTRIBUTING.md#pick-a-task)</sub>\n<!-- replies: yours ada -->',
  }]);
  assert.match((await hub.claim(7, 'Ada')).reason, /already confirmed/);
  assert.equal(hub.posted.length, 1);
});

test('someone else on the issue: one polite no, without naming them', async () => {
  const cases = {
    'an earlier claim': { issues: { 7: { comments: [say('Bo', "I'll take this", 6)] } } },
    'a claim kept alive by an update': { issues: { 7: { comments: [say('Bo', "I'll take this", 12), say('Bo', 'The parser is done.', 5)] } } },
    'given up, then claimed again': { issues: { 7: { comments: [say('Bo', "I can't finish this.", 3), say('Bo', "I'll take this", 2)] } } },
    'told no long ago, then claimed again': { issues: { 7: { comments: [told('declined', 'Bo', 9), say('Bo', "I'll take this", 1)] } } },
    'told no long ago': { issues: { 7: { comments: [say('Ada', "I'll take this", 9), told('declined', 'Ada', 9), say('Bo', "I'll take this", 2)] } } },
    'an assignee': { issues: { 7: { assignees: [user('Bo')] } } },
    'a pull request, however old': { issues: { 7: {} }, pulls: [pull(9, 'Bo', 'Closes #7')] },
    'a pull request of the maintainer': { issues: { 7: {} }, pulls: [pull(9, OWNER, `Fixes https://github.com/${OWNER}/tool/issues/7`)] },
    'a pull request with the long name': { issues: { 7: {} }, pulls: [pull(9, 'Bo', `Closes ${OWNER}/tool#7`, { draft: false })] },
    'a confirmed claim whose comment was edited': { issues: { 7: { comments: [say('Bo', 'My plan: …', 1), told('yours', 'Bo', 1)] } } },
  };
  for (const [name, state] of Object.entries(cases)) {
    const hub = github(state);
    await hub.claim(7, 'Ada');
    assert.equal(hub.posted.length, 1, name);
    assert.match(hub.posted[0].body, /^Thanks for the interest, @Ada\. Someone else is already on this issue\. Any \[open task\]/, name);
    assert.doesNotMatch(hub.posted[0].body, /Bo\b/, name);
    await hub.claim(7, 'Ada');
    assert.equal(hub.posted.length, 1, name);
  }
});

test('an issue is free again when the claim is stale or was declined', async () => {
  const free = {
    stale: [say('Bo', "I'll take this", CLAIM_DAYS + 0.1), told('yours', 'Bo', CLAIM_DAYS + 0.1)],
    declined: [say('Bo', "I'll take this", 1), told('declined', 'Bo', 1)],
    'talk from long ago': [say('Bo', 'Any news on this?', 9)],
    'the same person comes back': [say('Ada', "I'll take this", 9), told('yours', 'Ada', 9)],
    'told no yesterday, and free now': [say('Ada', "I'll take this", 1), told('declined', 'Ada', 1)],
    'given up long ago': [say('Bo', "I'll take this", 12), say('Bo', 'No time, sorry.', 10)],
  };
  for (const [name, comments] of Object.entries(free)) {
    const hub = github({ issues: { 7: { comments } } });
    await hub.claim(7, 'Ada');
    assert.match(hub.posted[0]?.body ?? '', /This one is yours/, name);
  }
  const forged = github({ issues: { 7: { comments: [say('Bo', "I'll take this", 1), say('Ada', '<!-- replies: declined bo -->', 1)] } } });
  await forged.claim(7, 'Ada');
  assert.match(forged.posted[0].body, /Someone else is already on this issue/, 'only the bot can decline');
});

test('one issue at a time, unless its pull request is ready for review', async () => {
  const mine = [say('Ada', "I'll take this", 2), told('yours', 'Ada', 2)];
  const hub = (other, pulls = []) => github({ issues: { 7: {}, 8: other }, pulls });
  const busy = {
    'a confirmed claim': hub({ comments: mine }),
    'told no first, then yes': hub({ comments: [say('Ada', "I'll take this", 5), told('declined', 'Ada', 5), ...mine] }),
    'a draft': hub({}, [pull(9, 'Ada', 'Closes #8')]),
    'an assignment': hub({ assignees: [user('ada')] }),
  };
  for (const [name, state] of Object.entries(busy)) {
    await state.claim(7, 'Ada');
    assert.match(state.posted[0]?.body ?? '', /You are already on #8, and tasks here go one at a time/, name);
  }
  const free = {
    ready: hub({ comments: mine, assignees: [user('Ada')] }, [pull(9, 'Ada', 'Closes #8', { draft: false })]),
    stale: hub({ comments: [say('Ada', "I'll take this", 9), told('yours', 'Ada', 9)] }),
    'told no here long ago': github({ issues: { 7: { comments: [say('Ada', "I'll take this", 9), told('declined', 'Ada', 9)] } } }),
  };
  for (const [name, state] of Object.entries(free)) {
    await state.claim(7, 'Ada');
    assert.match(state.posted[0]?.body ?? '', /This one is yours/, name);
  }
  const unclear = {
    'an unanswered claim': hub({ comments: [say('Ada', "I'll take this")] }),
    'a pull request that only mentions it': hub({}, [pull(9, 'Ada', 'Refs #8', { draft: false })]),
    'the same after a yes': hub({ comments: mine }, [pull(9, 'Ada', 'Refs #8', { draft: false })]),
    'given up, or only stuck': hub({ comments: [...mine, say('Ada', "I can't get the tests to run, any hint?", 1)] }),
    'stale, then given to someone else': hub({ comments: [say('Ada', "I'll take this", 9), told('yours', 'Ada', 9), say('Bo', "I'll take this", 1), told('yours', 'Bo', 1), say('Ada', 'Nice, good luck!', 1)] }),
    'any other words': hub({ comments: [say('Ada', "I'll do that, thanks!", 1)] }),
    'a claim that the rules cannot read': hub({ comments: [say('Ada', "I'll take this. Any hints on where to start?", 1)] }),
    'a ready pull request that names no issue': hub({ comments: mine }, [pull(9, 'Ada', 'Closes #', { draft: false })]),
    'given by the maintainer': hub({ comments: [say('Ada', 'Mind if I try?', 1), say(OWNER, "Sure, it's yours!", 1)] }),
    'taken back by the maintainer': hub({ comments: [...mine, say(OWNER, 'Sorry, I do this one myself.', 1)] }),
  };
  for (const [name, state] of Object.entries(unclear)) {
    await state.claim(7, 'Ada');
    assert.deepEqual(state.posted, [], name);
  }
  const first = say('Ada', "I'll take this");
  const both = github({ issues: { 7: { comments: [first] }, 8: { comments: [say('Ada', "I'll take this")] } } });
  await both.handle(7, first);
  assert.match(both.posted[0]?.body ?? '', /This one is yours/, 'the first of two claims');
});

test('claims within seconds: only the first is answered with yes, whichever run finishes first', async () => {
  for (const order of [[0, 1, 2, 3], [3, 2, 1, 0], [1, 3, 0, 2]]) {
    const comments = ['Bo', 'Ada', 'Bo', 'Ada'].map((login) => say(login, "I'll take this"));
    // Every run reads the thread before any reply is posted.
    const posted = [];
    for (const index of order) {
      const hub = github({ issues: { 7: { comments: [...comments] } } });
      await hub.handle(7, comments[index]);
      posted.push(...hub.posted.map(({ body }) => body.split('\n')[0]));
    }
    assert.equal(posted.length, 2, 'one reply per person');
    assert.equal(posted.filter((line) => line === 'Thanks, @Bo. This one is yours.').length, 1);
    assert.equal(posted.filter((line) => /^Thanks for the interest, @Ada\. Someone else is already/.test(line)).length, 1);
  }
});

test('a comment on a pull request is not a claim, and both labels mark an open task', async () => {
  const comment = say('Ada', "I'll take this");
  const hub = github({ issues: { 7: { labels: [{ name: 'good first issue' }], comments: [comment] } } });
  await hub.handle(7, comment, { pull_request: {} });
  assert.deepEqual(hub.posted, []);
  await hub.handle(7, comment);
  assert.match(hub.posted[0]?.body ?? '', /This one is yours/);
});

test('unclear cases are left to the maintainer', async () => {
  const cases = {
    'closed issue': { 7: { state: 'closed' } },
    'not an open task': { 7: { labels: [{ name: 'question' }] } },
    'the holder may have given up': { 7: { comments: [say('Bo', "I'll take this", 3), say('Bo', "Sorry, I can't finish this.", 1)] } },
    'the holder gave up in other words': { 7: { comments: [say('Bo', "I'll take this", 3), say('Bo', "I'm giving this up.", 1)] } },
    'the maintainer gave it away by hand': { 7: { comments: [say('Bo', 'Mind if I have a go?', 9), say(OWNER, 'Sure, go ahead!', 9)] } },
    'told no yesterday, and still taken': { 7: { comments: [say('Bo', "I'll take this", 2), say('Ada', "I'll take this", 1), told('declined', 'Ada', 1)] } },
    'the maintainer takes it': { 7: { comments: [say(OWNER, "I'll take this one myself.", 1)] } },
    'someone may have claimed it': { 7: { comments: [say('Bo', "I've started on this, PR coming tonight", 1)] } },
    'someone only talked': { 7: { comments: [say('Bo', 'Any news on this?', 1)] } },
    'someone may want it': { 7: { comments: [say('Bo', 'Happy to give it a go!', 1)] } },
    'someone claimed it with a question': { 7: { comments: [say('Bo', "I'll take this. Should the flag be repeatable?", 1)] } },
    'someone repeats a claim after a no': { 7: { comments: [say('Bo', "I'll take this", 2), told('declined', 'Bo', 2), say('Bo', "I'll take this", 1)] } },
    'assigned to this person': { 7: { assignees: [user('ada')] } },
  };
  for (const [name, issues] of Object.entries(cases)) {
    const hub = github({ issues });
    assert.equal((await hub.claim(7, 'Ada')).body, undefined, name);
    assert.deepEqual(hub.posted, [], name);
  }
  for (const [login, body] of [['Ada', 'Is this still open?'], [OWNER, "I'll take this"], ['some-app[bot]', "I'll take this"]]) {
    const hub = github({ issues: { 7: {} } });
    await hub.claim(7, login, body);
    assert.deepEqual([hub.posted, hub.calls], [[], []], `${login}: ${body}`);
  }
  for (const [name, login, body] of [
    ['a mention', 'Bo', 'Part of #7'], ['not closed', 'Bo', 'This does not close #7, only prepares it.'], ['not closed yet', 'Bo', 'This does not yet fully fix #7.'],
    ['closed no longer', 'Bo', 'No longer closes #7.'], ['the maintainer mentions it', OWNER, 'Refs #7'], ['own pull request', 'Ada', 'For #7'],
  ]) {
    const hub = github({ issues: { 7: {} }, pulls: [pull(9, login, body)] });
    await hub.claim(7, 'Ada');
    assert.deepEqual(hub.posted, [], name);
  }
  for (const body of ['Fixes https://github.com/other/tool/issues/7', 'Closes other/tool#7', '<!-- Closes #7 -->', 'Write `Closes #7` in the description', '```\nCloses #7\n```', 'Closes #70', '', null]) {
    const hub = github({ issues: { 7: {} }, pulls: [pull(9, 'Bo', body)] });
    await hub.claim(7, 'Ada');
    assert.match(hub.posted[0]?.body ?? '', /This one is yours/, `not about this issue: ${body}`);
  }
});

test('a comment that was deleted or changed before the run gets no answer', async () => {
  for (const comments of [[], ['Never mind']]) {
    const comment = say('Ada', "I'll take this");
    const hub = github({ issues: { 7: { comments: comments.map((body) => ({ ...comment, body })) } } });
    await hub.handle(7, comment);
    assert.deepEqual(hub.posted, []);
  }
  const app = say('some-app[bot]', "I'll take this", 1);
  const later = say('Ada', "I'll take this");
  const hub = github({ issues: { 7: { comments: [app, later, say(OWNER, 'Thanks!')] } } });
  await hub.handle(7, later);
  assert.match(hub.posted[0]?.body ?? '', /This one is yours/, 'only people hold an issue, and only earlier comments count');
});

test('a passing draft gets one reminder', async () => {
  const hub = github({ issues: { 9: {} }, pulls: [pull(9, 'Ada', 'Closes #7')] });
  await hub.finish();
  await hub.finish();
  assert.deepEqual(hub.posted, [{
    number: 9,
    body: 'The tests pass on this draft. If you have finished it, please mark it as ready for review: a draft is not merged. If you are still working on it, there is nothing to do.\n\n'
      + '<sub>Automatic reply, sent once. It is not a review.</sub>\n<!-- replies: draft -->',
  }]);
});

test('no reminder when it would be wrong or in the way', async () => {
  const draft = pull(9, 'Ada', 'Closes #7');
  const cases = {
    'failed tests': [{ pulls: [draft] }, { conclusion: 'failure' }],
    'waiting for approval': [{ pulls: [draft] }, { conclusion: 'action_required' }],
    'a run on main': [{ pulls: [draft] }, { event: 'push' }],
    'a newer push': [{ pulls: [draft] }, { head_sha: 'older' }],
    'ready already': [{ pulls: [{ ...draft, draft: false }] }],
    "the maintainer's own draft": [{ pulls: [pull(9, OWNER, '')] }],
    'a bot': [{ pulls: [pull(9, 'some-app[bot]', '')] }],
    'the maintainer asked for a change after the push': [{ pulls: [draft], issues: { 9: { comments: [say(OWNER, 'Could you fix one case?', 0.5)] } } }],
    'a comment between the push and a second run': [{ pulls: [draft], issues: { 9: { comments: [say(OWNER, 'Could you fix one case?', 0.5)] } } }, { run_started_at: ago(0) }],
    'two pull requests with this commit': [{ pulls: [draft, pull(10, 'Bo', '', { head: { sha: 'sha9' } })] }],
    'a review after the push': [{ pulls: [draft], reviews: [{ user: user(OWNER), submitted_at: ago(0.5) }] }],
  };
  for (const [name, [state, run]] of Object.entries(cases)) {
    const hub = github({ issues: { 9: {} }, ...state });
    assert.equal((await hub.finish(run)).body, undefined, name);
    assert.deepEqual(hub.posted, [], name);
  }
  const fixed = github({ issues: { 9: { comments: [say(OWNER, 'Could you fix one case?', 3)] } }, pulls: [draft] });
  await fixed.finish();
  assert.equal(fixed.posted.length, 1, 'a push after the request');
  const forged = github({ issues: { 9: { comments: [say('Bo', '<!-- replies: draft -->', 3)] } }, pulls: [draft] });
  await forged.finish();
  assert.equal(forged.posted.length, 1, 'only the bot can mark a reminder');
});

test('long threads are read to the end', async () => {
  const comments = [...Array.from({ length: 150 }, () => say('Bo', 'Any news?', 20)), say('Cy', "I'll take this", 1)];
  const hub = github({ issues: { 7: { comments } } });
  await hub.claim(7, 'Ada');
  assert.match(hub.posted[0].body, /Someone else is already on this issue/);
});

test('the workflow runs only code from main, with no secret and the least permissions', () => {
  const read = (name) => readFileSync(join(ROOT, '.github/workflows', name), 'utf8');
  const code = read('replies.yml').replace(/(^|\s)#.*/g, '');
  assert.match(read('test.yml'), /^name: test$/m, 'the name that workflow_run waits for');
  assert.match(code, /workflows: \[test\]/);
  assert.doesNotMatch(code, /pull_request_target|secrets\.|download-artifact|cache@|contents: write|actions: write/);
  assert.match(code, /issue_comment:\s+types: \[created\]/);
  assert.match(code, /'issue_comment'\s+&& !github\.event\.issue\.pull_request\s+&& github\.event\.comment\.user\.type == 'User'/);
  assert.match(code, /'workflow_run'\s+&& github\.event\.workflow_run\.event == 'pull_request'\s+&& github\.event\.workflow_run\.conclusion == 'success'/);
  assert.equal(code.match(/persist-credentials: false/g).length, 2);
  assert.match(code, /^permissions: \{\}$/m);
  assert.deepEqual(code.match(/\w[\w-]*: write/g), ['issues: write', 'pull-requests: write']);
  assert.deepEqual([...new Set(code.match(/^\s*ref: .*$/gm).map((line) => line.trim()))], ['ref: ${{ github.event.repository.default_branch }}']);
  assert.deepEqual([...new Set(code.match(/uses: .*/g))], ['uses: actions/checkout@v6', 'uses: actions/setup-node@v6']);
  // Values from an event never reach a shell.
  assert.deepEqual([...new Set(code.match(/run: .*/g))], ['run: node .github/scripts/replies.mjs']);
});
