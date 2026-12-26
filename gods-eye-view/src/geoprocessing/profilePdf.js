import { formatNumber, t } from '../i18n/index.js';
import { A4_LANDSCAPE, createPdfDocument, deflateBytes } from '../export/pdfWriter.js';
import { PRINT_LINE_WIDTHS, profileCrs, profileSubtitle, profileSvg, profileTableRows, tableHeads } from './profile.js';

/**
 * @file Höhenprofil als PDF (A4 quer), direkt im Browser erzeugt – ohne
 * Druckdialog. Inhalt: Titel, Lage der Linie, Diagramm über die ganze Breite
 * (verlustfreies Rasterbild), darunter auf Wunsch eine kleine Übersichtskarte
 * mit der Profillinie (Landeskarte, WMS swisstopo in LV95) links neben den
 * Kennzahlen, zuletzt die Quellen. Dieselbe Übersichtskarte zeigt das
 * Register (overviewMap).
 * @module geoprocessing/profilePdf
 */

/** Landeskarte, deren Massstab swisstopo nach dem Ausschnitt wählt (LK25 … LK1000). */
export const PROFILE_MAP_LAYER = 'ch.swisstopo.pixelkarte-farbe';
/** Landeskarte 1:25 000 in fester Darstellung. */
export const PROFILE_OVERVIEW_LAYER = 'ch.swisstopo.pixelkarte-farbe-pk25.noscale';
/**
 * Bis unter diese Bildauflösung (m je Bildpixel) die LK25, darüber
 * PROFILE_MAP_LAYER (LK50, LK100 …): kleiner gerechnet ist die LK25 nur noch
 * Textur. Gemessen am WMS (11.2026): PROFILE_MAP_LAYER zeigt bei 4.7 m/px
 * selbst noch die LK25, ab 5 m/px die LK50 – der Wechsel liegt also dort,
 * wo auch swisstopo umschaltet.
 */
export const LK25_MAX_METRES_PER_PX = 5;
const WMS_URL = 'https://wms.geo.admin.ch/';
const CHART = { width: 1200, height: 520, scale: 2.5 };
const LINE_COLOR = '#ff8a1e';
/** Kartenbild: Pixel je pt im PDF (≈ 216 dpi). */
const MAP_PX_PER_PT = 3;
/** Übersichtskarte im PDF in pt, 4:3 wie im Register. */
const PDF_MAP = { width: 180, height: 135 };
/** Strichstärken und Schrift der Kartenzeichen im PDF: 1 Einheit = 0.8 pt. */
const PDF_MAP_UNIT = MAP_PX_PER_PT * 0.8;

/**
 * Kartenausschnitt um die Linie in LV95 mit dem Seitenverhältnis `aspect`
 * (Breite/Höhe): Rand 15 %, mindestens `minSize` m.
 * @returns {number[]} [Emin, Nmin, Emax, Nmax]
 */
export function mapExtent(points, aspect, { pad = 0.15, minSize = 200 } = {}) {
  const easts = points.map((p) => p.east);
  const norths = points.map((p) => p.north);
  let [e0, e1, n0, n1] = [Math.min(...easts), Math.max(...easts), Math.min(...norths), Math.max(...norths)];
  const ce = (e0 + e1) / 2;
  const cn = (n0 + n1) / 2;
  let w = Math.max(minSize, (e1 - e0) * (1 + 2 * pad));
  let h = Math.max(minSize, (n1 - n0) * (1 + 2 * pad));
  if (w / h > aspect) h = w / aspect;
  else w = h * aspect;
  [e0, e1, n0, n1] = [ce - w / 2, ce + w / 2, cn - h / 2, cn + h / 2];
  return [e0, n0, e1, n1];
}

/** Länge des Massstabsbalkens: 1, 2 oder 5 × 10^n m, höchstens `maxMeters`. */
export function niceScaleLength(maxMeters) {
  if (!(maxMeters > 0)) return 0;
  const power = 10 ** Math.floor(Math.log10(maxMeters));
  return [5, 2, 1].map((f) => f * power).find((value) => value <= maxMeters) ?? power;
}

