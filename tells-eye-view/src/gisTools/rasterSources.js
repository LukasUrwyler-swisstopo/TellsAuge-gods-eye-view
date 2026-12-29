import { formatNumber, t } from '../i18n/index.js';
import { openCog } from '../data/cogReader.js';
import { lv95ToWgs84, wgs84ToLv95 } from '../data/lv95.js';
import { assetYearLabel, assetsCovering } from '../geoprocessing/assets.js';
import {
  DIFF_RESOLUTIONS,
  alignedGrid,
  cogExtent,
  createRasterSampler,
  intersectBbox,
} from '../geoprocessing/dsmDiff.js';
import { keyholeRing } from '../features/geometry.js';
import { DSM_DIFF_LAYER_ID, gridBoundsWgs84 } from '../geoprocessing/dsmDiffLayer.js';
import { crsSync, transformBox, workCrsFor } from '../data/crsRegistry.js';
import { dateFromName } from '../data/dataDate.js';
import { gridFromBand } from '../data/cogBands.js';
import { gridAnchor } from '../data/rasterGrid.js';
import { alignGrid, convertRes, resampleGrid } from '../export/exportDialog.js';
import { chooseCogLevel } from '../layers/swissSpecialFlights/model.js';
import { boxVisible, rankByFocus } from '../geoprocessing/viewFocus.js';
import { isFourBandDop } from '../layers/swissSpecialFlights/rasterLayer.js';
import { ANALYSIS_LAYER_ID } from './analysisLayer.js';

/**
 * @file Gemeinsame Quellen der Raster-Funktionen (gisTools/): die
 * Höhenraster im Ausschnitt (DSM-Raster aller Spezialbefliegungen, wie bei
 * DSM-Differenz), die DSM-DIFF-Ergebnisse und die Raster-Ergebnisse der
 * Analyse; dazu ein LV95-Raster aus einem COG und die gezeichneten Flächen
 * (Werkzeug Zeichnen) in LV95.
 * @module gisTools/rasterSources
 */

/** Höchstens so viele Zellen je Rechnung (4 Byte je Zelle). */
export const MAX_TOOL_CELLS = 64_000_000;
/** Kantenlänge eines Blocks (Zellen) bei blockweiser Verarbeitung. */
export const BLOCK_CELLS = 4096;

/** Die feinste Zellgrösse ab `native` (m) mit höchstens `MAX_TOOL_CELLS` Zellen in `bbox`. */
export function toolResolution(bbox, native = 0.5, maxCells = MAX_TOOL_CELLS) {
  for (const res of DIFF_RESOLUTIONS) {
    if (res < native - 1e-9) continue;
    const grid = alignedGrid(bbox, res);
    if (grid.width * grid.height <= maxCells) return res;
  }
  return null;
}

/** Ausdehnung eines Rasters im Speicher in WGS 84. */
export function gridBboxWgs84(grid) {
  if (!grid.epsg || grid.epsg === 2056) return gridBoundsWgs84(grid);
  const crs = crsSync(grid.epsg);
  return crs ? transformBox([grid.originX, grid.originY - grid.height * grid.res, grid.originX + grid.width * grid.res, grid.originY], crs, crsSync(4326)) : null;
}

/**
 * Herkunft einer Werkzeug-Quelle für die Metadaten des Ergebnisses
 * (export/layerMetadata.js): Import, Spezialbefliegung oder früheres Ergebnis.
 */
export function sourceAbout(source) {
  if (!source) return {};
  if (source.kind === 'import') return source.source?.about ?? { source: source.name };
  if (source.kind === 'asset')
    return {
      source: `swisstopo · ${assetYearLabel(source.asset)}`,
      dataDate: dateFromName(source.asset.date) ?? dateFromName(source.asset.href),
      organisations: ['swisstopo'],
      licences: [t('OGD swisstopo: free use with attribution')],
      links: [{ name: t('File'), url: source.asset.href }],
    };
  return [{ source: source.name, dataDate: source.dataDate ?? null }, ...(source.origin ? [source.origin] : [])];
}

const touches = (a, b) => !a || !b || (a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]);

/**
 * Landesweite Höhenmodelle (immer zuoberst, auch wenn ihr Layer aus ist; Vorgabe von Lukas,
 * 2026-12-29), importierte und berechnete Raster: `front` im Rechteck `view` (Grad),
 * `unnamed` dort Werte ohne Hinweis auf Höhen, `back` ausserhalb. Ohne die Befliegungen, also sofort da.
 */
