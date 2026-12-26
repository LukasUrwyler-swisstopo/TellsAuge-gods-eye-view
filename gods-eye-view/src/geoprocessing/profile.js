import { formatDate, formatNumber, t } from '../i18n/index.js';
import { lv95ToWgs84 } from '../data/lv95.js';
import { crsSync } from '../data/crsRegistry.js';

/**
 * @file Höhenprofil entlang einer Linie: Abtastung, Kennzahlen, Diagramm
 * (SVG), Druckseite (PDF über den Druckdialog) und CSV.
 *
 * Lage und Distanz: CH1903+ / LV95 (EPSG:2056); die Distanz ist die
 * waagrechte Länge entlang der Linie in der Projektionsebene (Verzerrung von
 * LV95 in der Schweiz < 0.02 %). Höhen: LN02 (EPSG:5728), m ü. M.
 *  - Gelände: swissALTI3D über den Profildienst von geo.admin.ch
 *    (`/rest/services/profile.json`, Wert COMB = swissALTI3D, wo vorhanden,
 *    sonst DHM25).
 *    Der Dienst liefert je 1-km-Kachel den neuesten Stand von swissALTI3D
 *    (geprüft am Silvrettagletscher: Stand 2023 statt 2019); das Jahr kommt
 *    aus der STAC-Collection ch.swisstopo.swissalti3d.
 *  - Oberflächen: DSM-Raster der Spezialbefliegungen (LN02), bilinear an
 *    denselben Stützpunkten; dazu importierte und berechnete Höhenraster in
 *    jedem Koordinatensystem (Höhen im Bezug der Datei, nicht umgerechnet).
 * Differenz je Kurve: Höhe der Kurve minus Höhe des jüngsten DSM an den
 * Stützpunkten, die beide abdecken; positiv = die Kurve liegt höher als das
 * jüngste DSM (z.B. eine ältere Gletscheroberfläche).
 * @module geoprocessing/profile
 */

export const PROFILE_SERVICE = 'https://api3.geo.admin.ch/rest/services/profile.json';
export const STAC_SEARCH = 'https://data.geo.admin.ch/api/stac/v0.9/search';
const ALTI_COLLECTION = 'ch.swisstopo.swissalti3d';
/** Farben der Oberflächen (Okabe-Ito, farbfehlsichtig unterscheidbar). */
export const SERIES_COLORS = ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#56B4E9'];
/** Ab der 7. Oberfläche dieselben Farben gestrichelt (SVG-Einheiten). */
export const SERIES_DASH = '7 4';
const TERRAIN_COLOR = '#6b5636';

/** Lagebezug eines Profils als Text: LV95, ausserhalb der Schweiz UTM (importierte Höhenraster). */
export const profileCrs = (epsg) => (!epsg || epsg === 2056 ? 'CH1903+ / LV95 (EPSG:2056)' : `${crsSync(epsg)?.name ?? ''} (EPSG:${epsg})`.trim());
const isSwiss = (profile) => !profile.epsg || profile.epsg === 2056;

/** Farbe und Strichart der `index`-ten Oberfläche (0 = jüngste). */
export function seriesStyle(index) {
  return {
    color: SERIES_COLORS[index % SERIES_COLORS.length],
    dash: index >= SERIES_COLORS.length ? SERIES_DASH : '',
  };
}

/**
 * Reihenfolge in Tabelle und CSV: nach Datum, jüngste zuerst. Das Gelände
 * reiht sich mit dem Jahr seines swissALTI3D-Stands ein; ohne Jahr zuoberst.
 */
export function sortSeries(series) {
  const key = (entry) => (Number.isFinite(entry.time) ? entry.time : Infinity);
  return [...series].sort((a, b) => (key(a) === key(b) ? 0 : key(b) > key(a) ? 1 : -1));
}

/** Das jüngste DSM: Bezug für die Differenz. */
export function referenceSeries(profile) {
  let best = null;
  for (const series of profile.series)
    if (series.kind === 'dsm' && Number.isFinite(series.time) && (!best || series.time > best.time))
      best = series;
  return best;
}

/**
 * Differenz zum Bezug: Kurve minus Bezug an den Stützpunkten, die beide
 * abdecken (Mittel, Min., Max.), oder null ohne Überlappung.
 */
