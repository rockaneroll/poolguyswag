/**
 * Sets the output of `pgs plan` and `pgs budget` in type. The words are the
 * CLI's own, line for line; only the layout is the page's: lines that the
 * terminal wrapped are joined again, so they can wrap to any width here.
 */

/** @param {string} name @param {string} [className] @param {...(Node|string)} content */
function make(name, className, ...content) {
  const element = document.createElement(name);
  if (className) element.className = className;
  element.append(...content);
  return element;
}

const lines = (text) => text.replace(/\n+$/, '').split('\n');

/** The one status that asks for action is marked, everywhere the same way. */
function withStatus(text) {
  const at = text.indexOf('EXPIRING');
  if (at < 0) return [text];
  return [text.slice(0, at), make('b', 't-expiring', 'EXPIRING'), text.slice(at + 8)];
}

/** "Label (id) · STATUS: why" or "Label (id): why", with the label in bold. */
function poolItem(text, rank) {
  const [, label, rest] = /^(.*?)( \([\w-]+\).*)$/.exec(text) ?? [null, text, ''];
  return make('li', '', make('b', '', rank ? `${rank}. ${label}` : label), ...withStatus(rest));
}

/** One titled block of the plan: reasons, fallbacks, skipped pools, warnings. */
function part(title, items) {
  const ranked = title.startsWith('Fallbacks');
  const pools = ranked || title === 'Skipped';
  const list = make(ranked ? 'ol' : 'ul', pools ? 'pools' : '');
  items.forEach((item, i) => list.append(pools ? poolItem(item, ranked ? i + 1 : 0) : make('li', '', item)));
  if (title === 'Skipped') list.classList.add('is-skipped');
  return [make('h3', '', title), list];
}

/** @param {string} text Output of renderPlan. */
export function plan(text) {
  const out = document.createDocumentFragment();
  const lead = make('dl', 'lead col');
  /** @type {{ title: string, items: string[] } | null} */
  let block = null;
  const blocks = [];
  let answer = null;
  lines(text).forEach((line, i) => {
    if (i === 0) { out.append(make('p', 't-dim', line)); return; }
    if (line === '') { answer = null; return; }
    const field = /^(Task|Use|Next|Run) {2,3}(.*)$/.exec(line);
    if (field) {
      answer = make('dd', '', ...(field[1] === 'Use' ? withStatus(field[2]) : [field[2]]));
      lead.append(make('div', `is-${field[1].toLowerCase()}`, make('dt', '', field[1]), answer));
      return;
    }
    if (!line.startsWith(' ')) { blocks.push(block = { title: line, items: [] }); return; }
    if (answer) { answer.append(` ${line.trim()}`); return; }
    const item = /^ {2}(?:\d+\.|[•\-!]) (.*)$/.exec(line);
    if (item) block?.items.push(item[1]);
    else if (block?.items.length) block.items[block.items.length - 1] += ` ${line.trim()}`;
  });
  // Three columns: the answer, why, and the pools that were not taken.
  const why = make('div', 'col');
  const rest = make('div', 'col');
  for (const { title, items } of blocks) (/^(Fallbacks|Skipped)/.test(title) ? rest : why).append(...part(title, items));
  out.append(lead, ...[why, rest].filter((column) => column.hasChildNodes()));
  return out;
}

/** Bar and share are two things; the rest of a cell is plain text. */
function used(text) {
  const [, bar, share] = /^([█░]+)\s*(.*)$/.exec(text) ?? [];
  return bar ? [make('span', 't-bar', bar), ` ${share}`] : [text];
}

/** @param {string} text Output of renderBudget. */
export function budget(text) {
  const all = lines(text);
  const at = all.findIndex((line) => line.startsWith('POOL'));
  if (at < 0) return make('p', '', all.join(' '));
  const names = all[at].trim().split(/\s{2,}|(?<=METER) /);
  const starts = names.map((name) => all[at].indexOf(name));
  const cells = (line) => starts.map((start, i) => line.slice(start, starts[i + 1]).trim());

  const table = make('table', '', make('caption', '', all[0]));
  const head = make('tr', '');
  for (const name of names) {
    const cell = make('th', '', name);
    cell.scope = 'col';
    head.append(cell);
  }
  table.append(make('thead', '', head));

  let end = all.indexOf('', at);
  if (end < 0) end = all.length;
  let body = null;
  for (const line of all.slice(at + 1, end)) {
    const [pool, meter, share, left, when, status = ''] = cells(line);
    const row = make('tr', '');
    if (pool) {
      body = make('tbody', status === 'EXPIRING' ? 'is-expiring' : '');
      const name = make('th', '', pool);
      name.scope = 'row';
      row.append(name);
      table.append(body);
    } else if (body) {
      const name = body.querySelector('th');
      name.rowSpan += 1;
      name.scope = 'rowgroup';
    }
    row.append(make('td', '', meter), make('td', '', ...used(share)), make('td', '', left), make('td', '', when), make('td', '', status));
    body?.append(row);
  }
  const out = document.createDocumentFragment();
  out.append(table);
  const tail = all.slice(end + 1).filter(Boolean);
  if (tail.length > 0) out.append(make('p', tail[0].startsWith('Burn') ? 't-burn' : '', tail.join(' ')));
  return out;
}

/** Follows the playground form; each text is set again only when it changed. */
export function initPrint() {
  const form = document.getElementById('pg-form');
  const slots = [
    { key: 'planText', set: plan, element: document.getElementById('pg-plan'), shown: null },
    { key: 'budgetText', set: budget, element: document.getElementById('pg-budget'), shown: null },
  ];
  form?.addEventListener('pgs:result', ({ detail }) => {
    for (const slot of slots) {
      const text = detail[slot.key];
      // An empty plan has its own message, which is already on the page.
      if (!slot.element || !text || slot.shown === text) { slot.shown = text; continue; }
      slot.element.replaceChildren(slot.set(text));
      slot.shown = text;
    }
  });
}