export function layerRasters({ view = null, area = null, dataManager, imports = null, include = 'heights' }) {
  const front = [];
  const back = [];
  const unnamed = [];
  const national = [];
  const place = (entry, bbox, list = front) => {
    const inside = area ? boxVisible(bbox, area) : touches(bbox, view);
    (inside ? list : back).push(inside ? { ...entry, bbox } : { ...entry, bbox, label: `${entry.label} · ${t('outside the map view')}` });
  };
  for (const item of imports?.list?.() ?? []) {
    if (item.kind !== 'cog') continue;
    const source = imports.sourceOf?.(item.id);
    if (!source?.cog) continue;
    const heights = source.product === 'dsmRaster';
    // Einbandige Werte ab 16 Bit ohne Hinweis auf Höhen: wählbar, aber benannt und zuletzt.
    const values = !heights && source.bands === 1 && source.cog.bits >= 16;
    if ((include === 'heights' && !heights && !values) || (include === 'images' && heights)) continue;
    // Name wie im Contents Pane, ohne Zusatz "Import" (Vorgabe von Lukas, 2026-12-27).
    const label = `${item.name}${include === 'heights' && values ? ` · ${t('values used as heights')}` : ''}`;
    const entry = { id: `import:${item.id}`, name: item.name, label, kind: 'import', source, heights, bands: source.bands, difference: false, dataDate: source.dataDate ?? null };
    place(entry, source.bbox, include === 'heights' && values ? unnamed : front);
  }
  if (include === 'heights')
    for (const [id, entry] of mosaicLayers(dataManager)) {
      const source = entry.module.rasterSource();
      place({ id: `layer:${id}`, name: source.name, label: source.name, kind: 'import', source, heights: true, bands: 1, difference: false, dataDate: source.dataDate, national: true, enabled: Boolean(dataManager.isEnabled?.(id)) }, source.bbox, national);
    }
  if (include !== 'images') {
    const diff = dataManager?.layers?.get(DSM_DIFF_LAYER_ID)?.module;
    for (const entry of diff?.getResults?.() ?? []) {
      const full = diff.getResultById?.(entry.id);
      if (full?.grid) place({ id: `diff:${entry.id}`, label: entry.name, name: entry.name, kind: 'grid', grid: full.grid, origin: full.origin ?? null, heights: false, bands: 1, difference: true }, gridBboxWgs84(full.grid));
    }
    const analysis = dataManager?.layers?.get(ANALYSIS_LAYER_ID)?.module;
    for (const entry of analysis?.getResults?.() ?? [])
      if (entry.kind === 'grid' && entry.grid)
        place({ id: `analysis:${entry.id}`, label: entry.name, name: entry.name, kind: 'grid', grid: entry.grid, origin: entry.origin ?? null, dataDate: entry.dataDate ?? null, heights: entry.ramp === 'terrain', bands: 1, difference: false }, gridBboxWgs84(entry.grid));
  }
  // Das Nächste zur Bildmitte zuerst, dort das Neuste; Importe vor den Ergebnissen.
  const rank = (list) => rankByFocus(list, area, (entry) => ({ box: entry.bbox, time: Date.parse(entry.dataDate?.start ?? '') }));
  const own = (entry) => entry.kind === 'import';
  return { front: [...national, ...rank(front.filter(own)), ...rank(front.filter((entry) => !own(entry)))], unnamed: rank(unnamed), back };
}

/**
 * Layer, die selbst ein landesweites Höhenraster sind (layers/swissHeights):
 * swissSURFACE3D vor swissALTI3D, wie von Lukas genannt.
 */
const mosaicLayers = (dataManager) => [...(dataManager?.layers ?? [])].filter(([, entry]) => typeof entry?.module?.rasterSource === 'function').reverse();

/**
 * Der vorgewählte Eintrag einer Liste: ein eigenes importiertes Raster im
 * Ausschnitt, sonst der oberste.
 */
export const defaultSource = (list) => list.find((entry) => entry.id.startsWith('import:') && entry.heights) ?? list[0] ?? null;

/**
 * Meldet, wenn Importe oder Ergebnisse dazukommen, wegfallen oder umbenannt
 * werden (offene Werkzeuge lesen ihre Liste neu).
 * @param {object} imports Modul mit `list` (Importe) oder `getResults` (Ergebnisse) und `subscribe`
 */
