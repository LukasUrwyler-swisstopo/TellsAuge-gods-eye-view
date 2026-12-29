import { collectionKinds, extentOf, fetchCollections, fetchStaticCollections, layerAsset, layerAssets, collectionThemes, learnFromItems, searchStaticItems, searchText, urlKey } from './stacApi.js';
import { openCog } from '../data/cogReader.js';
import { onlineWorldFile } from '../data/worldFile.js';
import { collectionInfo, infoFromItems } from './collectionInfo.js';
import { boxesOverlap } from './stacKeywords.js';
import { boxTouches, itemTouches } from './stacPerimeter.js';
import { withKnown } from './stacKnown.js';

/**
 * @file STAC-Suche ▸ was es in der Nähe gibt: welche Collections welcher
 * Anbieter im Umkreis der Karte Daten haben. Der Umkreis ist etwa so gross wie
 * die Schweiz, bei weiterem Ausschnitt der Ausschnitt selbst.
 *
 * Geprüft wird in zwei Stufen: zuerst die angegebene Ausdehnung der
 * Collection, danach (weltweite Collections melden oft Daten, wo keine sind)
 * eine Suche nach einem einzigen Item im Umkreis. Dasselbe Item zeigt, ob der
 * Browser die Dateien lesen darf und ob ein "COG" wirklich eines ist
 * (`showable`). Ergebnisse gelten 7 Tage (localStorage).
 * @module gisTools/stacCoverage
 */

const KM_PER_DEGREE = 111.32;
/** Umkreis: Ausdehnung der Schweiz (West–Ost, Süd–Nord). */
const WIDTH_KM = 350;
const HEIGHT_KM = 220;
const STEP = 0.5;
const TIMEOUT_MS = 15_000;
const PROVIDERS_PARALLEL = 8;
const CHECKS_PARALLEL = 5;
/** Abrufe gleichzeitig über alle Anbieter; mehr bremst nur und löst Zeitgrenzen aus. */
const FETCH_PARALLEL = 24;
/** Grösser (in Quadratgrad): die Ausdehnung sagt nicht, ob es hier Daten hat. */
const REGIONAL_AREA = 400;
/** So viele Fehler ohne einen Treffer: der Anbieter kann diese Suche nicht. */
const MAX_FAILURES = 4;
/** Abrufe je Anbieter für statische Kataloge ohne brauchbare Ausdehnung. */
const CRAWL_BUDGET = 150;
/** Kataloge des STAC Index: viele, meist klein und ohne Bezug; nur anlesen. */
const CRAWL_BUDGET_INDEX = 40;
const CRAWL_EACH = 30;
// v4: Kachelsammlungen (stacApi.js, splitTiles) zählen nur, wo sie eine Datei haben.
const CACHE_KEY = 'gev-stac-coverage-4';
/** So viele Rasterdateien eines Items prüfen, bevor es als nicht zeigbar gilt. */
const HEADER_SAMPLE = 3;
/** Fehler von openCog, die an der Datei liegen (nicht am Netz): So lässt sie sich nicht zeigen. */
const NOT_STREAMABLE = /one piece|unsupported cog|no axis-aligned|no image|not a tiff/i;
const CACHE_AGE_MS = 7 * 24 * 3600 * 1000;
const CACHE_PERIMETERS = 4;
/** Gezeichneter Perimeter: so viele Items je Seite und Seiten je Collection prüfen. */
const DRAWN_LIMIT = 50;
const DRAWN_PAGES = 3;
const DRAWN_PARALLEL = 12;
/** Bei Hunderten Collections zuerst geprüft: die Produkte und Befliegungen von swisstopo. */
const MAIN_PRODUCTS = /^ch\.swisstopo\.(swiss|spezialbefliegungen)/;
/** Abrufe je statischem Katalog, damit wirklich jede Collection geprüft wird. */
const DRAWN_CRAWL = 1500;
const DRAWN_CRAWL_EACH = 100;
/** So viele Items zeigen, welche Formate eine Collection hat. */
const KIND_SAMPLE = 10;

