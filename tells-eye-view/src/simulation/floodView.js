import { formatNumber, t } from '../i18n/index.js';

/**
 * @file Anzeige der Hochwassersimulation: Wasserquellen über Globus und
 * 2D-Karte (features/overlay.js) und das Diagramm von Zufluss und Abfluss.
 * @module simulation/floodView
 */

const INFLOW = '#4fa8ea';
const OUTFLOW = '#ffb14a';

/** Die Quellen als nummerierte Punkte, die Durchlässe als Linien. */
export function createSourcePainter({ refresh }) {
  let points = [];
  let lines = [];
  return {
    active: () => points.length > 0 || lines.length > 0,
    /** `lines`: Durchlässe, `start`: erster Punkt eines Durchlasses, der eben gesetzt wird. */
    show(next) {
      points = next?.points ?? [];
      lines = [...(next?.lines ?? []).map((line) => line.path), ...(next?.start ? [[next.start]] : [])];
      refresh();
    },
    paint(context, surface) {
      for (const path of lines) {
        const ends = path.map((point) => surface.toScreen(point)).filter(Boolean);
        for (const [color, width] of [['#fff', 5], ['#e0762f', 3]]) {
          context.strokeStyle = color;
          context.lineWidth = width;
          context.beginPath();
          ends.forEach((at, i) => (i ? context.lineTo(at.x, at.y) : context.moveTo(at.x, at.y)));
          context.stroke();
        }
        context.fillStyle = '#e0762f';
        for (const at of ends) {
          context.beginPath();
          context.arc(at.x, at.y, 4, 0, 2 * Math.PI);
          context.fill();
        }
      }
      context.font = '600 11px "Segoe UI", sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      points.forEach(({ lon, lat }, i) => {
        const at = surface.toScreen([lon, lat]);
        if (!at) return;
        context.beginPath();
        context.arc(at.x, at.y, 9, 0, 2 * Math.PI);
        context.fillStyle = '#1667a8';
        context.fill();
        context.strokeStyle = '#fff';
        context.lineWidth = 2;
        context.stroke();
        context.fillStyle = '#fff';
        context.fillText(String(i + 1), at.x, at.y + 0.5);
      });
    },
  };
}

/** Sekunden als "h:mm". */
export function clockText(seconds) {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Je Zeitbild: Zufluss und Abfluss über den Perimeterrand (m³/s), Wasser im Gebiet (m³). */
export function flowSeries(frames) {
  let last = { time: 0, outflow: 0 };
  return frames.map((frame) => {
    const span = frame.time - last.time;
    const out = span > 0 ? (frame.outflow - last.outflow) / span : 0;
    last = frame;
    return { time: frame.time, inflow: frame.rate, outflow: Math.max(0, out), stored: frame.stored };
  });
}

/** @param {ReturnType<typeof flowSeries>} series */
export function flowChartSvg(series, { width = 300, height = 170 } = {}) {
  if (series.length < 2) return '';
  const pad = { left: 44, right: 10, top: 22, bottom: 24 };
  const end = series.at(-1).time;
  const top = Math.max(...series.map((entry) => Math.max(entry.inflow, entry.outflow))) * 1.08 || 1;
  const sx = (time) => (pad.left + (time / end) * (width - pad.left - pad.right)).toFixed(1);
  const sy = (flow) => (height - pad.bottom - (flow / top) * (height - pad.top - pad.bottom)).toFixed(1);
  const text = (x, y, label, anchor = 'middle', fill = '#a8a8a8') => `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="10" fill="${fill}">${label.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])}</text>`;
  const line = (key, color) => `<polyline fill="none" stroke="${color}" stroke-width="1.6" points="${series.map((entry) => `${sx(entry.time)},${sy(entry[key])}`).join(' ')}"/>`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" class="gis-series-chart">`,
    `<rect x="${pad.left}" y="${pad.top}" width="${width - pad.left - pad.right}" height="${height - pad.top - pad.bottom}" fill="none" stroke="#474747"/>`,
    ...[0, 0.5, 1].map((share) => {
      const flow = (top / 1.08) * share;
      return `<line x1="${pad.left}" x2="${width - pad.right}" y1="${sy(flow)}" y2="${sy(flow)}" stroke="#3a3a3a"/>${text(pad.left - 4, Number(sy(flow)) + 3, formatNumber(flow, { maximumSignificantDigits: 3 }), 'end')}`;
    }),
    ...[0, 0.5, 1].map((share) => text(sx(end * share), height - 8, `${clockText(end * share)} h`, share === 1 ? 'end' : share ? 'middle' : 'start')),
    line('inflow', INFLOW),
    line('outflow', OUTFLOW),
    text(pad.left, 13, `— ${t('Inflow')}`, 'start', INFLOW),
    text(pad.left + 74, 13, `— ${t('Outflow at the perimeter')}`, 'start', OUTFLOW),
    text(width - pad.right, 13, 'm³/s', 'end'),
    '</svg>',
  ].join('');
}