/** WMS-GetMap der Landeskarte in LV95 (EPSG:2056, Achsen E/N). */
export function wmsMapUrl(bbox, width, height, layer = PROFILE_MAP_LAYER) {
  const params = new URLSearchParams({
    SERVICE: 'WMS',
    VERSION: '1.3.0',
    REQUEST: 'GetMap',
    LAYERS: layer,
    STYLES: '',
    CRS: 'EPSG:2056',
    BBOX: bbox.map((v) => v.toFixed(2)).join(','),
    WIDTH: String(Math.round(width)),
    HEIGHT: String(Math.round(height)),
    FORMAT: 'image/jpeg',
  });
  return `${WMS_URL}?${params}`;
}

const metresText = (value) =>
  value >= 1000 ? `${formatNumber(value / 1000)} km` : `${formatNumber(value)} m`;

const round1 = (value) => Math.round(value * 10) / 10;

/** Ausschnitt der Übersichtskarte: Linie mit 25 % Rand für etwas Umgebung, mindestens 500 m. */
export function overviewExtent(points, aspect) {
  return mapExtent(points, aspect, { pad: 0.25, minSize: 500 });
}

/** LK25 bis unter 5 m je Bildpixel, darüber die Landeskarte im Massstab, den swisstopo wählt. */
export function overviewLayer(bbox, widthPx) {
  return (bbox[2] - bbox[0]) / widthPx < LK25_MAX_METRES_PER_PX ? PROFILE_OVERVIEW_LAYER : PROFILE_MAP_LAYER;
}

/** Bildunterschrift der Übersichtskarte je nach Layer. */
export function overviewCaption(layer) {
  return layer === PROFILE_OVERVIEW_LAYER
    ? t('National map 1:25,000 © swisstopo')
    : t('National map © swisstopo (scale by extent)');
}

/**
 * Kleine Übersichtskarte neben der Tabelle im Register: WMS-Bild
 * (`scale`-fache Pixeldichte für scharfe Darstellung) und die Linie in
 * Bildpunkten der Anzeigegrösse `width` × `height`, damit ein SVG sie
 * darüber zeichnet. Layer nach overviewLayer.
 */
export function overviewMap(points, { width = 320, height = 240, scale = 2 } = {}) {
  const bbox = overviewExtent(points, width / height);
  const layer = overviewLayer(bbox, width * scale);
  const [e0, n0, e1, n1] = bbox;
  const line = points.map((p) => [round1(((p.east - e0) / (e1 - e0)) * width), round1(((n1 - p.north) / (n1 - n0)) * height)]);
  const metresPerPx = (e1 - e0) / width;
  const scaleMetres = niceScaleLength(metresPerPx * width * 0.3);
  return {
    src: wmsMapUrl(bbox, width * scale, height * scale, layer),
    caption: overviewCaption(layer),
    width,
    height,
    line: line.map(([x, y]) => `${x},${y}`).join(' '),
    a: line[0],
    b: line.at(-1),
    scaleBar: { px: round1(scaleMetres / metresPerPx), label: metresText(scaleMetres) },
  };
}

/**
 * Linie, Endpunkte, Massstab, Nordpfeil und Quelle auf das Kartenbild
 * zeichnen. `unit`: Bildpixel je Einheit der Strichstärken und Schriften
 * (Standard relativ zur Bildgrösse; das PDF gibt sie in pt vor).
 */
