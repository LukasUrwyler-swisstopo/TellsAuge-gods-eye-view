/**
 * @file Der letzte Teil des Intros (app/loaderIntro.js): Die Zeichen über der
 * Karte formen sich zu den echten Bildpunkten. Jede Zelle hat dafür
 * `SUB` × `SUB` Punkte: Die Striche ihres Zeichens wachsen, bis die Zelle voll
 * ist, und nehmen dabei die Farbe der Karte an dieser Stelle an. Ist eine Zelle
 * fertig, gibt sie die Karte darunter frei. Das läuft als Welle von der Mitte
 * nach aussen.
 * @module app/introReveal
 */

/** Punkte je Zelle und Richtung; etwa ein Bildschirmpixel (Zelle 7–13 px). */
export const SUB = 8;
/** Anteil der Zeit, den eine einzelne Zelle braucht. */
const SPAN = 0.5;
/** Dunkler Grund der Zeichen, wie `background` in introGrid.js. */
const GROUND = [10, 10, 15];
const SPACE = 32;

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

/**
 * Abstand jedes Punkts zum nächsten Strich des Zeichens (in Punkten): 0 auf dem
 * Strich, grösser daneben. So lässt sich der Strich gleichmässig verdicken.
 * @param {ArrayLike<number>} coverage Deckung 0…1, `SUB` × `SUB`
 */
export function strokeDistance(coverage) {
  const out = new Float32Array(SUB * SUB).fill(SUB);
  for (let q = 0; q < out.length; q += 1) {
    if (coverage[q] < 0.05) continue;
    const [qx, qy] = [q % SUB, Math.floor(q / SUB)];
    for (let p = 0; p < out.length; p += 1) out[p] = Math.min(out[p], Math.hypot((p % SUB) - qx, Math.floor(p / SUB) - qy) + 1 - coverage[q]);
  }
  return out;
}

/** Deckung eines Punkts mit Strichabstand `distance`; `t` 0 (Zeichen) … 1 (volle Zelle). */
export const swell = (distance, t) => clamp01(1 - distance + t * 1.5 * SUB);

/**
 * @param {object} options
 * @param {object} options.grid Zeichenraster über der Karte (introGrid.js)
 * @param {Uint8ClampedArray|null} options.detail die Karte mit `SUB` × `SUB`
 *   Punkten je Zelle (RGBA); null: Die Zellen behalten ihre Farbe
 * @param {(index: number) => number} options.random gleichmässig 0…1 je Zelle
 * @param {{x: number, y: number, halfWidth: number, halfHeight: number}} options.centre
 *   Mitte und halbe Grösse des Kartenfensters in Zellen; was unter den Panes
 *   liegt, wird nicht gerechnet
 * @returns {{draw: (t: number) => void}|null} `t` 0 … 1
 */
export function createIntroReveal({ grid, detail, random, centre }) {
  const { cols, rows, cell, visible } = grid;
  const canvas = document.createElement('canvas');
  const width = cols * SUB;
  canvas.width = width;
  canvas.height = rows * SUB;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const image = ctx.createImageData(width, rows * SUB);
  const { data } = image;
  const codes = grid.codes.slice();
  const colors = grid.colors.slice();

  // Jedes Zeichen einmal klein zeichnen und seine Strichabstände merken.
  const shapes = new Map();
  const glyph = document.createElement('canvas');
  glyph.width = glyph.height = SUB;
  const pen = glyph.getContext('2d', { willReadFrequently: true });
  const shapeOf = (code) => {
    let shape = shapes.get(code);
    if (shape) return shape;
    pen.clearRect(0, 0, SUB, SUB);
    pen.fillStyle = '#fff';
    pen.font = `${SUB}px 'JetBrains Mono', Consolas, monospace`;
    pen.textBaseline = 'middle';
    pen.fillText(String.fromCharCode(code), 0, SUB / 2);
    const pixels = pen.getImageData(0, 0, SUB, SUB).data;
    shape = strokeDistance(Float32Array.from({ length: SUB * SUB }, (_, i) => pixels[i * 4 + 3] / 255));
    shapes.set(code, shape);
    return shape;
  };

  const offsets = Int32Array.from({ length: SUB * SUB }, (_, p) => Math.floor(p / SUB) * width + (p % SUB));
  const cells = [];
  const reach = Math.hypot(centre.halfWidth, centre.halfHeight);
  for (let r = visible.r0; r < visible.r1; r += 1)
    for (let c = visible.c0; c < visible.c1; c += 1) {
      if (Math.abs(c - centre.x) > centre.halfWidth || Math.abs(r - centre.y) > centre.halfHeight) continue;
      const index = r * cols + c;
      const when = 0.7 * Math.min(1, Math.hypot(c - centre.x, r - centre.y) / reach) + 0.3 * random(index);
      cells.push({ index, at: (r * width + c) * SUB, start: when * (1 - SPAN), state: 0 });
    }

  function paint({ index, at }, t) {
    const shape = shapeOf(codes[index] || SPACE);
    const grow = smooth(t / 0.6);
    const real = detail ? smooth((t - 0.2) / 0.5) : 0;
    const alpha = 255 * (1 - smooth((t - 0.75) / 0.25));
    const base = index * 4;
    for (let p = 0; p < SUB * SUB; p += 1) {
      const cover = swell(shape[p], grow);
      const to = (at + offsets[p]) * 4;
      for (let k = 0; k < 3; k += 1) {
        const color = real ? colors[base + k] + (detail[to + k] - colors[base + k]) * real : colors[base + k];
        data[to + k] = GROUND[k] + (color - GROUND[k]) * cover;
      }
      data[to + 3] = alpha;
    }
  }

  return {
    draw(t) {
      for (const item of cells) {
        if (item.state === 2) continue;
        const own = (t - item.start) / SPAN;
        if (own <= 0) continue;
        // Ab hier zeichnet diese Fläche die Zelle, nicht mehr das Zeichenraster.
        if (item.state === 0) grid.set(item.index, SPACE, 0, 0, 0, 0);
        paint(item, Math.min(1, own));
        item.state = own >= 1 ? 2 : 1;
      }
      ctx.putImageData(image, 0, 0);
      grid.draw();
      grid.overlay(canvas, cols * cell, rows * cell);
    },
  };
}
