import { t } from '../i18n/index.js';
import { bandStats, bandCount } from '../data/cogBands.js';
import { readCogTile } from '../data/cogReader.js';
import { crsSync, gridTransform } from '../data/crsRegistry.js';
import { SWISSTOPO_OVERLAYS, swisstopoTileUrl } from '../data/swisstopoOverlays.js';
import { wgs84ToLv95 } from '../data/lv95.js';
import { createYearLookup, statesOf } from '../data/swisstopoYears.js';
import { assetYearLabel, assetsCovering } from '../geoprocessing/assets.js';
import { layerRasters, loadSourceGrid, nativeResOf, sourceAbout } from '../gisTools/rasterSources.js';
import { SPECIAL_FLIGHT_GROUP_SHORT, SPECIAL_FLIGHT_LAYERS, footprintContains } from '../layers/swissSpecialFlights/model.js';
import { isFourBandDop } from '../layers/swissSpecialFlights/rasterLayer.js';
import { IMPORTED_LAYERS_ID } from '../import/importedLayers.js';

/**
 * @file Quellen des Data Cube: Welche Assets der eingeschalteten Layer liegen
 * im Kartenausschnitt (ganz oder angeschnitten), mit Datum, und wie man sie auf
 * ein gemeinsames Gitter liest: Höhen über die Quellen der Raster-Werkzeuge,
 * Bilder (RGB, bei RGBN auch NIR) als Flächenmittel der Kacheln.
 * @module dataCube/cubeSources
 */

const SWISSIMAGE = SWISSTOPO_OVERLAYS.find(({ id }) => id === 'ch-swissimage');
/** Die Schummerung entsteht aus dem DSM-Raster derselben Befliegung. */
const SHOWS = Object.freeze({ hillshade: ['dsmRaster'], dsmRaster: ['dsmRaster'], dop: ['dop'], qdop: ['qdop'] });
const PRODUCT = Object.freeze({ dsmRaster: 'DSM', dop: 'DOP', qdop: 'Quick-DOP' });

/** Jahre, in denen SWISSIMAGE im Ausschnitt neu geflogen wurde; `onChange`, sobald eine Antwort da ist. */
export function createSwissimageYears(ctx, onChange) {
  return createYearLookup({ layer: SWISSIMAGE.timeSeries.sheets, onChange, fetchImpl: ctx.fetchImpl });
}

