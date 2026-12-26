import { landAt } from './introLandMask.js';

/**
 * @file Intro der Ladeanzeige (Tell’s Auge), nur aus den Zeichen der
 * Tell-ASCII-Art (index.html, scripts/build-tell-logo.py, Farben aus
 * public/tell-ascii-colors.png), in zwei Akten:
 *
 * 1. Orbit (`orbitMs`, 5 s): In der Mitte dreht sich ein Globus, dessen
 *    Oberfläche die Tell-Art selbst ist (um die Kugel gelegt: Farbton der
 *    Art). Er steht in einem feineren Raster mit kleineren Zeichen
 *    (`GLOBE_CELL`), die nach Dichte schattiert sind (ASCII-Schattierung mit
 *    der Rampe der Art): Kontinente (Land/Meer-Maske, app/introLandMask.js)
 *    dicht und hell, Meere locker, dunkel und bläulich, die Pole eisig,
 *    beleuchtet von links oben; die Art und ein Rauschen je Texturzelle
 *    verschieben die Stufe, so wechseln die Zeichen von Zelle zu Zelle.
 *    Satelliten aus Zeichen der Art kreisen mit Schweif auf geneigten Bahnen.
 * 2. Explosion (`morphMs`, 1.2 s, kurz): Der Globus bläht sich auf und
 *    explodiert mit Blitz und Druckwelle. Schale um Schale (vom Rand zum
 *    Kern) fliegen seine Zeichen und die der Satelliten heiss leuchtend nach
 *    aussen, schiessen etwas über ihr Ziel hinaus und setzen sich zur Art
 *    zusammen: Jede sichtbare Zelle bekommt ein Zeichen, radial abgebildet
 *    (der Rand des Globus landet aussen, der Kern in der Mitte), so dass sich
 *    das Bild aus dem Globus heraus ausdehnt.
 *
 * Danach steht die Art mindestens `holdMs` (1.5 s) und bleibt, bis die
 * Startansicht geladen ist (app/startupChrome.js). Gezeichnet wird auf zwei
 * Canvas über dem Bildschirm, im Raster des <pre> (Zellen 1 em × 1 em,
 * controls.css) bzw. im feineren des Globus: oben
 * alles Bewegte (jedes Bild neu), darunter die gelandeten Zeichen (einmal).
 * Bei "Bewegung reduzieren" entfällt das Intro; bei einer Grössenänderung des
 * Fensters springt es ans Ende.
 * @module app/loaderIntro
 */

/** Zeichen der Art für Schweife, Bahnen, Sterne und Atmosphäre (leicht → dicht). */
const FINE_CHARS = ['_', '-', '~', '!', '+', '*'];
const SATELLITE_CHARS = ['@', '#', '%', '$', '8', 'B', 'M', 'W', 'Q', '&', '0', 'O'];
const SATELLITE_COLORS = [[255, 196, 84], [255, 226, 150], [255, 150, 96], [200, 255, 170]];
const FALLBACK_COLOR = [206, 202, 190];
const GLOW = [255, 250, 235];
const ATMOSPHERE = [120, 190, 235];
const GLOBE_BODY = 'rgb(7, 11, 19)';
/** Erdachse: um die Blickachse geneigt, Nordpol leicht zum Betrachter. */
const AXIS_TILT = (23.4 * Math.PI) / 180;
const VIEW_PITCH = (16 * Math.PI) / 180;
const LIGHT = normalize([-0.55, 0.5, 0.68]);
/** Drehung des Globus in rad/s (im Morph schneller). */
const SPIN_SPEED = 0.7;
/** Globusradius als Anteil der kürzeren Bildschirmseite. */
const GLOBE_SHARE = 0.26;
const SATELLITES = 11;
const ORBIT_POINTS = 84;
const TRAIL = 12;
const STARS = 170;
/** Anteil der Zeichen, die die Satelliten abgeben (der Rest kommt vom Globus). */
const SATELLITE_SHARE = 0.12;
/** Explosion (Anteile des Morphs): Schalen lösen sich bis `SHELLS`, Flugdauer. */
const SHELLS = 0.18;
const FLIGHT_MIN = 0.45;
const FLIGHT_SPREAD = 0.3;
/** Aufblähen des Globus vor dem Bersten, Druckwelle. */
const SWELL = 0.08;
const SHOCK = 0.35;
/** Grösse fliegender Zeichen (gross beim Bersten, dann normal). */
const SIZES = [1, 1.25, 1.55];
/**
 * Rasterweite und Schrift des Globus als Anteil einer Zelle der Art, nicht
 * unter `GLOBE_MIN_PX` (kleiner sind die Zeichen nicht mehr zu erkennen).
 */
const GLOBE_CELL = 0.7;
const GLOBE_MIN_PX = 6;
/** Index der Globusschrift in den Schriften (nach `SIZES`). */
const GLOBE_FONT = SIZES.length;
/**
 * Dichterampe, mit der die Art gesetzt ist (scripts/build-tell-logo.py),
 * locker → dicht.
 */
const RAMP = " .'`^\",:;Il!i~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW8%B@$";

function normalize(v) {
  const length = Math.hypot(...v) || 1;
  return v.map((value) => value / length);
}

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const mix = (a, b, t) => a.map((value, i) => value + (b[i] - value) * t);

/** Weich beschleunigen und abbremsen (0…1 → 0…1). */
export function easeInOutCubic(x) {
  const t = clamp01(x);
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}