const clampLat = (value) => Math.min(90, Math.max(-90, value));
const areaOf = (box) => (box[2] - box[0]) * (box[3] - box[1]);
const contains = (outer, inner) => outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];

/** Der Umkreis [W, S, O, N] um einen Kartenausschnitt, auf 0.5° gerundet. */
export function perimeterOf(view) {
  const lon = (view[0] + view[2]) / 2;
  const lat = (view[1] + view[3]) / 2;
  const dLat = HEIGHT_KM / 2 / KM_PER_DEGREE;
  const dLon = Math.min(90, WIDTH_KM / 2 / (KM_PER_DEGREE * Math.max(0.02, Math.cos((lat * Math.PI) / 180))));
  const down = (value) => Math.floor(value / STEP) * STEP;
  const up = (value) => Math.ceil(value / STEP) * STEP;
  return [
    Math.max(-180, down(Math.min(view[0], lon - dLon))),
    clampLat(down(Math.min(view[1], lat - dLat))),
    Math.min(180, up(Math.max(view[2], lon + dLon))),
    clampLat(up(Math.max(view[3], lat + dLat))),
  ];
}

/** Ob der geprüfte Umkreis für den Ausschnitt noch gilt (kleines Verschieben prüft nicht neu). */
export function stillValid(perimeter, view) {
  if (!perimeter || !contains(perimeter, view)) return false;
  const [w, h] = [perimeter[2] - perimeter[0], perimeter[3] - perimeter[1]];
  const [x, y] = [(view[0] + view[2]) / 2, (view[1] + view[3]) / 2];
  const wanted = perimeterOf(view);
  const inMiddle = Math.abs(x - (perimeter[0] + perimeter[2]) / 2) <= w / 4 && Math.abs(y - (perimeter[1] + perimeter[3]) / 2) <= h / 4;
  return inMiddle && areaOf(perimeter) <= 3 * areaOf(wanted);
}

/** Sagt die Ausdehnung selbst schon genug? 'no', 'yes' (regional) oder 'check'. */
export function extentVerdict(boxes, perimeter) {
  if (!boxes?.length) return 'check';
  const hits = boxes.filter((box) => boxesOverlap(box, perimeter));
  if (!hits.length) return 'no';
  return hits.some((box) => areaOf(box) > 0 && areaOf(box) <= REGIONAL_AREA) || hits.every((box) => areaOf(box) === 0) ? 'yes' : 'check';
}

/** `limit` Aufgaben gleichzeitig. */
async function pool(list, limit, run) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, list.length) }, async () => {
      while (next < list.length) await run(list[next++]);
    }),
  );
}

/**
 * @param {object} options
 * @param {Function} options.fetchImpl
 * @param {object} options.access createAccessChecker (stacApi.js)
 * @param {() => void} options.onChange nach jedem Fortschritt
 * @param {Storage|null} [options.storage]
 */