export function seriesChange(reference, values) {
  let count = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i += 1) {
    const ref = reference.values[i];
    const value = values[i];
    if (ref !== ref || value !== value) continue;
    const d = value - ref;
    count += 1;
    sum += d;
    if (d < min) min = d;
    if (d > max) max = d;
  }
  return count ? { mean: sum / count, min, max, count } : null;
}

/**
 * Je 1-km-Kachel die neueste Ausgabe von swissALTI3D (Item-IDs
 * "swissalti3d_<Jahr>_<E km>-<N km>"); daraus ältestes und jüngstes Jahr.
 * @returns {{min: number, max: number, tiles: number}|null}
 */
export function altiYears(ids) {
  const newest = new Map();
  for (const id of ids) {
    const match = /^swissalti3d_(\d{4})_(\d{4}-\d{4})$/.exec(String(id));
    if (!match) continue;
    const year = Number(match[1]);
    if (!(newest.get(match[2]) >= year)) newest.set(match[2], year);
  }
  if (!newest.size) return null;
  const years = [...newest.values()];
  return { min: Math.min(...years), max: Math.max(...years), tiles: newest.size };
}

/**
 * Stand von swissALTI3D entlang der Linie: STAC-Suche mit der Linie selbst
 * (`intersects`, WGS84), so kommen nur die Kacheln unter der Linie.
 * @param {{east: number, north: number}[]} points Eckpunkte in LV95.
 */
export async function fetchTerrainYears(points, { fetchImpl = (...a) => globalThis.fetch(...a), signal, maxPages = 10 } = {}) {
  const coordinates = points.map((point) => {
    const [lon, lat] = lv95ToWgs84(point.east, point.north);
    return [Number(lon.toFixed(7)), Number(lat.toFixed(7))];
  });
  let request = {
    url: STAC_SEARCH,
    body: { collections: [ALTI_COLLECTION], intersects: { type: 'LineString', coordinates }, limit: 100 },
  };
  const ids = [];
  for (let page = 0; request && page < maxPages; page += 1) {
    const response = await fetchImpl(request.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request.body),
      signal,
    });
    if (!response.ok) throw new Error(`STAC ${response.status}`);
    const data = await response.json();
    for (const feature of data.features || []) ids.push(feature.id);
    // Weitere Seiten: der "next"-Link trägt den Suchkörper (POST) mit.
    const next = (data.links || []).find((link) => link.rel === 'next');
    request = next?.href ? { url: next.href, body: { ...request.body, ...(next.body || {}) } } : null;
  }
  return altiYears(ids);
}

/** Länge einer Linie in LV95 (m). */
export function lineLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i += 1)
    length += Math.hypot(points[i].east - points[i - 1].east, points[i].north - points[i - 1].north);
  return length;
}

/** Gleichmässige Stützpunkte entlang der Linie (inkl. der Eckpunkte). */
export function densify(points, count) {
  const total = lineLength(points);
  const samples = [];
  if (!(total > 0)) return samples;
  const step = total / Math.max(1, count - 1);
  let segment = 1;
  let segStart = 0;
  let segLength = Math.hypot(points[1].east - points[0].east, points[1].north - points[0].north);
  for (let i = 0; i < count; i += 1) {
    const d = Math.min(total, i * step);
    while (segment < points.length - 1 && d > segStart + segLength) {
      segStart += segLength;
      segment += 1;
      segLength = Math.hypot(
        points[segment].east - points[segment - 1].east,
        points[segment].north - points[segment - 1].north,
      );
    }
    const f = segLength > 0 ? (d - segStart) / segLength : 0;
    const a = points[segment - 1];
    const b = points[segment];
    samples.push({ d, east: a.east + (b.east - a.east) * f, north: a.north + (b.north - a.north) * f });
  }
  return samples;
}

/** Anzahl Stützpunkte: rund alle 0.5 m bis höchstens 2000 (Profildienst). */
export function sampleCount(length) {
  return Math.max(50, Math.min(2000, Math.round(length / 0.5) + 1));
}

/**
 * Gelände (swissALTI3D, LN02) entlang der Linie vom Profildienst.
 * @returns {Promise<{samples: object[], values: number[]}>}
 */