export function onImportsChange(imports, listener) {
  const key = () => (imports?.list?.() ?? imports?.getResults?.() ?? []).map((item) => `${item.id}:${item.visible}:${item.name}`).join('|');
  let before = key();
  const off = imports?.subscribe?.(() => {
    const now = key();
    if (now === before) return;
    before = now;
    listener();
  });
  return () => off?.();
}

/**
 * Die wählbaren Raster: zuerst swissSURFACE3D und swissALTI3D, dann
 * importierte und temporäre Layer im Kartenausschnitt (Importe vor den Ergebnissen), dann die Spezialbefliegungen
 * im Gebiet, je das Nächste zur Bildmitte und dort das Neuste zuerst; mit
 * `onlyInView: false` zuletzt eigene Layer ausserhalb des Ausschnitts.
 * Ids: `layer:<id>`, `import:<id>`, `diff:<id>`, `analysis:<id>`, `asset:<id>`.
 * @param {{index: object, area: object, dataManager: object, imports?: object, fetchImpl?: Function, include?: 'heights'|'images'|'all'}} options
 *   `include`: nur Höhenraster (Vorgabe), nur Bilder (mehrere Bänder) oder alles.
 */
export async function rasterSources({ index, area, dataManager, imports = null, fetchImpl, include = 'heights', onlyInView = false }) {
  const { front, unnamed, back } = layerRasters({ area, dataManager, imports, include });
  const flights = [];
  const sources = flights;
  if (area?.wgs84 && include !== 'images') {
    let assets = [];
    try {
      // Das Verzeichnis der Befliegungen erst einlesen, wenn noch keine Ebene es tat.
      await index.ensure?.();
      assets = await assetsCovering(index.entries(), area, ['dsmRaster'], { fetchImpl });
    } catch (error) {
      console.warn('[GIS] DSM list failed:', error);
    }
    for (const asset of assets)
      sources.push({ id: `asset:${asset.id}`, label: `DSM · ${assetYearLabel(asset)}`, kind: 'asset', asset, heights: true, bands: 1, difference: false });
  }
  // Bilder der Spezialbefliegungen (DOP, Quick-DOP) für Spektralindex & Co.:
  // die RGBN-Mosaike mit NIR als Band 4, sonst RGB.
  if (area?.wgs84 && include !== 'heights') {
    let images = [];
    try {
      await index.ensure?.();
      images = await assetsCovering(index.entries(), area, ['dop', 'qdop'], { fetchImpl });
    } catch (error) {
      console.warn('[GIS] DOP list failed:', error);
    }
    for (const asset of images)
      sources.push({
        id: `asset:${asset.id}`,
        label: `${asset.product === 'qdop' ? 'Quick-DOP' : 'DOP'} · ${assetYearLabel(asset)}${isFourBandDop(asset.href) ? ' · RGBN' : ''}`,
        kind: 'asset',
        asset,
        heights: false,
        bands: isFourBandDop(asset.href) ? 4 : 3,
        difference: false,
      });
  }
  // `onlyInView`: nur, was im Kartenausschnitt sichtbar oder angeschnitten ist.
  return [...front, ...flights, ...unnamed, ...(onlyInView ? [] : back)];
}

/** Die von Hand gewählte Quelle, falls es sie noch gibt; ausserhalb des Bilds kommt sie ans Ende der Liste. */
function keepPicked(ctx, state, before) {
  const id = state.picked?.source;
  if (!id) return null;
  if (state.sources.some((entry) => entry.id === id)) return id;
  let kept = before.find((entry) => entry.id === id && entry.kind === 'asset');
  if (kept && !kept.outside) kept = { ...kept, outside: true, label: `${kept.label} · ${t('outside the map view')}` };
  kept ??= layerRasters({ area: ctx.area(), dataManager: ctx.dataManager, imports: ctx.imports }).back.find((entry) => entry.id === id);
  if (!kept) return null;
  state.sources = [...state.sources, kept];
  return id;
}

/**
 * Die Quellenliste eines offenen Werkzeugs erneuern (`sources`, `sourceId`,
 * `loading` in seinem Zustand): eigene Layer sofort, die Befliegungen, sobald
 * ihr Verzeichnis gelesen ist. Überholte Antworten verfallen.
 * @param {() => object|null} getState Zustand, null = Werkzeug zu
 * @returns {Promise<boolean>} ob die Liste gilt
 */