const easeOutBack = (x) => {
  const t = clamp01(x);
  const c = 1.4;
  return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2;
};

/** Die Zeichen der Art (ohne Leerzeichen), je einmal. */
export function artCharset(lines) {
  const set = new Set();
  for (const line of lines) for (const char of line) if (char.trim()) set.add(char);
  return [...set];
}

/** Die Zeichen der Art nach Dichte geordnet (locker → dicht). */
export function densityRamp(charset) {
  const ramp = [...RAMP].filter((char) => char !== ' ' && charset.includes(char));
  return ramp.length >= 2 ? ramp : [...charset];
}

/**
 * Zeichen einer Globusstelle (ASCII-Schattierung): Land dicht, Meer locker,
 * Eis dazwischen, je heller beleuchtet desto dichter. `grain` (−0.5…0.5)
 * verschiebt um einige Stufen der Rampe.
 */
export function shadeChar(ramp, kind, level, grain = 0) {
  const surface = kind === 'ocean' ? 0.02 + 0.2 * level : kind === 'ice' ? 0.3 + 0.5 * level : 0.32 + 0.68 * level;
  return ramp[Math.round(clamp01(surface + 0.36 * grain) * (ramp.length - 1))];
}

/** Gleichmässiges Rauschen 0…1 je ganzer Zahl (wiederholbar). */
function hash01(i) {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Körnung je Zelle der Art (−0.5…0.5) für `shadeChar`: zur Hälfte die
 * Dichte des Zeichens der Art (Leerzeichen locker), zur Hälfte Rauschen.
 */
export function textureGrain(lines, rows, cols, ramp) {
  const rank = new Map(ramp.map((char, i) => [char, i / Math.max(1, ramp.length - 1)]));
  const grain = new Float32Array(rows * cols);
  for (let r = 0; r < rows; r += 1)
    for (let c = 0; c < cols; c += 1) {
      const density = rank.get(lines[r]?.[c]) ?? 0;
      grain[r * cols + c] = Math.max(-0.5, Math.min(0.5, 0.5 * (density - 0.6) + 0.5 * (hash01(r * cols + c) - 0.5)));
    }
  return grain;
}

const textureRow = (latitude, rows) => Math.min(rows - 1, Math.max(0, Math.floor(((90 - latitude) / 180) * rows)));
const textureCol = (longitude, cols) => Math.min(cols - 1, Math.floor(((((longitude + 180) / 360) % 1) + 1) % 1 * cols));

/** Zelle der Art, die als Textur an einer Stelle des Globus liegt. */
export function textureCell(latitude, longitude, rows, cols) {
  return { row: textureRow(latitude, rows), col: textureCol(longitude, cols) };
}

/** Oberfläche an einer Stelle: Land, Meer oder (polnah) Eis. */
function surfaceKind(latitude, longitude) {
  const land = landAt(latitude, longitude);
  if (Math.abs(latitude) > 64) return land || Math.abs(latitude) > 78 ? 'ice' : 'ocean';
  return land ? 'land' : 'ocean';
}

/**
 * Eine Stelle der sichtbaren Globushälfte. `x`, `y` normiert auf den Radius
 * (y nach unten wie am Bildschirm), `spin` Drehung um die Erdachse (rad).
 * @returns {{kind: 'ocean'|'land'|'ice', level: number, latitude: number, longitude: number}|null}
 *   null ausserhalb der Scheibe; `level` Helligkeit 0…1.
 */
export function globeSample(x, y, spin) {
  const spot = globeSpot(x, y);
  if (!spot) return null;
  const longitude = spot.longitude + (spin * 180) / Math.PI;
  return { kind: surfaceKind(spot.latitude, longitude), level: spot.level, latitude: spot.latitude, longitude };
}

/**
 * Der feste Teil einer Globusstelle: Breite, Licht und Länge ohne Drehung
 * (die Drehung verschiebt nur die Länge). Null ausserhalb der Scheibe.
 * @returns {{latitude: number, longitude: number, level: number}|null}
 */
export function globeSpot(x, y) {
  const d2 = x * x + y * y;
  if (d2 > 1) return null;
  // Blickraum: x rechts, y oben, z zum Betrachter.
  const vx = x;
  const vy = -y;
  const vz = Math.sqrt(1 - d2);
  const light = Math.max(0, vx * LIGHT[0] + vy * LIGHT[1] + vz * LIGHT[2]);
  // Zurück in Erdkoordinaten: Neigung um die Blickachse, dann die Kippung.
  const ct = Math.cos(AXIS_TILT);
  const st = Math.sin(AXIS_TILT);
  const ax = vx * ct + vy * st;
  const ay = -vx * st + vy * ct;
  const cp = Math.cos(VIEW_PITCH);
  const sp = Math.sin(VIEW_PITCH);
  const by = ay * cp + vz * sp;
  const bz = -ay * sp + vz * cp;
  return {
    latitude: (Math.asin(Math.max(-1, Math.min(1, by))) * 180) / Math.PI,
    longitude: (Math.atan2(ax, bz) * 180) / Math.PI,
    level: 0.22 + 0.78 * light,
  };
}

/**
 * Farbe einer Globusstelle: Farbton der Art an dieser Stelle (`base`), die
 * Helligkeit nach Oberfläche und Licht – Land hell, Meer dunkel und
 * bläulich, Eis fast weiss. Schreibt in `out` (je Bild tausendfach: ohne
 * neue Arrays).
 */
export function globeColor(art, kind, level, out = [0, 0, 0]) {
  // Sehr dunkle Stellen der Art (die Statue) erst zu einem neutralen Ton
  // anheben, sonst blieben sie auf dem Globus schwarz.
  const raw = 0.299 * art[0] + 0.587 * art[1] + 0.114 * art[2];
  const lift = raw < 60 ? (60 - raw) / 60 : 0;
  const r = art[0] + (120 - art[0]) * lift;
  const g = art[1] + (118 - art[1]) * lift;
  const b = art[2] + (110 - art[2]) * lift;
  const luminance = Math.max(25, 0.299 * r + 0.587 * g + 0.114 * b);
  const target = kind === 'ocean' ? 40 + 105 * level : kind === 'ice' ? 90 + 160 * level : 70 + 170 * level;
  const k = target / luminance;
  out[0] = Math.min(255, r * k);
  out[1] = Math.min(255, g * k);
  out[2] = Math.min(255, b * k);
  if (kind === 'ocean') {
    out[0] += (0.45 * target - out[0]) * 0.55;
    out[1] += (0.8 * target - out[1]) * 0.55;
    out[2] += (1.35 * target - out[2]) * 0.55;
  } else if (kind === 'ice') {
    out[0] += (target - out[0]) * 0.55;
    out[1] += (target - out[1]) * 0.55;
    out[2] += (Math.min(255, target * 1.08) - out[2]) * 0.55;
  }
  return out;
}

/**
 * Satelliten auf geneigten Kreisbahnen um den Globus (Radius `radius` px).
 * Bahnebene: um die x-Achse geneigt (`inclination`), dann um die Blickachse
 * gedreht (`node`); innen schneller als aussen (Kepler: ω ~ a^−1.5).
 */
export function createSatellites(count, radius, random = Math.random, chars = SATELLITE_CHARS) {
  return Array.from({ length: count }, (_, i) => {
    const a = radius * (1.2 + 0.62 * random());
    const inclination = ((15 + 65 * random()) * Math.PI) / 180;
    const node = random() * 2 * Math.PI;
    const direction = random() < 0.75 ? 1 : -1;
    const [cn, sn, ci, si] = [Math.cos(node), Math.sin(node), Math.cos(inclination), Math.sin(inclination)];
    return {
      a,
      e1: [cn, sn, 0],
      e2: [-sn * ci, cn * ci, si],
      phase: random() * 2 * Math.PI,
      speed: direction * 2.1 * (radius / a) ** 1.5,
      char: chars[i % chars.length],
      color: SATELLITE_COLORS[i % SATELLITE_COLORS.length],
      appearMs: 250 + i * 110,
    };
  });
}

/** Punkt einer Bahn zum Winkel `angle` im Blickraum (x rechts, y oben, z vorn). */
export function orbitPoint(satellite, angle) {
  const c = Math.cos(angle) * satellite.a;
  const s = Math.sin(angle) * satellite.a;
  return {
    x: c * satellite.e1[0] + s * satellite.e2[0],
    y: c * satellite.e1[1] + s * satellite.e2[1],
    z: c * satellite.e1[2] + s * satellite.e2[2],
  };
}

/** Liegt ein Bahnpunkt hinter dem Globus (verdeckt)? */
export const behindGlobe = (point, radius) => point.z < 0 && point.x * point.x + point.y * point.y < radius * radius;

/**
 * Woher das Zeichen einer Zelle der Art kommt: dieselbe Richtung von der
 * Mitte, der Abstand im Verhältnis (Rand des Bildes ← Rand des Globus, Mitte
 * ← Kern), mit etwas Streuung. Liefert die Stelle auf dem Globus, normiert
 * auf seinen Radius (innerhalb der Scheibe), und den Abstand `rho` 0…1.
 */
export function burstSource(target, center, maxRadius, random = Math.random) {
  const dx = target.x - center.x;
  const dy = target.y - center.y;
  const rho = Math.min(0.97, (Math.hypot(dx, dy) / maxRadius) * (0.9 + 0.2 * random()));
  const angle = Math.atan2(dy, dx) + (random() - 0.5) * 0.3;
  return { x: Math.cos(angle) * rho, y: Math.sin(angle) * rho, rho };
}

/**
 * Kontrollpunkt der Explosionsbahn: etwas jenseits des Ziels (von der Mitte
 * aus, Anteil `overshoot`) und seitlich versetzt (Anteil `swerve` der
 * Flugstrecke) – die Bahn schiesst nach aussen und fällt aufs Ziel zurück.
 */
export function burstControl(start, target, center, overshoot, swerve) {
  const length = Math.hypot(target.x - start.x, target.y - start.y) || 1;
  const nx = -(target.y - start.y) / length;
  const ny = (target.x - start.x) / length;
  return {
    x: target.x + (target.x - center.x) * overshoot + nx * swerve * length,
    y: target.y + (target.y - center.y) * overshoot + ny * swerve * length,
  };
}

const easeOutCubic = (x) => 1 - (1 - clamp01(x)) ** 3;

/**
 * Lage auf der Explosionsbahn (quadratische Bézierkurve Start → Kontroll-
 * punkt → Ziel): schnell beim Bersten, abbremsend bis zur Landung. Bei 0
 * genau am Start, bei 1 genau am Ziel.
 */
export function burstFlight(start, control, target, progress) {
  const e = easeOutCubic(progress);
  const a = (1 - e) * (1 - e);
  const b = 2 * (1 - e) * e;
  const c = e * e;
  return { x: a * start.x + b * control.x + c * target.x, y: a * start.y + b * control.y + c * target.y };
}

let current = null;

/** Wann das Intro durch ist (sofort, wenn es nie lief). */
export function loaderIntroFinished() {
  return current?.done ?? Promise.resolve();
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

/** "rgb(10, 10, 15)" → [10, 10, 15] (Hintergrund der Ladeanzeige). */
function parseColor(text) {
  const parts = String(text).match(/[\d.]+/g)?.map(Number) ?? [];
  return parts.length >= 3 ? parts.slice(0, 3) : [10, 10, 15];
}

/**
 * Zeichen gesammelt zeichnen: nach Grösse und Farbe (4 Bit je Kanal)
 * gruppiert, damit Schrift und Farbe selten wechseln.
 */
function createBatch(fonts) {
  const sizes = fonts.map(() => new Map());
  const css = new Array(4096);
  return {
    add(x, y, char, r, g, b, size = 0) {
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      let bucket = sizes[size].get(key);
      if (!bucket) sizes[size].set(key, (bucket = { x: [], y: [], c: [], n: 0 }));
      const n = bucket.n;
      bucket.x[n] = x;
      bucket.y[n] = y;
      bucket.c[n] = char;
      bucket.n = n + 1;
    },
    flush(ctx) {
      sizes.forEach((map, size) => {
        let fontSet = false;
        for (const [key, bucket] of map) {
          if (!bucket.n) continue;
          if (!fontSet) {
            ctx.font = fonts[size];
            fontSet = true;
          }
          ctx.fillStyle = css[key] ??= `rgb(${((key >> 8) << 4) + 8}, ${(((key >> 4) & 15) << 4) + 8}, ${((key & 15) << 4) + 8})`;
          for (let i = 0; i < bucket.n; i += 1) ctx.fillText(bucket.c[i], bucket.x[i], bucket.y[i]);
          bucket.n = 0;
        }
      });
    },
  };
}

/**
 * Das Intro abspielen.
 * @param {HTMLElement|null} loadingScreen #loading-screen
 * @param {{orbitMs?: number, morphMs?: number, holdMs?: number, fadeMs?: number, enabled?: boolean}} [options]
 *   `holdMs`: so lange steht die fertige Art mindestens, bevor `done` folgt.
 *   `enabled: false` (Einstellungen ▸ Allgemein): ohne Intro, gleich die Tell-Art.
 * @returns {{done: Promise<void>, stop: () => void}}
 */
export function playLoaderIntro(
  loadingScreen,
  { orbitMs = 5000, morphMs = 1200, holdMs = 1500, fadeMs = 450, enabled = true } = {},
) {
  // index.html verbirgt die Art von Anfang an (`is-intro`), damit sie vor dem
  // Intro nicht aufblitzt; ohne Intro wird sie gleich gezeigt.
  const skip = () => {
    loadingScreen?.classList?.remove('is-intro');
    return { done: Promise.resolve(), stop() {} };
  };
  const stage = loadingScreen?.querySelector?.('.loader-stage');
  const pre = stage?.querySelector?.('.loader-ascii');
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (!enabled || !stage || !pre || reduced || typeof requestAnimationFrame !== 'function') return skip();
  const lines = pre.textContent.split('\n');
  const rows = lines.length;
  const cols = Math.max(...lines.map((line) => line.length));
  const charset = artCharset(lines);
  // Zellen 1 em × 1 em (Glyphe 0.6 em + 0.4 em Abstand, Zeilenhöhe 1, siehe
  // controls.css), unabhängig davon, ob die Webschrift schon geladen ist.
  const fontSize = parseFloat(getComputedStyle(pre).fontSize);
  if (!rows || !cols || !charset.length || !(fontSize > 0)) return skip();
  const cell = fontSize;
  const grid = pre.getBoundingClientRect();
  const stageBox = stage.getBoundingClientRect();
  const width = innerWidth;
  const height = innerHeight;
  const dpr = Math.min(1.5, globalThis.devicePixelRatio || 1);
  const globePx = Math.min(cell, Math.max(GLOBE_MIN_PX, cell * GLOBE_CELL));
  const fonts = [...SIZES.map((size) => fontSize * size), globePx].map(
    (px) => `${px}px 'JetBrains Mono', Consolas, monospace`,
  );

  /** Ein Canvas über den ganzen Bildschirm, im Bezug der Bühne. */
  const makeLayer = (name) => {
    const canvas = document.createElement('canvas');
    canvas.className = `loader-intro ${name}`;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    Object.assign(canvas.style, {
      left: `${-stageBox.left}px`,
      top: `${-stageBox.top}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = fonts[0];
    ctx.textBaseline = 'top';
    return { canvas, ctx };
  };
  const pile = makeLayer('loader-intro-pile');
  const live = makeLayer('loader-intro-live');
  if (!pile || !live) return skip();
  const ctx = live.ctx;

  // Hintergrund der Ladeanzeige (controls.css, fest dunkel). Regelmässig
  // nachlesen, falls ein Stil ihn doch während des Intros ändert.
  let background = parseColor(getComputedStyle(loadingScreen).backgroundColor);
  let backgroundReadAt = 0;
  const currentBackground = (now) => {
    if (now - backgroundReadAt > 400) {
      background = parseColor(getComputedStyle(loadingScreen).backgroundColor);
      backgroundReadAt = now;
    }
    return background;
  };
  // Deckkraft der fertigen Art (controls.css): kurz ohne `is-intro` lesen,
  // ohne Überblendung und ohne dass dazwischen gezeichnet wird.
  const preTransition = pre.style.transition;
  pre.style.transition = 'none';
  loadingScreen.classList.remove('is-intro');
  const artOpacity = Number(getComputedStyle(pre).opacity) || 1;
  loadingScreen.classList.add('is-intro');
  stage.prepend(pile.canvas, live.canvas);

  const random = Math.random;
  const pickChars = (wanted) => {
    const present = wanted.filter((char) => charset.includes(char));
    return present.length ? present : charset.slice(0, 4);
  };
  const fine = pickChars(FINE_CHARS);
  const randomChar = () => charset[Math.floor(random() * charset.length)];
  const center = { x: width / 2, y: height / 2 };
  const globeRadius = Math.min(width, height) * GLOBE_SHARE;
  const halfDiagonal = Math.hypot(width, height) / 2;
  const satellites = createSatellites(SATELLITES, globeRadius, random, pickChars(SATELLITE_CHARS));
  const stars = Array.from({ length: STARS }, () => ({
    x: random() * width,
    y: random() * height,
    char: fine[Math.floor(random() * Math.min(4, fine.length))],
    phase: random() * 2 * Math.PI,
    speed: 0.6 + random() * 2.2,
    level: 0.18 + random() * 0.4,
  }));

  let colors = null;
  void loadCellColors('/tell-ascii-colors.png', cols, rows).then((data) => {
    colors = data;
  });
  const artColor = (row, col) => {
    if (!colors) return FALLBACK_COLOR;
    const i = (row * cols + col) * 4;
    return [colors[i], colors[i + 1], colors[i + 2]];
  };
  // Farben der Art je Zelle für den Globus, einmal angelegt (sobald das Bild da ist).
  const palette = new Array(rows * cols);
  const textureColor = (index) => (colors ? (palette[index] ??= artColor(Math.floor(index / cols), index % cols)) : FALLBACK_COLOR);
  const ramp = densityRamp(charset);
  const grain = textureGrain(lines, rows, cols, ramp);

  const batch = createBatch(fonts);
  let bg = background;
  const channel = (value, i, k) => Math.max(0, Math.min(255, Math.round(bg[i] + (value - bg[i]) * k)));
  /** Ein Zeichen in die Sammlung, Deckkraft gegen den Hintergrund gemischt. */
  const putRgb = (x, y, char, r, g, b, alpha = 1, size = 0) => {
    if (alpha <= 0.02) return;
    const k = Math.min(1, alpha);
    batch.add(x, y, char, channel(r, 0, k), channel(g, 1, k), channel(b, 2, k), size);
  };
  const put = (x, y, char, color, alpha = 1, size = 0) => putRgb(x, y, char, color[0], color[1], color[2], alpha, size);

  // Rasterzellen des Globus (mit Atmosphäre und Überschwingen beim Auftakt)
  // in einem eigenen, feineren Raster um die Mitte (`GLOBE_CELL`), normiert
  // auf den vollen Radius. Die Zellen der Scheibe sind bei der Explosion die
  // Quellen der Zeichen; jede Schale (Abstand von der Mitte) birst zu ihrer
  // Zeit `burstAt`, der Rand zuerst.
  const reach = 1.3;
  const pitch = globePx;
  const span = Math.ceil((reach * globeRadius) / pitch);
  const side = 2 * span + 1;
  const globeCells = [];
  /** Zelle der Scheibe je Rasterplatz ((Zeile + span) * side + Spalte + span). */
  const diskAt = new Map();
  for (let r = -span; r <= span; r += 1)
    for (let c = -span; c <= span; c += 1) {
      const x = (c * pitch) / globeRadius;
      const y = (r * pitch) / globeRadius;
      if (x * x + y * y > reach * reach) continue;
      // Glyphe 0.6 em breit, 1 em hoch: ihre Mitte liegt auf dem Rasterpunkt.
      const left = center.x + c * pitch - 0.3 * pitch;
      const top = center.y + r * pitch - 0.5 * pitch;
      if (left > width || top > height || left + pitch < 0 || top + pitch < 0) continue;
      const entry = { left, top, x, y, burstAt: Number.POSITIVE_INFINITY, spot: null };
      globeCells.push(entry);
      if (x * x + y * y <= 1) {
        entry.burstAt = SHELLS * (1 - Math.hypot(x, y)) + 0.03 * random();
        diskAt.set((r + span) * side + c + span, entry);
      }
    }
  const disk = [...diskAt.values()];
  /** Die Zelle der Scheibe an einer normierten Stelle (oder eine nahe). */
  const diskCellAt = (x, y) => {
    const col = Math.round((x * globeRadius) / pitch) + span;
    const row = Math.round((y * globeRadius) / pitch) + span;
    for (const [dr, dc] of [[0, 0], [0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const entry = diskAt.get((row + dr) * side + col + dc);
      if (entry) return entry;
    }
    return disk[Math.floor(random() * disk.length)];
  };

  const toDegrees = 180 / Math.PI;
  /**
   * Zeichen und Farbe einer Globusstelle (`spot` aus `globeSpot`): Farbton
   * der Art an dieser Stelle, das Zeichen nach Dichte (`shadeChar`).
   * Die Farbe landet in `out`.
   */
  const globeGlyph = (spot, spin, out = [0, 0, 0]) => {
    const longitude = spot.longitude + spin * toDegrees;
    const kind = surfaceKind(spot.latitude, longitude);
    const index = (spot.row ??= textureRow(spot.latitude, rows)) * cols + textureCol(longitude, cols);
    globeColor(textureColor(index), kind, spot.level, out);
    return shadeChar(ramp, kind, spot.level, grain[index]);
  };
  const glyphColor = [0, 0, 0];

  /**
   * Den Globus zeichnen: Radiusfaktor `grow` (Auftakt), Zeichen mit
   * Wahrscheinlichkeit `scramble` zufällig, Atmosphäre mit Deckkraft `air`.
   * Bei der Explosion (`u` ≥ 0) sind die Schalen mit `burstAt` ≤ u schon
   * abgeflogen; der Rest ist um `swell` aufgebläht.
   */
  function drawGlobe(spin, grow, scramble, air = 1, u = -1, swell = 1) {
    if (grow <= 0.01) return;
    const core = u < 0 ? 1 : Math.max(0, 1 - u / SHELLS);
    if (core > 0) {
      ctx.fillStyle = GLOBE_BODY;
      ctx.beginPath();
      ctx.arc(center.x, center.y, globeRadius * grow * swell * core * 0.97, 0, 2 * Math.PI);
      ctx.fill();
    }
    const inv = 1 / grow;
    for (const entry of globeCells) {
      const x = entry.x * inv;
      const y = entry.y * inv;
      const d2 = x * x + y * y;
      if (d2 > 1) {
        // Atmosphäre: ein feiner Saum, aussen schwächer. Beide Faktoren
        // einzeln begrenzen: zwei negative ergäben sonst einen blauen Ring
        // ausserhalb des Saums, der nach dem Bersten immer heller würde.
        const edge = 1 - (Math.sqrt(d2) - 1) / 0.08;
        if (edge <= 0 || air <= 0) continue;
        const char = fine[1 + (Math.round(entry.x * 31 + entry.y * 17) & 1)] ?? fine[0];
        put(entry.left, entry.top, char, ATMOSPHERE, edge * Math.min(1, air) * 0.55, GLOBE_FONT);
        continue;
      }
      if (u >= entry.burstAt) continue;
      // Der feste Teil der Stelle gilt, sobald der Globus seine Grösse hat.
      const spot = grow === 1 ? (entry.spot ??= globeSpot(x, y)) : globeSpot(x, y);
      const shaded = globeGlyph(spot, spin, glyphColor);
      const char = scramble > 0 && random() < scramble ? randomChar() : shaded;
      if (swell === 1) put(entry.left, entry.top, char, glyphColor, 1, GLOBE_FONT);
      else
        put(
          center.x + (entry.left - center.x) * swell,
          center.y + (entry.top - center.y) * swell,
          char,
          glyphColor,
          1,
          GLOBE_FONT,
        );
    }
  }

  /** Bahnen als Zeichen; `front` nur die vorderen, sonst die hinteren. */
  function drawOrbits(front, alpha) {
    if (alpha <= 0) return;
    for (const satellite of satellites)
      for (let i = 0; i < ORBIT_POINTS; i += 1) {
        const point = orbitPoint(satellite, (i / ORBIT_POINTS) * 2 * Math.PI);
        if (point.z >= 0 !== front || behindGlobe(point, globeRadius)) continue;
        put(center.x + point.x, center.y - point.y, fine[0], [120, 200, 255], alpha * (front ? 0.3 : 0.13));
      }
  }

  /** Satelliten mit Schweif; `front` wie bei den Bahnen, `left` je Satellit Zeichen übrig. */
  function drawSatellites(seconds, elapsedMs, front, left = null) {
    satellites.forEach((satellite, s) => {
      const appear = clamp01((elapsedMs - satellite.appearMs) / 500);
      if (appear <= 0 || (left && left[s] <= 0)) return;
      const angle = satellite.phase + satellite.speed * seconds;
      for (let k = TRAIL; k >= 0; k -= 1) {
        const point = orbitPoint(satellite, angle - Math.sign(satellite.speed) * k * 0.065);
        if (point.z >= 0 !== front || behindGlobe(point, globeRadius)) continue;
        const depth = 0.65 + 0.35 * (point.z / satellite.a);
        const char = k ? fine[Math.max(0, fine.length - 1 - Math.floor((k / (TRAIL + 1)) * fine.length))] : satellite.char;
        const color = k ? mix(satellite.color, [120, 200, 255], 0.5) : satellite.color;
        put(center.x + point.x, center.y - point.y, char, color, appear * depth * (k ? (1 - k / (TRAIL + 1)) * 0.65 : 1));
      }
    });
  }

  function drawStars(seconds, alpha) {
    if (alpha <= 0) return;
    for (const star of stars)
      put(star.x, star.y, star.char, [190, 215, 255], alpha * star.level * (0.55 + 0.45 * Math.sin(seconds * star.speed + star.phase)));
  }

  // ── Morph: Zeichen als Felder (je Zelle der Art ein Zeichen) ──
  let morph = null;

  function startMorph() {
    // Ziele: die sichtbaren Zeichen der Art.
    const targets = [];
    for (let r = 0; r < rows; r += 1) {
      const y = grid.top + r * cell;
      if (y > height || y + cell < 0) continue;
      for (let c = 0; c < cols; c += 1) {
        const x = grid.left + c * cell;
        if (x > width || x + cell < 0) continue;
        const char = lines[r]?.[c];
        if (char && char !== ' ') targets.push({ x, y, char, color: artColor(r, c) });
      }
    }
    const n = targets.length;
    // Quelle je Zelle: ein Satellit (Anteil SATELLITE_SHARE, sie bersten
    // zuerst) oder die Zelle des Globus in derselben Richtung und im selben
    // Abstandsverhältnis (burstSource); abgeflogen wird mit ihrer Schale.
    const source = new Array(n);
    const depart = new Float64Array(n);
    const land = new Float64Array(n);
    const left = new Int32Array(satellites.length);
    for (let i = 0; i < n; i += 1) {
      if (satellites.length && random() < SATELLITE_SHARE) {
        const s = Math.floor(random() * satellites.length);
        source[i] = -(s + 1);
        left[s] += 1;
        depart[i] = 0.02 + 0.08 * random();
      } else {
        const spot = burstSource(targets[i], center, halfDiagonal, random);
        const entry = diskCellAt(spot.x, spot.y);
        source[i] = entry;
        depart[i] = Math.min(SHELLS + 0.03, entry.burstAt);
      }
      land[i] = Math.min(1, depart[i] + FLIGHT_MIN + FLIGHT_SPREAD * random());
    }
    const order = Int32Array.from({ length: n }, (_, i) => i).sort((a, b) => depart[a] - depart[b]);
    morph = {
      targets,
      n,
      land,
      depart,
      order,
      source,
      left,
      next: 0,
      active: [],
      // Je fliegendes Zeichen: Start, Kontrollpunkt der Bahn, Farbe beim
      // Abflug, aktuelles Zeichen.
      sx: new Float64Array(n),
      sy: new Float64Array(n),
      cx: new Float64Array(n),
      cy: new Float64Array(n),
      color: new Array(n),
      char: new Array(n),
    };
  }

  /** Druckwelle und Blitz beim Bersten (direkt auf den Canvas). */
  function drawShock(u, swell) {
    if (u >= SHOCK) return;
    const k = u / SHOCK;
    ctx.save();
    if (u < 0.12) {
      // Blitz: ein heller Kern, der rasch verglüht.
      const flash = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, globeRadius * swell * 1.3);
      flash.addColorStop(0, `rgba(230, 245, 255, ${0.45 * (1 - u / 0.12)})`);
      flash.addColorStop(1, 'rgba(120, 200, 255, 0)');
      ctx.fillStyle = flash;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.strokeStyle = `rgba(140, 215, 255, ${0.6 * (1 - k)})`;
    ctx.shadowColor = 'rgba(60, 180, 255, 0.9)';
    ctx.shadowBlur = 28 * (1 - k);
    ctx.lineWidth = 2 + 16 * (1 - k);
    ctx.beginPath();
    ctx.arc(center.x, center.y, globeRadius * (1.05 + 2.8 * easeOutCubic(k)), 0, 2 * Math.PI);
    ctx.stroke();
    ctx.restore();
  }

  function drawMorph(u, seconds, elapsed, spin) {
    const m = morph;
    // Der Globus bläht sich beim Bersten etwas auf.
    const swell = 1 + 0.08 * easeInOutCubic(u / SWELL);
    // Abflüge: Zeichen und Farbe der Quelle in diesem Augenblick.
    while (m.next < m.n && m.depart[m.order[m.next]] <= u) {
      const i = m.order[m.next++];
      const from = m.source[i];
      let x;
      let y;
      if (typeof from === 'object') {
        const color = [0, 0, 0];
        m.char[i] = globeGlyph((from.spot ??= globeSpot(from.x, from.y)), spin, color);
        m.color[i] = color;
        x = center.x + (from.left - center.x) * swell;
        y = center.y + (from.top - center.y) * swell;
      } else {
        const satellite = satellites[-from - 1];
        const point = orbitPoint(satellite, satellite.phase + satellite.speed * seconds);
        x = center.x + point.x;
        y = center.y - point.y;
        m.color[i] = satellite.color;
        m.char[i] = satellite.char;
        m.left[-from - 1] -= 1;
      }
      const target = m.targets[i];
      const control = burstControl({ x, y }, target, center, 0.06 + 0.16 * random(), (random() - 0.5) * 0.5);
      m.sx[i] = x;
      m.sy[i] = y;
      m.cx[i] = control.x;
      m.cy[i] = control.y;
      m.active.push(i);
    }
    drawStars(seconds, 1 - u / 0.3);
    drawOrbits(false, 1 - u / 0.15);
    drawSatellites(seconds, elapsed, false, m.left);
    // Das Hintere zuerst, dann deckt der Körper des Globus es ab.
    batch.flush(ctx);
    drawShock(u, swell);
    drawGlobe(spin, 1, 0, 1 - u / 0.1, u, swell);
    batch.flush(ctx);
    drawOrbits(true, 1 - u / 0.15);
    drawSatellites(seconds, elapsed, true, m.left);
    // Fliegende Zeichen; gelandete einmal auf den unteren Canvas.
    const landed = pile.ctx;
    for (let a = m.active.length - 1; a >= 0; a -= 1) {
      const i = m.active[a];
      const target = m.targets[i];
      const progress = clamp01((u - m.depart[i]) / Math.max(1e-6, m.land[i] - m.depart[i]));
      if (progress >= 1) {
        landed.fillStyle = `rgba(${target.color[0]}, ${target.color[1]}, ${target.color[2]}, ${artOpacity})`;
        landed.fillText(target.char, target.x, target.y);
        m.active[a] = m.active[m.active.length - 1];
        m.active.pop();
        continue;
      }
      // Explosionsbahn wie `burstFlight`: schnell hinaus, abbremsend aufs Ziel.
      const e = easeOutCubic(progress);
      const wa = (1 - e) * (1 - e);
      const wb = 2 * (1 - e) * e;
      const wc = e * e;
      const x = wa * m.sx[i] + wb * m.cx[i] + wc * target.x;
      const y = wa * m.sy[i] + wb * m.cy[i] + wc * target.y;
      if (x < -2 * cell || x > width + cell || y < -2 * cell || y > height + cell) continue;
      if (progress >= 0.8) m.char[i] = target.char;
      else if (random() < 0.12) m.char[i] = randomChar();
      // Heiss beim Bersten (hell, gross), rasch abkühlend: nach der ersten
      // Hälfte des Flugs trägt das Zeichen schon die Farbe der Tell-Art.
      const heat = 0.6 * Math.max(0, 1 - 2 * progress) ** 2;
      const toArt = easeOutCubic(Math.min(1, progress * 2));
      const size = progress < 0.15 ? 2 : progress < 0.4 ? 1 : 0;
      const grown = (SIZES[size] - 1) * cell;
      const from = m.color[i];
      const to = target.color;
      const tone = (k) => {
        const base = from[k] + (to[k] - from[k]) * toArt;
        return base + (GLOW[k] - base) * heat;
      };
      putRgb(x - grown * 0.3, y - grown * 0.5, m.char[i], tone(0), tone(1), tone(2), 1, size);
    }
  }

  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  let frame = 0;
  // Die Uhr läuft ab dem ersten Bild: solange die App noch Module lädt, ist
  // der Hauptthread blockiert, und der Auftakt soll trotzdem zu sehen sein.
  let start = null;
  let finished = false;
  let spin = 0;
  let last = 0;
  // Uhr der Explosion: rückt je Bild höchstens 100 ms vor. Hängt der
  // Hauptthread (App-Start), fällt die kurze Explosion so nicht aus, sie
  // dehnt sich nur etwas.
  let morphClock = 0;

  /** Die echte Art zeigen; `early` (Abbruch): sanft statt nahtlos. */
  function finish(early = true) {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(frame);
    removeEventListener('resize', onResize);
    const remove = () => {
      pile.canvas.remove();
      live.canvas.remove();
      pre.style.transition = preTransition;
    };
    if (early) {
      pre.style.transition = preTransition;
      loadingScreen.classList.remove('is-intro');
      for (const layer of [pile, live]) {
        layer.canvas.style.transition = `opacity ${fadeMs}ms ease`;
        layer.canvas.style.opacity = '0';
      }
      setTimeout(() => {
        remove();
        resolveDone();
      }, fadeMs);
      return;
    }
    // Alles gelandet: die Art liegt Zeichen für Zeichen unter dem Canvas.
    // Sie steht mindestens `holdMs`, bevor die Ladeanzeige gehen darf.
    loadingScreen.classList.remove('is-intro');
    requestAnimationFrame(() => requestAnimationFrame(remove));
    setTimeout(resolveDone, holdMs);
  }
  const onResize = () => finish(true);

  function tick(now) {
    if (finished) return;
    if (start === null) {
      start = now;
      last = now;
    }
    const elapsed = now - start;
    const seconds = elapsed / 1000;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    bg = currentBackground(now);
    ctx.clearRect(0, 0, width, height);
    if (elapsed < orbitMs) {
      spin += SPIN_SPEED * dt;
      // Auftakt: der Globus wächst aus der Mitte, die Zeichen "entschlüsseln" sich.
      const intro = clamp01(elapsed / 900);
      drawStars(seconds, clamp01(elapsed / 1000));
      drawOrbits(false, clamp01((elapsed - 200) / 800));
      drawSatellites(seconds, elapsed, false);
      batch.flush(ctx);
      drawGlobe(spin, easeOutBack(intro), 1 - intro);
      // Den Globus zuerst, damit die vorderen Satelliten darüber liegen.
      batch.flush(ctx);
      drawOrbits(true, clamp01((elapsed - 200) / 800));
      drawSatellites(seconds, elapsed, true);
      batch.flush(ctx);
    } else {
      morphClock += dt * 1000;
      const u = clamp01(morphClock / morphMs);
      spin += SPIN_SPEED * (1 + 2.5 * u) * dt;
      if (!morph) startMorph();
      drawMorph(u, seconds, elapsed, spin);
      batch.flush(ctx);
      if (u >= 1 && !morph.active.length) {
        finish(false);
        return;
      }
    }
    frame = requestAnimationFrame(tick);
  }
  frame = requestAnimationFrame(tick);
  // Neues Fenstermass: das Raster stimmt nicht mehr, ans Ende springen.
  addEventListener('resize', onResize);

  const intro = { done, stop: () => finish(true) };
  current = intro;
  return intro;
}
