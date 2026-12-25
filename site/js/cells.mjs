/**
 * Character-cell surface: a grid of monospace cells drawn on one canvas.
 *
 * A scene only writes three bytes per cell (glyph, ink, ground) into `data`.
 * The grid is uploaded as a tiny texture and a fragment shader looks every
 * glyph up in an atlas, so a full-bleed frame costs one draw call. Browsers
 * without WebGL2 get the same picture from a 2D path that repaints only the
 * cells that changed.
 *
 * Every cell is twice as tall as wide. Half blocks therefore give square
 * tiles, and the numerals and pictures are all built from those tiles.
 */

const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));

/**
 * Own bitmaps, 8 x 16 like an old character ROM. They tile without seams,
 * which font glyphs do not promise at every size.
 */
const BITMAPS = {
  // Ordered dither at 1/8, 1/4, 1/2, 3/4: the shades of the ramp.
  d1: '1000100000000000001000100000000010001000000000000010001000000000',
  d2: '1000100000100010100010000010001010001000001000101000100000100010',
  d4: '1010101001010101101010100101010110101010010101011010101001010101',
  d6: '1101110101110111110111010111011111011101011101111101110101110111',
  // Lane rope: one float per cell.
  bead: '0011110001111110111111111111111111111111111111110111111000111100',
  // Short crests, thin and thick, drawn so neighbours join up.
  crest: '0000000000000000000000000001100000111100011001101100001100000000',
  swell: '0000000000000000001111000111111011100111110000111000000100000000',
  drop: '0000000000011000001111000011110001111110011111100011110000000000',
  slot: '0110011001100110011001100110011001100110011001100110011001100110',
};

const NAMED = ['full', 'up', 'down', ...Object.keys(BITMAPS)];

/** Glyph name or character -> index in the atlas. */
export const GLYPH = Object.freeze(Object.fromEntries([
  ...ASCII.map((char, i) => [char, i]),
  ...NAMED.map((name, i) => [name, ASCII.length + i]),
]));

const COUNT = ASCII.length + NAMED.length;

/** White-on-clear strip with every glyph once, at device resolution. */
function buildAtlas(cw, ch) {
  const strip = document.createElement('canvas');
  strip.width = cw * COUNT;
  strip.height = ch;
  const ctx = strip.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  // JetBrains Mono advances 0.6em; a touch larger keeps thin signs visible.
  ctx.font = `700 ${cw / 0.6}px "JetBrains Mono", monospace`;
  ASCII.forEach((char, i) => ctx.fillText(char, (i + 0.5) * cw, ch * 0.72));

  NAMED.forEach((name, i) => {
    const x0 = (ASCII.length + i) * cw;
    if (name === 'full') ctx.fillRect(x0, 0, cw, ch);
    else if (name === 'up') ctx.fillRect(x0, 0, cw, ch / 2);
    else if (name === 'down') ctx.fillRect(x0, ch / 2, cw, ch / 2);
    else {
      const bits = BITMAPS[name];
      // Half-height patterns repeat so that one tile keeps its texture.
      const tall = name === 'bead' || name === 'crest' || name === 'swell' || name === 'drop' ? 8 : 16;
      for (let y = 0; y < tall; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          if (bits[(y % 8) * 8 + x] !== '1') continue;
          const left = Math.round((x * cw) / 8);
          const top = Math.round((y * ch) / tall);
          ctx.fillRect(x0 + left, top, Math.round(((x + 1) * cw) / 8) - left, Math.round(((y + 1) * ch) / tall) - top);
        }
      }
    }
  });
  return strip;
}