export async function refreshToolSources(ctx, getState, present) {
  const state = getState();
  if (!state) return false;
  const area = ctx.area();
  const token = (state.sourcesToken = {});
  const before = state.sources;
  const { front, unnamed } = layerRasters({ area, dataManager: ctx.dataManager, imports: ctx.imports });
  state.loading = true;
  state.sources = [...front, ...state.sources.filter((entry) => entry.kind === 'asset'), ...unnamed];
  if (!state.picked?.source || !state.sources.some((entry) => entry.id === state.sourceId)) state.sourceId = keepPicked(ctx, state, before) ?? defaultSource(state.sources)?.id ?? null;
  present();
  const sources = await rasterSources({ index: ctx.index, area, dataManager: ctx.dataManager, imports: ctx.imports, fetchImpl: ctx.fetchImpl, onlyInView: true });
  if (getState() !== state || state.sourcesToken !== token) return false;
  state.sources = sources;
  state.loading = false;
  // Von Hand gewählt: bleibt, auch wenn die Karte weiterzieht; sonst der erste Eintrag.
  state.sourceId = keepPicked(ctx, state, before) ?? defaultSource(sources)?.id ?? null;
  present();
  return true;
}

/**
 * Das Gebiet eines Werkzeugs im Rechensystem: Kartenausschnitt oder eine
 * gezeichnete Fläche; LV95 in der Schweiz, sonst UTM (crsRegistry.workCrsFor).
 * @returns {{work: object, bbox: number[], ring: number[][]|null, wgs84: number[], name?: string}|null}
 */
export function toolArea(ctx, areaId = 'view', { work: system = null } = {}) {
  const marks = ctx.annotations?.list?.() || [];
  const drawnWgs = areaId && areaId !== 'view' ? drawnAreas(marks, undefined, (lon, lat) => [lon, lat]).find((entry) => entry.id === areaId) : null;
  const view = ctx.area();
  let wgs84 = view?.wgs84 ?? null;
  if (drawnWgs) {
    const lons = drawnWgs.ring.map((p) => p[0]);
    const lats = drawnWgs.ring.map((p) => p[1]);
    wgs84 = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
  }
  if (!wgs84) return null;
  const work = system ?? workCrsFor(wgs84);
  const ring = drawnWgs ? drawnWgs.ring.map(([lon, lat]) => work.forward(lon, lat)) : null;
  let bbox;
  if (ring) {
    const xs = ring.map((p) => p[0]);
    const ys = ring.map((p) => p[1]);
    bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  } else bbox = work.epsg === 2056 && view?.lv95 ? view.lv95 : transformBox(wgs84, crsSync(4326), work);
  return { work, bbox, ring, wgs84, name: drawnWgs?.name };
}

/** Natürliche Zellgrösse einer Quelle in Metern (Importe in Grad umgerechnet). */
export async function nativeResOf(ctx, source) {
  if (source.kind === 'grid') return source.grid.res;
  if (source.kind === 'asset') return (await ctx.getCog(source.asset.href)).pixelSize;
  const { cog, crs, bbox } = source.source;
  return crs.geographic ? convertRes(cog.pixelSize, crs, crsSync(2056), (bbox[1] + bbox[3]) / 2) : cog.pixelSize;
}

/**
 * Zellgrösse ab `native` (m) mit höchstens `maxCells` Zellen: die Stufen von
 * DSM-Differenz, darüber Vielfache der natürlichen Grösse.
 */
export function pickResolution(bbox, native, maxCells = MAX_TOOL_CELLS) {
  const steps = [...DIFF_RESOLUTIONS.filter((res) => res >= native - 1e-9), ...[1, 2, 4, 8, 16, 32, 64].map((k) => native * k)].sort((a, b) => a - b);
  for (const res of steps) {
    const grid = alignedGrid(bbox, res);
    if (grid.width * grid.height <= maxCells) return res;
  }
  return null;
}

/**
 * Wählbare Zellgrössen ab der Eingangsauflösung `native` (m): sie selbst,
 * die Stufen von DSM-Differenz darüber und Vielfache. Kleiner als der
 * Eingang geht nicht (es gäbe keine neuen Werte).
 */
