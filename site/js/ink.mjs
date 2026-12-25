/** Palette of the lanes. Slots 5 and 6 are also what the route is drawn with. */

export const INK = {
  air: 0, sun: 1, mid: 2, deep: 3, floor: 4, white: 5, hot: 6,
  /** Paint under water, cool and yellow. */
  wet: 7, hotWet: 8,
  /** Signs in the water, from lit to barely there. */
  light: 9, soft: 10, dim: 11, faint: 12,
  hotPale: 13, hotDim: 14, hole: 15,
};

/** Water grounds from the surface down. */
export const DEPTHS = [INK.sun, INK.mid, INK.deep, INK.floor];

/** Two steps of light on each of the four grounds follow the named slots. */
const GLOW = 16;
const SHEEN = 20;

/** From plain water to the heart of a thread of light, for each ground. */
export const TONES = DEPTHS.map((ground, i) => [ground, GLOW + i, SHEEN + i, INK.light, INK.white]);
export const HOT_TONES = DEPTHS.map((ground, i) => [ground, GLOW + i, INK.hotDim, INK.hot, INK.hotPale]);

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function mix(a, b, t) {
  const to = channels(b);
  return `#${channels(a).map((v, i) => Math.round(v + (to[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * @param {{ air: string, water: string, paint: string, dim: string, depths?: string[] }} colors
 *   Without `depths` the four grounds are derived from `water`.
 */
export function palette({ air, water, paint, dim, depths }) {
  const grounds = depths ?? [water, mix(water, '#020F38', 0.16), mix(water, '#020F38', 0.32), mix(water, '#020F38', 0.48)];
  return [
    air, ...grounds, '#FFFFFF', '#FFE04A', paint, '#D9B52E',
    '#C3D5FF', '#79A2FF', '#3F78FF', dim, '#FFF6C2', '#CDB13A', '#020F38',
    ...grounds.map((ground, i) => mix(ground, '#4D86FF', 0.42 - i * 0.03)),
    ...grounds.map((ground, i) => mix(ground, '#8FB4FF', 0.72 - i * 0.06)),
  ];
}