export function drawMapOverlay(ctx, profile, bbox, width, height, { unit = width / 300 } = {}) {
  const [e0, n0, e1, n1] = bbox;
  const px = (p) => [((p.east - e0) / (e1 - e0)) * width, ((n1 - p.north) / (n1 - n0)) * height];
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const trace = () => {
    ctx.beginPath();
    profile.points.forEach((p, i) => {
      const [x, y] = px(p);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
  };
  trace();
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 4.5 * unit;
  ctx.stroke();
  trace();
  ctx.strokeStyle = LINE_COLOR;
  ctx.lineWidth = 2.4 * unit;
  ctx.stroke();
  // Endpunkte A und B
  ctx.font = `700 ${Math.round(9 * unit)}px Arial, sans-serif`;
  ctx.textBaseline = 'middle';
  for (const [p, label] of [
    [profile.points[0], 'A'],
    [profile.points.at(-1), 'B'],
  ]) {
    const [x, y] = px(p);
    ctx.beginPath();
    ctx.arc(x, y, 3.2 * unit, 0, Math.PI * 2);
    ctx.fillStyle = LINE_COLOR;
    ctx.fill();
    ctx.lineWidth = 1.2 * unit;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.lineWidth = 3 * unit;
    ctx.strokeText(label, x + 5 * unit, y - 5 * unit);
    ctx.fillStyle = '#1f1f1f';
    ctx.fillText(label, x + 5 * unit, y - 5 * unit);
  }
  drawMapFurniture(ctx, bbox, width, height, { unit });
}

/**
 * Massstabsbalken (unten links), Nordpfeil (Gitternord LV95, oben rechts)
 * und Quelle (unten rechts) auf ein Kartenbild in LV95 zeichnen; auch für
 * die Karte der Zonenstatistik (gisTools/zonalReport.js).
 */
export function drawMapFurniture(ctx, bbox, width, height, { unit = width / 300 } = {}) {
  const [e0, , e1] = bbox;
  // Massstabsbalken (eben in LV95) unten links
  const metresPerPx = (e1 - e0) / width;
  const length = niceScaleLength(metresPerPx * width * 0.3);
  const barPx = length / metresPerPx;
  const bx = 8 * unit;
  const by = height - 9 * unit;
  const bh = 2.2 * unit;
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillRect(bx - 3 * unit, by - 10 * unit, barPx + 6 * unit + 40 * unit, 15 * unit);
  for (let i = 0; i < 4; i += 1) {
    ctx.fillStyle = i % 2 ? '#fff' : '#1f1f1f';
    ctx.fillRect(bx + (barPx / 4) * i, by, barPx / 4, bh);
  }
  ctx.strokeStyle = '#1f1f1f';
  ctx.lineWidth = 0.6 * unit;
  ctx.strokeRect(bx, by, barPx, bh);
  ctx.fillStyle = '#1f1f1f';
  ctx.font = `${Math.round(6.5 * unit)}px Arial, sans-serif`;
  ctx.textBaseline = 'bottom';
  ctx.fillText('0', bx - 1.5 * unit, by - 1.5 * unit);
  ctx.fillText(metresText(length), bx + barPx - 4 * unit, by - 1.5 * unit);
  // Nordpfeil (Gitternord LV95) oben rechts
  const nx = width - 12 * unit;
  const ny = 8 * unit;
  ctx.beginPath();
  ctx.moveTo(nx, ny);
  ctx.lineTo(nx + 4 * unit, ny + 12 * unit);
  ctx.lineTo(nx, ny + 9 * unit);
  ctx.lineTo(nx - 4 * unit, ny + 12 * unit);
  ctx.closePath();
  ctx.fillStyle = '#1f1f1f';
  ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 0.8 * unit;
  ctx.stroke();
  ctx.font = `700 ${Math.round(7 * unit)}px Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.lineWidth = 2 * unit;
  ctx.strokeText('N', nx, ny + 13 * unit);
  ctx.fillText('N', nx, ny + 13 * unit);
  // Quelle unten rechts
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.font = `${Math.round(5.5 * unit)}px Arial, sans-serif`;
  const credit = '© swisstopo';
  const cw = ctx.measureText(credit).width;
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.fillRect(width - cw - 6 * unit, height - 9 * unit, cw + 6 * unit, 9 * unit);
  ctx.fillStyle = '#1f1f1f';
  ctx.fillText(credit, width - 3 * unit, height - 1.5 * unit);
  ctx.textAlign = 'left';
}

const canvasOf = (width, height) => {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width);
  canvas.height = Math.round(height);
  return canvas;
};

/** Übersichtskarte mit Linie als JPEG (Browser); Ausschnitt und Layer wie im Register. */
export async function renderProfileMap(profile, { widthPx, heightPx, unit, fetchImpl = (...a) => globalThis.fetch(...a) }) {
  const bbox = overviewExtent(profile.points, widthPx / heightPx);
  const layer = overviewLayer(bbox, widthPx);
  const response = await fetchImpl(wmsMapUrl(bbox, widthPx, heightPx, layer), { mode: 'cors' });
  if (!response.ok) throw new Error(`WMS ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = canvasOf(widthPx, heightPx);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  drawMapOverlay(ctx, profile, bbox, canvas.width, canvas.height, { unit });
  const blob = await new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('JPEG export failed'))), 'image/jpeg', 0.9),
  );
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height, layer };
}