export function resolutionChoices(native) {
  const steps = new Set([native, ...DIFF_RESOLUTIONS.filter((res) => res > native + 1e-9), ...[2, 5, 10, 20, 50].map((k) => native * k)]);
  return [...steps].filter((res) => res >= native - 1e-9).sort((a, b) => a - b).slice(0, 10);
}

/** Zellecke, an der das Zielgitter ausgerichtet wird (Gitter des Eingangs, wenn möglich). */
export async function sourceAnchor(ctx, source, work, res) {
  if (source.kind === 'grid') return gridAnchor(source.grid, source.grid.res, res, (source.grid.epsg || 2056) === work.epsg);
  if (source.kind === 'asset') {
    const cog = await ctx.getCog(source.asset.href);
    return gridAnchor(cog, cog.pixelSize, res, work.epsg === 2056);
  }
  const { cog, crs } = source.source;
  return gridAnchor(cog, cog.pixelSize, res, crs.epsg === work.epsg);
}

/**
 * Wie `sourceAnchor`, aber für Quellwerte (`native`) in gröberem Gitter: Enthält
 * eine Übersichtsstufe die Quellzellen unverändert, liegen die Zellmitten genau
 * auf diesen (cogBands.js `nestedLevel`). Dann genügt die kleine Stufe.
 */
export async function nativeAnchor(ctx, source, work, res) {
  const { cog, crs } = source.source ?? {};
  if (!cog?.nestedLevels || crs.epsg !== work.epsg || res <= cog.pixelSize) return sourceAnchor(ctx, source, work, res);
  const shift = (cog.pixelSize - res) / 2;
  return [cog.originX + shift, cog.originY - shift];
}

/**
 * Ein Gebiet blockweise in voller Auflösung: je Block (höchstens
 * `BLOCK_CELLS` × `BLOCK_CELLS` Zellen, mit `overlap` Zellen Rand) das Raster
 * der Quelle an `onBlock(grid)` – für beliebig grosse Gebiete.
 */
export async function forEachBlock(ctx, source, area, res, onBlock, { overlap = 0, shareEdge = false, signal, onProgress = () => {} } = {}) {
  // `shareEdge`: Nachbarblöcke teilen die letzte Zeile/Spalte (Höhenlinien ohne Lücke und ohne Doppel).
  const tail = shareEdge ? 1 : overlap;
  const whole = alignGrid(area.bbox, res, area.anchor ?? (await sourceAnchor(ctx, source, area.work, res)));
  const cols = Math.ceil(whole.width / BLOCK_CELLS);
  const rows = Math.ceil(whole.height / BLOCK_CELLS);
  let done = 0;
  for (let by = 0; by < rows; by += 1)
    for (let bx = 0; bx < cols; bx += 1) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const c0 = Math.max(0, bx * BLOCK_CELLS - overlap);
      const r0 = Math.max(0, by * BLOCK_CELLS - overlap);
      const c1 = Math.min(whole.width, (bx + 1) * BLOCK_CELLS + tail);
      const r1 = Math.min(whole.height, (by + 1) * BLOCK_CELLS + tail);
      const block = { originX: whole.originX + c0 * res, originY: whole.originY - r0 * res, width: c1 - c0, height: r1 - r0, res };
      let grid = null;
      try {
        grid = await loadSourceGrid(ctx, source, area, { grid: block, signal });
      } catch (error) {
        if (error?.code !== 'no-data') throw error;
      }
      if (grid) await onBlock(grid);
      done += 1;
      onProgress(done / (cols * rows));
    }
}

/**
 * Ein Band einer Quelle als Raster im Rechensystem `area.work`.
 * @param {object} ctx Werkzeug-Kontext (getCog, fetchImpl)
 * @param {object} source aus `rasterSources`
 * @param {{work: object, bbox: number[]}} area aus `toolArea`
 * @param {{res?: number, band?: number, signal?: AbortSignal, onProgress?: Function}} [options]
 */
export async function loadSourceGrid(ctx, source, area, options = {}) {
  return maskGrid(await readSourceGrid(ctx, source, area, options), area);
}

