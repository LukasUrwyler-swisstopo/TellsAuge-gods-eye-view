import { formatNumber, t } from '../i18n/index.js';
import { DIM, INK, MARGIN, markLine, pdfTable, startReport } from '../gisTools/reportPdf.js';
import { addMapToPdf, renderZonalMap } from '../gisTools/zonalReport.js';

/**
 * @file Gemeinsame Teile der Berichte unter "Simulationen" (floodReport.js,
 * slideReport.js): Zahlen mit Einheit, Rasterbilder für die Karten, Diagramm
 * über die Zeit (Pop-up und PDF) und das PDF selbst.
 * @module simulation/simulationReport
 */

const OPACITY = 0.8;
/** Längere Seite der Kartenbilder in Zellen. */
const MAX_SIDE = 1600;

export const css = (rgb) => `rgb(${rgb.join(', ')})`;
export const num = (value, digits = 0) => formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const areaOf = (m2, largest) => (largest >= 1e6 ? num(m2 / 1e6, 3) : num(m2));
export const areaUnit = (largest) => (largest >= 1e6 ? 'km²' : 'm²');
export const area = (m2) => `${areaOf(m2, m2)} ${areaUnit(m2)}`;
export const volume = (m3) => (m3 >= 1e6 ? `${num(m3 / 1e6, 3)} Mio. m³` : `${num(m3, m3 < 100 ? 1 : 0)} m³`);
export const percent = (share, digits = 1) => `${num(100 * share, digits)} %`;

/**
 * Ein Raster als Bild (PNG als data:-Adresse) mit höchstens `MAX_SIDE` Zellen
 * je Seite: grosse Raster verkleinert, je Bildpunkt gilt der grösste Wert,
 * damit schmale Fliesswege sichtbar bleiben. Null ohne Canvas.
 */
function gridImage({ width, height, values }, colorOf) {
  const canvas = globalThis.document?.createElement?.('canvas');
  const context = canvas?.getContext?.('2d');
  if (!context) return null;
  const k = Math.max(1, Math.ceil(Math.max(width, height) / MAX_SIDE));
  canvas.width = Math.ceil(width / k);
  canvas.height = Math.ceil(height / k);
  const top = new Float32Array(canvas.width * canvas.height).fill(Number.NaN);
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      const value = values[row * width + col];
      const at = Math.floor(row / k) * canvas.width + Math.floor(col / k);
      if (value === value && !(top[at] >= value)) top[at] = value;
    }
  const image = context.createImageData(canvas.width, canvas.height);
  top.forEach((value, i) => {
    if (value !== value) return;
    image.data.set(colorOf(value), i * 4);
    image.data[i * 4 + 3] = 255;
  });
  context.putImageData(image, 0, 0);
  // Auf ganze Bildpunkte aufgerundet: so weit reicht das Bild nach Osten und Süden.
  return { src: canvas.toDataURL('image/png'), cols: canvas.width * k, rows: canvas.height * k };
}

/** Kartenbild samt Lage und Legende für zonalMap/addMapToPdf, oder null. */
export function overlay(box, values, colorOf, legend, note) {
  const image = gridImage({ ...box, values }, colorOf);
  if (!image) return null;
  const { originX, originY, res } = box;
  return { src: image.src, bbox: [originX, originY - image.rows * res, originX + image.cols * res, originY], opacity: OPACITY, legend, note };
}

/**
 * Achsen und Linien des Diagramms, unabhängig vom Medium.
 * @param {{series: Array<{time: number}>, unit: string, axis: string, clock: (s: number) => string, lines: Array<{key, label, color, dash}>}} chart
 */
function chartOf({ series, clock, lines }) {
  const end = series.at(-1).time;
  const most = Math.max(...series.map((entry) => Math.max(...lines.map((line) => entry[line.key])))) || 1;
  const power = 10 ** Math.floor(Math.log10(most / 4));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * power).find((value) => value * 4 >= most * 0.999);
  const ticks = [0, 1, 2, 3, 4].map((k) => k * step).filter((value, i, all) => !i || all[i - 1] < most);
  return {
    end,
    top: ticks.at(-1),
    y: ticks.map((value) => ({ value, label: formatNumber(value, { maximumSignificantDigits: 3 }) })),
    x: [0, 0.25, 0.5, 0.75, 1].map((share) => ({ value: share * end, label: clock(share * end) })),
    lines,
  };
}

/** Das Diagramm als SVG, hell wie im PDF. */
export function chartSvg(options, { width = 430, height = 230 } = {}) {
  const { series, unit, axis } = options;
  if (series.length < 2) return '';
  const chart = chartOf(options);
  const pad = { l: 44, r: 16, t: 40, b: 36 };
  const [w, h] = [width - pad.l - pad.r, height - pad.t - pad.b];
  const x = (time) => (pad.l + (time / chart.end) * w).toFixed(1);
  const y = (flow) => (pad.t + h - (flow / chart.top) * h).toFixed(1);
  const esc = (value) => String(value).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
  const text = (px, py, value, anchor = 'start') => `<text x="${px}" y="${py}" fill="#3c444e" font-size="10" text-anchor="${anchor}">${esc(value)}</text>`;
  const dash = (line) => (line.dash ? ' stroke-dasharray="5 3"' : '');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${esc(chart.lines.map((line) => line.label).join(', '))}">`,
    text(4, 30, unit),
    ...chart.y.map((tick) => `<line x1="${pad.l}" x2="${pad.l + w}" y1="${y(tick.value)}" y2="${y(tick.value)}" stroke="${tick.value ? '#dde1e6' : '#5d6673'}"/>${text(pad.l - 5, Number(y(tick.value)) + 3.5, tick.label, 'end')}`),
    ...chart.x.map((tick) => `<line x1="${x(tick.value)}" x2="${x(tick.value)}" y1="${pad.t + h}" y2="${pad.t + h + 4}" stroke="#5d6673"/>${text(x(tick.value), pad.t + h + 15, tick.label, 'middle')}`),
    ...chart.lines.map((line, i) => {
      const left = pad.l + (i * w) / 2.6;
      return `<line x1="${left}" x2="${left + 18}" y1="10" y2="10" stroke="${css(line.color)}" stroke-width="2"${dash(line)}/>${text(left + 23, 13.5, line.label)}<polyline fill="none" stroke="${css(line.color)}" stroke-width="2"${dash(line)} points="${series.map((entry) => `${x(entry.time)},${y(entry[line.key])}`).join(' ')}"/>`;
    }),
    text(pad.l + w / 2, height - 5, axis, 'middle'),
    '</svg>',
  ].join('');
}

