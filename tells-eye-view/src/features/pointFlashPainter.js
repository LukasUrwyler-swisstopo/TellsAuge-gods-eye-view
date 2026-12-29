import { FLASH_COLOR } from './flashPainter.js';

/**
 * @file Einen Ort in der Karte blinken lassen, solange er gezeigt wird (z.B.
 * die Messstation unter dem Zeiger im Dropdown), über Globus und 2D-Karte.
 * Liegt er ausserhalb des Bilds, zeigt ein Pfeil am Rand in seine Richtung.
 * @module features/pointFlashPainter
 */

const PERIOD_MS = 900;
/** Abstand des Pfeils vom Kartenrand (Pixel). */
const EDGE = 34;

/** @typedef {{x0: number, y0: number, x1: number, y1: number}} Area sichtbarer Teil der Karte (Pixel) */
const middleOf = ({ x0, y0, x1, y1 }) => ({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
const isIn = (at, { x0, y0, x1, y1 }) => Boolean(at) && at.x >= x0 && at.y >= y0 && at.x <= x1 && at.y <= y1;

/**
 * Richtung (Einheitsvektor am Bildschirm) von der Kartenmitte zu einem Ort, auch
 * wenn dieser hinter der Kamera liegt: ein kurzes Stück des Wegs wird
 * abgebildet, halbiert, bis es im Bild ist. null, wenn die Mitte im Himmel liegt.
 * @param {Area} area
 */
export function directionTo(surface, [lon, lat], area) {
  const centre = surface.toLonLat(middleOf(area));
  const from = centre && surface.toScreen(centre);
  if (!from) return null;
  for (let part = 0.5; part > 1e-6; part /= 2) {
    const at = surface.toScreen([centre[0] + (lon - centre[0]) * part, centre[1] + (lat - centre[1]) * part]);
    if (!isIn(at, area)) continue;
    const length = Math.hypot(at.x - from.x, at.y - from.y);
    return length > 0.5 ? { x: (at.x - from.x) / length, y: (at.y - from.y) / length } : null;
  }
  return null;
}

/** Punkt am Rand des sichtbaren Teils in dieser Richtung ab der Mitte. */
export function edgePoint({ x, y }, area) {
  const middle = middleOf(area);
  const reach = Math.min(...[[x, area.x1 - area.x0], [y, area.y1 - area.y0]].map(([part, size]) => (part ? Math.max(1, size / 2 - EDGE) / Math.abs(part) : Infinity)));
  return { x: middle.x + x * reach, y: middle.y + y * reach };
}

/** Beschriftung mit dunklem Rand, ganz im Bild. */
function drawLabel(context, text, x, y, { x0, y0, x1, y1 }) {
  if (!text) return;
  context.font = '600 13px "Segoe UI", sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  const half = context.measureText(text).width / 2 + 6;
  const at = [Math.max(x0 + half, Math.min(x1 - half, x)), Math.max(y0 + 12, Math.min(y1 - 12, y))];
  context.lineJoin = 'round';
  context.lineWidth = 4;
  context.strokeStyle = 'rgba(0, 0, 0, 0.85)';
  context.strokeText(text, ...at);
  context.fillStyle = '#fff';
  context.fillText(text, ...at);
}

export function createPointFlashPainter({
  refresh,
  /** Der Teil der Karte, den Ribbon und Panes frei lassen. */
  openArea = ({ width, height }) => ({ x0: 0, y0: 0, x1: width, y1: height }),
  now = () => performance.now(),
  nextFrame = (run) => requestAnimationFrame(run),
  still = () => Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches),
}) {
  /** { at: [lon, lat], label, start, direction } */
  let target = null;
  return {
    active: () => Boolean(target),
    /** @param {null|{lon: number, lat: number, label?: string}} point null = nichts mehr zeigen */
    show(point) {
      const next = Number.isFinite(point?.lon) && Number.isFinite(point?.lat) ? { at: [point.lon, point.lat], label: point.label ?? '', start: now() } : null;
      if (!next && !target) return;
      target = next;
      refresh();
    },
    paint(context, surface, size) {
      const calm = still();
      const phase = calm ? 0.35 : ((now() - target.start) % PERIOD_MS) / PERIOD_MS;
      // Blinken: am Anfang jeder Periode voll, dann schwächer, nie ganz weg.
      const strength = calm ? 1 : 0.25 + 0.75 * Math.cos((Math.PI * phase) / 2) ** 2;
      const area = openArea(size);
      const at = surface.toScreen(target.at);
      if (isIn(at, area)) {
        const ring = 10 + 26 * phase;
        for (const [color, line] of [[`rgba(0, 0, 0, ${0.6 * (1 - phase)})`, 6], [`rgba(${FLASH_COLOR}, ${1 - phase})`, 3]]) {
          context.beginPath();
          context.arc(at.x, at.y, ring, 0, 2 * Math.PI);
          context.strokeStyle = color;
          context.lineWidth = line;
          context.stroke();
        }
        context.beginPath();
        context.arc(at.x, at.y, 9, 0, 2 * Math.PI);
        context.fillStyle = `rgba(${FLASH_COLOR}, ${strength})`;
        context.fill();
        context.strokeStyle = '#0b3a60';
        context.lineWidth = 2.5;
        context.stroke();
        drawLabel(context, target.label, at.x, at.y > area.y0 + 60 ? at.y - 26 : at.y + 28, area);
      } else {
        // Die Karte steht still, solange der Zeiger in der Liste ist: einmal bestimmen genügt.
        target.direction ||= directionTo(surface, target.at, area);
        if (target.direction) {
          const { x, y } = target.direction;
          const tip = edgePoint(target.direction, area);
          context.beginPath();
          context.moveTo(tip.x + 18 * x, tip.y + 18 * y);
          context.lineTo(tip.x - 12 * x - 13 * y, tip.y - 12 * y + 13 * x);
          context.lineTo(tip.x - 5 * x, tip.y - 5 * y);
          context.lineTo(tip.x - 12 * x + 13 * y, tip.y - 12 * y - 13 * x);
          context.closePath();
          context.fillStyle = `rgba(${FLASH_COLOR}, ${strength})`;
          context.fill();
          context.strokeStyle = '#0b3a60';
          context.lineWidth = 2;
          context.stroke();
          drawLabel(context, target.label, tip.x - 30 * x, tip.y - 30 * y, area);
        }
      }
      if (!calm) nextFrame(refresh);
    },
  };
}
