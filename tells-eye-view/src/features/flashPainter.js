import { screenLine, tracePath } from './overlay.js';

/**
 * @file Ein Rechteck (Bounding Box eines STAC-Items) kurz eisblau aufleuchten
 * lassen, über Globus und 2D-Karte. Liegt es nicht im Bild, wartet das
 * Aufleuchten, bis es ins Bild kommt.
 * @module features/flashPainter
 */

export const FLASH_COLOR = '158, 214, 250';
const DURATION_MS = 1300;
const PULSES = 2;

/** Deckkraft 0 … 1 zur Zeit `t` (0 … 1): zwei weiche Pulse. */
export const flashStrength = (t) => (t < 0 || t >= 1 ? 0 : Math.sin(Math.PI * PULSES * t) ** 2);

/** Ob das Rechteck am Bildschirm (Umriss `points`) das Bild berührt. */
function inView(points, width, height) {
  const seen = points.filter(Boolean);
  if (!seen.length) return false;
  const xs = seen.map(({ x }) => x);
  const ys = seen.map(({ y }) => y);
  return Math.min(...xs) < width && Math.max(...xs) > 0 && Math.min(...ys) < height && Math.max(...ys) > 0;
}

export function createFlashPainter({ refresh, now = () => performance.now(), later = (run, ms) => setTimeout(run, ms), nextFrame = (run) => requestAnimationFrame(run) }) {
  /** { ring, start, notBefore, keep } */
  let flash = null;
  return {
    active: () => Boolean(flash),
    /**
     * @param {number[]|null} bbox [W, S, O, N] in Grad
     * @param {{delay?: number}} [options] erst nach `delay` ms (z.B. nach dem Hinzoomen)
     */
    show(bbox, { delay = 0 } = {}) {
      if (!bbox?.every(Number.isFinite)) return;
      const [w, s, e, n] = bbox;
      flash = { ring: [[w, s], [e, s], [e, n], [w, n]], start: null, notBefore: now() + delay, keep: delay > 0 };
      if (delay) later(refresh, delay + 20);
      else refresh();
    },
    /** Zeiger weg: was noch nicht aufgeleuchtet hat, entfällt; ein laufendes geht zu Ende. */
    cancel() {
      if (flash && flash.start === null && !flash.keep) flash = null;
    },
    paint(context, surface, { width, height }) {
      const time = now();
      if (time < flash.notBefore) return;
      const points = screenLine(surface, flash.ring, { closed: true, pieces: 8 });
      if (flash.start === null) {
        if (!inView(points, width, height)) return;
        flash.start = time;
      }
      const t = (time - flash.start) / DURATION_MS;
      if (t >= 1) flash = null;
      else {
        const strength = flashStrength(t);
        context.beginPath();
        tracePath(context, points);
        context.fillStyle = `rgba(${FLASH_COLOR}, ${0.3 * strength})`;
        context.fill();
        context.strokeStyle = `rgba(${FLASH_COLOR}, ${strength})`;
        context.shadowColor = `rgba(${FLASH_COLOR}, ${strength})`;
        context.shadowBlur = 12;
        context.lineWidth = 3;
        context.stroke();
      }
      // Bis zum Ende (und einmal danach, zum Löschen) weiter malen.
      nextFrame(refresh);
    },
  };
}
