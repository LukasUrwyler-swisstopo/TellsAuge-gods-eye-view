import { formatDate, formatNumber, t } from '../i18n/index.js';
import { ZONAL_DIFF_OPACITY, diffLegendStrip } from './diffRaster.js';
import { classOf, defaultSymbology, diffScheme } from '../geoprocessing/diffClasses.js';
import { rampRgb } from '../data/colorRamps.js';
import { createPdfDocument } from '../export/pdfWriter.js';
import { drawMapFurniture, mapExtent, niceScaleLength, overviewCaption, overviewLayer, wmsMapUrl } from '../geoprocessing/profilePdf.js';

/**
 * @file Bericht der Zonenstatistik (Pop-up und PDF), aufgebaut wie ein
 * technischer Bericht (Vorgabe von Lukas, 2026-12-28): Zusammenfassung,
 * Tab. 1 Datengrundlage, Methode mit Quelle, Tab. 2 Kennzahlen mit
 * Streuungsmassen, Abb. 1 Histogramm (Anteil der Fläche, runde Klassen),
 * Tab. 3 Anteile je Höhenklasse und Abb. 2 Karte in LV95. Histogramm,
 * Höhenklassen und Karte tragen dieselben Farben.
 *
 * Karte: Landeskarte (WMS swisstopo) mit dem Polygon; mit `info.diff` liegt
 * das DSM-DIFF farbig über der grauen Karte, die näher an das Polygon geht.
 * @module gisTools/zonalReport
 */

const minus = (text) => text.replace(/^-/, '−');
const fixed = (value, digits = 2) => minus(formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits }));
const m = (value, digits = 2) => `${fixed(value, digits)} m`;
const signedM = (value, digits = 2) => `${value > 0 ? '+' : ''}${m(value, digits)}`;
// Die Einheit richtet sich nach dem grössten Wert (`largest`), damit eine Tabelle nur eine Einheit hat.
const areaUnit = (largest) => (largest >= 1e6 ? { unit: 'km²', text: (m2) => fixed(m2 / 1e6, 3) } : { unit: 'm²', text: (m2) => fixed(m2, 0) });
const volumeUnit = (largest) => (Math.abs(largest) >= 1e6 ? { unit: 'Mio. m³', text: (m3) => fixed(m3 / 1e6, 3) } : { unit: 'm³', text: (m3) => fixed(m3, 0) });
const area = (m2, largest = m2) => `${areaUnit(largest).text(m2)} ${areaUnit(largest).unit}`;
const volume = (m3, largest = m3) => `${volumeUnit(largest).text(m3)} ${volumeUnit(largest).unit}`;
const signedVolume = (m3, largest = m3) => `${m3 > 0 ? '+' : ''}${volume(m3, largest)}`;
const percent = (share, digits = 1) => (share > 0 && 100 * share < 0.5 * 10 ** -digits ? `< ${fixed(10 ** -digits, digits)} %` : `${fixed(100 * share, digits)} %`);
const YEAR_MS = 365.25 * 86_400_000;