// Die Zeitreihe von SWISSIMAGE zeigt in jedem Jahr die ganze Schweiz; wo nicht
// geflogen wurde, steht das ältere Bild. Welche Kachel (heute 1 km, früher
// Teile der Kartenblätter) aus welchem Jahr stammt, sagt die Blatteinteilung von swisstopo (identify, `flightyear`).
const IDENTIFY = 'https://api3.geo.admin.ch/rest/services/ech/MapServer/identify';
const PAGE = 200;
const flights = new Map();
async function identify(ctx, geometry, more, signal) {
  const query = new URLSearchParams({ sr: '2056', returnGeometry: 'false', tolerance: '0', geometryFormat: 'geojson', limit: String(PAGE), imageDisplay: '1000,1000,96', layers: `all:${SWISSIMAGE.timeSeries.sheets}`, geometry: geometry.join(','), geometryType: geometry.length === 2 ? 'esriGeometryPoint' : 'esriGeometryEnvelope', mapExtent: (geometry.length === 2 ? [geometry[0] - 500, geometry[1] - 500, geometry[0] + 500, geometry[1] + 500] : geometry).join(','), ...more });
  const response = await (ctx.fetchImpl ?? fetch)(`${IDENTIFY}?${query}`, { signal });
  if (!response.ok) throw new Error(`identify: HTTP ${response.status}`);
  return (await response.json()).results ?? [];
}
/** Einmal je Schlüssel fragen; Fehler nicht merken. */
function remember(key, load) {
  if (!flights.has(key)) {
    const pending = load();
    pending.catch(() => flights.delete(key));
    flights.set(key, pending);
  }
  return flights.get(key);
}
/** Flugjahr → {state, gsd, mono}: Stand, Bodenauflösung (m) und "schwarzweiss" der Kachel an einer Stelle. */
function statesAt(ctx, [e, n]) {
  const at = [Math.floor(e / 1000) * 1000 + 500, Math.floor(n / 1000) * 1000 + 500];
  return remember(at.join(), async () => {
    const rows = await identify(ctx, at, {});
    const gsd = new Map(rows.map(({ properties: p }) => [Number(p.flightyear), { gsd: metresOf(p.gsd), mono: p.colormode === 'BW' }]));
    return new Map([...statesOf(rows)].map(([made, state]) => [made, { state, ...gsd.get(made) }]));
  });
}
/** "25 cm", "1 m" → Meter. */
function metresOf(text) {
  const [, value, unit] = /^\s*([\d.]+)\s*(cm|m)\b/i.exec(text ?? '') ?? [];
  return value ? Number(value) * (unit.toLowerCase() === 'cm' ? 0.01 : 1) : null;
}
/** Umrisse der Kacheln (LV95, {box, ring}) im Rechteck, die der Stand `state` mit dem Flugjahr `made` zeigt. */
export function flownTiles(ctx, { made, state }, box, signal) {
  const km = [Math.floor(box[0] / 1000), Math.floor(box[1] / 1000), Math.ceil(box[2] / 1000), Math.ceil(box[3] / 1000)].map((v) => v * 1000);
  return remember([state, made, ...km].join(), async () => {
    const tiles = [];
    for (let offset = 0; ; offset += PAGE) {
      const rows = await identify(ctx, km, { timeInstant: String(state), offset: String(offset), returnGeometry: 'true' }, signal);
      for (const { properties: p, geometry } of rows) {
        if (Number(p.flightyear) !== made || Number(p.bgdi_flugjahr) !== state) continue;
        for (const [ring] of geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates]) {
          const [es, ns] = [ring.map(([e]) => e), ring.map(([, n]) => n)];
          tiles.push({ box: [Math.min(...es), Math.min(...ns), Math.max(...es), Math.max(...ns)], ring: [ring.flat()] });
        }
      }
      if (rows.length < PAGE) return tiles;
    }
  });
}

/**
 * Die wählbaren Assets im Ausschnitt, neuste zuerst.
 * @param {object} ctx Werkzeug-Kontext
 * @param {{all?: boolean, years?: object}} options `all`: auch die Assets ausgeschalteter Layer
 * @returns {Promise<Array<{id, group: 'heights'|'images', label, time: number|null, yearOnly: boolean, centre: boolean, source?: object, image?: object, nir: boolean, about: object}>>}
 */
