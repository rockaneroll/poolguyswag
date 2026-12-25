/** Entry point for the smaller things under the first screen. */

import { initEdges } from './edges.mjs';
import { initParts } from './parts.mjs';
import { initPrint } from './print.mjs';
import { keepValueOnScroll } from './touch.mjs';

/** The heading of the install deck names the way that is selected. */
function initInstallHeading() {
  const title = document.getElementById('install-title');
  const tabs = document.querySelector('#install [role="tablist"]');
  if (!title || !tabs) return;
  const show = () => {
    const text = tabs.querySelector('[aria-selected="true"]')?.dataset.heading;
    if (!text || text === title.textContent) return;
    title.textContent = text;
    // The water in the letters is a second layer that repeats the words.
    title.dataset.fill = text;
  };
  new MutationObserver(show).observe(tabs, { attributes: true, attributeFilter: ['aria-selected'], subtree: true });
  show();
}

initPrint();
initInstallHeading();
initParts();
initEdges();
keepValueOnScroll(document);
