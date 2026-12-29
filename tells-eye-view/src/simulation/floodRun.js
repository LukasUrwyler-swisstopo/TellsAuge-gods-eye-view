import { GRAVITY } from './shallowWater.js';

/**
 * @file Ablauf einer Hochwassersimulation: Ganglinien, Zeitschritt, Zeitbilder
 * und Wasserbilanz, unabhängig vom Löser (CPU oder Grafikkarte).
 * @module simulation/floodRun
 */

/** Courant-Zahl; für das Verfahren stabil bis 0.5. */
export const COURANT = 0.4;
/** Tiefe (m), nach der sich der Zeitschritt richtet, solange alles trocken ist. */
const START_DEPTH = 0.1;
/** Regen und Versickerung auf der Grafikkarte (einfache Genauigkeit) in Portionen ab dieser Wassersäule (m). */
const FILM = 5e-5;
/** Höchstens so viele Schritte, bis der Zeitschritt neu bestimmt wird (Grafikkarte). */
const MAX_BATCH = 24;

/**
 * Eine Ganglinie als Stützpunkte [Sekunde, Anteil 0 … 1].
 * @param {{shape: 'constant'|'triangle'|'custom', duration: number, peak?: number, points?: number[][]}} options
 *   `duration` (s), `peak`: Zeit bis zur Spitze als Anteil der Dauer
 */
export function hydrograph({ shape, duration, peak = 1 / 3, points = [] }) {
  if (shape === 'custom') return points;
  if (shape === 'triangle') return [[0, 0], [duration * Math.min(1, Math.max(0, peak)), 1], [duration, 0]];
  return [[0, 1], [duration, 1]];
}

/** Anteil zur Zeit `t`; vor dem ersten und nach dem letzten Stützpunkt 0. */
export function shareAt(points, t) {
  if (!points.length || t < points[0][0] || t > points.at(-1)[0]) return 0;
  for (let i = 1; i < points.length; i += 1) {
    const [t0, a] = points[i - 1];
    const [t1, b] = points[i];
    if (t <= t1) return t1 > t0 ? a + ((b - a) * (t - t0)) / (t1 - t0) : b;
  }
  return points.at(-1)[1];
}

/** Integral der Ganglinie von 0 bis `t` (Sekunden bei vollem Abfluss), exakt. */
export function shareUntil(points, t) {
  let sum = 0;
  for (let i = 1; i < points.length; i += 1) {
    const [t0, a] = points[i - 1];
    const [t1, b] = points[i];
    if (t <= t0) break;
    const end = Math.min(t, t1);
    const last = t1 > t0 ? a + ((b - a) * (end - t0)) / (t1 - t0) : b;
    sum += 0.5 * (a + last) * (end - t0);
  }
  return sum;
}

/**
 * Eigene Ganglinie "Minute:Prozent; Minute:Prozent …" als Stützpunkte, oder null.
 * @returns {number[][]|null} [Sekunde, Anteil]
 */
export function parseHydrograph(text) {
  const points = [];
  for (const part of String(text ?? '').split(/[;\n]+/)) {
    if (!part.trim()) continue;
    const match = /^\s*(\d+(?:[.,]\d+)?)\s*[:=]\s*(\d+(?:[.,]\d+)?)\s*%?\s*$/.exec(part);
    if (!match) return null;
    const [minute, percent] = [match[1], match[2]].map((value) => Number(value.replace(',', '.')));
    if (points.length && minute * 60 < points.at(-1)[0]) return null;
    points.push([minute * 60, percent / 100]);
  }
  return points.length > 1 && points.some(([, share]) => share > 0) ? points : null;
}

/**
 * Die Simulation rechnen.
 * @param {object} solver aus createCpuSolver bzw. createGpuSolver
 * @param {object} run
 * @param {number} run.res Zellgrösse (m)
 * @param {number} run.duration Simulationsdauer (s)
 * @param {number} run.frames Zahl der Zeitbilder
 * @param {number[][]} [run.inflow] Ganglinie des Zuflusses
 * @param {number} [run.discharge] Summe aller Quellen bei Anteil 1 (m³/s)
 * @param {number[][]} [run.rain] Ganglinie des Regens
 * @param {number} [run.rainRate] abflusswirksamer Regen bei Anteil 1 (m/s)
 * @param {number} [run.area] beregnete Fläche (m²)
 * @param {number} [run.infiltration] Versickerung (m/s)
 * @param {{onFrame?: Function, onProgress?: Function, pause?: () => Promise<boolean>}} hooks
 *   `pause`: gibt den Faden frei; true = vorzeitig beenden
 */
export async function runFlood(solver, { res, duration, frames, inflow = [], discharge = 0, rain = [], rainRate = 0, area = 0, infiltration = 0 }, { onFrame = () => {}, onProgress = () => {}, pause = async () => false } = {}) {
  const gpu = solver.engine === 'gpu';
  const courant = (gpu ? 0.9 : 1) * COURANT;
  const first = (courant * res) / Math.sqrt(GRAVITY * START_DEPTH);
  const water = (t) => discharge * shareUntil(inflow, t) + rainRate * area * shareUntil(rain, t);
  let time = 0;
  let steps = 0;
  let batch = 1;
  let speed = 0;
  let stopped = false;
  let rained = 0;
  let soaked = 0;
  for (let frame = 1; frame <= frames && !stopped; frame += 1) {
    const until = (duration * frame) / frames;
    while (until - time > 1e-6) {
      const step = Math.min(first, speed > 0 ? (courant * res) / speed : first);
      for (let k = 0; k < batch && until - time > 1e-6; k += 1) {
        // Kein winziger letzter Schritt: den Rest auf zwei verteilen.
        const rest = until - time;
        const dt = rest <= step ? rest : rest < 2 * step ? rest / 2 : step;
        const next = dt === rest ? until : time + dt;
        const last = dt === rest;
        const depth = rainRate * shareUntil(rain, next) - rained;
        const loss = infiltration * next - soaked;
        const due = !gpu || last || depth + loss >= FILM;
        solver.step(dt, { inflow: shareUntil(inflow, next) - shareUntil(inflow, time), rain: due ? depth : 0, infiltration: due ? loss : 0, time: next });
        if (due) {
          rained += depth;
          soaked += loss;
        }
        time = next;
        steps += 1;
      }
      const now = solver.speed();
      if (!Number.isFinite(now)) throw Object.assign(new Error('unstable'), { code: 'unstable' });
      // Grafikkarte: mehrere Schritte je Abfrage, solange sich die Geschwindigkeit wenig ändert.
      if (gpu) batch = speed > 0 && now < speed * 1.08 ? Math.min(MAX_BATCH, batch + 1) : Math.max(1, batch >> 1);
      speed = now;
      onProgress({ time, dt: step, steps, speed });
      if (await pause()) {
        stopped = true;
        break;
      }
    }
    const state = solver.snapshot();
    onFrame({
      time,
      depth: state.depth,
      inflow: water(time),
      rate: discharge * shareAt(inflow, time) + rainRate * area * shareAt(rain, time),
      stored: state.stored,
      outflow: state.outflow,
      infiltrated: state.infiltrated,
    });
  }
  return { time, steps, stopped, ...solver.result() };
}
