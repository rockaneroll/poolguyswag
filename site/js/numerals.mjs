/**
 * Figures for the lanes: heavy segments on square tiles, the same
 * construction as the display face, generated at whatever size a lane can
 * hold. Whole tiles only, so strokes never come out uneven.
 */

/** Segments per figure: top, upper left, upper right, middle, lower left, lower right, bottom. */
const SEGMENTS = {
  0: '1110111', 1: '0010010', 2: '1011101', 3: '1011011', 4: '0111010',
  5: '1101011', 6: '1101111', 7: '1010010', 8: '1111111', 9: '1111011',
};

/**
 * @typedef {object} Size In tiles.
 * @property {number} w Of one figure.
 * @property {number} h
 * @property {number} stem
 * @property {number} bar
 * @property {number} gap
 * @property {number} [mid] Row of the middle stroke, when it is not in the middle.
 * @property {number} [dry] Rows above the waterline.
 */

/**
 * @param {string} figure One digit.
 * @param {Size} size
 * @returns {boolean[][]} Rows of tiles.
 */
function drawFigure(figure, { w, h, stem, bar, mid = Math.floor((h - bar) / 2) }) {
  const [top, upLeft, upRight, middle, lowLeft, lowRight, bottom] = SEGMENTS[figure];
  const rows = Array.from({ length: h }, () => new Array(w).fill(false));
  const rect = (on, x0, y0, x1, y1) => {
    if (on !== '1') return;
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) rows[y][x] = true;
  };
  rect(top, 0, 0, w, bar);
  rect(middle, 0, mid, w, mid + bar);
  rect(bottom, 0, h - bar, w, h);
  rect(upLeft, 0, 0, stem, mid + bar);
  rect(upRight, w - stem, 0, w, mid + bar);
  rect(lowLeft, 0, mid, stem, h);
  rect(lowRight, w - stem, mid, w, h);
  return rows;
}

/** Strokes that keep the counters of an 8 open at any size. */
function strokes(w, h, gap) {
  const stem = Math.max(1, w < 7 ? Math.round(w * 0.34) : Math.floor(w * 0.34));
  const bar = Math.max(1, Math.min(Math.round(w * 0.27), Math.floor((h - 4) / 3)));
  return { w, h, stem, bar, gap };
}

/**
 * Largest numeral size for a lane of the given inner width.
 * @param {number} width Tiles available.
 * @param {number} digits How many figures must fit.
 */
export function numeralSize(width, digits) {
  const gap = Math.max(1, Math.round(width / 16));
  const w = Math.max(4, Math.floor((width - gap * (digits - 1)) / digits));
  return strokes(w, Math.max(7, Math.round(w * 1.85)), gap);
}

/**
 * Largest numeral that stands in the water. About seven tenths are dry. The
 * waterline cuts through the lower holes below their middle, and they are the
 * taller ones: so the dry part alone already tells an 8 from an A, and the
 * legs can be seen coming to their bottom stroke in the water.
 * @param {number} air Tiles free above the waterline.
 * @param {number} water Tiles free below it.
 * @param {number} width Tiles across. @param {number} digits
 * @returns {Size}
 */
export function standingSize(air, water, width, digits) {
  let best = null;
  for (let bar = 1; bar < 14; bar += 1) {
    for (let upper = Math.max(2, bar - 2); upper <= bar * 2; upper += 1) {
      const lower = Math.round(upper * 1.5);
      const mid = bar + upper;
      const h = mid + bar + lower + bar;
      const dry = mid + bar + Math.max(1, Math.round(lower * 0.6));
      if (dry > air || h - dry > water || dry / h > 0.74) continue;
      // Narrow lanes get a condensed cut rather than a small one.
      const gap = Math.max(1, Math.round(h / 14));
      const w = Math.min(Math.round(h * 0.45), Math.floor((width - gap * (digits - 1)) / digits));
      if (w < h * 0.34 || w < 3) continue;
      const stem = Math.max(1, Math.round(w * 0.32));
      const taste = Math.abs(upper / bar - 1.1) + Math.abs(bar / stem - 0.95) + Math.abs(dry / h - 0.7) * 4;
      if (!best || h > best.h + 1 || (h >= best.h - 1 && taste < best.taste)) best = { w, h, stem, bar, gap, mid, dry, taste };
    }
  }
  if (best) return best;
  // No room for a good one: a plain small one, still no taller than the air it has.
  const small = numeralSize(Math.min(width, Math.floor(air * 1.1)), digits);
  return { ...small, dry: Math.min(small.h, 7) };
}

/**
 * A whole number as one bitmap.
 * @param {string} text Digits only.
 * @param {Size} size
 * @returns {{ w: number, h: number, on: (x: number, y: number) => boolean }}
 */
export function numeral(text, size) {
  // A one is a single stem; as wide as the others it would leave a gap.
  const wide = Array.from(text, (figure) => (figure === '1' ? { ...size, w: size.stem } : size));
  const figures = Array.from(text, (figure, i) => drawFigure(figure, wide[i]));
  let w = -size.gap;
  const starts = wide.map((one) => { const at = w + size.gap; w = at + one.w; return at; });
  return {
    w,
    h: size.h,
    on(x, y) {
      if (x < 0 || y < 0 || y >= size.h) return false;
      const index = starts.findLastIndex((start) => x >= start);
      return figures[index]?.[y][x - starts[index]] === true;
    },
  };
}
