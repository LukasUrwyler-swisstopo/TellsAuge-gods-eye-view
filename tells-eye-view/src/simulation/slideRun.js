import { GRAVITY, INSIDE } from './shallowWater.js';
import { COURANT } from './floodRun.js';

/**
 * @file Ablauf eines Bergsturzes: Die Abbruchmasse löst sich auf einmal,
 * gerechnet wird bis sie zur Ruhe kommt oder die Höchstdauer erreicht ist.
 * @module simulation/slideRun
 */

/** Die Masse gilt als ruhend, wenn ihr Impuls unter diesen Anteil des grössten fällt (wie in RAMMS üblich 1–10 %). */
export const SETTLED = 0.03;
/** Höchstens so viele Schritte, bis der Zeitschritt neu bestimmt wird (Grafikkarte). */
const MAX_BATCH = 24;
/** Klassen für Anteile der Geschwindigkeit (m/s). */
export const SPEED_BIN = 0.25;
export const SPEED_BINS = 1600;

/** Geschwindigkeit, unter welcher der Anteil `share` der Summe aller Klassen liegt; 0, wenn alles ruht. */
export function binShare(bins, share) {
  const total = bins.reduce((sum, value) => sum + value, 0);
  let sum = 0;
  for (let i = 0; i < bins.length; i += 1) {
    sum += bins[i];
    if (total && sum >= share * total) return i ? (i + 1) * SPEED_BIN : 0;
  }
  return 0;
}

/**
 * Geschwindigkeit entlang des Hangs (m/s) und Impuls (m³·m/s) eines Zustands.
 * `top`: 99 % der Masse sind langsamer; einzelne Zellen in Felswänden zählen
 * damit nicht als grösste Geschwindigkeit.
 */
export function massMotion({ depth, east, south }, { res, gravity = null, wetFrom = 0 }) {
  let [impulse, volume] = [0, 0];
  const bins = new Float64Array(SPEED_BINS);
  for (let i = 0; i < depth.length; i += 1) {
    const h = depth[i];
    if (!(h > 0)) continue;
    volume += h;
    const q = Math.hypot(east[i], south[i]) * (gravity ? Math.sqrt(GRAVITY / gravity[i]) : 1);
    impulse += q;
    if (h >= wetFrom) bins[Math.min(SPEED_BINS - 1, Math.floor((q / h) / SPEED_BIN))] += h;
  }
  return { top: binShare(bins, 0.99), mean: volume ? impulse / volume : 0, impulse: impulse * res * res };
}

/**
 * @param {object} solver aus createCpuSolver bzw. createGpuSolver (mit `voellmy`)
 * @param {object} model Rechenmodell (slideModel.js)
 * @param {{duration: number, interval: number, settled?: number}} run Höchstdauer und Abstand der Zeitbilder (s)
 * @param {{onFrame?: Function, onProgress?: Function, pause?: () => Promise<boolean>}} hooks
 */
export async function runSlide(solver, model, { duration, interval, settled = SETTLED }, { onFrame = () => {}, onProgress = () => {}, pause = async () => false } = {}) {
  const gpu = solver.engine === 'gpu';
  const { res, source, kind, gravity, wetFrom } = model;
  const courant = (gpu ? 0.9 : 1) * COURANT;
  let most = 0;
  for (let i = 0; i < source.length; i += 1) if (kind[i] === INSIDE && source[i] > most) most = source[i];
  const show = (time) => {
    const state = solver.snapshot({ flow: true });
    const motion = massMotion(state, { res, gravity, wetFrom });
    onFrame({ time, ...state, ...motion });
    return motion;
  };
  // Die Abbruchmasse kommt auf einmal ins Modell (Quelle × 1).
  const tiny = 1e-4;
  solver.step(tiny, { inflow: 1, time: tiny });
  let speed = Math.max(solver.speed(), Math.sqrt(GRAVITY * most));
  let time = tiny;
  let steps = 1;
  let batch = 1;
  let [stopped, atRest] = [false, false];
  let peak = show(0).impulse;
  for (let frame = 1; frame * interval <= duration + 1e-6 && !stopped && !atRest; frame += 1) {
    const until = frame * interval;
    while (until - time > 1e-6) {
      // Nie mehr als eine Viertelsekunde: sonst springt die trockene Reibung zu grob.
      const step = Math.min(0.25, (courant * res) / Math.max(speed, 1e-3));
      for (let k = 0; k < batch && until - time > 1e-6; k += 1) {
        const rest = until - time;
        const dt = rest <= step ? rest : rest < 2 * step ? rest / 2 : step;
        time = dt === rest ? until : time + dt;
        solver.step(dt, { time });
        steps += 1;
      }
      const now = solver.speed();
      if (!Number.isFinite(now)) throw Object.assign(new Error('unstable'), { code: 'unstable' });
      if (gpu) batch = now < speed * 1.05 ? Math.min(MAX_BATCH, batch + 1) : Math.max(1, batch >> 1);
      speed = now;
      onProgress({ time, steps, speed });
      if (await pause()) {
        stopped = true;
        break;
      }
    }
    const { impulse } = show(time);
    peak = Math.max(peak, impulse);
    atRest = time >= 10 && impulse < settled * peak;
  }
  return { time, steps, stopped, atRest, ...solver.result() };
}

/**
 * Ein Zeitbild auf das Fenster der Masse zugeschnitten: Mächtigkeit in cm
 * (bis 655 m), Geschwindigkeit nach Osten und Süden in cm/s.
 */
export function cropFrame({ depth, east, south }, width, height, least = 0.01) {
  let [c0, r0, c1, r1] = [width, height, -1, -1];
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      if (!(depth[row * width + col] >= least)) continue;
      if (col < c0) c0 = col;
      if (col > c1) c1 = col;
      if (row < r0) r0 = row;
      r1 = row;
    }
  if (c1 < 0) [c0, r0, c1, r1] = [0, 0, 0, 0];
  const box = [c0, r0, c1 - c0 + 1, r1 - r0 + 1];
  const n = box[2] * box[3];
  const out = { box, depth: new Uint16Array(n), east: new Int16Array(n), south: new Int16Array(n) };
  const speed = (q, h) => Math.max(-32767, Math.min(32767, Math.round((100 * q) / h)));
  for (let row = 0; row < box[3]; row += 1)
    for (let col = 0; col < box[2]; col += 1) {
      const i = (r0 + row) * width + c0 + col;
      const h = depth[i];
      if (!(h >= least)) continue;
      const o = row * box[2] + col;
      out.depth[o] = Math.min(65535, Math.round(h * 100));
      out.east[o] = speed(east[i], h);
      out.south[o] = speed(south[i], h);
    }
  return out;
}
