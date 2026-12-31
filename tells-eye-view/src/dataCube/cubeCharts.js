import { formatNumber } from '../i18n/index.js';

/**
 * @file Diagramme des Data Cube als SVG: Linien über der Zeit mit 95-%-Bereich
 * und Trendgerade, Profile aller Zeitpunkte entlang eines Schnitts, Balken je
 * Höhenstufe. Aus derselben Beschreibung zeichnet cubeReport.js das PDF.
 * @module dataCube/cubeCharts
 */

const esc = (value) => String(value).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
export const css = ([r, g, b]) => `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
/** Farbe eines Zeitpunkts: früh dunkelblau, spät orange. */
export const epochColor = (share) => {
  const stops = [[31, 78, 160], [40, 150, 180], [120, 160, 60], [232, 130, 30]];
  const f = Math.min(1, Math.max(0, share)) * 3;
  const i = Math.min(2, Math.floor(f));
  return stops[i].map((v, c) => v + (stops[i + 1][c] - v) * (f - i));
};

/** Runde Marken zwischen min und max (Schritt 1, 2, 2.5, 5 · 10^k). */
export function ticksOf(min, max, count = 5) {
  const raw = (max - min) / count || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * power).find((value) => value >= raw * 0.999);
  const out = [];
  for (let k = Math.ceil(min / step - 1e-9); k * step <= max + step * 1e-9; k += 1) out.push(Number((k * step).toPrecision(12)));
  return out;
}

/**
 * Achsen und Skalen eines Liniendiagramms, unabhängig vom Medium.
 * @param {{lines: Array<{points: Array<{x, y, error?}>, color, label?, dash?, dots?, width?}>, x: {label: string, years?: boolean, digits?: number}, y: {label: string, zero?: boolean}}} chart
 */
export function layoutChart(chart, { width, height, pad }) {
  const points = chart.lines.flatMap((line) => line.points.filter((p) => Number.isFinite(p.y)));
  if (!points.length) return null;
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const { x, y, error = 0 } of points) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y - error);
    y1 = Math.max(y1, y + error);
  }
  if (chart.y.zero) [y0, y1] = [Math.min(0, y0), Math.max(0, y1)];
  const gap = (y1 - y0) * 0.06 || 1;
  if (!(chart.y.zero && y0 === 0)) y0 -= gap;
  if (!(chart.y.zero && y1 === 0)) y1 += gap;
  if (chart.x.years) [x0, x1] = [x0 - 0.25, x1 + 0.25];
  if (!(x1 > x0)) [x0, x1] = [x0 - 0.5, x1 + 0.5];
  const [w, h] = [width - pad.l - pad.r, height - pad.t - pad.b];
  const xTicks = ticksOf(x0, x1, Math.max(2, Math.min(8, Math.floor(w / 55)))).filter((value) => !chart.x.years || Number.isInteger(value));
  return {
    sx: (x) => pad.l + ((x - x0) / (x1 - x0)) * w,
    sy: (y) => pad.t + h - ((y - y0) / (y1 - y0)) * h,
    box: { left: pad.l, top: pad.t, right: pad.l + w, bottom: pad.t + h },
    x: xTicks.map((value) => ({ value, label: chart.x.years ? String(value) : formatNumber(value) })),
    y: ticksOf(y0, y1, Math.max(2, Math.floor(h / 38))).map((value) => ({ value, label: formatNumber(value, { maximumSignificantDigits: 5 }) })),
  };
}

/** Zusammenhängende Stücke einer Linie (Lücken trennen). */
export function runsOf(points) {
  const runs = [[]];
  for (const point of points)
    if (Number.isFinite(point.y)) runs.at(-1).push(point);
    else if (runs.at(-1).length) runs.push([]);
  return runs.filter((run) => run.length);
}

/** Liniendiagramm als SVG. `ink`/`grid`: Farben der Schrift und Hilfslinien (hell/dunkel). */
export function lineChartSvg(chart, { width = 420, height = 220, ink = 'currentColor', grid = 'rgba(128, 136, 148, 0.35)', mark = null } = {}) {
  const pad = { l: 52, r: 12, t: 22, b: 34 };
  const plot = layoutChart(chart, { width, height, pad });
  if (!plot) return '';
  const { sx, sy, box } = plot;
  const f = (value) => value.toFixed(1);
  const text = (x, y, value, anchor = 'start') => `<text x="${f(x)}" y="${f(y)}" fill="${ink}" font-size="10.5" text-anchor="${anchor}">${esc(value)}</text>`;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${esc(chart.title ?? chart.y.label)}">`,
    ...plot.y.map((tick) => `<line x1="${box.left}" x2="${box.right}" y1="${f(sy(tick.value))}" y2="${f(sy(tick.value))}" stroke="${grid}"${tick.value === 0 && chart.y.zero ? ' stroke-width="2"' : ''}/>${text(box.left - 5, sy(tick.value) + 3.5, tick.label, 'end')}`),
    ...plot.x.map((tick) => `<line x1="${f(sx(tick.value))}" x2="${f(sx(tick.value))}" y1="${box.bottom}" y2="${box.bottom + 4}" stroke="${ink}"/>${text(sx(tick.value), box.bottom + 15, tick.label, 'middle')}`),
    `<line x1="${box.left}" x2="${box.right}" y1="${box.bottom}" y2="${box.bottom}" stroke="${ink}"/>`,
    text(4, 12, chart.y.label),
    text((box.left + box.right) / 2, height - 3, chart.x.label, 'middle'),
  ];
  if (Number.isFinite(mark)) out.push(`<line x1="${f(sx(mark))}" x2="${f(sx(mark))}" y1="${box.top}" y2="${box.bottom}" stroke="${ink}" stroke-dasharray="2 3"/>`);
  for (const line of chart.lines) {
    const color = css(line.color);
    for (const { x, y, error, label } of line.points) {
      if (!Number.isFinite(y)) continue;
      if (error > 0) out.push(`<path d="M${f(sx(x) - 3)} ${f(sy(y - error))}h6M${f(sx(x) - 3)} ${f(sy(y + error))}h6M${f(sx(x))} ${f(sy(y - error))}V${f(sy(y + error))}" stroke="${color}" stroke-width="1.2" fill="none"/>`);
      if (line.dots) out.push(`<circle cx="${f(sx(x))}" cy="${f(sy(y))}" r="3.6" fill="${color}"><title>${esc(label ?? '')}</title></circle>`);
    }
    for (const run of runsOf(line.points)) out.push(`<polyline fill="none" stroke="${color}" stroke-width="${line.width ?? 1.8}"${line.dash ? ' stroke-dasharray="6 4"' : ''} points="${run.map((p) => `${f(sx(p.x))},${f(sy(p.y))}`).join(' ')}">${line.label ? `<title>${esc(line.label)}</title>` : ''}</polyline>`);
  }
  out.push('</svg>');
  return out.join('');
}

/** Gerade nach Theil-Sen durch die Punkte: y = Median(y − a·x) + a·x. */
export function trendLine(points, slope) {
  const valid = points.filter((p) => Number.isFinite(p.y));
  if (!Number.isFinite(slope) || valid.length < 3) return null;
  const offsets = valid.map((p) => p.y - slope * p.x).sort((a, b) => a - b);
  const mid = offsets.length % 2 ? offsets[(offsets.length - 1) / 2] : (offsets[offsets.length / 2 - 1] + offsets[offsets.length / 2]) / 2;
  return [valid[0].x, valid.at(-1).x].map((x) => ({ x, y: mid + slope * x }));
}