/** Zellen ausserhalb der Maske (`area.maskRing`) und des gültigen Bereichs (`area.valid`) werden NoData. */
export function maskGrid(grid, { valid = null, maskRing = null }) {
  const { values, width, height, originX, originY, res } = grid;
  if (valid) for (let i = 0; i < values.length; i += 1) if (values[i] < valid[0] || values[i] > valid[1]) values[i] = Number.NaN;
  if (maskRing)
    for (let row = 0; row < height; row += 1) {
      const inside = rowMask(maskRing, originY - (row + 0.5) * res);
      for (let col = 0; col < width; col += 1) if (!inside(originX + (col + 0.5) * res)) values[row * width + col] = Number.NaN;
    }
  return grid;
}

/** Ob x auf der Zeile y im Ring liegt (Schnittpunkte einmal je Zeile). */
export function rowMask(ring, y) {
  const cuts = [];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y) cuts.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
  }
  cuts.sort((a, b) => a - b);
  return (x) => {
    let n = 0;
    while (n < cuts.length && cuts[n] <= x) n += 1;
    return n % 2 === 1;
  };
}

async function readSourceGrid(ctx, source, area, { res = null, band = 0, signal, onProgress = () => {}, grid: fixed = null, edge = 'nearest', native: exact = false } = {}) {
  const { work, bbox } = area;
  // `native`: Quellwerte ohne Rechnen (cogBands.js gridFromBand).
  const resampling = exact ? 'nearest' : (area.resampling ?? 'bilinear');
  if (source.kind === 'grid') {
    const grid = source.grid;
    const epsg = grid.epsg || 2056;
    // Festes Gitter (zwei Quellen Zelle für Zelle, z.B. Spektralindex): umrechnen.
    if (fixed) return { ...fixed, epsg: work.epsg, values: resampleGrid(grid, crsSync(epsg), fixed, work, resampling) };
    if (epsg === work.epsg) {
      const cut = cropGrid(grid, bbox);
      if (!cut) throw new Error(t('The raster has no data in this area.'));
      return { ...cut, epsg };
    }
    const target = alignGrid(bbox, res || grid.res);
    return { ...target, epsg: work.epsg, values: resampleGrid(grid, crsSync(epsg), target, work, resampling) };
  }
  const native = fixed ? fixed.res : await nativeResOf(ctx, source);
  const cell = fixed?.res || res || pickResolution(bbox, native);
  if (!cell) throw new Error(t('The area is too large: zoom in or draw a smaller area.'));
  if (source.kind === 'asset' && work.epsg === 2056 && !fixed && resampling === 'bilinear') {
    const cog = await ctx.getCog(source.asset.href);
    return { ...(await gridFromCog(cog, bbox, cell, { fetchImpl: ctx.fetchImpl, signal, onProgress })), epsg: 2056 };
  }
  const input = source.kind === 'asset' ? { cog: await ctx.getCog(source.asset.href), crs: crsSync(2056), band } : { cog: source.source.cog, crs: source.source.crs, band };
  // Höhenraster: nicht deklarierte NoData-Werte (z.B. −3.4e38) zählen nicht als Höhe.
  const heights = source.kind === 'asset' ? source.asset.product === 'dsmRaster' : Boolean(source.heights);
  try {
    return await gridFromBand(input, work, bbox, cell, { fetchImpl: source.source?.fetchImpl || ctx.fetchImpl, signal, onProgress, maxCells: MAX_TOOL_CELLS, grid: fixed, edge, resampling, heights, native: exact });
  } catch (error) {
    if (error?.code === 'no-data') throw Object.assign(new Error(t('The raster has no data in this area.')), { code: 'no-data' });
    if (error?.code === 'too-large') throw new Error(t('The area is too large: zoom in or draw a smaller area.'));
    throw error;
  }
}

/**
 * Ein LV95-Raster aus einem COG im Rechteck `bbox` mit Zellgrösse `res`
 * (bilinear an den Zellmitten; Lücken bleiben NaN).
 * @param {object} cog geöffnetes COG (data/cogReader.js)
 * @returns {Promise<{originX, originY, width, height, res, values: Float32Array}>}
 */
