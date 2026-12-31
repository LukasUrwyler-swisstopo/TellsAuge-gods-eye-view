import { wgs84ToLv95 } from '../data/lv95.js';

/**
 * @file Kontrollpunkte für das Werkzeug "DSM-Qualität": die amtlichen
 * Fixpunkte (LFP1, LFP2, HFP1, HFP2) aus dem Kartendienst des Bundes und eigene
 * GNSS-Punkte aus einer Textdatei. Lage in LV95, Höhe in LN02 (m).
 *
 * Dienst: api3.geo.admin.ch, MapServer/identify; gesendet wird nur das Rechteck.
 * Fachliche Angaben: swisstopo (LFP1, HFP1) und die Kantone (LFP2, HFP2).
 * @module change/controlPoints
 */

const SERVICE = 'https://api3.geo.admin.ch/rest/services/api/MapServer/identify';
const KINDS = Object.freeze(['lfp1', 'lfp2', 'hfp1', 'hfp2']);
/** So viele Punkte liefert der Dienst je Abfrage; sonst wird das Rechteck geviertelt. */
const LIMIT = 200;
const MAX_DEPTH = 7;

/**
 * Warum ein Zeichen kein Bodenpunkt ist: 'wall' (Bolzen waagrecht in einer
 * Mauer), 'pillar' (Pfeiler, Turm, Signal: höher als der Boden) oder null.
 */
export function markReason(mark) {
  const text = String(mark ?? '');
  if (/horizontal|schild|disque|plaque|platte|targa/i.test(text) && !/vertikal|vertical/i.test(text)) return 'wall';
  if (/pfeiler|pilier|pilastro|pyramid|turm|tour|torre|kirch|kreuz|croix|mast|signal|antenne|kamin/i.test(text)) return 'pillar';
  return null;
}

/** Ein Treffer des Dienstes als Punkt; ohne Höhe `h: null`. */
function pointOf({ id, layerBodId, geometry, properties: p }) {
  const kind = layerBodId.slice(-4).toUpperCase();
  // LFP2/HFP2: Koordinate auf den Millimeter als Text, die Geometrie ist gerundet.
  const written = String(p.koordinate ?? '').split('/').map((part) => Number.parseFloat(part));
  const [e, n] = Number.isFinite(p.e95) ? [p.e95, p.n95] : written.length === 2 && written.every(Number.isFinite) ? written : geometry.coordinates;
  const height = p.h02 ?? p.hoehe_geom_m;
  return {
    id: `${kind}:${id}`,
    name: p.punktname || p.label || String(id),
    kind,
    e,
    n,
    h: Number.isFinite(height) ? height : null,
    mark: p.kennzeichnung || p.punktzeichen || '',
    url: p.proto_url || p.url_punktprotokoll || '',
    reason: markReason(p.kennzeichnung || p.punktzeichen),
  };
}

/**
 * Amtliche Fixpunkte in einem LV95-Rechteck.
 * @returns {Promise<{points: object[], without: number}>} `without`: Punkte ohne Höhe (z.B. Kirchtürme)
 */
export async function officialPoints(bbox, { fetchImpl = (...args) => globalThis.fetch(...args), signal } = {}) {
  const found = new Map();
  async function read([x0, y0, x1, y1], depth) {
    const query = new URLSearchParams({
      geometry: [x0, y0, x1, y1].map((v) => v.toFixed(1)).join(','),
      geometryType: 'esriGeometryEnvelope',
      layers: `all:${KINDS.map((kind) => `ch.swisstopo.fixpunkte-${kind}`).join(',')}`,
      tolerance: '0',
      sr: '2056',
      returnGeometry: 'true',
      geometryFormat: 'geojson',
      limit: String(LIMIT),
      lang: 'de',
    });
    const response = await fetchImpl(`${SERVICE}?${query}`, { signal });
    if (!response.ok) throw new Error(`api3.geo.admin.ch: ${response.status}`);
    const results = (await response.json()).results ?? [];
    if (results.length >= LIMIT && depth < MAX_DEPTH) {
      const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
      await Promise.all([[x0, y0, cx, cy], [cx, y0, x1, cy], [x0, cy, cx, y1], [cx, cy, x1, y1]].map((part) => read(part, depth + 1)));
      return;
    }
    for (const entry of results) {
      const point = pointOf(entry);
      // Der Dienst rechnet mit einem Rand um das Rechteck.
      if (point.e >= x0 && point.e <= x1 && point.n >= y0 && point.n <= y1) found.set(point.id, point);
    }
  }
  await read(bbox, 0);
  const all = [...found.values()];
  return { points: all.filter(({ h }) => h !== null), without: all.filter(({ h }) => h === null).length };
}

/** Text einer Datei: UTF-8, sonst Windows-1252 (Excel). */
export function decodeText(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const NAMES = /^(name|nr|nummer|no|id|punkt|punktname|punktnummer|punktnr|point|station|bezeichnung)$/;
const HEIGHTS = /^(h|z|hoehe|hohe|height|alt|altitude|elevation|elev|kote|h02|hln02|zln02|ln02|h_ln02|hoehe_ln02|hohe_ln02|nn02)$/;
const ELLIPSOID = /ell|wgs|grs|bessel|geoid/;
const plain = (text) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\(.*?\)|\[.*?\]/g, '').trim().replace(/[\s-]+/g, '_');
const fail = (code) => Object.assign(new Error(code), { code });