export async function cubeAssets(ctx, { all = false, years = null } = {}) {
  const area = ctx.area();
  if (!area?.wgs84) return [];
  const isOn = (id) => Boolean(ctx.dataManager?.isEnabled?.(id));
  const [lon, lat] = area.centre ?? [(area.wgs84[0] + area.wgs84[2]) / 2, (area.wgs84[1] + area.wgs84[3]) / 2];
  const inBox = (box) => !box || (box[0] <= lon && box[2] >= lon && box[1] <= lat && box[3] >= lat);
  const list = [];

  // Eigene Raster: sichtbare Importe und Ergebnisse, eingeschaltete landesweite Modelle.
  const shown = new Map((ctx.imports?.list?.() ?? []).map((item) => [`import:${item.id}`, item.visible !== false && isOn(IMPORTED_LAYERS_ID)]));
  const { front, unnamed } = layerRasters({ area, dataManager: ctx.dataManager, imports: ctx.imports, include: 'all' });
  const results = new Map((ctx.dataManager?.layers?.get('analysis-results')?.module?.getResults?.() ?? []).map((entry) => [`analysis:${entry.id}`, entry]));
  const national = layerRasters({ area, dataManager: ctx.dataManager, imports: null, include: 'heights' }).front.filter((entry) => entry.national && entry.enabled);
  for (const entry of [...national, ...front, ...unnamed]) {
    const result = results.get(entry.id);
    if (entry.difference || shown.get(entry.id) === false || (result && (!result.visible || result.measure || result.unit !== 'm' || !isOn('analysis-results')))) continue;
    const image = !entry.heights && entry.bands >= 3;
    const start = entry.dataDate?.start ? Date.parse(entry.dataDate.start) : Number.NaN;
    list.push({
      id: entry.id,
      group: image ? 'images' : 'heights',
      label: `${Number.isFinite(start) ? dateLabel(start, entry.dataDate.year) : t('no date')} · ${entry.label}`,
      time: Number.isFinite(start) ? (entry.dataDate.year ? Date.UTC(new Date(start).getUTCFullYear(), 6, 1) : start) : null,
      yearOnly: Boolean(entry.dataDate?.year),
      centre: inBox(entry.bbox),
      source: entry,
      image: image ? { kind: 'cog' } : null,
      nir: image && entry.bands >= 4,
      about: sourceAbout(entry),
    });
  }

  // Spezialbefliegungen: alle Jahre der eingeschalteten Layer.
  const products = ['dsmRaster', 'dop', 'qdop'];
  const active = SPECIAL_FLIGHT_LAYERS.filter((layer) => isOn(layer.id));
  if (all || active.length) {
    await ctx.index.ensure?.();
    const assets = await assetsCovering(ctx.index.entries(), area, products, { fetchImpl: ctx.fetchImpl });
    for (const asset of assets) {
      if (!all && !active.some((layer) => layer.group === asset.group && SHOWS[layer.product]?.includes(asset.product))) continue;
      const source = { id: `asset:${asset.id}`, kind: 'asset', asset, label: assetYearLabel(asset) };
      const image = asset.product !== 'dsmRaster';
      list.push({
        id: source.id,
        group: image ? 'images' : 'heights',
        label: [asset.date, PRODUCT[asset.product], asset.area, SPECIAL_FLIGHT_GROUP_SHORT[asset.group] || asset.group].filter(Boolean).join(' · '),
        hint: asset.flightId,
        time: asset.time,
        yearOnly: false,
        centre: asset.footprint ? footprintContains(asset.footprint, lon, lat) : inBox(asset.bbox),
        source,
        image: image ? { kind: 'cog' } : null,
        nir: image && isFourBandDop(asset.href),
        about: sourceAbout(source),
      });
    }
  }

  // SWISSIMAGE Zeitreise: ein Bild je Jahr, in dem hier geflogen wurde.
  if (years && (all || isOn(SWISSIMAGE.id))) {
    const here = await statesAt(ctx, wgs84ToLv95(lon, lat)).catch(() => new Map());
    for (const [made, found] of new Map([...years.statesIn(area.wgs84), ...here])) {
      const { state, gsd = null, mono = made < 2000 } = typeof found === 'object' ? found : { state: found };
      if (!SWISSIMAGE.timeSeries.years.includes(state)) continue;
      list.push({
        id: `swissimage:${made}`,
        group: 'images',
        label: [made, 'SWISSIMAGE', mono && t('black and white'), !here.has(made) && t('not at the map centre')].filter(Boolean).join(' · '),
        hint: t('Year of the flight; the exact day is not known. Only the kilometre tiles really flown in this year are used.'),
        time: Date.UTC(made, 6, 1),
        yearOnly: true,
        centre: here.has(made),
        // Schwarzweiss: nicht vorgewählt und ohne Farbindex.
        old: mono,
        source: null,
        image: { kind: 'wmts', state, made, gsd },
        nir: false,
        about: { source: `swisstopo · SWISSIMAGE ${made}`, dataDate: { start: `${made}-01-01T00:00:00.000Z`, year: true }, organisations: ['swisstopo'], licences: [t('OGD swisstopo: free use with attribution')] },
      });
    }
  }
  // Nichts deckt die Bildmitte ab: vorgewählt wird das nächste Gebiet.
  for (const group of ['heights', 'images']) {
    const own = list.filter((asset) => asset.group === group);
    if (own.some((asset) => asset.centre)) continue;
    const boxes = own.filter((asset) => asset.source?.asset?.bbox).map(({ source }) => source.asset.bbox);
    const away = ([w, s, e, n]) => Math.hypot(Math.max(w - lon, 0, lon - e) * Math.cos((lat * Math.PI) / 180), Math.max(s - lat, 0, lat - n));
    const near = boxes.sort((a, b) => away(a) - away(b))[0];
    if (!near) continue;
    const [x, y] = [(near[0] + near[2]) / 2, (near[1] + near[3]) / 2];
    for (const asset of own) {
      const flight = asset.source?.asset;
      if (flight) asset.centre = flight.footprint ? footprintContains(flight.footprint, x, y) : flight.bbox[0] <= x && flight.bbox[2] >= x && flight.bbox[1] <= y && flight.bbox[3] >= y;
    }
  }
  return list.sort((a, b) => (b.time ?? -Infinity) - (a.time ?? -Infinity) || a.id.localeCompare(b.id));
}
const dateLabel = (ms, yearOnly) => new Date(ms).toISOString().slice(0, yearOnly ? 4 : 10);