/** Abb. 1 im PDF, gleiche Achsen und Farben wie im Pop-up. */
function pdfChart({ flow, need, paragraph }, report) {
  const plot = 150;
  need(plot + 100);
  paragraph(report.captions.chart, { size: 10, bold: true, gap: 0 });
  const { page, W } = flow;
  const { series, unit, axis } = report.chart;
  const chart = chartOf(report.chart);
  const left = MARGIN + 34;
  const w = W - 44;
  const top = flow.y + 38;
  const base = top + plot;
  const x = (time) => left + (time / chart.end) * w;
  const y = (value) => base - (value / chart.top) * plot;
  /** Linienzug; gestrichelt läuft das Muster über die Knicke weiter. */
  const trace = (points, { color, dash }) => {
    let run = 0;
    for (let i = 1; i < points.length; i += 1) {
      const [[x1, y1], [x2, y2]] = [points[i - 1], points[i]];
      const length = Math.hypot(x2 - x1, y2 - y1);
      const pieces = [];
      if (!dash) pieces.push([0, length]);
      else for (let d = -(run % 8); d < length; d += 8) pieces.push([Math.max(0, d), Math.min(length, d + 5)]);
      for (const [a, b] of pieces) if (b > a) page.line(x1 + ((x2 - x1) * a) / length, y1 + ((y2 - y1) * a) / length, x1 + ((x2 - x1) * b) / length, y1 + ((y2 - y1) * b) / length, { color, width: 1.4 });
      run += length;
    }
  };
  chart.lines.forEach((line, i) => {
    const at = left + (i * w) / 2;
    trace([[at, flow.y + 13], [at + 20, flow.y + 13]], line);
    page.text(line.label, at + 25, flow.y + 16, { size: 8, color: INK });
  });
  page.text(unit, MARGIN, flow.y + 30, { size: 8, color: DIM });
  for (const tick of chart.y) {
    if (tick.value) page.line(left, y(tick.value), left + w, y(tick.value), { color: [221, 225, 230], width: 0.4 });
    page.text(tick.label, left - 4, y(tick.value) + 2.8, { size: 8, color: DIM, align: 'right' });
  }
  for (const line of chart.lines) trace(series.map((entry) => [x(entry.time), y(entry[line.key])]), line);
  markLine(page, left, base, left + w, base, false);
  for (const tick of chart.x) {
    page.line(x(tick.value), base, x(tick.value), base + 3, { color: INK, width: 0.5 });
    page.text(tick.label, x(tick.value), base + 12, { size: 8, color: DIM, align: 'center' });
  }
  page.text(axis, left + w / 2, base + 24, { size: 8, color: DIM, align: 'center' });
  flow.y = base + 28;
  paragraph(report.captions.histogram, { size: 8.5, gap: 6 });
}

/** Der Bericht als PDF (A4 hoch). `renderMap`: wie bei der Zonenstatistik. */
export async function simulationReportPdf(report, { renderMap = renderZonalMap, fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  const doc = startReport(report);
  const { pdf, flow, need, paragraph, heading, finish } = doc;
  heading(t('Summary'));
  paragraph(report.summary);
  pdfTable(flow, need, report.captions.base, [{ width: 0.3 }, { width: 0.7 }], [{ rows: report.base.map((row) => ({ cells: [row.label, row.value] })) }]);
  heading(t('Method'));
  paragraph(report.method.join(' '), { size: 9 });
  paragraph(`${t('Source')}: ${report.source}`, { size: 8, color: DIM });
  pdfTable(flow, need, report.captions.figures, [{ width: 0.55 }, { width: 0.45, align: 'right' }], report.figures.map((group) => ({ title: group.title, rows: group.rows.map((row) => ({ cells: [row.label, row.value], bold: row.strong })) })), null, () => heading(t('Results')));
  if (report.chart.series.length > 1) pdfChart(doc, report);
  if (report.classes.length)
    pdfTable(
      flow,
      need,
      report.captions.classes,
      [{ width: 0.34 }, { width: 0.16, align: 'right' }, { width: 0.23, align: 'right' }, { width: 0.27, align: 'right' }],
      [{ rows: report.classes.map((row) => ({ color: row.color, cells: [row.label, row.share, row.area, row.volume] })) }],
      report.classHead,
    );
  for (const { diff, caption } of report.maps) await addMapToPdf(pdf, flow, need, paragraph, { polygon: report.polygon, extent: report.extent, areaName: report.areaName, diff, captions: { map: caption } }, { renderMap, fetchImpl });
  return finish();
}
