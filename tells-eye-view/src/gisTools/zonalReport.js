import { formatNumber, t } from '../i18n/index.js';
import { ZONAL_DIFF_OPACITY, diffLegendStrip } from './diffRaster.js';
import { rampRgb } from '../data/colorRamps.js';
import { createPdfDocument } from '../export/pdfWriter.js';
import { drawMapFurniture, mapExtent, niceScaleLength, overviewCaption, overviewLayer, wmsMapUrl } from '../geoprocessing/profilePdf.js';

/**
 * @file Bericht der Zonenstatistik (Pop-up und PDF): eine Kurzfassung in
 * Worten, die Kennzahlen als Karten und das Histogramm der Werte in der
 * Fläche (Höhen im Höhenverlauf; DSM-DIFF rot = tiefer, grün = höher, wie
 * die Legende der DSM-DIFF), mit Mittel und Median. Darunter ein
 * Kartenausschnitt (Landeskarte 1:25 000, WMS swisstopo) mit der Fläche,
 * etwas herausgezoomt, damit die Lage erkennbar ist; Koordinaten in LV95.
 * Mit `info.diff` liegt das DSM-DIFF farbig über der (dann grauen) Karte,
 * die näher an die Fläche geht.
 * @module gisTools/zonalReport
 */

const m = (value, digits = 2) => `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;
const signedM = (value, digits = 2) => `${value > 0 ? '+' : ''}${m(value, digits)}`;
const area = (m2) => (m2 >= 1e6 ? `${formatNumber(m2 / 1e6, { maximumFractionDigits: 3 })} km²` : `${formatNumber(Math.round(m2))} m²`);
const volume = (m3) => (Math.abs(m3) >= 1e6 ? `${formatNumber(m3 / 1e6, { maximumFractionDigits: 3 })} Mio. m³` : `${formatNumber(Math.round(m3))} m³`);

/**
 * Den Bericht aus den Kennzahlen bilden.
 * @param {object} stats aus zonal.js (`createZonalAccumulator().result`)
 * @param {{areaName: string, rasterLabel: string, difference: boolean, crsText: string, res: number, referenceGiven: boolean,
 *   polygon?: number[][]|null, diff?: {src: string, bbox: number[]}|null}} info `diff`: Bild des DSM-DIFF (diffRaster.js)
 */
export function buildZonalReport(stats, info) {
  const share = stats.polygonArea > 0 ? Math.min(100, (100 * stats.area) / stats.polygonArea) : 0;
  const cards = [
    { label: t('Drawn area'), value: area(stats.polygonArea) },
    { label: t('Area with data'), value: `${area(stats.area)} (${formatNumber(share, { maximumFractionDigits: 0 })} %)` },
  ];
  let summary;
  if (info.difference) {
    const lower = stats.mean < 0;
    summary = t('In "{area}" the surface lies on average {mean} {direction} than before; {balance}. The median change is {median}.', {
      area: info.areaName,
      mean: m(Math.abs(stats.mean)),
      direction: lower ? t('lower') : t('higher'),
      balance: stats.net < 0 ? t('in total {volume} are missing', { volume: volume(Math.abs(stats.net)) }) : t('in total {volume} were added', { volume: volume(stats.net) }),
      median: signedM(stats.median),
    });
    cards.push(
      { label: t('Mean change'), value: signedM(stats.mean), tone: stats.mean < 0 ? 'down' : 'up' },
      { label: t('Median'), value: signedM(stats.median) },
      { label: t('Largest decrease'), value: signedM(stats.min), tone: 'down' },
      { label: t('Largest increase'), value: signedM(stats.max), tone: 'up' },
      { label: t('Volume higher'), value: volume(stats.gain), tone: 'up' },
      { label: t('Volume lower'), value: volume(stats.loss), tone: 'down' },
      { label: t('Net volume'), value: volume(stats.net), tone: stats.net < 0 ? 'down' : 'up', strong: true },
      { label: t('Standard deviation'), value: m(stats.std) },
    );
  } else {
    summary = t('The heights in "{area}" range from {min} to {max} ({span}); on average {mean}, half of the area lies above {median}. Volume above {reference}: {volume}.', {
      area: info.areaName,
      min: m(stats.min, 1),
      max: m(stats.max, 1),
      span: m(stats.max - stats.min, 1),
      mean: m(stats.mean, 1),
      median: m(stats.median, 1),
      reference: info.referenceGiven ? m(stats.reference, 1) : t('the lowest point'),
      volume: volume(stats.volume),
    });
    cards.push(
      { label: t('Mean height'), value: m(stats.mean), strong: true },
      { label: t('Median'), value: m(stats.median) },
      { label: t('Lowest point'), value: m(stats.min) },
      { label: t('Highest point'), value: m(stats.max) },
      { label: t('Height range'), value: m(stats.max - stats.min) },
      { label: t('Standard deviation'), value: m(stats.std) },
      { label: t('Reference height'), value: `${m(stats.reference)}${info.referenceGiven ? '' : ` (${t('lowest value')})`}` },
      { label: t('Volume above the reference'), value: volume(stats.volume), strong: true },
    );
  }
  const diff = info.diff && validPolygon(info.polygon) ? { ...info.diff, opacity: ZONAL_DIFF_OPACITY, legend: diffLegendStrip(info.diff.scheme), note: legendNote(info.diff.scheme) } : null;
  return {
    title: `${t('Zonal statistics')} · ${info.areaName}`,
    meta: `${info.rasterLabel} · ${formatNumber(info.res, { maximumFractionDigits: 3 })} m · ${info.crsText} · ${new Date().toLocaleString('de-CH')}`,
    summary,
    cards,
    difference: info.difference,
    histogram: stats.histogram,
    mean: stats.mean,
    median: stats.median,
    cells: stats.count,
    // Fläche in LV95 (nur in der Schweiz: dort gibt es die Landeskarte).
    polygon: validPolygon(info.polygon) ? info.polygon.map(([east, north]) => [east, north]) : null,
    areaName: info.areaName,
    map: validPolygon(info.polygon) ? zonalMap(info.polygon, { diff, name: info.areaName }) : null,
    diff,
  };
}

/** Text unter dem Farbstreifen, mit dem Bereich ohne Farbe. */
function legendNote(scheme) {
  const limit = scheme ? scheme.edges.find((edge) => edge > 0) : 1;
  return t('Height change in m (yellow-red-violet = lower, green = higher, below ±{limit} m not coloured)', { limit: formatNumber(limit ?? 0) });
}
/** Name der Fläche in der Kartenlegende, gekürzt. */
const legendName = (name) => (String(name).length > 42 ? `${String(name).slice(0, 41)}…` : String(name));

const validPolygon = (ring) => Array.isArray(ring) && ring.length >= 3 && ring.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
const lv95 = (value) => formatNumber(Math.round(value));
const metresLabel = (value) => (value >= 1000 ? `${formatNumber(value / 1000)} km` : `${formatNumber(value)} m`);

/**
 * Kartenausschnitt um die Fläche in LV95: 45 % Rand je Seite (die Fläche
 * füllt gut die Hälfte, die Umgebung zeigt die Lage), mindestens 800 m.
 * Mit DSM-DIFF (`close`) nur 12 % und mindestens 200 m: die Fläche füllt die Karte.
 * @returns {number[]} [Emin, Nmin, Emax, Nmax]
 */
export function zonalMapExtent(polygon, aspect, { close = false } = {}) {
  return mapExtent(polygon.map(([east, north]) => ({ east, north })), aspect, close ? { pad: 0.12, minSize: 200 } : { pad: 0.45, minSize: 800 });
}

/** Schwerpunkt der Fläche (Gauss), bei entarteter Fläche das Mittel der Punkte. */
export function polygonCentre(polygon) {
  let a = 0;
  let cx = 0;
  let cy = 0;
  const [ox, oy] = polygon[0];
  for (let i = 0; i < polygon.length; i += 1) {
    const [x0, y0] = polygon[i];
    const [x1, y1] = polygon[(i + 1) % polygon.length];
    const cross = (x0 - ox) * (y1 - oy) - (x1 - ox) * (y0 - oy);
    a += cross;
    cx += (x0 - ox + x1 - ox) * cross;
    cy += (y0 - oy + y1 - oy) * cross;
  }
  if (Math.abs(a) < 1e-9) return [polygon.reduce((s, p) => s + p[0], 0) / polygon.length, polygon.reduce((s, p) => s + p[1], 0) / polygon.length];
  return [ox + cx / (3 * a), oy + cy / (3 * a)];
}

/** Koordinatenmarken am Kartenrand: runde LV95-Werte im Abstand `step`. */
export function lv95Ticks(min, max, step) {
  const ticks = [];
  for (let value = Math.ceil(min / step) * step; value <= max && ticks.length < 12; value += step) ticks.push(value);
  return ticks;
}

/**
 * Karte im Pop-up: WMS-Bild der Landeskarte (`scale`-fache Pixeldichte)
 * und die Fläche, Marken, Massstab in Anzeigepixeln für ein SVG darüber.
 */
export function zonalMap(polygon, { width = 760, height = 600, scale = 2, diff = null, name = '' } = {}) {
  const bbox = zonalMapExtent(polygon, width / height, { close: Boolean(diff) });
  const layer = overviewLayer(bbox, width * scale);
  const [e0, n0, e1, n1] = bbox;
  const x = (east) => ((east - e0) / (e1 - e0)) * width;
  const y = (north) => ((n1 - north) / (n1 - n0)) * height;
  const metresPerPx = (e1 - e0) / width;
  const scaleMetres = niceScaleLength(metresPerPx * width * 0.25);
  const step = niceScaleLength((e1 - e0) / 3);
  const [ce, cn] = polygonCentre(polygon);
  return {
    src: wmsMapUrl(bbox, width * scale, height * scale, layer),
    caption: overviewCaption(layer),
    // DSM-DIFF: Lage des Bilds in Anzeigepixeln.
    diff: diff ? { src: diff.src, opacity: diff.opacity, x: x(diff.bbox[0]), y: y(diff.bbox[3]), width: x(diff.bbox[2]) - x(diff.bbox[0]), height: y(diff.bbox[1]) - y(diff.bbox[3]) } : null,
    // Legende in der Karte: Umriss mit dem Namen der Fläche.
    legend: name ? { name: legendName(name), width: Math.round(48 + legendName(name).length * 7.2) } : null,
    width,
    height,
    points: polygon.map(([east, north]) => `${x(east).toFixed(1)},${y(north).toFixed(1)}`).join(' '),
    ticksE: lv95Ticks(e0, e1, step).map((value) => ({ px: Math.round(x(value) * 10) / 10, label: lv95(value) })),
    ticksN: lv95Ticks(n0, n1, step).map((value) => ({ px: Math.round(y(value) * 10) / 10, label: lv95(value) })),
    scaleBar: { px: Math.round((scaleMetres / metresPerPx) * 10) / 10, label: metresLabel(scaleMetres) },
    centre: `E ${lv95(ce)} / N ${lv95(cn)}`,
  };
}

/** Kartenbild mit der Fläche als JPEG (Browser), für das PDF. */
export async function renderZonalMap(polygon, { widthPx, heightPx, unit, diff = null, name = '', fetchImpl = (...a) => globalThis.fetch(...a) }) {
  const bbox = zonalMapExtent(polygon, widthPx / heightPx, { close: Boolean(diff) });
  const layer = overviewLayer(bbox, widthPx);
  const response = await fetchImpl(wmsMapUrl(bbox, widthPx, heightPx, layer), { mode: 'cors' });
  if (!response.ok) throw new Error(`WMS ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(widthPx);
  canvas.height = Math.round(heightPx);
  const ctx = canvas.getContext('2d');
  // Unter dem DSM-DIFF die Karte in Grau, damit nur die Differenz farbig ist.
  if (diff) ctx.filter = 'grayscale(1)';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  ctx.filter = 'none';
  bitmap.close?.();
  const [e0, n0, e1, n1] = bbox;
  if (diff) {
    const image = new Image();
    image.src = diff.src;
    await image.decode();
    const [de0, dn0, de1, dn1] = diff.bbox;
    const sx = canvas.width / (e1 - e0);
    const sy = canvas.height / (n1 - n0);
    ctx.globalAlpha = diff.opacity;
    ctx.drawImage(image, (de0 - e0) * sx, (n1 - dn1) * sy, (de1 - de0) * sx, (dn1 - dn0) * sy);
    ctx.globalAlpha = 1;
  }
  ctx.beginPath();
  polygon.forEach(([east, north], i) => {
    const px = ((east - e0) / (e1 - e0)) * canvas.width;
    const py = ((n1 - north) / (n1 - n0)) * canvas.height;
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  ctx.closePath();
  if (!diff) {
    ctx.fillStyle = 'rgba(255, 138, 30, 0.22)';
    ctx.fill();
  }
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.lineWidth = 4.5 * unit;
  ctx.stroke();
  ctx.strokeStyle = '#ff8a1e';
  ctx.lineWidth = 2.2 * unit;
  ctx.stroke();
  drawMapFurniture(ctx, bbox, canvas.width, canvas.height, { unit });
  if (name) {
    const label = legendName(name);
    ctx.font = `${10 * unit}px sans-serif`;
    const [x, y, h] = [8 * unit, 8 * unit, 20 * unit];
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.fillRect(x, y, ctx.measureText(label).width + 40 * unit, h);
    ctx.strokeStyle = '#8a919c';
    ctx.lineWidth = 0.6 * unit;
    ctx.strokeRect(x, y, ctx.measureText(label).width + 40 * unit, h);
    ctx.strokeStyle = '#ff8a1e';
    ctx.lineWidth = 2.2 * unit;
    ctx.strokeRect(x + 7 * unit, y + 5.5 * unit, 18 * unit, 9 * unit);
    ctx.fillStyle = '#181e26';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 32 * unit, y + h / 2);
  }
  const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('JPEG export failed'))), 'image/jpeg', 0.9));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height, layer, bbox };
}