/** Das SVG-Diagramm als RGB-Pixel mit Deflate (verlustfrei, Browser). */
export async function rasterizeChart(svg, { width = CHART.width, height = CHART.height, scale = CHART.scale } = {}) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('chart image'));
      image.src = url;
    });
    const canvas = canvasOf(width * scale, height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const pixels = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
      pixels[j] = data[i];
      pixels[j + 1] = data[i + 1];
      pixels[j + 2] = data[i + 2];
    }
    return { bytes: await deflateBytes(pixels), width: canvas.width, height: canvas.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Textbreiten über Canvas (Arial hat die Laufweiten von Helvetica). */
export function canvasMeasure() {
  const ctx = canvasOf(1, 1).getContext('2d');
  return (text, size, bold) => {
    ctx.font = `${bold ? '700 ' : ''}${size}px Helvetica, Arial, sans-serif`;
    return ctx.measureText(text).width;
  };
}

const hex = (color) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(color || '');
  const v = m ? parseInt(m[1], 16) : 0x777777;
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};
const INK = [31, 31, 31];
const DIM = [96, 96, 96];
const RULE = [210, 210, 210];

/**
 * Das PDF des Höhenprofils.
 * @param {object} profile Ein Profil aus geoprocessing/profileTool.js.
 * @param {object} [options]
 * @param {boolean} [options.includeMap] Kartenausschnitt mit der Linie.
 * @returns {Promise<{bytes: Uint8Array, mapError: string|null}>}
 */