export async function gridFromCog(cog, bbox, res, { fetchImpl, signal, onProgress = () => {} } = {}) {
  const box = intersectBbox(cogExtent(cog), bbox);
  if (!box) throw new Error(t('The raster has no data in this area.'));
  const grid = alignedGrid(box, res, gridAnchor(cog, cog.pixelSize, res));
  if (!grid.width || !grid.height) throw new Error(t('The area is smaller than one cell.'));
  if (grid.width * grid.height > MAX_TOOL_CELLS) throw new Error(t('The area is too large for this cell size.'));
  const level = chooseCogLevel(
    cog.levels.map((entry) => ({ pixelSize: entry.pixelSize })),
    res,
  );
  const sampler = createRasterSampler(cog, level, { fetchImpl, signal, edge: 'nan' });
  const gridBox = [grid.originX, grid.originY - grid.height * res, grid.originX + grid.width * res, grid.originY];
  await sampler.prefetch(gridBox, (done, total) => onProgress(0.8 * (done / Math.max(1, total))));
  const values = new Float32Array(grid.width * grid.height);
  for (let row = 0; row < grid.height; row += 1) {
    const north = grid.originY - (row + 0.5) * res;
    for (let col = 0; col < grid.width; col += 1) values[row * grid.width + col] = sampler.sample(grid.originX + (col + 0.5) * res, north);
    if (row % 256 === 255) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      onProgress(0.8 + 0.2 * (row / grid.height));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  return { ...grid, values };
}

/** COG-Köpfe einer Sitzung (href → Promise), einmal gelesen. */
export function createCogCache(fetchImpl) {
  const cogs = new Map();
  return (href) => {
    if (!cogs.has(href))
      cogs.set(
        href,
        openCog(href, { fetchImpl }).catch((error) => {
          cogs.delete(href);
          throw error;
        }),
      );
    return cogs.get(href);
  };
}

/** Ausschnitt eines Rasters im Speicher (für Höhenlinien in einem Teil). */
export function cropGrid(grid, bbox) {
  const col0 = Math.max(0, Math.floor((bbox[0] - grid.originX) / grid.res));
  const col1 = Math.min(grid.width, Math.ceil((bbox[2] - grid.originX) / grid.res));
  const row0 = Math.max(0, Math.floor((grid.originY - bbox[3]) / grid.res));
  const row1 = Math.min(grid.height, Math.ceil((grid.originY - bbox[1]) / grid.res));
  if (col1 <= col0 || row1 <= row0) return null;
  const width = col1 - col0;
  const height = row1 - row0;
  const values = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1)
    values.set(grid.values.subarray((row0 + row) * grid.width + col0, (row0 + row) * grid.width + col1), row * width);
  return {
    originX: grid.originX + col0 * grid.res,
    originY: grid.originY - row0 * grid.res,
    width,
    height,
    res: grid.res,
    values,
  };
}

/**
 * Die gezeichneten Flächen (Werkzeug Zeichnen) mit ihrem Ring in LV95.
 * @param {object[]} marks `annotations.list()`
 * @returns {Array<{id: string, name: string, ring: number[][]}>}
 */
export function drawnAreas(marks, fallbackName = (index) => `${t('Polygon')} ${index}`, project = (lon, lat) => wgs84ToLv95(lon, lat).slice(0, 2)) {
  const areas = [];
  for (const mark of Array.isArray(marks) ? marks : []) {
    if (mark?.manual !== true || mark.type !== 'area') continue;
    // Löcher und mehrere Teile (Edit Features) als ein Ring mit Schlitzen.
    const parts = Array.isArray(mark.polygons) ? mark.polygons.filter((rings) => rings?.[0]?.length > 2) : [];
    const points = parts.length > 1 || parts[0]?.length > 1 ? keyholeRing(parts) : (parts[0]?.[0] ?? mark.ring);
    if (!Array.isArray(points) || points.length < 3) continue;
    const ring = points
      .map((point) => (Array.isArray(point) ? point : [point?.lon, point?.lat]))
      .filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat))
      .map(([lon, lat]) => project(lon, lat));
    if (ring.length >= 3) areas.push({ id: mark.id, name: mark.name || fallbackName(areas.length + 1), ring });
  }
  return areas;
}

/** LV95-Rechteck → WGS 84 [W, S, O, N], umschliessend (Flächen, Ergebnisse). */
export function lv95BoxToWgs84ForAreas([e0, n0, e1, n1]) {
  const corners = [[e0, n0], [e1, n0], [e0, n1], [e1, n1]].map(([e, n]) => lv95ToWgs84(e, n));
  return [Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1]))];
}

/** Kurzer Text einer Fläche in m² bzw. km². */
export function areaText(m2) {
  return m2 >= 1e6
    ? `${formatNumber(m2 / 1e6, { maximumFractionDigits: 3 })} km²`
    : `${formatNumber(Math.round(m2))} m²`;
}
