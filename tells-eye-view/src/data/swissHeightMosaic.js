import { lv95ToWgs84, wgs84ToLv95 } from './lv95.js';
import { maskImplausibleHeights, openCog, readCogRaster } from './cogReader.js';
import { fetchRange } from './chunkTiff.js';

/**
 * @file Die Höhenmodelle swissALTI3D (DTM) und swissSURFACE3D Raster (DSM)
 * von swisstopo als ein einziges, landesweites Raster, ähnlich einem VRT von
 * GDAL: Das STAC liefert je 1-km-Kachel ein COG (Float32, 0.5 m, LV95/LN02);
 * hier werden sie zu einem virtuellen COG mit Übersichtsstufen
 * zusammengesetzt (`mosaic.cog`), das Anzeige, Werkzeuge und Export wie eine
 * gewöhnliche Datei lesen. Geladen wird nur, was gebraucht wird: das
 * Kachelverzeichnis in Blöcken von 5 km, die Werte per HTTP-Range.
 *
 * Je Kachel gilt die neuste Ausgabe. Die Zellen sind die Originalwerte ohne
 * Resampling (alle Kacheln liegen im selben 0.5-m-Gitter); die gröberen
 * Stufen sind die Übersichten der Dateien.
 * Quelle: data.geo.admin.ch (STAC), OGD swisstopo.
 * @module data/swissHeightMosaic
 */

const STAC_ROOT = 'https://data.geo.admin.ch/api/stac/v1/collections';
/** Rahmen des virtuellen Rasters in LV95 (Vielfache von 2 km, etwas grösser als die Schweiz). */
export const MOSAIC_FRAME = Object.freeze({ west: 2480000, south: 1070000, east: 2840000, north: 1300000 });
/** Kantenlänge einer virtuellen Kachel in Zellen: 250 m bei 0.5 m, 1 km bei 2 m. */
export const MOSAIC_TILE = 500;
const NATIVE = 0.5;
const KM = 1000;
/** Blockgrösse des Kachelverzeichnisses (km). */
const INDEX_KM = 5;
const HEAD_CACHE = 240;
const BLOCK_CACHE_BYTES = 256 * 1024 * 1024;
const PARALLEL = 24;
/** Lücken bis zu dieser Grösse (Bytes) werden mitgelesen statt neu angefragt. */
const GAP = 64 * 1024;

/**
 * `nestedLevels`: Die Übersichten der Dateien sind unterabgetastet, nicht
 * gemittelt; jede Zelle ist eine unveränderte Quellzelle (geprüft an 14 Kacheln
 * 2021–2026, 1/2/4 m; beim Lesen folgt je Raster eine Stichprobe, cogBands.js).
 */
export const HEIGHT_PRODUCTS = Object.freeze({
  dtm: Object.freeze({ id: 'swissalti3d', name: 'swissALTI3D', collection: 'ch.swisstopo.swissalti3d', resolutions: Object.freeze([0.5, 1, 2, 4]), nestedLevels: true }),
  dsm: Object.freeze({ id: 'swisssurface3d-raster', name: 'swissSURFACE3D', collection: 'ch.swisstopo.swisssurface3d-raster', resolutions: Object.freeze([0.5, 1, 2]) }),
});

/** Höchstens `limit` Abrufe zugleich; der jüngste zuerst (das aktuelle Kartenbild vor dem verlassenen). */
function createLimiter(limit) {
  const waiting = [];
  let running = 0;
  const next = () => {
    if (running >= limit || !waiting.length) return;
    running += 1;
    const { run, resolve, reject } = waiting.pop();
    run().then(resolve, reject).finally(() => {
      running -= 1;
      next();
    });
  };
  return (run) =>
    new Promise((resolve, reject) => {
      waiting.push({ run, resolve, reject });
      next();
    });
}

