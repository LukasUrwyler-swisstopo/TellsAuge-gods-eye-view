/**
 * @file Intro der Ladeanzeige: Die Zeichen der Tell-ASCII-Art (index.html,
 * scripts/build-tell-logo.py) fallen wie in "Matrix" den Bildschirm herunter,
 * in den Farben des Bildes an ihrer Stelle (public/tell-ascii-colors.png);
 * nach `rainMs` schichten sie sich Spalte für Spalte von unten auf, bis nach
 * weiteren `stackMs` das ganze Bild steht. Danach bleibt die ASCII-Art (das
 * <pre> mit den Farben aus public/tell-ascii-colors.png), bis die Startansicht
 * geladen ist (app/startupChrome.js blendet die Ladeanzeige aus).
 *
 * Gezeichnet wird auf zwei Canvas im Raster des <pre> (gleiche Zellen):
 * der Regen jedes Bild neu, die gestapelten Zeichen nur einmal. Bei
 * "Bewegung reduzieren" entfällt die Animation.
 * @module app/loaderIntro
 */

/** Zeichen des Regens: die Zeichen der ASCII-Art (gleiche Laufweite). */
const RAIN_CHARS = ".'`^\",:;Il!i~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW8%B@$0123456789";
const TRAIL = 14;
const FALLBACK_COLOR = 'rgba(206, 202, 190, 0.72)';
const FALLBACK_RAIN = 'rgb(206, 202, 190)';
const FALLBACK_HEAD = 'rgb(240, 238, 232)';
/** Regen über dunklen Stellen (Statue) bleibt so hell, dass man ihn sieht. */
const MIN_RAIN_LEVEL = 70;

/**
 * Farben des Regens je Zelle aus den Bildfarben: Schweif in der Farbe der
 * Zelle (dunkle Stellen auf ein Mindestmass aufgehellt), Kopf zur Hälfte
 * mit Weiss gemischt.
 * @param {Uint8ClampedArray} data RGBA je Zelle.
 * @returns {{trail: string[], head: string[]}}
 */
export function rainPalette(data) {
  const cells = Math.floor(data.length / 4);
  const trail = new Array(cells);
  const head = new Array(cells);
  for (let i = 0; i < cells; i += 1) {
    let r = data[i * 4];
    let g = data[i * 4 + 1];
    let b = data[i * 4 + 2];
    const level = Math.max(r, g, b);
    if (level < MIN_RAIN_LEVEL) {
      const lift = MIN_RAIN_LEVEL - level;
      r += lift;
      g += lift;
      b += lift;
    }
    trail[i] = `rgb(${r}, ${g}, ${b})`;
    head[i] = `rgb(${Math.round((r + 255) / 2)}, ${Math.round((g + 255) / 2)}, ${Math.round((b + 255) / 2)})`;
  }
  return { trail, head };
}

let current = null;

/** Wann das Intro durch ist (sofort, wenn es nie lief). */
export function loaderIntroFinished() {
  return current?.done ?? Promise.resolve();
}

/**
 * Höhe des Stapels einer Spalte als Anteil (0…1) zum Fortschritt `progress`
 * (0…1) der Stapelphase: wellige Oberkante, am Ende überall voll.
 */
export function stackShare(progress, column) {
  const p = Math.min(1, Math.max(0, progress));
  const eased = p * p * (3 - 2 * p);
  const jitter = 0.06 * Math.sin(column * 0.21 + 1.3) + 0.04 * Math.sin(column * 0.57 + 0.4);
  return Math.min(1, Math.max(0, eased * 1.2 - 0.1 + jitter));
}

/** Farbe je Zelle aus dem Bild mit einem Pixel je Zeichen; null ohne Bild. */
async function loadCellColors(url, cols, rows) {
  try {
    const image = new Image();
    image.decoding = 'async';
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = cols;
    canvas.height = rows;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, cols, rows);
    return ctx.getImageData(0, 0, cols, rows).data;
  } catch {
    return null;
  }
}

/**
 * Das Intro abspielen.
 * @param {HTMLElement|null} loadingScreen #loading-screen
 * @param {{rainMs?: number, stackMs?: number, fadeMs?: number}} [options]
 * @returns {{done: Promise<void>, stop: () => void}}
 */
