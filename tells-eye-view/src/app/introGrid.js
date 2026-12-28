/**
 * @file Das Zeichenraster des Intros (app/loaderIntro.js): dieselben Zellen wie
 * die Tell-ASCII-Art. Jede Zelle hat ein Zeichen und eine Farbe; die Zeichen
 * sind immer gleich gross, nur ihre Belegung wechselt.
 *
 * Schnell bei vielen Tausend Zellen: je Zeile ein `fillText` in Weiss, die
 * Farben als Bild mit einem Pixel je Zelle darüber (`source-in`).
 * @module app/introGrid
 */

const SPACE = 32;
/** Dunkler Grund hinter den Zeichen (#0a0a0f). */
const GROUND = [10, 10, 15];

/**
 * @param {object} options
 * @param {number} options.cols
 * @param {number} options.rows
 * @param {number} options.cell Zellgrösse in CSS-Pixeln
 * @param {number} options.left Lage des Rasters im Fenster
 * @param {number} options.top
 * @param {number} options.width Fenster
 * @param {number} options.height
 * @param {string} options.className
 * @param {boolean} [options.opaque] Zellen mit dunklem Grund (über der Karte)
 */
export function createIntroGrid({ cols, rows, cell, left, top, width, height, className, opaque = false }) {
  const canvas = document.createElement('canvas');
  const dpr = Math.min(1.5, globalThis.devicePixelRatio || 1);
  canvas.className = className;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  Object.assign(canvas.style, { width: `${width}px`, height: `${height}px` });
  const ctx = canvas.getContext('2d');
  const tint = document.createElement('canvas');
  tint.width = cols;
  tint.height = rows;
  const tintCtx = tint.getContext('2d');
  if (!ctx || !tintCtx) return null;
  const image = tintCtx.createImageData(cols, rows);
  const codes = new Uint16Array(cols * rows).fill(SPACE);
  const font = `${cell}px 'JetBrains Mono', Consolas, monospace`;
  // Nur die sichtbaren Zellen (das Raster ragt über das Fenster hinaus).
  const c0 = Math.max(0, Math.floor(-left / cell));
  const c1 = Math.min(cols, Math.ceil((width - left) / cell));
  const r0 = Math.max(0, Math.floor(-top / cell));
  const r1 = Math.min(rows, Math.ceil((height - top) / cell));
  const spaced = 'letterSpacing' in ctx;
  let metrics = null;

  /** Grundlinie wie im <pre> (Zeilenhöhe 1), Zeichenabstand auf die Zelle. */
  function measure() {
    ctx.font = font;
    if (spaced) ctx.letterSpacing = '0px';
    const m = ctx.measureText('M');
    const [up, down] = [m.fontBoundingBoxAscent ?? 0.8 * cell, m.fontBoundingBoxDescent ?? 0.2 * cell];
    metrics = { glyph: m.width, base: (cell - up - down) / 2 + up };
  }

  return {
    canvas,
    cols,
    rows,
    cell,
    left,
    top,
    visible: { c0, c1, r0, r1 },
    codes,
    /** Farben und Deckkraft je Zelle, RGBA. */
    colors: image.data,
    clear() {
      codes.fill(SPACE);
      image.data.fill(0);
    },
    /** Alles auf `keep` seiner Deckkraft abschwächen: Bewegtes zieht einen Schweif. */
    fade(keep) {
      for (let i = 0; i < codes.length; i += 1) {
        const at = i * 4 + 3;
        if (!image.data[at]) continue;
        image.data[at] *= keep;
        if (image.data[at] < 24) {
          image.data[at] = 0;
          codes[i] = SPACE;
        }
      }
    },
    set(index, code, r, g, b, alpha = 1) {
      const at = index * 4;
      codes[index] = code;
      image.data[at] = r;
      image.data[at + 1] = g;
      image.data[at + 2] = b;
      image.data[at + 3] = 255 * alpha;
    },
    /** `ground`: Deckung des dunklen Grunds je Zelle (0 … 255), weich verlaufend statt der Kästchen von `opaque`. */
    draw({ ground = null } = {}) {
      if (!metrics) measure();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = font;
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#fff';
      if (spaced) ctx.letterSpacing = `${cell - metrics.glyph}px`;
      for (let r = r0; r < r1; r += 1) {
        const y = top + r * cell + metrics.base;
        if (spaced) ctx.fillText(String.fromCharCode.apply(null, codes.subarray(r * cols + c0, r * cols + c1)), left + c0 * cell, y);
        else for (let c = c0; c < c1; c += 1) if (codes[r * cols + c] !== SPACE) ctx.fillText(String.fromCharCode(codes[r * cols + c]), left + c * cell, y);
      }
      tintCtx.putImageData(image, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.globalCompositeOperation = 'source-in';
      ctx.drawImage(tint, left, top, cols * cell, rows * cell);
      if (ground) {
        const soft = tintCtx.createImageData(cols, rows);
        for (let i = 0; i < ground.length; i += 1) {
          soft.data.set(GROUND, i * 4);
          soft.data[i * 4 + 3] = ground[i];
        }
        tintCtx.putImageData(soft, 0, 0);
        ctx.globalCompositeOperation = 'destination-over';
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(tint, left, top, cols * cell, rows * cell);
        return;
      }
      if (!opaque) return;
      // Dunkler Grund hinter jeder belegten Zelle; leere geben die Karte frei.
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = `rgb(${GROUND.join(' ')})`;
      for (let r = r0; r < r1; r += 1) {
        let from = -1;
        for (let c = c0; c <= c1; c += 1) {
          const filled = c < c1 && image.data[(r * cols + c) * 4 + 3] > 0;
          if (filled && from < 0) from = c;
          else if (!filled && from >= 0) {
            // Etwas überlappend: sonst schimmern Haarlinien durch.
            ctx.fillRect(left + from * cell, top + r * cell, (c - from) * cell + 0.5, cell + 0.5);
            from = -1;
          }
        }
      }
    },
  };
}