export function createCoverage({ fetchImpl, access, onChange = () => {}, storage = null, now = () => Date.now() }) {
  /** Anbieter-Adresse → alle Collections (Versprechen), unabhängig vom Umkreis. */
  const catalogs = new Map();
  /** Anbieter-Adresse → Collections mit Daten im Umkreis. */
  let found = new Map();
  let perimeter = null;
  /** Gezeichneter Perimeter (stacPerimeter.js) oder null: dann zählt der Umkreis der Karte. */
  let drawn = null;
  let learning = false;
  let abort = null;
  let asked = new Set();
  let progress = { done: 0, total: 0 };
  let cache = {};
  try {
    cache = JSON.parse(storage?.getItem(CACHE_KEY) || '{}') || {};
  } catch {
    cache = {};
  }
  const cacheKey = () => perimeter.join(',');
  // Ein gezeichneter Perimeter gilt nur einmal: nichts merken.
  const known = (id) => {
    if (drawn) return undefined;
    const entry = cache[cacheKey()];
    return entry && now() - entry.at < CACHE_AGE_MS ? entry.has[id] : undefined;
  };
  const remember = (id, has) => {
    if (drawn) return;
    (cache[cacheKey()] ||= { at: now(), has: {} }).has[id] = has ? 1 : 0;
  };
  function saveCache() {
    if (drawn) return;
    const newest = Object.entries(cache).filter(([, entry]) => now() - entry.at < CACHE_AGE_MS).sort((a, b) => b[1].at - a[1].at).slice(0, CACHE_PERIMETERS);
    cache = Object.fromEntries(newest);
    try {
      storage?.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch {
      /* Speicher voll oder gesperrt: nur für diese Sitzung */
    }
  }

  let running = 0;
  const waiting = [];
  /**
   * Abruf mit Zeitgrenze (ein langsamer Anbieter hält die anderen nicht auf);
   * sie läuft erst, wenn der Abruf an der Reihe ist.
   */
  const timed = (signal) => async (url, init = {}) => {
    if (running >= FETCH_PARALLEL) await new Promise((resolve) => waiting.push(resolve));
    running += 1;
    try {
      signal.throwIfAborted();
      return await fetchImpl(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };

  /** Collections eines Anbieters; statische mit der Ausdehnung aus ihren Dateien. */
  function catalog(provider) {
    if (!catalogs.has(provider.url)) {
      const get = timed(new AbortController().signal);
      const load = async () => {
        if (!provider.static) return (await fetchCollections({ api: provider.url, fetchImpl: get })).map(withKnown);
        const list = await fetchStaticCollections({ api: provider.url, fetchImpl: get });
        await pool(list, 8, async (entry) => {
          try {
            const response = await get(entry.id);
            if (!response.ok) return;
            const doc = await response.json();
            Object.assign(entry, extentOf(doc), {
              kinds: collectionKinds(doc),
              themes: [...new Set([...entry.themes, ...collectionThemes(doc)])],
              text: searchText(doc),
              info: collectionInfo(doc),
            });
          } catch {
            /* ohne Ausdehnung: wird durchsucht */
          }
        });
        return list;
      };
      catalogs.set(
        provider.url,
        load().catch((error) => {
          catalogs.delete(provider.url);
          throw error;
        }),
      );
    }
    return catalogs.get(provider.url);
  }

  /** Was die Items verraten, wenn der Katalog es nicht nennt: Thema, Suchtext, GSD. */
  function described(entry, items) {
    const { themes, text } = learnFromItems(items);
    return { themes: entry.themes?.length ? entry.themes : themes, text: `${entry.text || ''} ${text}`, info: infoFromItems(entry.info, items) };
  }

  /** Formate, Thema und Suchtext einer Collection aus gelesenen Items ergänzen. */
  function noteKinds(entry, items) {
    const kinds = items.flatMap((item) => layerAssets(item).map((asset) => asset.kind));
    if (kinds.length) entry.kinds = [...new Set([...(entry.kinds ?? []), ...kinds])];
    Object.assign(entry, described(entry, items));
  }

  /**
   * Ob sich ein Item wirklich als Layer zeigen lässt: Der Browser darf die Datei
   * lesen, und das TIFF hat eine Bauart und Lage, die data/cogReader.js kennt
   * (COG oder gewöhnliches GeoTIFF, nicht z.B. ZSTD oder gedreht).
   * @returns {Promise<boolean|undefined>} undefined: nicht zu klären (Netz)
   */
  async function showable(item, get) {
    const asset = layerAsset(item);
    if (!asset) return undefined;
    const ok = await access.host(asset.href);
    if (!ok || asset.kind !== 'cog') return ok;
    const others = layerAssets(item).filter((entry) => entry.kind === 'cog' && entry.href !== asset.href);
    for (const { href } of [asset, ...others].slice(0, HEADER_SAMPLE)) {
      try {
        await openCog(href, { fetchImpl: get, worldFile: () => onlineWorldFile({ href, assets: item.assets, fetchImpl: get }) });
        return true;
      } catch (error) {
        if (!NOT_STREAMABLE.test(error?.message || '')) return true;
      }
    }
    return false;
  }

  /** Ein Item im Umkreis suchen: 'yes', 'no', 'locked' (nicht lesbar) oder 'error'. */
  async function check(provider, entry, budget, get, signal) {
    if (drawn) return checkDrawn(provider, entry, budget, get, signal);
    if (provider.static) {
      if (budget.left <= 0) return 'no';
      const maxFetches = Math.min(CRAWL_EACH, budget.left);
      budget.left -= maxFetches;
      const { items } = await searchStaticItems({ href: entry.id, bbox: perimeter, maxItems: 1, maxFetches, fetchImpl: get, signal });
      return items.length ? 'yes' : 'no';
    }
    const params = new URLSearchParams({ collections: entry.id, bbox: perimeter.join(','), limit: '1' });
    const response = await get(`${provider.url.replace(/\/$/, '')}/search?${params}`);
    if (!response.ok) return 'error';
    const feature = (await response.json())?.features?.[0];
    if (!feature) return 'no';
    noteKinds(entry, [feature]);
    if (provider.trusted || provider.sign) return 'yes';
    if (!layerAsset(feature)) return 'yes';
    const ok = await showable(feature, get);
    if (ok === undefined) return 'error';
    access.set(`col:${urlKey(provider.url)}|${entry.id}`, ok);
    return ok ? 'yes' : 'locked';
  }

  /**
   * Dasselbe für einen gezeichneten Perimeter: nur Items, deren Umriss ihn
   * berührt; sie nennen auch die Formate, die es darin gibt (`kinds`).
   */
  async function checkDrawn(provider, entry, budget, get, signal) {
    const area = drawn;
    let hits = [];
    let complete = true;
    if (provider.static) {
      if (budget.left <= 0) return 'unsure';
      const maxFetches = Math.min(provider.index ? CRAWL_EACH : DRAWN_CRAWL_EACH, budget.left);
      budget.left -= maxFetches;
      const { items, more, partial, fetched } = await searchStaticItems({ href: entry.id, bbox: area.bbox, maxItems: DRAWN_LIMIT, maxFetches, fetchImpl: get, signal });
      hits = items.map((item) => item.raw).filter((item) => itemTouches(area, item));
      budget.left += Math.max(0, maxFetches - fetched);
      complete = !more && !partial;
    } else {
      const params = new URLSearchParams({ collections: entry.id, bbox: area.bbox.join(','), limit: String(DRAWN_LIMIT) });
      let url = `${provider.url.replace(/\/$/, '')}/search?${params}`;
      for (let page = 0; url && !hits.length && page < DRAWN_PAGES; page += 1) {
        const response = await get(url);
        if (!response.ok) return 'error';
        const body = await response.json();
        hits = (body?.features || []).filter((item) => itemTouches(area, item));
        const next = (body?.links || []).find((link) => link.rel === 'next');
        url = next && (!next.method || next.method === 'GET') ? next.href : null;
        complete = !next;
      }
    }
    if (!hits.length) return complete ? 'no' : 'unsure';
    const kinds = [...new Set(hits.flatMap((item) => layerAssets(item).map((asset) => asset.kind)))];
    // Eigene Kopie: die Formate gelten nur für diesen Perimeter.
    const own = { ...entry, ...described(entry, hits), kinds: complete || !entry.kinds ? kinds : [...new Set([...entry.kinds, ...kinds])], partial: !complete };
    const sample = provider.trusted || provider.sign ? null : hits.find((item) => layerAsset(item));
    if (sample && (await showable(sample, get)) === false) {
      access.set(`col:${urlKey(provider.url)}|${entry.id}`, false);
      return 'locked';
    }
    return { hit: own };
  }

  async function scan(provider, signal) {
    const hits = [];
    const add = (entry) => {
      hits.push(entry);
      found.set(provider.url, hits);
      onChange();
    };
    const get = timed(signal);
    // Ein Aussetzer soll keinen Anbieter kosten: einmal wiederholen.
    const list = await catalog(provider).catch(() => (signal.aborted ? [] : catalog(provider)));
    if (signal.aborted) return;
    const open = [];
    for (const entry of list) {
      const boxes = drawn && entry.boxes?.length ? entry.boxes.filter((box) => boxTouches(drawn, box)) : entry.boxes;
      const verdict = drawn && entry.boxes?.length && !boxes.length ? 'no' : extentVerdict(boxes, perimeter);
      const id = `${urlKey(provider.url)}|${entry.id}`;
      if (verdict === 'no' || access.get(`col:${id}`) === false) continue;
      const before = known(id);
      if (before === 0) continue;
      if (before || (!drawn && verdict === 'yes' && (provider.trusted || provider.static))) add(entry);
      else open.push({ entry, id, regional: verdict === 'yes' });
    }
    const budget = { left: provider.index ? CRAWL_BUDGET_INDEX : drawn ? DRAWN_CRAWL : CRAWL_BUDGET };
    // Höhen, Orthofotos, Satelliten und Punktwolken vor den vielen übrigen Geodaten.
    const rank = ({ entry }) => (MAIN_PRODUCTS.test(entry.id) ? 0 : entry.themes?.length ? 1 : 2);
    if (drawn) open.sort((a, b) => rank(a) - rank(b));
    let failures = 0;
    let answers = 0;
    await pool(open, drawn ? DRAWN_PARALLEL : CHECKS_PARALLEL, async ({ entry, id, regional }) => {
      if (signal.aborted || (failures >= MAX_FAILURES && !answers)) return;
      let result = 'error';
      // Ein Aussetzer soll keine Collection kosten: einmal wiederholen.
      for (let attempt = 0; attempt < 2 && result === 'error' && !signal.aborted; attempt += 1) {
        try {
          result = await check(provider, entry, budget, get, signal);
        } catch {
          /* Zeitgrenze, Netz, kein JSON */
        }
      }
      if (signal.aborted) return;
      if (result?.hit) {
        answers += 1;
        add(result.hit);
        return;
      }
      if (result === 'error' || result === 'unsure') {
        if (result === 'error') failures += 1;
        // Keine Antwort: die regionale Ausdehnung genügt, eine weltweite nicht.
        // Vielleicht hat es Daten (nicht alles gelesen): lieber listen als verschweigen.
        if (regional || (result === 'unsure' && !provider.index)) add(entry);
        return;
      }
      answers += 1;
      if (result !== 'locked') remember(id, result === 'yes');
      if (result === 'yes') add(entry);
    });
  }

  return {
    get perimeter() {
      return perimeter;
    },
    get progress() {
      return progress;
    },
    get busy() {
      return progress.done < progress.total;
    },
    collectionsOf: (provider) => found.get(provider?.url) || [],
    /** Eine Collection hat sich als nicht lesbar erwiesen: nicht mehr listen. */
    drop(provider, id) {
      found.set(provider.url, (found.get(provider.url) || []).filter((entry) => entry.id !== id));
    },
    /**
     * Anbieter für den Ausschnitt prüfen; schon geprüfte nur nach einem Wechsel
     * des Umkreises. Bisherige Treffer eines alten Umkreises fallen weg.
     * @param {object|null} [area] gezeichneter Perimeter; er ersetzt den Umkreis
     */
    async update(view, providers, area = null) {
      if (!view && !area) return;
      if (area !== drawn || !(area ? perimeter : stillValid(perimeter, view))) {
        abort?.abort();
        abort = new AbortController();
        drawn = area;
        perimeter = area ? area.bbox : perimeterOf(view);
        found = new Map();
        asked = new Set();
        progress = { done: 0, total: 0 };
      }
      const { signal } = abort;
      const todo = providers.filter((provider) => !asked.has(provider.url) && provider.access !== 'login');
      for (const provider of todo) asked.add(provider.url);
      const near = todo.filter((provider) => !provider.area || boxesOverlap(provider.area, perimeter));
      if (!near.length) return;
      const own = progress;
      own.total += near.length;
      onChange();
      const visit = async (provider) => {
        if (signal.aborted) return;
        try {
          await scan(provider, signal);
        } catch (error) {
          // Nicht erreichbar oder kein STAC: erscheint nicht in der Liste.
          if (!signal.aborted) console.info('[STAC]', provider.title, '–', error?.message || error);
        }
        own.done += 1;
        if (!signal.aborted) onChange();
      };
      // Die Schweizer Anbieter zuerst und für sich, dann alle übrigen; im
      // gezeichneten Perimeter (viel mehr Abfragen) gleichzeitig.
      const swiss = near.filter((provider) => provider.group === 'ch');
      const others = near.filter((provider) => provider.group !== 'ch');
      if (drawn) await Promise.all([pool(swiss, PROVIDERS_PARALLEL, visit), pool(others, PROVIDERS_PARALLEL, visit)]);
      else {
        await pool(swiss, PROVIDERS_PARALLEL, visit);
        await pool(others, PROVIDERS_PARALLEL, visit);
      }
      if (!signal.aborted) saveCache();
    },
    /**
     * Für die Auswahl "Datenformat": gelistete Collections, deren Katalog keine
     * Formate nennt, an wenigen Items im Umkreis ablesen (einmal je Collection).
     */
    async learnKinds(providers) {
      if (learning || drawn || !abort) return;
      const { signal } = abort;
      const box = perimeter.join(',');
      const open = providers.flatMap((provider) => (found.get(provider.url) || []).filter((entry) => !entry.sampled && (!entry.kinds || !entry.themes?.length)).map((entry) => ({ provider, entry })));
      if (!open.length) return;
      learning = true;
      const get = timed(signal);
      try {
        await pool(open, DRAWN_PARALLEL, async ({ provider, entry }) => {
          if (signal.aborted) return;
          try {
            if (provider.static) {
              const { items, more } = await searchStaticItems({ href: entry.id, bbox: null, maxItems: 1, maxFetches: KIND_SAMPLE, fetchImpl: get, signal });
              if (!items.length) return;
              // Nichts Zeigbares (nur Weblinks, ZIP): passt zu keinem Format.
              if (!entry.kinds && more) entry.partial = true;
              entry.kinds ??= [];
              noteKinds(entry, [items[0].raw]);
              if ((await showable(items[0].raw, get)) === false) {
                access.set(`col:${urlKey(provider.url)}|${entry.id}`, false);
                this.drop(provider, entry.id);
              }
              return;
            }
            const params = new URLSearchParams({ collections: entry.id, bbox: box, limit: String(KIND_SAMPLE) });
            const response = await get(`${provider.url.replace(/\/$/, '')}/search?${params}`);
            const items = response.ok ? (await response.json())?.features || [] : null;
            // Ohne ein einziges Item im Umkreis (nur die Ausdehnung reicht hierher): nicht listen.
            if (items && !items.length) this.drop(provider, entry.id);
            else if (items) {
              entry.kinds ??= [];
              noteKinds(entry, items);
            }
          } catch {
            /* nicht erreichbar: das Thema entscheidet weiter */
          } finally {
            if (!signal.aborted) {
              entry.sampled = true;
              onChange();
            }
          }
        });
      } finally {
        learning = false;
      }
    },
    /** Laufende Prüfungen beenden (Werkzeug geschlossen); beim nächsten Öffnen von vorn. */
    stop() {
      if (progress.done < progress.total) {
        abort?.abort();
        perimeter = null;
      }
    },
  };
}