export function playLoaderIntro(loadingScreen, { rainMs = 2000, stackMs = 5000, fadeMs = 450 } = {}) {
  const skip = { done: Promise.resolve(), stop() {} };
  const stage = loadingScreen?.querySelector?.('.loader-stage');
  const pre = stage?.querySelector?.('.loader-ascii');
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (!stage || !pre || reduced || typeof requestAnimationFrame !== 'function') return skip;
  const lines = pre.textContent.split('\n');
  const rows = lines.length;
  const cols = Math.max(...lines.map((line) => line.length));
  // Zellen 1 em × 1 em (Glyphe 0.6 em + 0.4 em Abstand, Zeilenhöhe 1, siehe
  // controls.css), unabhängig davon, ob die Webschrift schon geladen ist.
  const fontSize = parseFloat(getComputedStyle(pre).fontSize);
  const rect = pre.getBoundingClientRect();
  if (!rows || !cols || !(fontSize > 0)) return skip;
  const cellW = fontSize;
  const cellH = fontSize;
  const box = { left: rect.left, top: rect.top, width: cols * cellW, height: rows * cellH };
  const dpr = Math.min(1.5, globalThis.devicePixelRatio || 1);
  const make = (className) => {
    const canvas = document.createElement('canvas');
    canvas.className = `loader-intro ${className}`;
    canvas.width = Math.round(box.width * dpr);
    canvas.height = Math.round(box.height * dpr);
    canvas.style.width = `${box.width}px`;
    canvas.style.height = `${box.height}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.scale(dpr, dpr);
    ctx.font = `${fontSize}px 'JetBrains Mono', Consolas, monospace`;
    ctx.textBaseline = 'top';
    return { canvas, ctx };
  };
  const rain = make('loader-intro-rain');
  const pile = make('loader-intro-pile');
  if (!rain || !pile) return skip;
  stage.prepend(rain.canvas, pile.canvas);
  loadingScreen.classList.add('is-intro');

  // Nur die sichtbaren Zellen zeichnen (das Raster kann über den Rand ragen).
  const firstCol = Math.max(0, Math.floor(-box.left / cellW));
  const lastCol = Math.min(cols - 1, Math.ceil((innerWidth - box.left) / cellW));
  const lastRow = Math.min(rows - 1, Math.ceil((innerHeight - box.top) / cellH));
  const visibleRows = lastRow + 1;

  let colors = null;
  let palette = null;
  void loadCellColors('/tell-ascii-colors.png', cols, rows).then((data) => {
    colors = data;
    if (data) palette = rainPalette(data);
  });
  const random = () => RAIN_CHARS[Math.floor(Math.random() * RAIN_CHARS.length)];
  const columns = [];
  // Gestaffelt, aber schon in der ersten Sekunde dicht.
  for (let c = firstCol; c <= lastCol; c += 1)
    columns.push({
      c,
      y: Math.random() * visibleRows * 0.5 - Math.random() * 20,
      speed: 26 + Math.random() * 34,
      trail: Array.from({ length: TRAIL }, random),
      top: visibleRows, // erste gestapelte Zeile (darunter alles gesetzt)
    });

  /** Zellen von `from` bis `to - 1` einer Spalte endgültig setzen. */
  function settle(column, from, to) {
    const { ctx } = pile;
    for (let r = from; r < to; r += 1) {
      const char = lines[r]?.[column.c];
      if (!char || char === ' ') continue;
      if (colors) {
        const i = (r * cols + column.c) * 4;
        ctx.fillStyle = `rgba(${colors[i]}, ${colors[i + 1]}, ${colors[i + 2]}, 0.9)`;
      } else ctx.fillStyle = FALLBACK_COLOR;
      ctx.fillText(char, column.c * cellW, r * cellH);
    }
  }

  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  let frame = 0;
  let last = performance.now();
  const start = last;
  let finished = false;

  function finish() {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(frame);
    // Die echte ASCII-Art (gleiches Raster) einblenden, die Canvas ausblenden.
    loadingScreen.classList.remove('is-intro');
    rain.canvas.style.opacity = '0';
    pile.canvas.style.transition = `opacity ${fadeMs}ms ease`;
    pile.canvas.style.opacity = '0';
    setTimeout(() => {
      rain.canvas.remove();
      pile.canvas.remove();
      resolveDone();
    }, fadeMs);
  }

  function tick(now) {
    if (finished) return;
    const t = now - start;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const stacking = t > rainMs;
    const progress = stacking ? (t - rainMs) / stackMs : 0;
    // Stapel wachsen lassen (nur neue Zellen zeichnen).
    if (stacking)
      for (const column of columns) {
        const top = visibleRows - Math.round(stackShare(progress, column.c) * visibleRows);
        if (top < column.top) {
          settle(column, top, column.top);
          column.top = top;
        }
      }
    // Regen: fällt bis auf den Stapel und beginnt oben neu.
    const { ctx } = rain;
    ctx.clearRect(0, 0, box.width, box.height);
    for (const column of columns) {
      column.y += column.speed * dt;
      // Der ganze Schweif ist im Stapel versunken: oben neu beginnen.
      if (column.y >= column.top + TRAIL) {
        column.y = -Math.random() * 12;
        column.speed = 26 + Math.random() * 34;
      }
      if (Math.random() < 0.15) column.trail[Math.floor(Math.random() * TRAIL)] = random();
    }
    // In den Farben des Bildes: der Kopf hell, der Schweif blendet aus.
    for (let k = TRAIL - 1; k >= 0; k -= 1) {
      ctx.globalAlpha = k === 0 ? 1 : (1 - k / TRAIL) * 0.85;
      const colorsOf = palette ? (k === 0 ? palette.head : palette.trail) : null;
      if (!colorsOf) ctx.fillStyle = k === 0 ? FALLBACK_HEAD : FALLBACK_RAIN;
      for (const column of columns) {
        const row = Math.floor(column.y) - k;
        if (row < 0 || row >= column.top) continue;
        if (colorsOf) ctx.fillStyle = colorsOf[row * cols + column.c];
        ctx.fillText(column.trail[k], column.c * cellW, row * cellH);
      }
    }
    ctx.globalAlpha = 1;
    if (t >= rainMs + stackMs) {
      for (const column of columns) {
        if (column.top > 0) settle(column, 0, column.top);
        column.top = 0;
      }
      finish();
      return;
    }
    frame = requestAnimationFrame(tick);
  }
  frame = requestAnimationFrame(tick);

  const intro = { done, stop: finish };
  current = intro;
  return intro;
}