const VERTEX = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}`;

const FRAGMENT = `#version 300 es
precision highp float;precision highp usampler2D;
uniform usampler2D cells;uniform sampler2D atlas;uniform vec3 palette[32];
uniform ivec2 cell;uniform int height;out vec4 color;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);p.y=height-1-p.y;
  ivec2 at=p/cell;ivec2 in_=p-at*cell;
  uvec4 c=texelFetch(cells,at,0);
  float ink=texelFetch(atlas,ivec2(int(c.r)*cell.x+in_.x,in_.y),0).a;
  color=vec4(mix(palette[c.b],palette[c.g],ink),1.);
}`;

/** @param {string} hex @returns {number[]} 0..1 channels */
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

function glPainter(canvas) {
  // Opaque canvases of exactly the viewport size are handed straight to the
  // display by some browsers and come out misplaced; an alpha channel avoids it.
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, powerPreference: 'low-power' });
  if (!gl) return null;
  let at = null;
  /** Program and textures; all of it is gone when the browser takes the context. */
  const build = () => {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program);
    at = (name) => gl.getUniformLocation(program, name);
    for (const unit of [0, 1]) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.NEAREST);
      for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE);
    }
    gl.uniform1i(at('cells'), 0);
    gl.uniform1i(at('atlas'), 1);
    return true;
  };
  if (!build()) return null;

  let size = null;
  let last = null;
  const resize = (next) => {
    size = next;
    const { cw, ch, atlas, palette } = next;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2i(at('cell'), cw, ch);
    gl.uniform1i(at('height'), canvas.height);
    gl.uniform3fv(at('palette'), new Float32Array(96).map((_, i) => (palette[(i / 3) | 0] ? rgb(palette[(i / 3) | 0])[i % 3] : 0)));
    gl.activeTexture(gl.TEXTURE1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
  };
  const paint = (data, cols, rows) => {
    last = [data, cols, rows];
    if (gl.isContextLost()) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8UI, cols, rows, 0, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, data);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  // A phone may take the context away while the page is in the background.
  // Without this the picture would stay black, also where nothing moves.
  // It may never come back, and a lost canvas is an opaque white sheet: it
  // stays out of sight until there is a picture again.
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    canvas.classList.add('is-lost');
  });
  canvas.addEventListener('webglcontextrestored', () => {
    if (!build() || !size) return;
    resize(size);
    if (last) paint(...last);
    canvas.classList.remove('is-lost');
  });
  return { resize, paint };
}

function flatPainter(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false });
  let shown = null;
  let size = null;
  let inks = [];
  return {
    resize(next) {
      size = next;
      shown = null;
      // One tinted strip per ink: tinting per cell would cost far more.
      inks = next.palette.map((color) => {
        const strip = document.createElement('canvas');
        strip.width = next.atlas.width;
        strip.height = next.atlas.height;
        const tint = strip.getContext('2d');
        tint.drawImage(next.atlas, 0, 0);
        tint.globalCompositeOperation = 'source-in';
        tint.fillStyle = color;
        tint.fillRect(0, 0, strip.width, strip.height);
        return strip;
      });
    },
    paint(data, cols, rows) {
      const { cw, ch, palette } = size;
      for (let i = 0; i < cols * rows; i += 1) {
        const at = i * 4;
        if (shown && shown[at] === data[at] && shown[at + 1] === data[at + 1] && shown[at + 2] === data[at + 2]) continue;
        const x = (i % cols) * cw;
        const y = ((i / cols) | 0) * ch;
        ctx.fillStyle = palette[data[at + 2]];
        ctx.fillRect(x, y, cw, ch);
        if (data[at] !== 0) ctx.drawImage(inks[data[at + 1]], data[at] * cw, 0, cw, ch, x, y, cw, ch);
      }
      shown = data.slice();
    },
  };
}

export class CellGrid {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {string[]} palette Up to 32 #rrggbb colours; cells refer to them by index.
   * @param {(cssWidth: number) => number} cellWidth Wanted cell width in CSS pixels.
   */
  constructor(canvas, palette, cellWidth) {
    this.canvas = canvas;
    this.palette = palette;
    this.cellWidth = cellWidth;
    this.painter = glPainter(canvas) ?? flatPainter(canvas);
    this.cols = 0;
    this.rows = 0;
    this.data = new Uint8Array(0);
  }

  /** Fits the grid to the canvas box. @returns {boolean} true when it changed */
  fit() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (w === 0 || h === 0) return false;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.max(4, Math.round(this.cellWidth(w) * dpr));
    const ch = cw * 2;
    const width = Math.round(w * dpr);
    const height = Math.round(h * dpr);
    if (width === this.canvas.width && height === this.canvas.height && cw === this.cw) return false;
    this.canvas.width = width;
    this.canvas.height = height;
    this.cw = cw;
    this.ch = ch;
    /** CSS pixels per tile; a tile is one cell wide and half a cell tall. */
    this.tile = cw / dpr;
    this.cols = Math.ceil(width / cw);
    this.rows = Math.ceil(height / ch);
    this.data = new Uint8Array(this.cols * this.rows * 4);
    this.painter.resize({ cw, ch, atlas: buildAtlas(cw, ch), palette: this.palette });
    return true;
  }

  /** Writes one cell. */
  put(x, y, glyph, ink, ground) {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
    const at = (y * this.cols + x) * 4;
    this.data[at] = glyph;
    this.data[at + 1] = ink;
    this.data[at + 2] = ground;
  }

  /** Ground colour of a cell, for scenes that draw on top of one another. */
  ground(x, y) {
    return this.data[(y * this.cols + x) * 4 + 2];
  }

  /**
   * Fills one square tile (y counts half rows) and keeps the other half of
   * its cell when that half is a flat colour too.
   */
  tileAt(x, ty, ink) {
    if (x < 0 || ty < 0 || x >= this.cols || ty >= this.rows * 2) return;
    const at = ((ty >> 1) * this.cols + x) * 4;
    const { data } = this;
    const lower = (ty & 1) === 1;
    const g = data[at];
    let top = data[at + 2];
    let bottom = data[at + 2];
    if (g === GLYPH.up) top = data[at + 1];
    else if (g === GLYPH.down) bottom = data[at + 1];
    else if (g === GLYPH.full) top = bottom = data[at + 1];
    if (lower) bottom = ink;
    else top = ink;
    data[at] = GLYPH.up;
    data[at + 1] = top;
    data[at + 2] = bottom;
  }

  /** Writes a line of text, one character per cell. */
  text(x, y, string, ink, ground) {
    for (let i = 0; i < string.length; i += 1) {
      this.put(x + i, y, GLYPH[string[i]] ?? 0, ink, ground ?? this.ground(x + i, y));
    }
  }

  paint() {
    this.painter.paint(this.data, this.cols, this.rows);
  }
}