export async function fetchTerrainProfile(points, count, { fetchImpl = (...a) => globalThis.fetch(...a), signal } = {}) {
  const geom = JSON.stringify({
    type: 'LineString',
    coordinates: points.map((point) => [Number(point.east.toFixed(2)), Number(point.north.toFixed(2))]),
  });
  const url = `${PROFILE_SERVICE}?sr=2056&nb_points=${count}&geom=${encodeURIComponent(geom)}`;
  const response = await fetchImpl(url, { signal });
  if (!response.ok) throw new Error(`profile service ${response.status}`);
  const rows = await response.json();
  if (!Array.isArray(rows) || !rows.length) throw new Error('profile service: no points');
  return {
    samples: rows.map((row) => ({ d: Number(row.dist), east: Number(row.easting), north: Number(row.northing) })),
    values: rows.map((row) => {
      const value = Number(row.alts?.COMB ?? row.alts?.DTM2 ?? row.alts?.DTM25);
      return Number.isFinite(value) ? value : Number.NaN;
    }),
  };
}

/** Kennzahlen einer Kurve (NaN = Lücke). */
export function seriesStatistics(samples, values) {
  let min = Infinity;
  let max = -Infinity;
  let ascent = 0;
  let descent = 0;
  let length3d = 0;
  let previous = null;
  let first = Number.NaN;
  let last = Number.NaN;
  let count = 0;
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (value !== value) {
      previous = null;
      continue;
    }
    count += 1;
    if (first !== first) first = value;
    last = value;
    if (value < min) min = value;
    if (value > max) max = value;
    if (previous) {
      const dh = value - previous.value;
      if (dh > 0) ascent += dh;
      else descent -= dh;
      length3d += Math.hypot(samples[i].d - samples[previous.index].d, dh);
    }
    previous = { value, index: i };
  }
  return count
    ? {
        min,
        max,
        first,
        last,
        // Höhe genau bei A bzw. B; NaN, wenn die Kurve dort keine Daten hat.
        atStart: values[0],
        atEnd: values.at(-1),
        ascent,
        descent,
        length3d,
        coverage: count / values.length,
      }
    : null;
}

/** Runde Achsteilung (1, 2, 5 × 10^n). */
export function niceTicks(min, max, wanted = 6) {
  const span = max - min || 1;
  const raw = span / wanted;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((f) => f * power).find((s) => span / s <= wanted) ?? 10 * power;
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step)
    ticks.push(Number(v.toFixed(10)));
  return { ticks, step };
}

const fmt = (value, digits = 0) =>
  formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const esc = (text) =>
  String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * Linienbreiten der Höhenlinien (SVG-Einheiten). Am Bildschirm kräftig; im
 * PDF dünn, damit nahe beieinander liegende Jahre unterscheidbar bleiben.
 */
export const SCREEN_LINE_WIDTHS = Object.freeze({ terrain: 1.2, dsm: 0.8 });
export const PRINT_LINE_WIDTHS = Object.freeze({ terrain: 0.6, dsm: 0.35 });

/**
 * Das Diagramm als SVG.
 * @param {object} profile Ergebnis von `buildProfile`.
 * @param {{width?: number, height?: number, font?: string, dark?: boolean,
 *   lineWidths?: {terrain: number, dsm: number}}} [options]
 */