/** Bildpunkt am Boden bei Zoomstufe 0 der Web-Mercator-Kacheln (256 px), am Äquator. */
const MERCATOR = 156_543.033928041;

/** Zellgrösse eines Assets in Metern. */
export async function assetRes(ctx, asset, lat = 46.8) {
  if (asset.image?.kind === 'wmts') return asset.image.gsd || 0.25;
  if (asset.source.kind === 'import' && asset.source.source.crs.epsg === 3857) return asset.source.source.cog.pixelSize * Math.cos((lat * Math.PI) / 180);
  return nativeResOf(ctx, asset.source);
}

/**
 * Höhen eines Zeitpunkts auf dem Gitter `grid`: je Zelle das erste Asset mit
 * Daten. `shift`: gemessener Versatz [dx, dy] in Metern, wird zurückgeschoben.
 */
export async function readHeights(ctx, epoch, grid, area, { signal, shift = null } = {}) {
  const at = shift ? { ...grid, originX: grid.originX + shift[0], originY: grid.originY + shift[1] } : grid;
  const out = new Float32Array(grid.width * grid.height).fill(Number.NaN);
  let missing = out.length;
  for (const item of epoch.items) {
    if (!missing) break;
    let values;
    try {
      ({ values } = await loadSourceGrid(ctx, item.source, { ...area, maskRing: null }, { grid: at, edge: 'nan', signal }));
    } catch (error) {
      if (error?.code === 'no-data') continue;
      throw error;
    }
    missing = 0;
    for (let i = 0; i < out.length; i += 1)
      if (out[i] !== out[i]) {
        out[i] = values[i];
        if (out[i] !== out[i]) missing += 1;
      }
  }
  return out;
}

// ── Bilder ──────────────────────────────────────────────────────────────────

/** Entpackte Kacheln der letzten Zugriffe (Nachbarblöcke teilen sich Kacheln). */
const tileCache = new Map();
const CACHE_TILES = 160;
function cached(key, load) {
  let pending = tileCache.get(key);
  if (pending) tileCache.delete(key);
  else {
    pending = load();
    pending.catch(() => tileCache.delete(key));
  }
  tileCache.set(key, pending);
  if (tileCache.size > CACHE_TILES) tileCache.delete(tileCache.keys().next().value);
  return pending;
}
/** Nach dem Lauf: Speicher freigeben. */
export const clearTileCache = () => tileCache.clear();

/** Streckung für 16-Bit-Bilder: ab 0 und in allen Bändern gleich, damit Verhältnisse stimmen. */
const stretches = new WeakMap();
async function stretchOf(cog, options) {
  if (cog.bits !== 16) return null;
  if (!stretches.has(cog))
    stretches.set(cog, (async () => {
      const bands = Array.from({ length: bandCount(cog) }, (_, i) => i);
      const stats = await Promise.all(bands.map((band) => bandStats(cog, band, options)));
      const high = Math.max(...stats.map((entry) => entry?.p98 ?? 0)) || 65535;
      return { low: bands.map(() => 0), high: bands.map(() => high) };
    })());
  return stretches.get(cog);
}

