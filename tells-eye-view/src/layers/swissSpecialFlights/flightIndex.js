import {
  SPECIAL_FLIGHTS_FIRST_YEAR,
  describeSpecialFlight,
  specialFlightsYearUrl,
} from './model.js';

/**
 * @file Verzeichnis der Spezialbefliegungen mit darstellbaren Produkten.
 *
 * Die STAC-Collection hat rund 10'000 Items (überwiegend Einzelfotos des
 * Rapid Mapping) und liefert höchstens 100 je Seite. Darstellbar (Mosaik,
 * Hillshade, Punktwolke) sind nur einige hundert. Das Verzeichnis wird
 * deshalb einmal jahresweise eingelesen (vier Jahre parallel), auf diese
 * Items reduziert und im Browser gemerkt (`localStorage`); danach steht es
 * sofort bereit und wird im Hintergrund erneuert, wenn es älter als eine
 * Woche ist. Alle Ebenen teilen sich EIN Verzeichnis.
 * @module layers/swissSpecialFlights/flightIndex
 */

// v6 (Dezember 2026) bringt die DSM-Differenz (`dsmDiff`, Rapid Mapping);
// v5 wurde neu eingelesen, v4 brachte Gebiet (`area`) und Footprint. Ein
// v5-Stand gilt bis zum Neueinlesen weiter (sofort nutzbar); v1–v4 werden
// verworfen.
const STORAGE_KEY = 'gev:ch-spezialbefliegungen-index:v6';
const PREVIOUS_KEY = 'gev:ch-spezialbefliegungen-index:v5';
const OUTDATED_KEYS = [
  'gev:ch-spezialbefliegungen-index:v1',
  'gev:ch-spezialbefliegungen-index:v2',
  'gev:ch-spezialbefliegungen-index:v3',
  'gev:ch-spezialbefliegungen-index:v4',
];
const MAX_AGE_MS = 7 * 86_400_000;
const REQUEST_TIMEOUT_MS = 30_000;
const PARALLEL_YEARS = 4;

async function fetchJson(fetchImpl, url) {
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new Error(`Special flights index request failed (${response.status})`);
  return response.json();
}

/** Alle darstellbaren Items eines Jahres (folgt den `next`-Verweisen). */
async function scanYear(fetchImpl, year, onPage) {
  const entries = [];
  let url = specialFlightsYearUrl(year);
  for (let page = 0; url && page < 400; page += 1) {
    const body = await fetchJson(fetchImpl, url);
    for (const item of body.features || []) {
      const entry = describeSpecialFlight(item);
      if (entry) entries.push(entry);
    }
    onPage?.();
    url = (body.links || []).find((link) => link.rel === 'next')?.href || null;
  }
  return entries;
}

/**
 * Das gemeinsame Verzeichnis anlegen.
 * @param {{fetchImpl?: typeof fetch, storage?: Storage|null, now?: () => number}} [options]
 */
export function createSpecialFlightIndex({
  fetchImpl = (...args) => globalThis.fetch(...args),
  storage = globalThis.localStorage ?? null,
  now = () => Date.now(),
} = {}) {
  let entries = [];
  let builtAt = 0;
  let loading = null;
  let pagesDone = 0;
  let error = null;
  const listeners = new Set();
  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (failure) {
        console.error('[SpecialFlights] listener failed', failure);
      }
    }
  };

  try {
    for (const key of OUTDATED_KEYS) storage?.removeItem?.(key);
  } catch {
    /* Speicher gesperrt: nichts aufzuräumen. */
  }
  try {
    const stored = JSON.parse(storage?.getItem?.(STORAGE_KEY) || 'null');
    const previous = stored ? null : JSON.parse(storage?.getItem?.(PREVIOUS_KEY) || 'null');
    if (Array.isArray(stored?.entries) && Number.isFinite(stored.builtAt)) {
      entries = stored.entries;
      builtAt = stored.builtAt;
    } else if (Array.isArray(previous?.entries)) {
      // Älterer Stand ohne Gebiet und Footprint: zeigen, aber neu einlesen.
      entries = previous.entries;
      builtAt = 0;
    }
  } catch {
    /* Kein oder defekter Zwischenspeicher: neu einlesen. */
  }

  async function build() {
    const firstYear = SPECIAL_FLIGHTS_FIRST_YEAR;
    const lastYear = new Date(now()).getUTCFullYear();
    const years = [];
    for (let year = lastYear; year >= firstYear; year -= 1) years.push(year);
    const found = [];
    pagesDone = 0;
    // Wenige Jahre gleichzeitig: schnell genug, ohne den Dienst zu bestürmen.
    const workers = Array.from({ length: PARALLEL_YEARS }, async () => {
      for (let year = years.shift(); year !== undefined; year = years.shift()) {
        found.push(
          ...(await scanYear(fetchImpl, year, () => {
            pagesDone += 1;
            notify();
          })),
        );
      }
    });
    await Promise.all(workers);
    found.sort((left, right) => left.time - right.time);
    entries = found;
    builtAt = now();
    try {
      // Erst den alten Stand freigeben (Speicherplatz im Browser).
      storage?.removeItem?.(PREVIOUS_KEY);
      storage?.setItem?.(STORAGE_KEY, JSON.stringify({ builtAt, entries }));
    } catch {
      /* Speicher voll oder gesperrt: das Verzeichnis gilt für diese Sitzung. */
    }
  }

  return {
    /** Die bekannten Befliegungen (leer, bis das Verzeichnis steht). */
    entries: () => entries,
    /** Fortschritt und Fehler des Einlesens, für die Layer-Zeile. */
    status: () => ({
      ready: entries.length > 0,
      loading: Boolean(loading),
      pagesDone,
      error,
    }),
    /** Stand des Verzeichnisses (Einstellungen ▸ Daten): Anzahl und Zeitpunkt. */
    summary: () => ({ count: entries.length, builtAt: builtAt || null, loading: Boolean(loading), pagesDone, error }),
    /**
     * Sofort neu einlesen (Einstellungen ▸ Daten), auch wenn der Stand frisch
     * ist; bis dahin gilt der bisherige.
     */
    refresh() {
      if (!loading) builtAt = 0;
      this.ensure();
      // Erst fertig, wenn das neue Verzeichnis steht (ensure() kehrt sonst sofort zurück).
      return loading ?? Promise.resolve();
    },
    /**
     * Das Verzeichnis bereitstellen: sofort, wenn es gemerkt ist; sonst nach
     * dem ersten Einlesen. Ein altes Verzeichnis wird im Hintergrund erneuert.
     */
    ensure() {
      const stale = now() - builtAt > MAX_AGE_MS;
      if (!loading && (stale || !entries.length)) {
        error = null;
        loading = build()
          .catch((failure) => {
            error = failure?.message || 'Special flights index unavailable';
            console.warn('[SpecialFlights]', failure);
          })
          .finally(() => {
            loading = null;
            notify();
          });
        notify();
      }
      return entries.length ? Promise.resolve() : loading;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Das Verzeichnis der Seite, von allen Ebenen geteilt. */
let shared = null;
export function sharedSpecialFlightIndex() {
  shared ||= createSpecialFlightIndex();
  return shared;
}