/** Eine Zeile zerlegen; Anführungszeichen schützen das Trennzeichen. */
function cellsOf(line, separator) {
  if (separator === ' ') return line.trim().split(/\s+/);
  const out = [];
  let [cell, quoted] = ['', false];
  for (const char of line) {
    if (char === '"') quoted = !quoted;
    else if (char === separator && !quoted) {
      out.push(cell.trim());
      cell = '';
    } else cell += char;
  }
  return [...out, cell.trim()];
}
/** Zahl mit Tausenderzeichen und Komma oder Punkt, sonst NaN. */
function numberOf(text, comma) {
  const clean = String(text ?? '').replace(/['’\u00a0\s]/g, '');
  const ready = comma ? clean.replace(',', '.') : clean;
  return /^[+-]?\d+(\.\d+)?$/.test(ready) ? Number(ready) : Number.NaN;
}
const inRange = (from, to) => (value) => value >= from && value <= to;
/** Wertebereiche: So sind Ost und Nord auch ohne oder mit vertauschter Kopfzeile sicher (Y/X der alten Schreibweise). */
const SYSTEMS = Object.freeze([
  { id: 'lv95', x: inRange(2_450_000, 2_860_000), y: inRange(1_050_000, 1_320_000) },
  { id: 'lv03', x: inRange(450_000, 860_000), y: inRange(50_000, 320_000) },
  { id: 'wgs84', x: inRange(5.5, 11), y: inRange(45.5, 48.2) },
]);

/**
 * Punkte aus einer Textdatei: Trennzeichen (Strichpunkt, Tabulator, Komma,
 * Leerzeichen), Kopfzeile, Spalten und System (LV95 oder WGS 84) werden erkannt.
 * @returns {{points: {name: string, e: number, n: number, h: number}[], system: string, skipped: number}}
 * @throws {Error} mit `code`: 'csv-empty', 'csv-coordinates', 'csv-lv03', 'csv-height', 'csv-ellipsoid'
 */
export function parsePointTable(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r\n|\r|\n/).filter((line) => line.trim() && !/^\s*(#|\/\/|sep=)/i.test(line));
  if (!lines.length) throw fail('csv-empty');
  const separator = [';', '\t', ',', ' '].find((char) => lines.slice(0, 5).filter((line) => cellsOf(line, char).length >= 3).length >= Math.min(lines.length, 5) * 0.6);
  if (!separator) throw fail('csv-coordinates');
  const rows = lines.map((line) => cellsOf(line, separator));
  const values = rows.map((row) => row.map((cell) => numberOf(cell, separator !== ',')));
  // Kopfzeile: die erste Zeile enthält keine Koordinate.
  const isPoint = (list) => SYSTEMS.some(({ x, y }) => list.some(x) && list.some(y));
  const head = isPoint(values[0]) ? null : rows[0].map(plain);
  const body = values.map((list, i) => ({ list, cells: rows[i] })).slice(head ? 1 : 0);
  if (!body.length) throw fail('csv-empty');
  const width = Math.max(...body.map(({ list }) => list.length));
  /** Anteil der Zeilen, deren Spalte `c` im Bereich liegt. */
  const share = (c, test) => body.filter(({ list }) => test(list[c])).length / body.length;
  let [system, ex, ny] = [null, -1, -1];
  for (const candidate of SYSTEMS) {
    const columns = Array.from({ length: width }, (_, c) => c);
    ex = columns.find((c) => share(c, candidate.x) > 0.6) ?? -1;
    ny = columns.find((c) => c !== ex && share(c, candidate.y) > 0.6) ?? -1;
    if (ex >= 0 && ny >= 0) {
      system = candidate.id;
      break;
    }
  }
  if (!system) throw fail('csv-coordinates');
  if (system === 'lv03') throw fail('csv-lv03');
  const free = Array.from({ length: width }, (_, c) => c).filter((c) => c !== ex && c !== ny);
  const isHeight = inRange(150, 4900);
  let hz = head ? free.find((c) => HEIGHTS.test(head[c] ?? '')) : undefined;
  if (hz === undefined && head) {
    // "H_LN02_m", "Höhe LN02": Name enthält die Höhe, aber nichts Ellipsoidisches.
    const named = free.filter((c) => /(^|_)(h|z|hoehe|hohe|height|ln02)(_|$)/.test(head[c] ?? '') && share(c, isHeight) > 0.6);
    hz = named.find((c) => !ELLIPSOID.test(head[c]));
    if (hz === undefined && (named.length || free.some((c) => ELLIPSOID.test(head[c] ?? '') && share(c, isHeight) > 0.6))) throw fail('csv-ellipsoid');
  }
  // Ohne Kopfzeile: die erste Spalte nach den Koordinaten mit möglichen Höhen.
  hz ??= free.find((c) => c > Math.max(ex, ny) && share(c, isHeight) > 0.6);
  if (hz === undefined) throw fail('csv-height');
  const nr = (head ? free.find((c) => c !== hz && NAMES.test(head[c] ?? '')) : undefined) ?? free.find((c) => c !== hz && c < Math.min(ex, ny));
  const range = SYSTEMS.find(({ id }) => id === system);
  const points = [];
  body.forEach(({ list, cells }, i) => {
    if (!range.x(list[ex]) || !range.y(list[ny]) || !isHeight(list[hz])) return;
    const [e, n] = system === 'wgs84' ? wgs84ToLv95(list[ex], list[ny]) : [list[ex], list[ny]];
    points.push({ name: (nr === undefined ? '' : cells[nr]) || `P${i + 1}`, e, n, h: list[hz] });
  });
  if (!points.length) throw fail('csv-coordinates');
  return { points, system, skipped: body.length - points.length };
}