/** Bildquelle als Kachelstufe: Lage, Bildpunktgrösse und `load(x, y)` → RGBA. */
async function imageStage(ctx, asset, res, lat, { nir, signal }) {
  if (asset.image.kind === 'wmts') {
    const level = Math.max(8, Math.min(SWISSIMAGE.timeSeries.maximumLevel, Math.ceil(Math.log2((MERCATOR * Math.cos((lat * Math.PI) / 180)) / res) - 0.02)));
    const pixel = MERCATOR / 2 ** level;
    const template = swisstopoTileUrl(SWISSIMAGE, asset.image.state);
    /** Ältere Jahre enden bei einer gröberen Stufe: dann das Viertel der Kachel darüber. */
    const load = (z, x, y) =>
      cached(`wmts|${asset.image.state}|${z}|${x}|${y}`, async () => {
        const own = await loadPhoto(template.replace('{z}', z).replace('{x}', x).replace('{y}', y), signal);
        if (own !== undefined) return own;
        const coarse = z > 12 ? await load(z - 1, x >> 1, y >> 1) : null;
        if (!coarse) return null;
        const out = new Uint8ClampedArray(256 * 256 * 4);
        const from = new Uint32Array(coarse.buffer, coarse.byteOffset, 65_536);
        const to = new Uint32Array(out.buffer);
        const start = (y & 1) * 128 * 256 + (x & 1) * 128;
        for (let r = 0; r < 256; r += 1) for (let c = 0; c < 256; c += 1) to[r * 256 + c] = from[start + (r >> 1) * 256 + (c >> 1)];
        return out;
      });
    return {
      crs: crsSync(3857),
      originX: -128 * MERCATOR,
      originY: 128 * MERCATOR,
      pixel,
      ground: pixel * Math.cos((lat * Math.PI) / 180),
      tile: [256, 256],
      size: [256 * 2 ** level, 256 * 2 ** level],
      load: (x, y) => load(level, x, y),
    };
  }
  const { source } = asset;
  const cog = source.kind === 'asset' ? await ctx.getCog(source.asset.href) : source.source.cog;
  const crs = source.kind === 'asset' ? crsSync(2056) : source.source.crs;
  const fetchImpl = source.source?.fetchImpl || ctx.fetchImpl;
  const unit = crs.geographic ? 111_320 : crs.epsg === 3857 ? Math.cos((lat * Math.PI) / 180) : 1;
  const index = Math.max(0, cog.levels.findLastIndex((level) => level.pixelSize * unit <= res * 1.02));
  const level = cog.levels[index];
  const stretch = await stretchOf(cog, { fetchImpl, signal });
  const bands = nir ? 'nrg' : 'rgb';
  return {
    crs,
    originX: cog.originX,
    originY: cog.originY,
    pixel: level.pixelSize,
    ground: level.pixelSize * unit,
    tile: [level.tileWidth, level.tileHeight],
    size: [level.width, level.height],
    load: (x, y) => cached(`${cog.url}|${index}|${x}|${y}|${bands}`, () => readCogTile(cog, index, x, y, { fetchImpl, signal, bands, stretch })),
  };
}

/** Eine JPEG-Kachel als RGBA; undefined: gibt es nicht, null: ganz weiss, also ausserhalb der Aufnahme. */
async function loadPhoto(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) return undefined;
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = new OffscreenCanvas(256, 256);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const { data } = context.getImageData(0, 0, 256, 256);
  let white = 0;
  for (let o = 0; o < data.length; o += 4) if (Math.min(data[o], data[o + 1], data[o + 2]) > 252) white += 1;
  return white > 65_000 ? null : data;
}

const PARALLEL = 8;

/**
 * Ein Bild-Asset auf dem Gitter `grid` im System `work`: je Zelle das Mittel
 * der Bildpunkte (bis 4 × 4 Stellen je Zelle).
 * @param {{nir?: boolean}} options `nir`: Kanäle NIR, Rot, Grün statt Rot, Grün, Blau
 * @returns {Promise<Uint8ClampedArray>} RGBA, Alpha 0 = kein Bild
 */