/** Aufnahmedaten von Bezug und Input: Zeitraum als Text, Jahre nur bei genauem Tag. */
function periodOf(dates) {
  const [from, to] = [dates?.reference, dates?.input];
  if (!from?.start || !to?.start) return null;
  const text = (date) => formatDate(new Date(date.start), date.year ? { year: 'numeric', timeZone: 'UTC' } : { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  const years = (Date.parse(to.start) - Date.parse(from.start)) / YEAR_MS;
  return { text: `${text(from)} – ${text(to)}`, years: from.year || to.year || !(years >= 0.5) ? null : years };
}

/** Rund `n` Werte, die gleich verteilt sind wie die Zellen (für die Farbstufen ohne Karte). */
export function sampleDistribution({ first, step, counts }, n = 20_000) {
  const total = counts.reduce((sum, count) => sum + count, 0);
  const every = Math.max(1, total / n);
  const values = [];
  let seen = 0;
  let next = every / 2;
  counts.forEach((count, i) => {
    seen += count;
    for (; next < seen; next += every) values.push(first + i * step);
  });
  return Float32Array.from(values);
}

/** Schritt 1, 2 oder 5 × 10^n, mindestens `value`. */
const niceStep = (value) => {
  const power = 10 ** Math.floor(Math.log10(Math.max(value, 1e-6)));
  return [1, 2, 5, 10].find((factor) => factor * power >= value * 0.999) * power;
};
const tidy = (value) => Number(value.toPrecision(10));

/**
 * Histogramm in runden Klassen zwischen dem 0.5. und dem 99.5. Perzentil:
 * Einzelne Ausreisser drücken die Verteilung sonst zu einem Strich zusammen;
 * ihr Anteil steht in der Legende, Minimum und Maximum stehen in Tab. 2.
 * @returns {{from: number, to: number, width: number, shares: number[], outside: number}} Anteile 0 … 1
 */
export function reportHistogram({ first, step, counts }, classes = 40) {
  const total = counts.reduce((sum, count) => sum + count, 0) || 1;
  const rank = (share) => {
    let seen = 0;
    for (let i = 0; i < counts.length; i += 1) {
      seen += counts[i];
      if (seen > share * total) return first + i * step;
    }
    return first + (counts.length - 1) * step;
  };
  const [low, high] = [rank(0.005), rank(0.995)];
  const width = niceStep(Math.max(step, (high - low) / classes));
  const from = Math.floor(low / width + 1e-6);
  const to = Math.max(from + 1, Math.ceil(high / width - 1e-6));
  const shares = new Array(to - from).fill(0);
  let outside = 0;
  counts.forEach((count, i) => {
    const k = Math.floor((first + i * step) / width + 1e-6) - from;
    // Der obere Rand gehört noch zur letzten Klasse.
    const slot = k === shares.length && first + i * step <= to * width + step / 2 ? k - 1 : k;
    if (slot < 0 || slot >= shares.length) outside += count;
    else shares[slot] += count / total;
  });
  return { from: tidy(from * width), to: tidy(to * width), width: tidy(width), shares, outside: outside / total };
}

/** Anteil an Fläche und Volumen je Farbstufe (Tab. 3), von tief nach hoch. */
export function classShares({ first, step, counts }, scheme, cellArea) {
  const total = counts.reduce((sum, count) => sum + count, 0) || 1;
  const cells = scheme.colors.map(() => 0);
  const sums = scheme.colors.map(() => 0);
  counts.forEach((count, i) => {
    if (!count) return;
    const value = tidy(Math.round((first + i * step) * 1e4) / 1e4);
    const k = classOf(scheme, value);
    cells[k] += count;
    sums[k] += count * value;
  });
  return cells.map((count, k) => ({ share: count / total, area: count * cellArea, volume: sums[k] * cellArea }));
}

/**
 * Den Bericht aus den Kennzahlen bilden.
 * @param {object} stats aus zonal.js (`createZonalAccumulator().result`)
 * @param {{areaName: string, inputLabel: string, referenceLabel?: string, difference: boolean, crsText: string, res: number, referenceGiven: boolean,
 *   dates?: {input?: object|null, reference?: object|null}, lod?: number, environment?: string,
 *   polygon?: number[][]|null, scheme?: object|null, diff?: {src: string, bbox: number[]}|null}} info `diff`: Bild des DSM-DIFF (diffRaster.js),
 *   `scheme`: Farbstufen von Karte, Histogramm und Höhenklassen
 */
export function buildZonalReport(stats, info) {
  const share = stats.polygonArea > 0 ? Math.min(1, stats.area / stats.polygonArea) : 0;
  const scheme = info.difference ? (info.scheme ?? info.diff?.scheme ?? diffScheme(defaultSymbology())) : null;
  const period = info.difference ? periodOf(info.dates) : null;
  const { p5, p25, p75, p95 } = stats.percentiles;
  const show = info.difference ? signedM : m;
  const range = (low, high) => t('{low} to {high}', { low: show(low), high: show(high) });
  const base = [
    { label: t('Input layer'), value: info.inputLabel },
    ...(info.referenceLabel ? [{ label: t('Reference layer'), value: info.referenceLabel }] : []),
    ...(period ? [{ label: t('Period'), value: period.years ? `${period.text} (${t('{n} years', { n: fixed(period.years, 1) })})` : period.text }] : []),
    { label: t('Polygon'), value: info.areaName },
    { label: t('Coordinate system'), value: info.crsText },
    { label: t('Cell size'), value: `${formatNumber(info.res, { maximumFractionDigits: 3 })} m` },
    { label: t('Cells with data'), value: formatNumber(stats.count) },
    ...(info.lod > 0 ? [{ label: t('Level of detection'), value: `${formatNumber(info.lod)} m` }] : []),
    ...(info.environment ? [{ label: t('Environments'), value: info.environment }] : []),
  ];
  const areas = {
    title: t('Area'),
    rows: [
      { label: t('Area of the polygon'), value: area(stats.polygonArea) },
      { label: t('Area with data'), value: `${area(stats.area, stats.polygonArea)} (${percent(share)})` },
    ],
  };
  const spread = [
    { label: t('Standard deviation'), value: m(stats.std) },
    { label: 'NMAD', value: m(stats.nmad) },
    { label: t('25th to 75th percentile'), value: range(p25, p75) },
    { label: t('5th to 95th percentile'), value: range(p5, p95) },
  ];
  const most = info.difference ? Math.max(stats.gain, -stats.loss, Math.abs(stats.net)) : 0;
  let summary;
  let figures;
  if (info.difference) {
    const values = {
      area: info.areaName,
      size: area(stats.area),
      mean: signedM(stats.mean),
      median: signedM(stats.median),
      nmad: m(stats.nmad),
      net: signedVolume(stats.net, most),
      gain: signedVolume(stats.gain, most),
      loss: signedVolume(stats.loss, most),
      low: signedM(p5),
      high: signedM(p95),
    };
    summary = [
      t('In the polygon "{area}" ({size} with data) the mean height change is {mean} (median {median}, NMAD {nmad}).', values),
      t('90 % of the area lies between {low} and {high}.', values),
      t('The volume balance is {net} (gain {gain}, loss {loss}).', values),
      ...(period?.years ? [t('Over {years} years this is {rate} m per year on average.', { years: fixed(period.years, 1), rate: `${stats.mean > 0 ? '+' : ''}${fixed(stats.mean / period.years)}` })] : []),
    ].join(' ');
    figures = [
      areas,
      {
        title: t('Height change dh'),
        rows: [
          { label: t('Mean'), value: signedM(stats.mean), strong: true },
          { label: t('Median'), value: signedM(stats.median) },
          ...spread,
          { label: t('Minimum'), value: signedM(stats.min) },
          { label: t('Maximum'), value: signedM(stats.max) },
          ...(period?.years ? [{ label: t('Mean change per year'), value: `${stats.mean > 0 ? '+' : ''}${fixed(stats.mean / period.years)} m/a` }] : []),
        ],
      },
      {
        title: t('Volume change'),
        rows: [
          { label: t('Gain (dh > 0)'), value: signedVolume(stats.gain, most) },
          { label: t('Loss (dh < 0)'), value: signedVolume(stats.loss, most) },
          { label: t('Balance'), value: signedVolume(stats.net, most), strong: true },
          ...(period?.years ? [{ label: t('Balance per year'), value: `${signedVolume(stats.net / period.years, most)}/a` }] : []),
        ],
      },
    ];
  } else {
    const reference = info.referenceGiven ? m(stats.reference) : t('the lowest point');
    summary = [
      t('In the polygon "{area}" ({size} with data) the mean height is {mean} (median {median}, standard deviation {std}).', { area: info.areaName, size: area(stats.area), mean: m(stats.mean), median: m(stats.median), std: m(stats.std) }),
      t('The heights range from {min} to {max} ({span}); 90 % of the area lies between {low} and {high}.', { min: m(stats.min), max: m(stats.max), span: m(stats.max - stats.min), low: m(p5), high: m(p95) }),
      t('The volume above {reference} is {volume}.', { reference, volume: volume(stats.volume) }),
    ].join(' ');
    figures = [
      areas,
      {
        title: t('Height'),
        rows: [
          { label: t('Mean'), value: m(stats.mean), strong: true },
          { label: t('Median'), value: m(stats.median) },
          ...spread,
          { label: t('Minimum'), value: m(stats.min) },
          { label: t('Maximum'), value: m(stats.max) },
          { label: t('Span (maximum − minimum)'), value: m(stats.max - stats.min) },
        ],
      },
      {
        title: t('Volume'),
        rows: [
          { label: t('Reference height'), value: `${m(stats.reference)}${info.referenceGiven ? '' : ` (${t('lowest value')})`}` },
          { label: t('Volume above the reference'), value: volume(stats.volume), strong: true },
        ],
      },
    ];
  }
  const legend = scheme ? diffLegendStrip(scheme) : null;
  const shares = scheme ? classShares(stats.distribution, scheme, stats.area / stats.count) : null;
  const areas3 = areaUnit(stats.area);
  const volumes3 = volumeUnit(shares ? Math.max(...shares.map((entry) => Math.abs(entry.volume))) : 0);
  const limit = scheme ? (scheme.edges.find((edge) => edge > 0) ?? 0) : 0;
  const diff = info.diff && validPolygon(info.polygon) ? { ...info.diff, opacity: ZONAL_DIFF_OPACITY, legend, note: t('Height change in m (yellow-red-violet = lower, green = higher, below ±{limit} m not coloured)', { limit: formatNumber(limit) }) } : null;
  const histogram = reportHistogram(stats.distribution);
  const wide = formatNumber(histogram.width);
  return {
    title: `${t('Zonal statistics')} · ${info.areaName}`,
    meta: `Tell's Auge · ${new Date().toLocaleString('de-CH')}`,
    summary,
    base,
    figures,
    difference: info.difference,
    scheme,
    histogram,
    axis: info.difference ? t('Height change dh (m)') : t('Height (m)'),
    heights: [stats.min, stats.max],
    mean: stats.mean,
    median: stats.median,
    cells: stats.count,
    // Leere Farbstufen (keine Zelle) bleiben weg.
    classes: scheme
      ? legend.cells
          .map((cell, k) => ({
            color: scheme.colors[k] ? cell.color : cssRgb(NEUTRAL),
            label: scheme.colors[k] ? cell.label : `${legend.breaks[k - 1]}…${legend.breaks[k]} m`,
            share: percent(shares[k].share),
            area: areas3.text(shares[k].area),
            volume: `${shares[k].volume > 0 ? '+' : ''}${volumes3.text(shares[k].volume)}`,
            empty: !shares[k].area,
          }))
          .filter((row) => !row.empty)
      : [],
    // Kopf von Tab. 3 mit den Einheiten.
    classHead: [t('Height change dh'), t('Share of area'), `${t('Area')} (${areas3.unit})`, `${t('Volume change')} (${volumes3.unit})`],
    captions: {
      base: `${t('Tab. {n}', { n: 1 })} ${t('Data basis')}`,
      figures: `${t('Tab. {n}', { n: 2 })} ${t('Key figures')}`,
      histogram: [
        `${t('Fig. {n}', { n: 1 })} ${info.difference ? t('Frequency distribution of the height change in the polygon, in classes of {width} m.', { width: wide }) : t('Frequency distribution of the heights in the polygon, in classes of {width} m.', { width: wide })}`,
        ...(scheme && scheme.colors.includes(null) ? [t('Colours as in the map; grey: below ±{limit} m, not coloured in the map.', { limit: formatNumber(limit) })] : []),
        ...(histogram.outside > 0 ? [t('{share} of the area lies outside the axis.', { share: percent(histogram.outside, 2) })] : []),
      ].join(' '),
      classes: `${t('Tab. {n}', { n: 3 })} ${t('Shares of area and volume per height class')}`,
      map: `${t('Fig. {n}', { n: 2 })} ${diff ? t('Height change in the polygon (DSM-DIFF)') : t('Location of the polygon')}`,
    },
    method: methodText(info),
    source: SOURCE,
    // Polygon in LV95 (nur in der Schweiz: dort gibt es die Landeskarte).
    polygon: validPolygon(info.polygon) ? info.polygon.map(([east, north]) => [east, north]) : null,
    areaName: info.areaName,
    map: validPolygon(info.polygon) ? zonalMap(info.polygon, { diff, name: info.areaName }) : null,
    diff,
  };
}

/** Grau für Werte, die auf der Karte keine Farbe haben. */
const NEUTRAL = [188, 194, 202];
const cssRgb = (rgb) => `rgb(${rgb.join(', ')})`;
const SOURCE = 'Höhle, J. & Höhle, M. (2009): Accuracy assessment of digital elevation models by means of robust statistical methods. ISPRS Journal of Photogrammetry and Remote Sensing 64(4), 398–406.';

/** Wie gerechnet wurde und was die Zahlen nicht aussagen. */
function methodText(info) {
  const cell = formatNumber(info.res, { maximumFractionDigits: 3 });
  const size = formatNumber(info.res * info.res, { maximumFractionDigits: 4 });
  return [
    t('All cells of {cell} m whose centre lies in the polygon are counted.', { cell }),
    ...(info.difference
      ? [
          info.referenceLabel ? t('dh = input − reference, cell by cell; positive = higher than the reference.') : t('dh = value of the input (height change); positive = higher.'),
          t('Volume = sum of dh × cell area ({size} m²).', { size }),
        ]
      : [t('Volume = sum of the heights above the reference height × cell area ({size} m²).', { size })]),
    t('Median, percentiles and NMAD come from classes of 1 cm; NMAD = 1.4826 × median of |value − median|, a measure of spread that outliers hardly influence (Höhle & Höhle 2009).'),
    ...(info.difference
      ? [
          t('Standard deviation and NMAD describe how much the change varies within the polygon, not the accuracy of the measurement.'),
          info.lod > 0 ? t('Height changes below the level of detection of {lod} m count as 0.', { lod: formatNumber(info.lod) }) : t('No level of detection is set; the uncertainty of the two height models is not included in the volumes.'),
        ]
      : []),
  ];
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

/** Farbe eines Werts im Histogramm: Farbstufe der Karte bzw. Höhenverlauf. */
function barColor(report, value) {
  if (report.scheme) return report.scheme.colors[classOf(report.scheme, value)] ?? NEUTRAL;
  const [min, max] = report.heights;
  return rampRgb('height', Math.min(1, Math.max(0, (value - min) / (max - min || 1)))).map(Math.round);
}

/**
 * Balken als Rechtecke in Datenwerten: Enthält eine Klasse des Histogramms
 * eine Grenze der Farbstufen, wechselt die Farbe genau dort. So passt jede
 * Stelle der Achse zur Legende der Karte.
 * @returns {Array<{low: number, high: number, share: number, color: number[], from: number, to: number}>}
 */
export function histogramBars(report) {
  const { from, width, shares } = report.histogram;
  return shares.flatMap((share, i) => {
    if (!share) return [];
    const [low, high] = [tidy(from + i * width), tidy(from + (i + 1) * width)];
    const cuts = [low, ...(report.scheme?.edges ?? []).filter((edge) => edge > low && edge < high), high];
    return cuts.slice(1).map((to, k) => ({ low, high, share, from: cuts[k], to, color: barColor(report, (cuts[k] + to) / 2) }));
  });
}

/** Runde Teilstriche von `from` bis `to`, höchstens etwa `n`. */
function axisTicks(from, to, n) {
  const step = niceStep((to - from) / n);
  const ticks = [];
  for (let k = Math.ceil(from / step - 1e-6); k * step <= to + step * 1e-6; k += 1) ticks.push(tidy(k * step));
  return ticks;
}
const axisLabel = (value) => minus(formatNumber(value, { maximumFractionDigits: 2 }));

/** Achsen des Histogramms: Teilstriche und die Höhe der y-Achse (Anteil 0 … 1). */
function histogramAxes({ from, to, shares }) {
  const top = Math.max(...shares, 1e-6);
  const y = axisTicks(0, top * 100, 4);
  const step = y.length > 1 ? y[1] - y[0] : top * 100;
  if (y.at(-1) < top * 100) y.push(tidy(y.at(-1) + step));
  return { x: axisTicks(from, to, 7), y, top: y.at(-1) / 100 };
}

/** Das Histogramm als SVG (Pop-up), hell wie im PDF, damit die Farben der Karte entsprechen. */
export function zonalHistogramSvg(report, { width = 560, height = 250 } = {}) {
  const { from, to } = report.histogram;
  const axes = histogramAxes(report.histogram);
  const pad = { l: 38, r: 14, t: 44, b: 38 };
  const w = width - pad.l - pad.r;
  const h = height - pad.t - pad.b;
  const x = (v) => pad.l + ((v - from) / (to - from || 1)) * w;
  const y = (share) => pad.t + h - (share / axes.top) * h;
  const n = (v) => v.toFixed(1);
  const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
  const text = (px, py, value, extra = '') => `<text x="${n(px)}" y="${n(py)}" fill="#3c444e" font-size="10" ${extra}>${esc(value)}</text>`;
  const grid = axes.y.map((v) => `<line x1="${pad.l}" x2="${pad.l + w}" y1="${n(y(v / 100))}" y2="${n(y(v / 100))}" stroke="${v ? '#dde1e6' : '#5d6673'}"/>${text(pad.l - 5, y(v / 100) + 3.5, axisLabel(v), 'text-anchor="end"')}`).join('');
  const bars = histogramBars(report)
    .map((bar) => {
      const gapL = bar.from === bar.low ? 0.5 : 0;
      const gapR = bar.to === bar.high ? 0.5 : 0;
      return `<rect x="${n(x(bar.from) + gapL)}" y="${n(y(bar.share))}" width="${Math.max(0.4, x(bar.to) - x(bar.from) - gapL - gapR).toFixed(2)}" height="${n(pad.t + h - y(bar.share))}" fill="rgb(${bar.color.join(',')})"><title>${esc(`${axisLabel(bar.low)} … ${axisLabel(bar.high)} m: ${percent(bar.share, 2)}`)}</title></rect>`;
    })
    .join('');
  const ticks = axes.x.map((v) => `<line x1="${n(x(v))}" x2="${n(x(v))}" y1="${pad.t + h}" y2="${pad.t + h + 4}" stroke="#5d6673"/>${text(x(v), pad.t + h + 15, axisLabel(v), 'text-anchor="middle"')}`).join('');
  const marks = markersOf(report)
    .map(({ value, label, dash }, i) => {
      const key = pad.l + i * (w / 2);
      const inside = value >= from && value <= to;
      return `${inside ? `<line x1="${n(x(value))}" x2="${n(x(value))}" y1="${pad.t - 4}" y2="${pad.t + h}" stroke="#11151a" stroke-width="1.4"${dash ? ' stroke-dasharray="4 3"' : ''}/>` : ''}<line x1="${n(key)}" x2="${n(key + 18)}" y1="10" y2="10" stroke="#11151a" stroke-width="1.4"${dash ? ' stroke-dasharray="4 3"' : ''}/>${text(key + 23, 13.5, label)}`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${esc(report.captions.histogram)}">${text(4, 32, t('Share of the area (%)'))}${grid}${bars}${ticks}${marks}${text(pad.l + w / 2, height - 6, report.axis, 'text-anchor="middle"')}</svg>`;
}

/** Mittel (ausgezogen) und Median (gestrichelt) mit ihrer Beschriftung. */
const markersOf = (report) => {
  const show = report.difference ? signedM : m;
  return [
    { value: report.mean, label: `${t('Mean')} ${show(report.mean)}`, dash: false },
    { value: report.median, label: `${t('Median')} ${show(report.median)}`, dash: true },
  ];
};

const INK = [24, 30, 38];
const DIM = [96, 104, 116];
const RULE = [150, 156, 166];
const MARGIN = 45;

/**
 * Der Bericht als PDF (A4 hoch), fortlaufend gesetzt: Was nicht mehr ganz auf
 * die Seite passt (Tabelle, Abbildung), beginnt auf der nächsten.
 * `renderMap` liefert das Kartenbild (im Browser renderZonalMap).
 */
export async function zonalReportPdf(report, { renderMap = renderZonalMap, fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  const pdf = createPdfDocument({ title: report.title, subject: report.meta });
  const pages = [];
  const flow = { page: null, y: 0, W: 0, bottom: 0 };
  const next = () => {
    flow.page = pdf.addPage({ width: 595.28, height: 841.89 });
    pages.push(flow.page);
    flow.W = flow.page.width - 2 * MARGIN;
    flow.bottom = flow.page.height - MARGIN - 16;
    flow.y = MARGIN;
  };
  /** Platz für `height` pt; sonst eine neue Seite. */
  const need = (height) => {
    if (flow.y + height > flow.bottom) next();
  };
  const paragraph = (value, { size = 9.5, color = INK, bold = false, gap = 6 } = {}) => {
    for (const line of flow.page.wrap(value, flow.W, { size, bold })) {
      need(size * 1.35);
      flow.y += size * 1.35;
      flow.page.text(line, MARGIN, flow.y, { size, color, bold });
    }
    flow.y += gap;
  };
  const heading = (value) => {
    need(60);
    flow.y += 8;
    paragraph(value, { size: 11.5, bold: true, gap: 3 });
  };
  next();
  paragraph(report.title, { size: 16, bold: true, gap: 2 });
  paragraph(report.meta, { size: 8.5, color: DIM, gap: 4 });
  heading(t('Summary'));
  paragraph(report.summary);
  pdfTable(flow, need, report.captions.base, [{ width: 0.3 }, { width: 0.7 }], [{ rows: report.base.map((row) => ({ cells: [row.label, row.value] })) }]);
  heading(t('Method'));
  paragraph(report.method.join(' '), { size: 9 });
  paragraph(`${t('Source')}: ${report.source}`, { size: 8, color: DIM });
  heading(t('Results'));
  pdfTable(flow, need, report.captions.figures, [{ width: 0.55 }, { width: 0.45, align: 'right' }], report.figures.map((group) => ({ title: group.title, rows: group.rows.map((row) => ({ cells: [row.label, row.value], bold: row.strong })) })));
  pdfHistogram(flow, need, paragraph, report);
  if (report.classes.length)
    pdfTable(
      flow,
      need,
      report.captions.classes,
      [{ width: 0.34 }, { width: 0.16, align: 'right' }, { width: 0.23, align: 'right' }, { width: 0.27, align: 'right' }],
      [{ rows: report.classes.map((row) => ({ color: row.color, cells: [row.label, row.share, row.area, row.volume] })) }],
      report.classHead,
    );
  if (report.polygon) await addMapToPdf(pdf, flow, need, paragraph, report, { renderMap, fetchImpl });
  pages.forEach((page, i) => {
    page.line(MARGIN, page.height - MARGIN - 6, page.width - MARGIN, page.height - MARGIN - 6, { color: RULE, width: 0.4 });
    page.text(report.title, MARGIN, page.height - MARGIN + 6, { size: 7.5, color: DIM });
    page.text(t('Page {n} of {total}', { n: i + 1, total: pages.length }), page.width - MARGIN, page.height - MARGIN + 6, { size: 7.5, color: DIM, align: 'right' });
  });
  return pdf.toBytes();
}

const rgbOf = (css) => /(\d+), (\d+), (\d+)/.exec(css)?.slice(1).map(Number) ?? [255, 255, 255];

/** Tabelle mit waagrechten Linien (oben, unter dem Kopf, unten), Beschriftung darüber. */
function pdfTable(flow, need, caption, columns, groups, head = null) {
  const size = 8.5;
  const lineH = 11;
  const widths = columns.map((column) => column.width * flow.W);
  const cellLines = (cells, bold) => cells.map((cell, i) => flow.page.wrap(cell, widths[i] - 8, { size, bold }));
  const heightOf = (cells, bold) => Math.max(...cellLines(cells, bold).map((lines) => lines.length)) * lineH + 3;
  const put = (cells, { bold = false, color = null } = {}) => {
    const lines = cellLines(cells, bold);
    let left = MARGIN;
    lines.forEach((list, i) => {
      const inset = i === 0 && color ? 16 : 2;
      if (i === 0 && color) flow.page.rect(left + 2, flow.y + 3.5, 10, 7, { fill: rgbOf(color), stroke: RULE, width: 0.3 });
      list.forEach((line, k) => {
        const right = columns[i].align === 'right';
        flow.page.text(line, right ? left + widths[i] - 2 : left + inset, flow.y + 10 + k * lineH, { size, bold, color: INK, align: right ? 'right' : 'left' });
      });
      left += widths[i];
    });
    flow.y += heightOf(cells, bold);
  };
  const rule = (width = 0.8) => flow.page.line(MARGIN, flow.y, MARGIN + flow.W, flow.y, { color: INK, width });
  // Ganze Tabelle zusammenhalten, wenn sie auf eine Seite passt.
  const total = 30 + groups.reduce((sum, group) => sum + (group.title ? 14 : 0) + group.rows.reduce((s, row) => s + heightOf(row.cells, row.bold), 0), 0) + (head ? 14 : 0);
  need(Math.min(total, flow.bottom - MARGIN));
  flow.y += 13;
  flow.page.text(caption, MARGIN, flow.y, { size: 8.5, bold: true, color: INK });
  flow.y += 5;
  rule();
  if (head) {
    put(head, { bold: true });
    rule(0.4);
  }
  groups.forEach((group, i) => {
    if (group.title) {
      if (i) flow.page.line(MARGIN, flow.y, MARGIN + flow.W, flow.y, { color: RULE, width: 0.3 });
      need(28);
      put([group.title, ...columns.slice(1).map(() => '')], { bold: true });
    }
    for (const row of group.rows) {
      need(heightOf(row.cells, row.bold));
      put(row.cells, row);
    }
  });
  rule();
  flow.y += 8;
}

/** Abb. 1 im PDF, gleiche Achsen und Farben wie im Pop-up. */
function pdfHistogram(flow, need, paragraph, report) {
  const plot = 150;
  need(plot + 80);
  const { page, W } = flow;
  const { from, to } = report.histogram;
  const axes = histogramAxes(report.histogram);
  const left = MARGIN + 26;
  const w = W - 30;
  const x = (v) => left + ((v - from) / (to - from || 1)) * w;
  let { y: top } = flow;
  markersOf(report).forEach(({ label, dash }, i) => {
    const key = left + i * (w / 2);
    markLine(page, key, top + 13, key + 18, top + 13, dash);
    page.text(label, key + 23, top + 16, { size: 8, color: INK });
  });
  page.text(t('Share of the area (%)'), MARGIN, top + 30, { size: 8, color: DIM });
  top += 38;
  const base = top + plot;
  const y = (share) => base - (share / axes.top) * plot;
  for (const v of axes.y) {
    if (v) page.line(left, y(v / 100), left + w, y(v / 100), { color: [221, 225, 230], width: 0.4 });
    page.text(axisLabel(v), left - 4, y(v / 100) + 2.8, { size: 8, color: DIM, align: 'right' });
  }
  for (const bar of histogramBars(report)) page.rect(x(bar.from), y(bar.share), Math.max(0.3, x(bar.to) - x(bar.from) - (bar.to === bar.high ? 0.6 : 0)), base - y(bar.share), { fill: bar.color });
  page.line(left, base, left + w, base, { color: INK, width: 0.6 });
  for (const v of axes.x) {
    page.line(x(v), base, x(v), base + 3, { color: INK, width: 0.5 });
    page.text(axisLabel(v), x(v), base + 12, { size: 8, color: DIM, align: 'center' });
  }
  for (const { value, dash } of markersOf(report)) if (value >= from && value <= to) markLine(page, x(value), top - 3, x(value), base, dash);
  page.text(report.axis, left + w / 2, base + 24, { size: 8, color: DIM, align: 'center' });
  flow.y = base + 28;
  paragraph(report.captions.histogram, { size: 8.5, gap: 6 });
}
/** Senk- oder waagrechte Linie, auf Wunsch gestrichelt. */
function markLine(page, x1, y1, x2, y2, dash) {
  if (!dash) return page.line(x1, y1, x2, y2, { color: INK, width: 1 });
  const length = Math.hypot(x2 - x1, y2 - y1);
  for (let d = 0; d < length; d += 6) {
    const e = Math.min(length, d + 3.5);
    page.line(x1 + ((x2 - x1) * d) / length, y1 + ((y2 - y1) * d) / length, x1 + ((x2 - x1) * e) / length, y1 + ((y2 - y1) * e) / length, { color: INK, width: 1 });
  }
}

/** Bildpixel je pt des Kartenbilds im PDF (≈ 216 dpi) und Einheit der Kartenzeichen. */
const MAP_PX_PER_PT = 3;
const MAP_UNIT = MAP_PX_PER_PT * 0.8;

/**
 * Abb. 2: Karte des Polygons mit Rahmen, LV95-Marken (E unten, N links) und
 * Mittelpunkt; mit DSM-DIFF auf einer eigenen Seite, dort ist sie gross.
 */
async function addMapToPdf(pdf, flow, need, paragraph, report, { renderMap, fetchImpl }) {
  const [ink, dim] = [INK, DIM];
  const labelW = 40;
  const left = MARGIN + labelW;
  const mw = flow.W - labelW;
  const mh = mw / (report.diff ? 0.95 : 1.6);
  need(mh + 90);
  const { page } = flow;
  const mapTop = flow.y + 8;
  flow.y = mapTop + mh + (report.diff ? 64 : 28);
  try {
    const map = await renderMap(report.polygon, { widthPx: mw * MAP_PX_PER_PT, heightPx: mh * MAP_PX_PER_PT, unit: MAP_UNIT, diff: report.diff, name: report.areaName, fetchImpl });
    const image = pdf.addImage({ bytes: map.bytes, width: map.width, height: map.height, filter: 'DCTDecode' });
    page.image(image, left, mapTop, mw, mh);
    page.rect(left, mapTop, mw, mh, { stroke: ink, width: 0.6 });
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
    flow.y = mapTop + 20;
  }
  paragraph(report.captions.map, { size: 8.5, gap: 6 });
}
