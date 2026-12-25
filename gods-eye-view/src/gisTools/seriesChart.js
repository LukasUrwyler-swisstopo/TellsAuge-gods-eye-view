import { formatNumber } from '../i18n/index.js';

/**
 * @file Diagramm der Punkt-Zeitreihe (Höhe über die Befliegungen) als SVG:
 * Punkte je Befliegung, Verbindungslinie, Trendgerade (Sen) gestrichelt,
 * Achsen mit Jahren und Höhen. Nur aus eigenen Zahlen; Texte werden
 * escaped (das SVG wird per v-html gezeigt).
 * @module gisTools/seriesChart
 */

const escapeXml = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Jahr als Dezimalzahl aus "JJJJ-MM-TT". */
export function decimalYear(date) {
  const time = Date.parse(`${date}T12:00:00Z`);
  if (!Number.isFinite(time)) return Number.NaN;
  const year = new Date(time).getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  return year + (time - start) / (end - start);
}

/**
 * @param {Array<{date: string, height: number, label?: string}>} series nach Datum
 * @param {{slope?: number|null, width?: number, height?: number}} [options] Sen-Steigung (m/Jahr)
 * @returns {string} SVG-Markup
 */
export function seriesChartSvg(series, { slope = null, width = 300, height = 170 } = {}) {
  const points = series
    .map((entry) => ({ ...entry, x: decimalYear(entry.date) }))
    .filter((entry) => Number.isFinite(entry.x) && Number.isFinite(entry.height));
  if (!points.length) return '';
  const pad = { left: 46, right: 10, top: 10, bottom: 24 };
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.height);
  let x0 = Math.min(...xs);
  let x1 = Math.max(...xs);
  if (x1 - x0 < 1) {
    x0 -= 0.5;
    x1 += 0.5;
  }
  let y0 = Math.min(...ys);
  let y1 = Math.max(...ys);
  const margin = Math.max(0.5, (y1 - y0) * 0.12);
  y0 -= margin;
  y1 += margin;
  const sx = (x) => pad.left + ((x - x0) / (x1 - x0)) * (width - pad.left - pad.right);
  const sy = (y) => height - pad.bottom - ((y - y0) / (y1 - y0)) * (height - pad.top - pad.bottom);
  const f = (value) => value.toFixed(1);
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" class="gis-series-chart">`,
    `<rect x="${pad.left}" y="${pad.top}" width="${width - pad.left - pad.right}" height="${height - pad.top - pad.bottom}" fill="none" stroke="#474747"/>`,
  ];
  // Höhenachse: unten, Mitte, oben.
  for (const value of [y0 + margin, (y0 + y1) / 2, y1 - margin]) {
    const y = sy(value);
    parts.push(`<line x1="${pad.left}" x2="${width - pad.right}" y1="${f(y)}" y2="${f(y)}" stroke="#3a3a3a"/>`);
    parts.push(`<text x="${pad.left - 4}" y="${f(y + 3)}" text-anchor="end" font-size="10" fill="#a8a8a8">${escapeXml(formatNumber(value, { maximumFractionDigits: 1 }))}</text>`);
  }
  // Jahresachse: erstes und letztes Jahr (und die Mitte bei langen Reihen).
  const years = [...new Set([Math.floor(xs[0]), Math.floor(Math.min(...xs) + (Math.max(...xs) - Math.min(...xs)) / 2), Math.floor(Math.max(...xs))])];
  for (const year of years) {
    const x = sx(year + 0.5);
    parts.push(`<text x="${f(x)}" y="${height - 8}" text-anchor="middle" font-size="10" fill="#a8a8a8">${year}</text>`);
  }
  if (Number.isFinite(slope) && points.length >= 2) {
    // Trendgerade durch den Median (Sen): y = median(y − slope·x) + slope·x.
    const offsets = points.map((p) => p.height - slope * p.x).sort((a, b) => a - b);
    const mid = offsets.length % 2 ? offsets[(offsets.length - 1) / 2] : (offsets[offsets.length / 2 - 1] + offsets[offsets.length / 2]) / 2;
    const xa = Math.min(...xs);
    const xb = Math.max(...xs);
    parts.push(
      `<line x1="${f(sx(xa))}" y1="${f(sy(mid + slope * xa))}" x2="${f(sx(xb))}" y2="${f(sy(mid + slope * xb))}" stroke="#ffb14a" stroke-width="1.5" stroke-dasharray="5 4"/>`,
    );
  }
  parts.push(`<polyline fill="none" stroke="#2f96e0" stroke-width="1.5" points="${points.map((p) => `${f(sx(p.x))},${f(sy(p.height))}`).join(' ')}"/>`);
  for (const p of points)
    parts.push(
      `<circle cx="${f(sx(p.x))}" cy="${f(sy(p.height))}" r="3.5" fill="#2f96e0" stroke="#fff" stroke-width="1"><title>${escapeXml(`${p.date} · ${formatNumber(p.height, { maximumFractionDigits: 2 })} m${p.label ? ` · ${p.label}` : ''}`)}</title></circle>`,
    );
  parts.push('</svg>');
  return parts.join('');
}