export async function readImage(ctx, asset, grid, work, { nir = false, signal } = {}) {
  const { width, height, res } = grid;
  const lat = work.inverse(grid.originX + (width * res) / 2, grid.originY - (height * res) / 2)[1];
  const stage = await imageStage(ctx, asset, res, lat, { nir, signal });
  const sub = Math.max(1, Math.min(4, Math.round(res / stage.ground)));
  const fine = { ...grid, width: width * sub, height: height * sub, res: res / sub };
  const at = gridTransform(fine, work, stage.crs, 16 * sub);
  const [tw, th] = stage.tile;
  const [sw, sh] = stage.size;
  const out = new Uint8ClampedArray(width * height * 4);
  const isFlown = asset.image.kind === 'wmts' ? await flownTest(ctx, asset.image, grid, work, signal) : null;
  // Benötigte Kacheln aus den Rändern und einem Netz über das Gitter.
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let r = 0; r <= 16; r += 1)
    for (let c = 0; c <= 16; c += 1) {
      const [x, y] = at(Math.min(fine.width - 1, Math.round((c / 16) * (fine.width - 1))), Math.min(fine.height - 1, Math.round((r / 16) * (fine.height - 1))));
      const [px, py] = [(x - stage.originX) / stage.pixel, (stage.originY - y) / stage.pixel];
      box[0] = Math.min(box[0], px);
      box[1] = Math.min(box[1], py);
      box[2] = Math.max(box[2], px);
      box[3] = Math.max(box[3], py);
    }
  const [x0, y0] = [Math.max(0, Math.floor((box[0] - 1) / tw)), Math.max(0, Math.floor((box[1] - 1) / th))];
  const [x1, y1] = [Math.min(Math.ceil(sw / tw) - 1, Math.floor((box[2] + 1) / tw)), Math.min(Math.ceil(sh / th) - 1, Math.floor((box[3] + 1) / th))];
  if (x1 < x0 || y1 < y0) return out;
  const across = x1 - x0 + 1;
  const tiles = new Array(across * (y1 - y0 + 1)).fill(null);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < tiles.length; i = next++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      tiles[i] = await stage.load(x0 + (i % across), y0 + Math.floor(i / across));
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, tiles.length) }, worker));
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      if (isFlown && !isFlown(col, row)) continue;
      let [r, g, b, n] = [0, 0, 0, 0];
      for (let j = 0; j < sub; j += 1)
        for (let i = 0; i < sub; i += 1) {
          const [x, y] = at(col * sub + i, row * sub + j);
          const px = Math.floor((x - stage.originX) / stage.pixel);
          const py = Math.floor((stage.originY - y) / stage.pixel);
          if (px < 0 || py < 0 || px >= sw || py >= sh) continue;
          const [tx, ty] = [Math.floor(px / tw), Math.floor(py / th)];
          const data = tx < x0 || ty < y0 || tx > x1 || ty > y1 ? null : tiles[(ty - y0) * across + tx - x0];
          const o = data ? ((py - ty * th) * tw + px - tx * tw) * 4 : 0;
          if (!data || !data[o + 3]) continue;
          r += data[o];
          g += data[o + 1];
          b += data[o + 2];
          n += 1;
        }
      if (!n) continue;
      const o = (row * width + col) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = 255;
    }
  return out;
}

/** Prüfung je Zelle, ob SWISSIMAGE dort im Flugjahr des Assets wirklich aufgenommen wurde. */
async function flownTest(ctx, image, grid, work, signal) {
  const { width, height } = grid;
  const at = gridTransform(grid, work, crsSync(2056), 16);
  const corners = [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]].map(([c, r]) => at(c, r));
  const [es, ns] = [corners.map(([e]) => e), corners.map(([, n]) => n)];
  let tiles;
  try {
    tiles = await flownTiles(ctx, image, [Math.min(...es), Math.min(...ns), Math.max(...es), Math.max(...ns)], signal);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new Error(t('swisstopo did not answer which SWISSIMAGE tiles were flown in {year}: try again later or untick SWISSIMAGE.', { year: image.made }), { cause: error });
  }
  const inTile = ({ box, ring }, e, n) => e >= box[0] && e < box[2] && n >= box[1] && n < box[3] && footprintContains(ring, e, n);
  // Nachbarzellen liegen fast immer in derselben Kachel.
  let last = null;
  return (col, row) => {
    const [e, n] = at(col, row);
    if (!last || !inTile(last, e, n)) last = tiles.find((tile) => inTile(tile, e, n)) ?? null;
    return Boolean(last);
  };
}

/** Bild eines Zeitpunkts: je Zelle das erste Asset mit Daten. */
export async function readEpochImage(ctx, epoch, grid, work, options) {
  let out = null;
  for (const item of epoch.items) {
    const image = await readImage(ctx, item, grid, work, options);
    if (!out) out = image;
    else for (let o = 3; o < out.length; o += 4) if (!out[o] && image[o]) out.set(image.subarray(o - 3, o + 1), o - 3);
    let holes = 0;
    for (let o = 3; o < out.length; o += 4) if (!out[o]) holes += 1;
    if (!holes) break;
  }
  return out;
}