export function profileSvg(
  profile,
  { width = 1000, height = 480, font = 'Segoe UI, Arial, sans-serif', dark = false, lineWidths = SCREEN_LINE_WIDTHS } = {},
) {
  const ink = dark ? '#e2e2e2' : '#1f1f1f';
  const dim = dark ? '#a8a8a8' : '#555';
  const grid = dark ? '#3a3a3a' : '#e3e3e3';
  const margin = { left: 78, right: 24, top: 36, bottom: 62 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;
  const all = profile.series.flatMap((series) => series.values.filter((v) => v === v));
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const pad = Math.max(2, (hi - lo) * 0.08);
  const yTicks = niceTicks(lo - pad, hi + pad, 6);
  const yMin = Math.min(lo - pad, yTicks.ticks[0] ?? lo);
  const yMax = Math.max(hi + pad, yTicks.ticks.at(-1) ?? hi);
  const length = profile.length;
  const xTicks = niceTicks(0, length, 8);
  const x = (d) => margin.left + (d / (length || 1)) * plotW;
  const y = (h) => margin.top + (1 - (h - yMin) / (yMax - yMin || 1)) * plotH;
  // Überhöhung: Massstab der Höhe gegenüber dem der Distanz.
  const exaggeration = (plotH / (yMax - yMin || 1)) / (plotW / (length || 1));
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="${esc(font)}" role="img" aria-label="${esc(t('Elevation profile'))} – ${esc(profile.name)}">`);
  // Raster und Achsen
  for (const v of yTicks.ticks) {
    if (v < yMin || v > yMax) continue;
    parts.push(`<line x1="${margin.left}" x2="${width - margin.right}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="${grid}" stroke-width="1"/>`);
    parts.push(`<text x="${margin.left - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" font-size="12" fill="${ink}">${fmt(v)}</text>`);
  }
  for (const v of xTicks.ticks) {
    parts.push(`<line x1="${x(v).toFixed(1)}" x2="${x(v).toFixed(1)}" y1="${margin.top}" y2="${margin.top + plotH}" stroke="${grid}" stroke-width="1"/>`);
    parts.push(`<text x="${x(v).toFixed(1)}" y="${margin.top + plotH + 18}" text-anchor="middle" font-size="12" fill="${ink}">${fmt(v)}</text>`);
  }
  parts.push(`<rect x="${margin.left}" y="${margin.top}" width="${plotW}" height="${plotH}" fill="none" stroke="${dim}" stroke-width="1"/>`);
  // Stützpunkte der Linie (Knicke) als kleine Marken unten
  for (const d of profile.vertexDistances.slice(1, -1))
    parts.push(`<line x1="${x(d).toFixed(1)}" x2="${x(d).toFixed(1)}" y1="${margin.top + plotH - 6}" y2="${margin.top + plotH}" stroke="${dim}" stroke-width="2"/>`);
  // Kurven: zuerst das Gelände als Fläche, dann die Oberflächen von alt nach
  // jung (die jüngste liegt oben).
  const drawn = [
    ...profile.series.filter((series) => series.kind === 'terrain'),
    ...sortSeries(profile.series.filter((series) => series.kind !== 'terrain')).reverse(),
  ];
  for (const series of drawn) {
    const path = [];
    let open = false;
    series.values.forEach((value, i) => {
      if (value !== value) {
        open = false;
        return;
      }
      path.push(`${open ? 'L' : 'M'}${x(profile.samples[i].d).toFixed(1)},${y(value).toFixed(1)}`);
      open = true;
    });
    if (series.kind === 'terrain' && path.length) {
      const first = series.values.findIndex((v) => v === v);
      const last = series.values.findLastIndex((v) => v === v);
      parts.push(`<path d="${path.join('')}L${x(profile.samples[last].d).toFixed(1)},${(margin.top + plotH).toFixed(1)}L${x(profile.samples[first].d).toFixed(1)},${(margin.top + plotH).toFixed(1)}Z" fill="${series.color}" fill-opacity="0.18" stroke="none"/>`);
    }
    const dash = series.dash ? ` stroke-dasharray="${series.dash}"` : '';
    parts.push(`<path d="${path.join('')}" fill="none" stroke="${series.color}" stroke-width="${series.kind === 'terrain' ? lineWidths.terrain : lineWidths.dsm}"${dash} stroke-linejoin="round"/>`);
  }
  // A und B
  parts.push(`<text x="${margin.left}" y="${margin.top - 10}" font-size="14" font-weight="700" fill="${ink}">A</text>`);
  parts.push(`<text x="${width - margin.right}" y="${margin.top - 10}" text-anchor="end" font-size="14" font-weight="700" fill="${ink}">B</text>`);
  // Achsbeschriftungen
  parts.push(`<text x="${margin.left + plotW / 2}" y="${height - 14}" text-anchor="middle" font-size="13" fill="${ink}">${esc(t('Distance along the profile line [m] · horizontal in {crs}', { crs: profileCrs(profile.epsg) }))}</text>`);
  parts.push(`<text transform="translate(18 ${margin.top + plotH / 2}) rotate(-90)" text-anchor="middle" font-size="13" fill="${ink}">${esc(isSwiss(profile) ? t('Height [m a.s.l.] · LN02 (EPSG:5728)') : t('Height [m] · height reference of the source'))}</text>`);
  parts.push(`<text x="${width - margin.right}" y="${height - 14}" text-anchor="end" font-size="11" fill="${dim}">${esc(t('Vertical exaggeration {factor}×', { factor: fmt(exaggeration, exaggeration < 10 ? 1 : 0) }))}</text>`);
  // Keine Legende in der Grafik: die Tabelle darunter nennt jede Kurve.
  parts.push('</svg>');
  return parts.join('');
}

