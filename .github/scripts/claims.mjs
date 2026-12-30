// Does a comment say "I will take this issue"? Fixed rules, no model.
// A wrong "it is yours" costs more than a missed one, so these are lists of what
// counts: one sentence has to be a claim, and every other one a plan, a greeting
// or "is this free?". The maintainer answers everything else.

const MAX_LENGTH = 5000;

const TARGET = String.raw`(?:(?:this|the)(?: issue| task| one)?|it|(?:issue )?#\d+)`;
const GREETING = String.raw`(?:hi|hello|hey)(?: (?:all|there|team|everyone|folks|@[\w-]+|[\w-]+(?=[,.!])))?`;
const HELLO = String.raw`(?:${GREETING}[,.!]? |@[\w-]+,? |(?:ok|okay|yes|sure|great|cool|thanks),? )?`;
const WILL = String.raw`(?:i'll|i will|i can|i(?:'d| would) (?:like|love|be happy|be glad) to|i(?:'m| am) (?:going|happy|glad|planning) to)`;
const WANT = String.raw`(?:${WILL}|i want to|i plan to|let me|happy to)`;
const EXTRA = String.raw`(?:(?:also|gladly|happily|just|please) )?`;
const TAKE = String.raw`(?:take(?: on| over| care of)?|work on|pick up|claim|grab|tackle)`;
const TAKING = String.raw`(?:taking(?: on| over| care of)?|working on|picking up|claiming|tackling)`;
const TOOL = String.raw`(?: (?:with|using) [\w.]+(?: code| cli)?)?`;
const WHEN = String.raw`(?: (?:now|today|tonight|tomorrow|(?:by )?(?:this|the|next) (?:week|weekend)|(?:by |on )?(?:mon|tues|wednes|thurs|fri|satur|sun)day))?`;
const FREE = String.raw`(?:,? if (?:(?:no ?body|no one)(?: else)? (?:is on it|is working on it|has it|has taken it|wants it)|(?:it|this)(?:'s| is) (?:still )?(?:free|available|open)))?`;
const NEXT = String.raw`(?:,? and (?:i'll |i will |will )?(?:open|send|submit) (?:a|the) (?:draft )?(?:pr|pull request)${WHEN})?`;
const END = String.raw`(?:,? (?:please|thanks|thank you))?[.!]*$`;

const CLAIMS = [
  `^${HELLO}${WANT} ${EXTRA}(?:${TAKE} ${TARGET}|pick ${TARGET} up|take ${TARGET} on)${TOOL}${WHEN}${FREE}${NEXT}${END}`,
  `^${HELLO}${WILL} ${EXTRA}(?:fix|implement|handle) ${TARGET}${WHEN}${FREE}${NEXT}${END}`,
  `^${HELLO}(?:i'm |i am |i'll be )?${EXTRA}${TAKING} ${TARGET}${WHEN}${END}`,
  `^${HELLO}i(?:'m| am) on (?:it|this)${WHEN}${END}`,
  String.raw`^${HELLO}(?:can|could|may) i ${EXTRA}${TAKE} ${TARGET}(?:,? please)?\?+$`,
  String.raw`^${HELLO}(?:(?:can|could|would) you )?(?:please )?assign (?:me(?: to ${TARGET})?|${TARGET} to me)(?:,? please)?[.!?]*$`,
  String.raw`^/(?:take|claim|assign)$`,
].map((source) => new RegExp(source));

const BESIDE = [
  /^(?!.*\b(?:if|unless|until|once|when|wait|but|already)\b)(?:[-*] )?(?:i'll|i will|i plan to|i'm going to|i am going to|my plan|plan:)(?: |$)/,
  new RegExp(`^(?:${GREETING}|thanks|thank you)[.,!]*$`),
  /^is (?:this|it)(?: issue)? (?:still )?(?:free|available|open)\?+$/,
];

// Only ever leads to no answer, so it may match too much.
const GIVES_UP = new RegExp([
  String.raw`\bno (?:more )?(?:time|longer)\b`,
  String.raw`\b(?:don't|won't|not) have (?:\w+ )?time\b`,
  String.raw`\b(?:too busy|swamped|unfortunately|never ?mind|unassign|reassign|instead|i'm out|go ahead|go for it|all yours|wrong issue)\b`,
  String.raw`\b(?:too (?:big|much|hard)|up for grabs|free again|withdraw|bail|quit|(?:some|any)(?:one|body) else|pass on (?:this|it))\b`,
  String.raw`\b(?:give|giving|gave) (?:\w+ ){0,3}up\b`,
  String.raw`\b(?:feel free to|(?:someone|somebody|anyone|you) (?:else )?(?:can|could|may|should)) (?:take|pick|have|grab|work)\b`,
  String.raw`\b(?:drop|dropping|dropped|abandon|abandoning|releas(?:e|ing)) (?:this|it|the issue)\b`,
  String.raw`\b(?:step|stepping|stepped) (?:back|down|away)\b`,
  String.raw`\b(?:not|never|cannot|unable|won't|can't|don't|didn't|couldn't) (?:\w+ ){0,4}(?:take|taking|work|working|finish|finishing|continue|continuing|do|doing|get|getting)\b`,
].join('|'));

/** What someone wrote, without hidden text, code and quotes, in lower case. */
export function ownWords(text) {
  return String(text ?? '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/^[ \t]*>.*$/gm, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase();
}

export function readsAsGivingUp(body) {
  return GIVES_UP.test(ownWords(body).slice(0, MAX_LENGTH).replace(/\s+/g, ' '));
}

export function readsAsClaim(body, issueNumber) {
  if (String(body ?? '').length > MAX_LENGTH || readsAsGivingUp(body)) return false;
  const text = ownWords(body);
  const numbers = [...text.matchAll(/(?:#|\/(?:issues|pull)\/)(\d+)/g)].map((match) => Number(match[1]));
  if (numbers.some((number) => number !== issueNumber)) return false;
  const sentences = text.split(/\n+|(?<=[.!?])\s+/).map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const matches = (patterns) => (sentence) => patterns.some((pattern) => pattern.test(sentence));
  return sentences.some(matches(CLAIMS)) && sentences.every(matches([...CLAIMS, ...BESIDE]));
}