/** Byte-Bereiche, die nahe beieinander liegen, zu wenigen Abrufen zusammenfassen. */
export function mergeRanges(ranges, gap = GAP) {
  const groups = [];
  for (const { start, end } of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = groups.at(-1);
    if (last && start - last.end <= gap) last.end = Math.max(last.end, end);
    else groups.push({ start, end });
  }
  return groups;
}

/** Jahr und Kilometerkachel aus einer Item-Kennung ("swissalti3d_2019_2600-1198"), oder null. */
export function parseTileId(id) {
  const match = /_(\d{4})_(\d{4})-(\d{4})$/.exec(String(id));
  return match ? { year: Number(match[1]), key: `${match[2]}-${match[3]}` } : null;
}

/**
 * @param {{id: string, collection: string, resolutions: readonly number[]}} product aus `HEIGHT_PRODUCTS`
 */
export function createHeightMosaic(product, { fetchImpl = (...args) => globalThis.fetch(...args) } = {}) {
  const limited = createLimiter(PARALLEL);
  // Abgebrochene Verbindungen (nicht: Antworten mit Fehlercode) einmal wiederholen.
  const get = (url, init) => limited(() => fetchImpl(url, init).catch((error) => (init?.signal?.aborted ? Promise.reject(error) : fetchImpl(url, init))));
  /** 5-km-Block → Promise<Map<Kachel, Item>>. */
  const index = new Map();
  /** href → Promise<{cog, head}>. */
  const files = new Map();
  /** "Stufe|x|y" → Promise<Float32Array|null>, zuletzt gebrauchte zuhinterst. */
  const blocks = new Map();
  const sizes = new Map();
  let bytes = 0;

  /** Alle Items eines 5-km-Blocks, je Kachel die neuste Ausgabe. */
  async function readIndex(bx, by) {
    const [e0, n0] = [bx * INDEX_KM * KM, by * INDEX_KM * KM];
    const side = INDEX_KM * KM;
    const corners = [[0, 0], [side, 0], [0, side], [side, side]].map(([de, dn]) => lv95ToWgs84(e0 + de, n0 + dn));
    const box = [Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1]))];
    const found = new Map();
    let url = `${STAC_ROOT}/${product.collection}/items?limit=100&bbox=${box.map((v) => v.toFixed(6)).join(',')}`;
    for (let page = 0; url; page += 1) {
      if (page >= 20) throw new Error('STAC: too many pages');
      const response = await get(url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`STAC request failed (${response.status})`);
      const json = await response.json();
      for (const item of json.features ?? []) {
        const tile = parseTileId(item.id);
        const asset = Object.values(item.assets ?? {}).find(({ href }) => /_0\.5_2056_5728\.tif$/i.test(href ?? ''));
        if (!tile || !asset || (found.get(tile.key)?.year ?? 0) >= tile.year) continue;
        found.set(tile.key, { id: item.id, year: tile.year, href: asset.href });
      }
      url = json.links?.find(({ rel }) => rel === 'next')?.href ?? null;
    }
    return found;
  }

  /** Das Item der Kilometerkachel (Südwestecke in km), oder null (keine Daten dort). */
  async function itemAt(eKm, nKm) {
    const [bx, by] = [Math.floor(eKm / INDEX_KM), Math.floor(nKm / INDEX_KM)];
    const key = `${bx}|${by}`;
    if (!index.has(key))
      index.set(
        key,
        readIndex(bx, by).catch((error) => {
          index.delete(key);
          throw error;
        }),
      );
    return (await index.get(key)).get(`${eKm}-${nKm}`) ?? null;
  }

  /** Kopf einer Kachel; die schon gelesenen ersten Bytes bleiben (dort liegen die Übersichten). */
  function openFile(href) {
    let pending = files.get(href);
    if (pending) {
      files.delete(href);
      files.set(href, pending);
      return pending;
    }
    let head = null;
    const keepHead = async (url, init) => {
      const response = await get(url, init);
      if (head || !response.ok) return response;
      const buffer = await response.arrayBuffer();
      head = new Uint8Array(buffer);
      return { ok: true, status: response.status, arrayBuffer: async () => buffer };
    };
    pending = openCog(href, { fetchImpl: keepHead }).then(
      (cog) => ({ cog, head }),
      (error) => {
        files.delete(href);
        throw error;
      },
    );
    files.set(href, pending);
    if (files.size > HEAD_CACHE) files.delete(files.keys().next().value);
    return pending;
  }

  /** Bytes [start, end) einer Datei, soweit möglich aus dem gelesenen Kopf. */
  async function readBytes({ cog, head }, start, end) {
    if (end <= head.length) return head.subarray(start, end);
    if (start >= head.length) return fetchRange(get, cog.url, start, end - start);
    const rest = await fetchRange(get, cog.url, head.length, end - head.length);
    const out = new Uint8Array(end - start);
    out.set(head.subarray(start));
    out.set(rest, head.length - start);
    return out;
  }

  /** Ein Fenster (Spalten/Zeilen c0…c1, r0…r1, ohne Ende) einer Stufe in `target` schreiben. */
  async function copyWindow(file, levelIndex, [c0, r0, c1, r1], target, dx, dy) {
    const { cog } = file;
    const level = cog.levels[levelIndex];
    const across = Math.ceil(level.width / level.tileWidth);
    const tiles = [];
    for (let ty = Math.floor(r0 / level.tileHeight); ty * level.tileHeight < r1; ty += 1)
      for (let tx = Math.floor(c0 / level.tileWidth); tx * level.tileWidth < c1; tx += 1) tiles.push({ tx, ty, at: ty * across + tx });
    const groups = mergeRanges(tiles.filter(({ at }) => level.counts[at]).map(({ at }) => ({ start: level.offsets[at], end: level.offsets[at] + level.counts[at] })));
    await Promise.all(groups.map(async (group) => {
      group.bytes = await readBytes(file, group.start, group.end);
      if (group.bytes.length < group.end - group.start) throw new Error('COG tile is truncated');
    }));
    // Die Kacheln aus den zusammengefassten Bereichen statt einzeln aus dem Netz.
    const local = async (url, { headers }) => {
      const [, from, to] = /(\d+)-(\d+)/.exec(headers.Range).map(Number);
      const group = groups.find(({ start, end }) => from >= start && to < end);
      const part = group.bytes.slice(from - group.start, to + 1 - group.start);
      return { ok: true, status: 206, arrayBuffer: async () => part.buffer };
    };
    for (const { tx, ty } of tiles) {
      const raw = await readCogRaster(cog, levelIndex, tx, ty, { fetchImpl: local });
      if (!raw) continue;
      const values = maskImplausibleHeights(raw);
      const [x0, y0] = [tx * level.tileWidth, ty * level.tileHeight];
      const [from, to] = [Math.max(c0, x0), Math.min(c1, x0 + level.tileWidth, level.width)];
      for (let row = Math.max(r0, y0); row < Math.min(r1, y0 + level.tileHeight, level.height); row += 1) {
        const line = (row - y0) * level.tileWidth;
        target.set(values.subarray(line + from - x0, line + to - x0), (row - r0 + dy) * MOSAIC_TILE + from - c0 + dx);
      }
    }
  }

  async function loadBlock(levelIndex, tx, ty) {
    const res = product.resolutions[levelIndex];
    const span = MOSAIC_TILE * res;
    const west = MOSAIC_FRAME.west + tx * span;
    const north = MOSAIC_FRAME.north - ty * span;
    const jobs = [];
    for (let e = Math.floor(west / KM); e * KM < west + span; e += 1)
      for (let n = Math.floor((north - span) / KM); n * KM < north; n += 1) jobs.push([e, n]);
    const values = new Float32Array(MOSAIC_TILE * MOSAIC_TILE).fill(Number.NaN);
    let any = false;
    await Promise.all(
      jobs.map(async ([eKm, nKm]) => {
        const item = await itemAt(eKm, nKm);
        if (!item) return;
        const file = await openFile(item.href);
        const { cog } = file;
        const levelAt = cog.levels.findIndex(({ pixelSize }) => Math.abs(pixelSize - res) < 1e-6);
        if (levelAt < 0) throw new Error(`${item.id}: no level with ${res} m`);
        const { width, height } = cog.levels[levelAt];
        // Lage der virtuellen Kachel in der Datei, in Zellen dieser Stufe.
        const col = Math.round((west - cog.originX) / res);
        const row = Math.round((cog.originY - north) / res);
        const window = [Math.max(0, col), Math.max(0, row), Math.min(width, col + MOSAIC_TILE), Math.min(height, row + MOSAIC_TILE)];
        if (window[0] >= window[2] || window[1] >= window[3]) return;
        await copyWindow(file, levelAt, window, values, window[0] - col, window[1] - row);
        any = true;
      }),
    );
    return any ? values : null;
  }

  /**
   * Eine virtuelle Kachel (500 × 500 Zellen, NaN = keine Daten); null, wo es
   * keine Daten gibt. Das Ergebnis ist gemerkt und darf nicht verändert werden.
   */
  function readBlock(levelIndex, tx, ty) {
    const key = `${levelIndex}|${tx}|${ty}`;
    let pending = blocks.get(key);
    if (pending) {
      blocks.delete(key);
      blocks.set(key, pending);
      return pending;
    }
    pending = loadBlock(levelIndex, tx, ty).then(
      (values) => {
        if (values && blocks.get(key) === pending) {
          sizes.set(key, values.byteLength);
          bytes += values.byteLength;
          for (const old of blocks.keys()) {
            if (bytes <= BLOCK_CACHE_BYTES) break;
            if (!sizes.has(old)) continue;
            bytes -= sizes.get(old);
            sizes.delete(old);
            blocks.delete(old);
          }
        }
        return values;
      },
      (error) => {
        blocks.delete(key);
        throw error;
      },
    );
    blocks.set(key, pending);
    return pending;
  }

  const allValid = new Uint8Array(MOSAIC_TILE * MOSAIC_TILE).fill(1);
  const noneValid = new Uint8Array(MOSAIC_TILE * MOSAIC_TILE);
  const [width, height] = [(MOSAIC_FRAME.east - MOSAIC_FRAME.west) / NATIVE, (MOSAIC_FRAME.north - MOSAIC_FRAME.south) / NATIVE];
  const format = { samples: 1, bits: 32, sampleFormat: 3, compression: 1, predictor: 1, planar: 1 };
  const cog = Object.freeze({
    url: `mosaic:${product.id}`,
    little: true,
    whole: null,
    layout: 'tiles',
    worldFile: null,
    palette: null,
    width,
    height,
    originX: MOSAIC_FRAME.west,
    originY: MOSAIC_FRAME.north,
    pixelSize: NATIVE,
    noData: null,
    dateTime: null,
    epsg: 2056,
    nestedLevels: Boolean(product.nestedLevels),
    ...format,
    levels: product.resolutions.map((res, levelIndex) => ({
      ...format,
      width: (width * NATIVE) / res,
      height: (height * NATIVE) / res,
      tileWidth: MOSAIC_TILE,
      tileHeight: MOSAIC_TILE,
      pixelSize: res,
      pixelSizeY: res,
      // Gröbere Kartenkacheln läsen Hunderte von Dateien (import/styledRaster.js tooCoarse).
      coarsestMapTile: 460 * product.resolutions.at(-1),
      virtual: {
        read: async (tx, ty) => {
          const values = await readBlock(levelIndex, tx, ty);
          return { values: values ?? new Float32Array(MOSAIC_TILE * MOSAIC_TILE), valid: values ? allValid : noneValid };
        },
      },
    })),
  });

  /**
   * Alle Kacheln einer Stufe über einem LV95-Rechteck laden.
   * @returns {Promise<{res, col0, row0, pixel: (col, row) => number, failed: Error|null}>}
   *   `pixel` mit Spalte und Zeile der ganzen Stufe; eine Störung lässt eine Lücke
   */
  async function loadWindow(levelIndex, [west, south, east, north]) {
    const res = product.resolutions[levelIndex];
    const span = MOSAIC_TILE * res;
    const clamp = (v, max) => Math.max(0, Math.min(max, v));
    const maxX = (MOSAIC_FRAME.east - MOSAIC_FRAME.west) / span - 1;
    const maxY = (MOSAIC_FRAME.north - MOSAIC_FRAME.south) / span - 1;
    const tx0 = clamp(Math.floor((west - MOSAIC_FRAME.west) / span), maxX);
    const tx1 = clamp(Math.floor((east - MOSAIC_FRAME.west) / span), maxX);
    const ty0 = clamp(Math.floor((MOSAIC_FRAME.north - north) / span), maxY);
    const ty1 = clamp(Math.floor((MOSAIC_FRAME.north - south) / span), maxY);
    const across = tx1 - tx0 + 1;
    let failed = null;
    const loaded = await Promise.all(
      Array.from({ length: across * (ty1 - ty0 + 1) }, (_, i) =>
        readBlock(levelIndex, tx0 + (i % across), ty0 + Math.floor(i / across)).catch((error) => {
          failed = error;
          return null;
        }),
      ),
    );
    const pixel = (col, row) => {
      const tx = Math.floor(col / MOSAIC_TILE);
      const ty = Math.floor(row / MOSAIC_TILE);
      if (tx < tx0 || tx > tx1 || ty < ty0 || ty > ty1) return Number.NaN;
      const data = loaded[(ty - ty0) * across + tx - tx0];
      return data ? data[(row - ty * MOSAIC_TILE) * MOSAIC_TILE + col - tx * MOSAIC_TILE] : Number.NaN;
    };
    return { res, pixel, failed, empty: loaded.every((block) => !block) };
  }

  return {
    product,
    cog,
    loadWindow,
    /** Das Item (Kachel, Jahr, Datei) an einem LV95-Punkt, oder null. */
    itemAtPoint: (east, north) => itemAt(Math.floor(east / KM), Math.floor(north / KM)),
    /** Jahre der Kacheln in LV95-Rechtecken, aufsteigend: [[Jahr, Anzahl Kacheln]]. */
    async years(boxes) {
      const tiles = new Set();
      for (const [west, south, east, north] of boxes) for (let e = Math.floor(west / KM); e * KM < east; e += 1) for (let n = Math.floor(south / KM); n * KM < north; n += 1) tiles.add(`${e}|${n}`);
      const items = await Promise.all([...tiles].map((key) => itemAt(...key.split('|').map(Number))));
      const years = new Map();
      for (const item of items) if (item) years.set(item.year, (years.get(item.year) ?? 0) + 1);
      return [...years].sort((a, b) => a[0] - b[0]);
    },
    /** Höhe der Originalzelle (0.5 m) an einem LV95-Punkt; NaN ohne Daten. */
    async heightAt(east, north) {
      const { pixel, failed } = await loadWindow(0, [east, north, east, north]);
      if (failed) throw failed;
      return pixel(Math.floor((east - MOSAIC_FRAME.west) / NATIVE), Math.floor((MOSAIC_FRAME.north - north) / NATIVE));
    },
    /** Alles Gemerkte vergessen (Einstellungen ▸ Zwischenspeicher leeren). */
    clear() {
      const count = index.size + files.size + blocks.size;
      index.clear();
      files.clear();
      blocks.clear();
      sizes.clear();
      bytes = 0;
      return count;
    },
  };
}

/** Ob ein Punkt (Grad) im Rahmen des Mosaiks liegt. */
export function inMosaic(lon, lat) {
  const [east, north] = wgs84ToLv95(lon, lat);
  return east >= MOSAIC_FRAME.west && east < MOSAIC_FRAME.east && north > MOSAIC_FRAME.south && north <= MOSAIC_FRAME.north;
}