/** Farbe einer Histogramm-Klasse (Höhenverlauf bzw. rot/grün für Differenzen). */
function barColor(report, value) {
  if (report.difference) return value < 0 ? [196, 58, 49] : [52, 150, 76];
  const { min, max } = report.histogram;
  return rampRgb('height', (value - min) / (max - min || 1)).map(Math.round);
}

/** Beschriftung von Mittel und Median im Histogramm, wie in den Kennzahlen auf cm. */
const markerText = (label, value) => `${label} ${m(value)}`;

/** Das Histogramm als SVG (Pop-up). */
export function zonalHistogramSvg(report, { width = 560, height = 200 } = {}) {
  const { min, max, counts } = report.histogram;
  const pad = { l: 46, r: 12, t: 12, b: 30 };
  const w = width - pad.l - pad.r;
  const h = height - pad.t - pad.b;
  const top = Math.max(1, ...counts);
  const bw = w / counts.length;
  const x = (v) => pad.l + ((v - min) / (max - min || 1)) * w;
  const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
  const bars = counts
    .map((count, i) => {
      const value = min + ((i + 0.5) / counts.length) * (max - min);
      const bh = (count / top) * h;
      const [r, g, b] = barColor(report, value);
      return `<rect x="${(pad.l + i * bw + 0.5).toFixed(1)}" y="${(pad.t + h - bh).toFixed(1)}" width="${Math.max(0.5, bw - 1).toFixed(1)}" height="${bh.toFixed(1)}" fill="rgb(${r},${g},${b})"/>`;
    })
    .join('');
  const marker = (value, label, dy) =>
    value >= min && value <= max
      ? `<line x1="${x(value).toFixed(1)}" x2="${x(value).toFixed(1)}" y1="${pad.t}" y2="${pad.t + h}" stroke="#ffffff" stroke-dasharray="4 3"/><text x="${(x(value) + 4).toFixed(1)}" y="${pad.t + dy}" fill="#ffffff" font-size="11">${esc(label)}</text>`
      : '';
  const zero = report.difference && min < 0 && max > 0 ? `<line x1="${x(0).toFixed(1)}" x2="${x(0).toFixed(1)}" y1="${pad.t}" y2="${pad.t + h}" stroke="#9aa4b2"/>` : '';
  const ticks = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const value = min + f * (max - min);
      return `<text x="${(pad.l + f * w).toFixed(1)}" y="${height - 10}" fill="#aeb6c2" font-size="10" text-anchor="middle">${esc(formatNumber(value, { maximumFractionDigits: 1 }))}</text>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${esc(t('Histogram of the values in the area'))}">
<line x1="${pad.l}" x2="${pad.l + w}" y1="${pad.t + h}" y2="${pad.t + h}" stroke="#5d6673"/>${bars}${zero}${marker(report.mean, markerText(t('Mean'), report.mean), 12)}${marker(report.median, markerText(t('Median'), report.median), 26)}${ticks}
<text x="10" y="${pad.t + h / 2}" fill="#aeb6c2" font-size="10" transform="rotate(-90 10 ${pad.t + h / 2})" text-anchor="middle">${esc(t('Share of the area'))}</text>
<text x="${pad.l + w}" y="${height - 10}" fill="#aeb6c2" font-size="10" text-anchor="end" dx="0" dy="0"></text></svg>`;
}

