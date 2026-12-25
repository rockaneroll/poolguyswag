/**
 * A swipe that begins on a slider is meant for the page, but a browser moves
 * the slider at the first touch already. When the swipe turns out to be a
 * scroll, the slider gets back the value it had.
 */

/** @param {EventTarget} root */
export function keepValueOnScroll(root) {
  /** What each finger holds: another finger says nothing about this one. */
  const held = new Map();
  root.addEventListener('pointerdown', ({ target, pointerId, pointerType }) => {
    if (pointerType !== 'mouse' && target?.type === 'range') held.set(pointerId, { slider: target, value: target.value });
  }, true);
  root.addEventListener('pointerup', ({ pointerId }) => { held.delete(pointerId); }, true);
  // The browser cancels the pointer at the moment it takes over to scroll.
  root.addEventListener('pointercancel', ({ pointerId }) => {
    const touch = held.get(pointerId);
    held.delete(pointerId);
    if (!touch || touch.slider.value === touch.value) return;
    touch.slider.value = touch.value;
    touch.slider.dispatchEvent(new Event('input', { bubbles: true }));
  }, true);
}
