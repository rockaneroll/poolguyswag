// A swipe that starts on a slider scrolls the page and leaves the slider alone.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { keepValueOnScroll } from '../site/js/touch.mjs';

const LIMIT = { timeout: 10_000 };

/** The page's root with one slider, and a way to send it pointer events. */
function page(type = 'range') {
  const root = new EventTarget();
  const slider = Object.assign(new EventTarget(), { type, value: '40' });
  const inputs = [];
  const bubbled = [];
  slider.addEventListener('input', (event) => { inputs.push(slider.value); bubbled.push(event.bubbles); });
  const send = (name, target, pointerType = 'touch', pointerId = 1) => {
    const event = new Event(name);
    Object.defineProperties(event, { target: { value: target }, pointerType: { value: pointerType }, pointerId: { value: pointerId } });
    root.dispatchEvent(event);
  };
  keepValueOnScroll(root);
  return { slider, inputs, bubbled, send };
}

test('a touch that turns into a scroll gives the slider its value back', LIMIT, () => {
  const { slider, inputs, bubbled, send } = page();
  send('pointerdown', slider);
  slider.value = '90';
  send('pointercancel', slider);
  assert.deepEqual(bubbled, [true], 'the form around the slider hears it');
  assert.equal(slider.value, '40');
  assert.deepEqual(inputs, ['40'], 'the page hears of it once');
  send('pointercancel', slider);
  assert.deepEqual(inputs, ['40'], 'a second cancel has nothing to restore');
});

test('a finished drag keeps the new value', LIMIT, () => {
  const { slider, inputs, send } = page();
  send('pointerdown', slider);
  slider.value = '90';
  send('pointerup', slider);
  send('pointercancel', slider);
  assert.equal(slider.value, '90');
  assert.deepEqual(inputs, []);
});

test('a scroll that changed nothing is silent; mouse and other fields are left alone', LIMIT, () => {
  const still = page();
  still.send('pointerdown', still.slider);
  still.send('pointercancel', still.slider);
  assert.deepEqual(still.inputs, []);

  for (const [type, pointer] of [['range', 'mouse'], ['number', 'touch']]) {
    const { slider, inputs, send } = page(type);
    send('pointerdown', slider, pointer);
    slider.value = '90';
    send('pointercancel', slider, pointer);
    assert.equal(slider.value, '90');
    assert.deepEqual(inputs, []);
  }
});

test('a second finger neither resets a drag nor hides a scroll', LIMIT, () => {
  const text = {};
  const drag = page();
  drag.send('pointerdown', text, 'touch', 1);
  drag.send('pointerdown', drag.slider, 'touch', 2);
  drag.slider.value = '90';
  drag.send('pointercancel', text, 'touch', 1);
  assert.equal(drag.slider.value, '90');
  assert.deepEqual(drag.inputs, []);

  const scroll = page();
  scroll.send('pointerdown', scroll.slider, 'touch', 1);
  scroll.slider.value = '90';
  scroll.send('pointerdown', text, 'touch', 2);
  scroll.send('pointerup', text, 'touch', 2);
  scroll.send('pointercancel', scroll.slider, 'touch', 1);
  assert.equal(scroll.slider.value, '40');
});

test('the page turns it on for the whole document', LIMIT, () => {
  const read = (name) => readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
  assert.match(read('index.html'), /<script type="module"[^>]* src="\.\/js\/below\.mjs"/);
  assert.match(read('js/below.mjs'), /^import \{ keepValueOnScroll \} from '\.\/touch\.mjs';$/m);
  assert.match(read('js/below.mjs'), /^keepValueOnScroll\(document\);$/m);
});