/**
 * Der Bericht als PDF (A4 hoch): Titel, Kurzfassung, Kennzahlen,
 * Histogramm und (in der Schweiz) die Karte der Fläche mit LV95-Marken.
 * `renderMap` liefert das Kartenbild (im Browser renderZonalMap).
 */
export async function zonalReportPdf(report, { renderMap = renderZonalMap, fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  const pdf = createPdfDocument({ title: report.title, subject: report.meta });
  const page = pdf.addPage({ width: 595.28, height: 841.89 });
  const M = 40;
  const W = page.width - 2 * M;
  const ink = [24, 30, 38];
  const dim = [96, 104, 116];
  page.text(report.title, M, M + 14, { size: 16, bold: true, color: ink });
  // Untertitel umbrechen (lange Namen der Raster liefen über den Rand).
  let y = M + 30;
  for (const line of page.wrap(report.meta, W, { size: 8.5 })) {
    page.text(line, M, y, { size: 8.5, color: dim });
    y += 11;
  }
  y += 15;
  for (const line of page.wrap(report.summary, W, { size: 11 })) {
    page.text(line, M, y, { size: 11, color: ink });
    y += 15;
  }
  y += 10;
  // Kennzahlen in zwei Spalten.
  const colW = W / 2;
  report.cards.forEach((card, i) => {
    const cx = M + (i % 2) * colW;
    const cy = y + Math.floor(i / 2) * 34;
    page.rect(cx, cy, colW - 8, 28, { fill: [244, 246, 249], stroke: [214, 219, 226] });
    page.text(card.label, cx + 8, cy + 11, { size: 8, color: dim });
    const color = card.tone === 'down' ? [176, 48, 40] : card.tone === 'up' ? [38, 128, 60] : ink;
    page.text(card.value, cx + 8, cy + 23, { size: 11, bold: Boolean(card.strong), color });
  });
  y += Math.ceil(report.cards.length / 2) * 34 + 20;
  // Histogramm.
  page.text(t('Histogram of the values in the area'), M, y, { size: 11, bold: true, color: ink });
  y += 10;
  const hh = report.polygon ? 140 : 200;
  const { min, max, counts } = report.histogram;
  const top = Math.max(1, ...counts);
  const bw = W / counts.length;
  counts.forEach((count, i) => {
    const value = min + ((i + 0.5) / counts.length) * (max - min);
    const bh = (count / top) * hh;
    page.rect(M + i * bw + 0.5, y + hh - bh, Math.max(0.5, bw - 1), bh, { fill: barColor(report, value) });
  });
  page.line(M, y + hh, M + W, y + hh, { color: dim });
  const xAt = (v) => M + ((v - min) / (max - min || 1)) * W;
  for (const [value, label] of [
    [report.mean, markerText(t('Mean'), report.mean)],
    [report.median, markerText(t('Median'), report.median)],
  ])
    if (value >= min && value <= max) {
      page.line(xAt(value), y, xAt(value), y + hh, { color: ink, width: 0.8 });
      page.text(label, xAt(value) + 3, y + (label.startsWith(t('Mean')) ? 10 : 22), { size: 8, color: ink });
    }
  for (const f of [0, 0.25, 0.5, 0.75, 1]) page.text(formatNumber(min + f * (max - min), { maximumFractionDigits: 1 }), M + f * W, y + hh + 12, { size: 8, color: dim, align: f === 0 ? 'left' : f === 1 ? 'right' : 'center' });
  page.text(`${formatNumber(report.cells)} ${t('cells')} · Tell's Auge`, M, page.height - M, { size: 7.5, color: dim });
  if (report.polygon) await addMapToPdf(pdf, page, report, { top: y + hh + 30, M, W, ink, dim, renderMap, fetchImpl });
  return pdf.toBytes();
}

/** Bildpixel je pt des Kartenbilds im PDF (≈ 216 dpi) und Einheit der Kartenzeichen. */
const MAP_PX_PER_PT = 3;
const MAP_UNIT = MAP_PX_PER_PT * 0.8;

/**
 * Karte der Fläche: unter das Histogramm, sonst auf eine neue Seite; mit
 * Rahmen, LV95-Marken (E unten, N links) und Mittelpunkt der Fläche.
 */
async function addMapToPdf(pdf, firstPage, report, { top, M, W, ink, dim, renderMap, fetchImpl }) {
  let page = firstPage;
  const labelW = 40;
  const left = M + labelW;
  const mw = W - labelW;
  const footer = page.height - M - 14;
  const legendH = report.diff ? 30 : 0;
  let mh = Math.min(mw / 1.6, footer - top - 16 - 30 - legendH);
  // Mit DSM-DIFF immer eine eigene Seite: dort ist die Karte gross.
  if (mh < 150 || report.diff) {
    page = pdf.addPage({ width: firstPage.width, height: firstPage.height });
    top = M + 10;
    mh = Math.min(mw / (report.diff ? 0.8 : 1.3), page.height - M - 14 - top - 16 - 30 - legendH);
  }
  page.text(report.diff ? t('DSM-DIFF in the area') : t('Location of the area'), M, top, { size: 11, bold: true, color: ink });
  const mapTop = top + 10;
  try {
    const map = await renderMap(report.polygon, { widthPx: mw * MAP_PX_PER_PT, heightPx: mh * MAP_PX_PER_PT, unit: MAP_UNIT, diff: report.diff, name: report.areaName, fetchImpl });
    const image = pdf.addImage({ bytes: map.bytes, width: map.width, height: map.height, filter: 'DCTDecode' });
    page.image(image, left, mapTop, mw, mh);
    page.rect(left, mapTop, mw, mh, { stroke: dim, width: 0.6 });
    const [e0, n0, e1, n1] = map.bbox;
    const step = niceScaleLength((e1 - e0) / 3);
    for (const east of lv95Ticks(e0, e1, step)) {
      const x = left + ((east - e0) / (e1 - e0)) * mw;
      page.line(x, mapTop - 3, x, mapTop, { color: dim, width: 0.6 });
      page.line(x, mapTop + mh, x, mapTop + mh + 3, { color: dim, width: 0.6 });
      page.text(lv95(east), x, mapTop + mh + 11, { size: 6.5, color: dim, align: 'center' });
    }
    for (const north of lv95Ticks(n0, n1, step)) {
      const y = mapTop + ((n1 - north) / (n1 - n0)) * mh;
      page.line(left - 3, y, left, y, { color: dim, width: 0.6 });
      page.line(left + mw, y, left + mw + 3, y, { color: dim, width: 0.6 });
      page.text(lv95(north), left - 5, y + 2.3, { size: 6.5, color: dim, align: 'right' });
    }
    const [ce, cn] = polygonCentre(report.polygon);
    page.text(`${overviewCaption(map.layer)} · ${t('Centre of the area')} E ${lv95(ce)} / N ${lv95(cn)} · CH1903+ / LV95 (EPSG:2056)`, left, mapTop + mh + 23, { size: 7.5, color: dim });
    if (report.diff) {
      const { cells, breaks } = report.diff.legend;
      const ly = mapTop + mh + 33;
      const cw = mw / cells.length;
      cells.forEach((cell, i) => {
        const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(cell.color);
        page.rect(left + i * cw, ly, cw, 8, { fill: rgb ? rgb.slice(1).map(Number) : [255, 255, 255], stroke: [150, 156, 166], width: 0.4 });
      });
      breaks.forEach((label, i) => page.text(label, left + (i + 1) * cw, ly + 16, { size: 6.5, color: dim, align: 'center' }));
      page.text(report.diff.note, left, ly + 27, { size: 7.5, color: dim });
    }
  } catch (error) {
    console.warn('[Zonal] map for the PDF failed:', error);
    page.text(t('The map could not be loaded ({error}).', { error: error?.message || error }), left, mapTop + 12, { size: 9, color: dim });
  }
}