const signedMetres = (value, digits) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${fmt(Math.abs(value), digits)}`;

/** Tabellenzeilen der Kennzahlen je Kurve, zuerst die Differenz zum jüngsten DSM. */
export function profileTableRows(profile) {
  const reference = referenceSeries(profile);
  return profile.series.map((series) => {
    const s = series.stats;
    let change = [];
    if (reference) {
      const delta = series === reference ? null : seriesChange(reference, series.values);
      change =
        series === reference
          ? [t('Reference'), '–']
          : delta
            ? [`${signedMetres(delta.mean, 2)} m`, `${signedMetres(delta.min, 1)} / ${signedMetres(delta.max, 1)} m`]
            : ['–', '–'];
    }
    return {
      label: series.label,
      color: series.color,
      dash: series.dash || '',
      cells: s
        ? [
            ...change,
            // Nur Daten genau bei A bzw. B; eine Kurve, die später beginnt, hat dort "–".
            s.atStart === s.atStart && s.atStart !== undefined ? `${fmt(s.atStart, 1)} m` : '–',
            s.atEnd === s.atEnd && s.atEnd !== undefined ? `${fmt(s.atEnd, 1)} m` : '–',
            `${fmt(s.min, 1)} / ${fmt(s.max, 1)} m`,
            `+${fmt(s.ascent, 0)} / −${fmt(s.descent, 0)} m`,
            `${fmt(s.length3d, 0)} m`,
            `${fmt(s.coverage * 100, 0)} %`,
          ]
        : [...change, '–', '–', '–', '–', '–', '0 %'],
    };
  });
}

/** Spaltenköpfe; mit einem DSM zuerst die Differenz zu seinem Datum. */
export function tableHeads(profile = null) {
  const reference = profile ? referenceSeries(profile) : null;
  return [
    ...(reference
      ? [t('Difference to {date} (mean)', { date: reference.date || '' }), t('Difference min / max')]
      : []),
    ...BASE_HEADS(),
  ];
}

const BASE_HEADS = () => [
  t('Height at A'),
  t('Height at B'),
  t('Min / Max'),
  t('Ascent / descent'),
  t('Length along surface'),
  t('Coverage'),
];

/** Untertitel: Länge, Endpunkte A/B in LV95 und Erstellungszeit. */
export function profileSubtitle(profile) {
  const a = profile.points[0];
  const b = profile.points.at(-1);
  return t('Length {length} m · A: E {ae} / N {an} · B: E {be} / N {bn} · created {date}', {
    length: fmt(profile.length, 0),
    ae: fmt(a.east, 1),
    an: fmt(a.north, 1),
    be: fmt(b.east, 1),
    bn: fmt(b.north, 1),
    date: formatDate(profile.created, { dateStyle: 'medium', timeStyle: 'short' }),
  });
}

/** CSV (Semikolon, Dezimalpunkt, UTF-8 mit BOM für Excel). */
export function profileCsv(profile) {
  const system = isSwiss(profile) ? 'LV95' : `EPSG${profile.epsg}`;
  const head = ['distanz_m', `E_${system}`, `N_${system}`, ...profile.series.map((series) => `${series.label.replaceAll(';', ',')} [${series.own ? 'm' : 'm LN02'}]`)];
  const lines = [head.join(';')];
  profile.samples.forEach((sample, i) => {
    lines.push(
      [
        sample.d.toFixed(2),
        sample.east.toFixed(2),
        sample.north.toFixed(2),
        ...profile.series.map((series) => {
          const value = series.values[i];
          return value === value ? value.toFixed(2) : '';
        }),
      ].join(';'),
    );
  });
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** Distanzen der Eckpunkte entlang der Linie. */
export function vertexDistances(points) {
  const list = [0];
  for (let i = 1; i < points.length; i += 1)
    list.push(list[i - 1] + Math.hypot(points[i].east - points[i - 1].east, points[i].north - points[i - 1].north));
  return list;
}

export { TERRAIN_COLOR };
