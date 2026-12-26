import { wgs84ToLv95 } from './lv95.js';

/**
 * @file Datenstände von SWISSIMAGE und Landeskarte im Kartenausschnitt.
 *
 * Die Zeitreihen haben für jedes Jahr eine Karte, neu aufgenommen wird ein
 * Blatt aber nur alle paar Jahre. Welche Jahre es wirklich gibt, sagt die
 * Blatteinteilung von swisstopo (api3.geo.admin.ch, identify): Flugjahr bzw.
 * Ausgabejahr und die Stände, die es zeigen. Abgefragt wird je Blatt einmal,
 * höchstens 9 Blätter über den Ausschnitt verteilt.
 * @module data/swisstopoYears
 */
const IDENTIFY = 'https://api3.geo.admin.ch/rest/services/ech/MapServer/identify';
/** Blätter (1/16 der Landeskarte 1:25'000) in LV95, in Metern. */
const SHEET = Object.freeze({ e: 4375, n: 3000, e0: 2_480_000, n0: 1_062_000 });
const LV95_AREA = Object.freeze([2_480_000, 1_070_000, 2_840_000, 1_300_000]);
const TIMEOUT_MS = 12_000;
const RETRY_MS = 60_000;

/** Blattmitten für den Ausschnitt [W, S, O, N]: 3 × 3 Stellen, doppelte weggelassen. */
export function sheetsIn([west, south, east, north]) {
  const sheets = new Map();
  for (const u of [1 / 6, 1 / 2, 5 / 6])
    for (const v of [1 / 6, 1 / 2, 5 / 6]) {
      const [e, n] = wgs84ToLv95(west + (east - west) * u, south + (north - south) * v);
      if (!(e > LV95_AREA[0] && n > LV95_AREA[1] && e < LV95_AREA[2] && n < LV95_AREA[3])) continue;
      const i = Math.floor((e - SHEET.e0) / SHEET.e);
      const j = Math.floor((n - SHEET.n0) / SHEET.n);
      sheets.set(`${i}/${j}`, [Math.round(SHEET.e0 + (i + 0.5) * SHEET.e), Math.round(SHEET.n0 + (j + 0.5) * SHEET.n)]);
    }
  return sheets;
}

/** Antwort → Aufnahmejahr → erster Stand der Zeitreihe, der es zeigt. */
export function statesOf(results) {
  const states = new Map();
  for (const result of results || []) {
    const p = result.properties ?? result.attributes ?? {};
    const made = Number(p.flightyear ?? p.release_year);
    const state = Number(p.bgdi_flugjahr ?? p.years);
    if (!Number.isInteger(made) || !Number.isInteger(state)) continue;
    // Die Zeitreihe zeigt ein Bild auch in Jahren vor der Aufnahme.
    const better = !states.has(made) || Math.abs(state - made) < Math.abs(states.get(made) - made);
    if (better) states.set(made, state);
  }
  return states;
}

/**
 * @param {object} options
 * @param {string} options.layer Ebene mit der Blatteinteilung.
 * @param {() => void} options.onChange Eine Antwort ist da.
 */
export function createYearLookup({ layer, onChange, fetchImpl = (...args) => globalThis.fetch(...args), now = Date.now }) {
  /** Blatt (und Massstab) → {states, at}; `states` null = noch unterwegs oder Fehler. */
  const cache = new Map();

  async function load(key, [e, n], half) {
    const entry = { states: null, at: now() };
    cache.set(key, entry);
    const query = new URLSearchParams({
      sr: '2056',
      returnGeometry: 'false',
      tolerance: '0',
      geometryFormat: 'geojson',
      limit: '200',
      geometryType: 'esriGeometryPoint',
      geometry: `${e},${n}`,
      imageDisplay: '1000,1000,96',
      mapExtent: [e - half, n - half, e + half, n + half].join(','),
      layers: `all:${layer}`,
    });
    try {
      const response = await fetchImpl(`${IDENTIFY}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      entry.states = statesOf((await response.json()).results);
      onChange();
    } catch (error) {
      console.warn(`[Timeline] ${layer}:`, error?.message || error);
    }
  }

  return {
    /** Aufnahmejahre im Ausschnitt mit ihrem Stand (bekannte sofort, der Rest folgt über onChange). */
    statesIn(box) {
      const [[w], [e]] = [wgs84ToLv95(box[0], (box[1] + box[3]) / 2), wgs84ToLv95(box[2], (box[1] + box[3]) / 2)];
      // Der Massstab wählt das Kartenwerk (1:25'000 bis 1:1 Mio.).
      const half = 2 ** Math.round(Math.log2(Math.min(400_000, Math.max(500, Math.abs(e - w) / 2))));
      const states = new Map();
      for (const [sheet, centre] of sheetsIn(box)) {
        const key = `${sheet}@${half}`;
        const known = cache.get(key);
        if (!known || (!known.states && now() - known.at > RETRY_MS)) void load(key, centre, half);
        for (const [made, state] of known?.states ?? []) if (!states.has(made)) states.set(made, state);
      }
      return states;
    },
  };
}