export async function createProfilePdf(
  profile,
  {
    includeMap: wantsMap = true,
    fetchImpl = (...a) => globalThis.fetch(...a),
    measure = canvasMeasure(),
    rasterize = rasterizeChart,
    renderMap = renderProfileMap,
  } = {},
) {
  // Die Landeskarte gibt es nur in LV95.
  const includeMap = wantsMap && (!profile.epsg || profile.epsg === 2056);
  const title = `${t('Elevation profile')} – ${profile.name}`;
  const pdf = createPdfDocument({ title, subject: profile.sourceNote, measure });
  const page = pdf.addPage(A4_LANDSCAPE);
  const M = 30;
  const W = page.width;
  const H = page.height;
  const innerW = W - 2 * M;

  page.text(title, M, M + 13, { size: 15, bold: true, color: INK });
  page.text(`${profileSubtitle(profile)} · ${profileCrs(profile.epsg)}`, M, M + 28, { size: 8.5, color: DIM });

  // Unten: Übersichtskarte links, Kennzahlen rechts daneben (bzw. über die
  // ganze Breite ohne Karte), darunter die Quellen. Die Grafik nimmt über
  // die ganze Breite die übrige Höhe: ihr Seitenverhältnis folgt dem Platz.
  const gap = 14;
  const mapW = includeMap ? PDF_MAP.width : 0;
  const mapH = includeMap ? PDF_MAP.height : 0;
  const mapPx = { widthPx: Math.round(mapW * MAP_PX_PER_PT), heightPx: Math.round(mapH * MAP_PX_PER_PT) };
  const captionLines = includeMap
    ? page.wrap(
        `${overviewCaption(overviewLayer(overviewExtent(profile.points, mapPx.widthPx / mapPx.heightPx), mapPx.widthPx))} · CH1903+ / LV95 (EPSG:2056)`,
        mapW,
        { size: 6.5 },
      )
    : [];
  const tableX = includeMap ? M + mapW + gap : M;
  const tableW = M + innerW - tableX;

  const rows = profileTableRows(profile);
  const heads = tableHeads(profile);
  // Viele Quellen (bis 12 DSM und Gelände): engere Zeilen.
  const rowH = rows.length > 8 ? 11 : 13;
  const labelSize = 7.5;
  const HEAD = { size: 7, line: 8.5 };
  // Spaltenbreiten nach Inhalt: die Werte ganz, der Kopf auf etwa zwei
  // Zeilen. Die Quellen bekommen, was sie brauchen, mindestens aber bis
  // 140 pt (Datum und Gelände-Stand bleiben lesbar, lange Gebietsnamen
  // werden gekürzt); reicht die Breite dann nicht, kleinere Schrift.
  const natural = heads.map(
    (head, i) => Math.max(40, measure(head, HEAD.size, true) / 2, ...rows.map((row) => measure(row.cells[i] ?? '', 8, false))) + 10,
  );
  const total = natural.reduce((sum, width) => sum + width, 0);
  const labelNeed = Math.max(...rows.map((row) => measure(row.label, labelSize, false) + 24));
  const labelW = Math.min(labelNeed, Math.max(140, tableW - total));
  const room = tableW - labelW;
  const cellSize = total > room ? Math.max(6, 8 * (room / total)) : 8;
  const colWs = natural.map((width) => (width / total) * room);
  const colRight = colWs.map((_, i) => tableX + labelW + colWs.slice(0, i + 1).reduce((sum, width) => sum + width, 0) - 4);
  // Spaltenköpfe umbrochen, unten bündig.
  const headLines = heads.map((head, i) => page.wrap(head, colWs[i] - 6, { size: HEAD.size, bold: true }));
  const headH = Math.max(...headLines.map((lines) => lines.length)) * HEAD.line;
  const notes = page.wrap(profile.sourceNote, innerW, { size: 7 });
  const tableH = headH + rows.length * rowH;
  const blockH = Math.max(tableH, includeMap ? mapH + 3 + captionLines.length * 8 : 0);
  const top = M + 40;
  const reserve = 11 + blockH + 14 + notes.length * 9;
  const boxH = H - M - reserve - top;

  const svgHeight = Math.round(Math.min(1050, Math.max(420, (CHART.width * boxH) / innerW)));
  const scale = Math.min(innerW / CHART.width, boxH / svgHeight);
  const chartW = CHART.width * scale;
  const chartH = svgHeight * scale;
  const chart = await rasterize(profileSvg(profile, { dark: false, width: CHART.width, height: svgHeight, lineWidths: PRINT_LINE_WIDTHS }), {
    width: CHART.width,
    height: svgHeight,
  });
  const chartImage = pdf.addImage({ ...chart, filter: 'FlateDecode' });
  page.image(chartImage, M + (innerW - chartW) / 2, top, chartW, chartH);

  const blockTop = top + chartH + 11;
  let mapError = null;
  if (includeMap) {
    try {
      const map = await renderMap(profile, { ...mapPx, unit: PDF_MAP_UNIT, fetchImpl });
      const mapImage = pdf.addImage({ ...map, filter: 'DCTDecode' });
      page.image(mapImage, M, blockTop, mapW, mapH);
      page.rect(M, blockTop, mapW, mapH, { stroke: [120, 120, 120], width: 0.6 });
      captionLines.forEach((line, i) => page.text(line, M, blockTop + mapH + 8 + i * 8, { size: 6.5, color: DIM }));
    } catch (error) {
      mapError = error?.message || String(error);
      page.rect(M, blockTop, mapW, mapH, { stroke: RULE, width: 0.6 });
      for (const [i, line] of page.wrap(t('Map not available ({detail}).', { detail: mapError }), mapW - 16, { size: 8 }).entries())
        page.text(line, M + 8, blockTop + 18 + i * 11, { size: 8, color: DIM });
    }
  }

  // Kennzahlen je Quelle; Quellen, die zu lang sind, mit "…" gekürzt (voll
  // im Register und in der CSV).
  const fit = (text, width, size) => {
    if (measure(text, size, false) <= width) return text;
    let cut = text;
    while (cut.length > 1 && measure(`${cut}…`, size, false) > width) cut = cut.slice(0, -1);
    return `${cut.trimEnd()}…`;
  };
  let y = blockTop + headH - 3;
  headLines.forEach((lines, i) =>
    lines.forEach((line, k) =>
      page.text(line, colRight[i], y - (lines.length - 1 - k) * HEAD.line, { size: HEAD.size, bold: true, color: DIM, align: 'right' }),
    ),
  );
  page.line(tableX, y + 4, tableX + tableW, y + 4, { width: 0.6, color: [150, 150, 150] });
  for (const row of rows) {
    y += rowH;
    // Farbmarke wie die Kurve; ab der 7. Oberfläche gestrichelt.
    if (row.dash) for (let x = 0; x < 14; x += 5.5) page.rect(tableX + x, y - 5, Math.min(3.5, 14 - x), 3, { fill: hex(row.color) });
    else page.rect(tableX, y - 5, 14, 3, { fill: hex(row.color) });
    page.text(fit(row.label, labelW - 24, labelSize), tableX + 20, y, { size: labelSize, color: INK });
    row.cells.forEach((cell, i) => page.text(cell, colRight[i], y, { size: cellSize, color: INK, align: 'right' }));
    page.line(tableX, y + 4, tableX + tableW, y + 4, { width: 0.3, color: RULE });
  }

  // Quellen über die ganze Breite unter Karte und Tabelle
  y = blockTop + blockH + 14;
  for (const line of notes) {
    page.text(line, M, y, { size: 7, color: DIM });
    y += 9;
  }
  return { bytes: pdf.toBytes(), mapError };
}
