import * as Cesium from 'cesium';
import { cameraSnapshot, layerSnapshot, restoreLayers } from '../app/mapViewers.js';
import { crsFor, crsSync } from '../data/crsRegistry.js';
import { DRAWINGS_ID } from '../features/featureHub.js';
import { FEATURE_LAYERS_ID } from '../features/featureLayersLayer.js';
import { DSM_DIFF_LAYER_ID } from '../geoprocessing/dsmDiffLayer.js';
import { ANALYSIS_LAYER_ID } from '../gisTools/analysisLayer.js';
import { SCENE_KINDS } from '../gisTools/sceneKinds.js';
import { createTerrainFunction } from '../gisTools/rasterFunction.js';
import { createCogCache } from '../gisTools/rasterSources.js';
import { createPcSigner } from '../gisTools/stacApi.js';
import { IMPORTED_LAYERS_ID } from '../import/importedLayers.js';
import { openGroups, setOpenGroups } from '../ui/layerPanel/groupState.js';
import { removedLayers } from '../ui/layerPanel/removedLayers.js';

/**
 * @file Der ganze Zustand von Tell's Auge als Wert (`captureProject`) und
 * zurück (`restoreProject`), für "Projekt speichern unter" und "Projekt
 * öffnen" (projectTools.js).
 *
 * Temporäre Raster (DSM-DIFF, Analyse) kommen mit ihren Zellwerten mit,
 * dynamische Funktionen (Hillshade, Neigung) mit ihrem Rechenrezept, lokale
 * Dateien ganz und Online-Importe mit ihrer Adresse. Ids gelten nur für die
 * Sitzung; Verweise werden beim Öffnen auf die neuen umgeschrieben.
 * @module project/projectState
 */

const moduleOf = (dataManager, id) => dataManager.layers.get(id)?.module ?? null;
/** Layer mit Inhalt der Sitzung. */
const CONTENT_LAYERS = [DRAWINGS_ID, FEATURE_LAYERS_ID, DSM_DIFF_LAYER_ID, ANALYSIS_LAYER_ID, IMPORTED_LAYERS_ID];
/** Höchstens so lange (ms) auf das Einschalten der Layer warten; sie laden danach weiter. */
const LAYER_WAIT = 30_000;

/** Herkunft auflösen: Importe geben sie als (asynchrone) Funktion. */
async function resolveOrigin(origin) {
  if (typeof origin === 'function') return resolveOrigin(await origin());
  if (Array.isArray(origin)) return Promise.all(origin.map(resolveOrigin));
  return origin ?? null;
}

/** Eingeschaltete Layer; die Parameter der Ergebnisse stehen bei den Ergebnissen selbst. */
const cleanLayers = (layers) => layers.map(({ id, params }) => ({ id, params: CONTENT_LAYERS.includes(id) ? null : params }));

/** Linien (Höhenlinien) mit ihren Koordinaten in einem einzigen Array. */
export function packLines(lines) {
  // Netze (TIN) haben je Ecke eine Höhe, Höhenlinien nicht.
  const size = lines[0]?.coords[0]?.length === 3 ? 3 : 2;
  const xy = new Float64Array(size * lines.reduce((sum, line) => sum + line.coords.length, 0));
  let at = 0;
  const heads = lines.map(({ coords, ...head }) => {
    for (const point of coords) for (let k = 0; k < size; k += 1) xy[at++] = point[k];
    return { ...head, count: coords.length };
  });
  return { heads, xy, size };
}
export function unpackLines({ heads, xy, size = 2 }) {
  let at = 0;
  return heads.map(({ count, ...head }) => {
    const coords = [];
    for (let i = 0; i < count; i += 1, at += size) coords.push(Array.from(xy.subarray(at, at + size)));
    return { ...head, coords };
  });
}

/** Netz eines TIN: gleich lange Reihen, Verweise im Bereich. */
const checkTin = (tin) => {
  const faces = tin?.inside?.length;
  const nodes = tin?.x?.length;
  const good = faces > 0 && nodes > 2 && tin.y?.length === nodes && tin.z?.length === nodes && tin.tag?.length === faces && [tin.tri, tin.nbr, tin.edge].every((list) => list?.length === 3 * faces) && [tin.ox, tin.oy].every(Number.isFinite) && tin.unit > 0;
  if (!good || tin.tri.some((v) => v >= nodes) || tin.nbr.some((f) => f < -1 || f >= faces)) throw new Error('tin');
  return tin;
};

/** Lage eines 3D-Ergebnisses auf dem Globus (gisTools/splatLayer.js `placeModel`). */
const checkPlace = (place) => {
  if (place?.matrix?.length !== 16 || !place.matrix.every(Number.isFinite) || place.box?.length !== 6 || place.nodes?.length !== 1734) throw new Error('place');
  return place;
};

const checkGrid = (grid) => {
  if (!grid?.values || grid.values.length !== grid.width * grid.height || !(grid.res > 0)) throw new Error('grid');
  return grid;
};

/**
 * @param {object} app viewer, dataManager, shell (StyleManager), settings, basemap, map2d,
 *   mapViewers, clock, drawOrder, hub, annotations, files (geoFileImport), profiles, fetchImpl
 */
export async function captureProject(app) {
  const { viewer, dataManager, hub, annotations, files } = app;
  const imports = moduleOf(dataManager, IMPORTED_LAYERS_ID);
  const drawings = moduleOf(dataManager, DRAWINGS_ID);
  const diff = moduleOf(dataManager, DSM_DIFF_LAYER_ID);
  const analysis = moduleOf(dataManager, ANALYSIS_LAYER_ID);
  const colors = new Map((annotations.list?.() ?? []).map((mark) => [mark.id, mark.color]));
  const strip = ({ id, name, geometry, properties, style, hidden }) => ({ id, name, geometry, properties, style: style ?? null, hidden: Boolean(hidden) });

  const diffs = [];
  for (const { id } of diff?.getResults?.() ?? []) {
    const { grid, stats, a, b, mixed, origin, name, visible, opacity, symbology } = diff.getResultById(id);
    diffs.push({ grid, stats, a, b, mixed, origin: await resolveOrigin(origin), name, visible, opacity, symbology });
  }
  const results = [];
  for (const { id } of analysis?.getResults?.() ?? []) {
    // Ohne abgeleitete Werte (Schummerung, Lage in Grad).
    const { fn: _fn, shade: _shade, lonLat: _lonLat, box: _box, faceWidth: _faceWidth, cache: _cache, lines, origin, id: _id, created: _created, ...entry } = analysis.getResultById(id);
    results.push({ ...entry, origin: await resolveOrigin(origin), lines: lines ? packLines(lines) : null });
  }
  const map = app.map2d;
  const base = app.basemap?.getState?.() ?? null;
  return {
    created: new Date().toISOString(),
    settings: { ...app.settings.get() },
    camera: cameraSnapshot(viewer.camera),
    map2d: map?.active ? map.snapshot() : null,
    basemap: base ? { id: base.gallery.find((entry) => entry.selected)?.id ?? null, darkCanvas: base.darkCanvas, darkCanvasAuto: base.darkCanvasAuto } : null,
    // Anzeige (HUD, Schärfen, Panels …) im geprüften Format der Links.
    display: app.shell?.shareLinkManager?.viewHash?.() ?? null,
    clock: { live: app.clock.isLive(), time: app.clock.now() },
    drawOrder: app.drawOrder.snapshot(),
    openGroups: [...openGroups],
    removedLayers: removedLayers.list(),
    layers: cleanLayers(layerSnapshot(dataManager)),
    // Darstellung ausgeschalteter Schweizer Layer (z.B. Transparenz).
    idleParams: dataManager
      .getAll()
      .filter(({ id, enabled }) => !enabled && id.startsWith('ch-') && !CONTENT_LAYERS.includes(id))
      .map(({ id }) => ({ id, params: dataManager.getLayerParams?.(id) ?? null }))
      .filter(({ params }) => params),
    mapViewers: app.mapViewers?.snapshot?.((layers) => cleanLayers(layers)) ?? null,
    imports: imports?.projectEntries?.() ?? [],
    files: (files?.list?.() ?? []).map(({ id, name, visible }) => {
      const layer = hub.get(id);
      return {
        id,
        file: files.fileOf(id),
        name,
        // Der ausgeschaltete Layer "Importierte Layer" versteckt sie nur.
        visible: visible || Boolean(imports?.hidesFile?.(id)),
        options: layer ? hub.optionsOf(id) : null,
        edited: layer?.adopted ? { style: layer.style, fields: layer.fields ?? null, features: hub.featuresOf(id).map(strip) } : null,
      };
    }),
    drawings: {
      style: hub.get(DRAWINGS_ID).style,
      fields: hub.get(DRAWINGS_ID).fields ?? [],
      options: hub.optionsOf(DRAWINGS_ID),
      features: hub.featuresOf(DRAWINGS_ID).map((feature) => ({ ...strip(feature), hidden: Boolean(feature.hidden) && !drawings?.hidesMark?.(feature.id), color: colors.get(feature.id) ?? 'primary' })),
    },
    featureLayers: hub
      .layers()
      .filter((layer) => layer.kind === 'feature')
      .reverse()
      .map((layer) => ({ name: layer.name, geometry: layer.geometry ?? null, style: layer.style, fields: layer.fields ?? [], visible: Boolean(layer.on), options: hub.optionsOf(layer.id), features: hub.featuresOf(layer).map(strip) })),
    diffs,
    results,
    profiles: app.profiles?.snapshot?.() ?? [],
    recipes: app.recipes?.snapshot?.() ?? [],
  };
}

/** Ob es Inhalte gibt, die beim Öffnen eines Projekts verloren gehen. */
export function hasSessionContent({ dataManager, hub, files, profiles }) {
  return Boolean(
    hub.featuresOf(DRAWINGS_ID).length ||
      hub.layers().some((layer) => layer.kind === 'feature') ||
      files?.list?.().length ||
      profiles?.getProfiles?.().length ||
      [DSM_DIFF_LAYER_ID, ANALYSIS_LAYER_ID].some((id) => moduleOf(dataManager, id)?.getResults?.().length) ||
      moduleOf(dataManager, IMPORTED_LAYERS_ID)?.list?.().length,
  );
}

function clearSession({ dataManager, hub, annotations, files, profiles }) {
  profiles?.clear?.();
  for (const id of [DSM_DIFF_LAYER_ID, ANALYSIS_LAYER_ID]) {
    const module = moduleOf(dataManager, id);
    for (const entry of module?.getResults?.() ?? []) module.removeResult(entry.id);
  }
  const imports = moduleOf(dataManager, IMPORTED_LAYERS_ID);
  for (const entry of imports?.list?.() ?? []) imports.remove(entry.id);
  for (const { id } of files?.list?.() ?? []) files.remove(id);
  for (const layer of hub.layers()) if (layer.kind === 'feature') hub.removeLayer(layer.id);
  hub.clearSelection();
  for (const mark of annotations.list()) if (mark.manual === true) annotations.remove(mark.id);
  hub.setOptions(DRAWINGS_ID, { query: null, selectable: true, snappable: true, locked: false });
  hub.resetStyle(DRAWINGS_ID);
}

/**
 * Ein gelesenes Projekt herstellen; der bisherige Inhalt der Sitzung fällt weg.
 * Fehler einzelner Teile (z.B. eine Online-Datei ist nicht mehr da) brechen
 * nicht ab.
 * @returns {Promise<string[]>} Namen der Teile, die nicht herzustellen waren
 */
export async function restoreProject(app, state, { onProgress = () => {} } = {}) {
  const { viewer, dataManager, hub, annotations, files } = app;
  const failed = [];
  const attempt = async (name, run) => {
    try {
      return await run();
    } catch (error) {
      console.warn(`[Project] ${name} could not be restored:`, error);
      failed.push(name);
      return null;
    }
  };
  const list = (value) => (Array.isArray(value) ? value : []);
  const fresh = (features) => list(features).map((feature) => ({ ...feature, id: hub.newFeatureId() }));

  clearSession(app);
  await attempt('settings', () => app.settings.set(state.settings ?? {}));
  await attempt('display', () => app.shell?.shareLinkManager?.applyViewHash?.(state.display, (view) => app.shell.applyStartupDefaults(view)));
  await attempt('draw order', () => app.drawOrder.restore(state.drawOrder));
  await attempt('recipes', () => app.recipes?.restore?.(state.recipes));
  await attempt('clock', () => (state.clock?.live === false && Number.isFinite(state.clock.time) ? app.clock.seek(state.clock.time) : app.clock.goLive()));

  const imports = moduleOf(dataManager, IMPORTED_LAYERS_ID);
  const fetchImpl = (url, init) => (imports?.fetch ? imports.fetch(url, init) : app.fetchImpl(url, init));
  const signPc = createPcSigner(app.fetchImpl);
  /** Import-Id im Projekt → Import-Id jetzt. */
  const importIds = new Map();
  const rows = list(state.imports);
  for (const [i, saved] of rows.entries()) {
    onProgress(saved.name, i / rows.length);
    await attempt(saved.name, async () => {
      const sign = saved.stac?.provider?.id === 'planetary-computer' ? signPc(saved.stac.collection.id) : null;
      importIds.set(saved.id, await imports.restoreEntry(saved, { sign }));
    });
  }
  for (const saved of list(state.files))
    await attempt(saved.name, async () => {
      const [outcome] = await files.importFiles([saved.file], { fly: false });
      if (!outcome?.ok) throw new Error(outcome?.error || 'import');
      files.rename(outcome.id, saved.name);
      if (saved.edited) {
        hub.setStyle(outcome.id, saved.edited.style);
        hub.replaceFeatures(outcome.id, fresh(saved.edited.features), { fields: saved.edited.fields });
      }
      if (saved.options) hub.setOptions(outcome.id, saved.options);
      if (!saved.visible) files.setVisible(outcome.id, false);
    });
  await attempt('drawings', () => {
    hub.together(() => {
      hub.setStyle(DRAWINGS_ID, state.drawings?.style ?? {});
      for (const { id: _id, ...feature } of list(state.drawings?.features)) annotations.putManual(feature);
    });
    hub.replaceFeatures(DRAWINGS_ID, hub.featuresOf(DRAWINGS_ID), { fields: list(state.drawings?.fields) });
    if (state.drawings?.options) hub.setOptions(DRAWINGS_ID, state.drawings.options);
  });
  for (const saved of list(state.featureLayers))
    await attempt(saved.name, () => {
      const layer = hub.createLayer({ ...saved, features: fresh(saved.features) });
      if (saved.options) hub.setOptions(layer.id, saved.options);
      if (!saved.visible) hub.setLayerVisible(layer.id, false);
    });
  const diff = moduleOf(dataManager, DSM_DIFF_LAYER_ID);
  for (const { name, visible, opacity, symbology, ...saved } of list(state.diffs))
    await attempt(name, async () => {
      await crsFor(saved.grid?.epsg ?? 2056, { fetchImpl });
      checkGrid(saved.grid);
      const id = diff.addResult(saved, { name, visible, opacity });
      if (symbology && typeof symbology === 'object') diff.updateResult(id, { symbology });
    });
  const analysis = moduleOf(dataManager, ANALYSIS_LAYER_ID);
  const getCog = createCogCache(fetchImpl);
  for (const saved of list(state.results))
    await attempt(saved.name, async () => {
      const next = { ...saved, lines: saved.lines ? unpackLines(saved.lines) : null };
      await crsFor(saved.grid?.epsg ?? saved.epsg ?? 2056, { fetchImpl });
      if (saved.kind === 'grid') checkGrid(saved.grid);
      if (saved.kind === 'tin') checkTin(saved.tin);
      if (SCENE_KINDS[saved.kind]) {
        SCENE_KINDS[saved.kind].check(saved.model);
        checkPlace(saved.place);
      }
      if (saved.kind === 'function') {
        const { importId, layerId = null, href, params, clip, ring = null } = saved.recipe;
        const own = layerId ? dataManager.layers.get(layerId)?.module?.rasterSource?.() : importId ? imports.sourceOf(importIds.get(importId)) : null;
        if (!own && !href) throw new Error('source');
        const cog = own?.cog ?? (await getCog(href));
        next.fn = createTerrainFunction({ cog, crs: own?.crs ?? (cog.epsg ? await crsFor(cog.epsg, { fetchImpl }) : crsSync(2056)), fetchImpl: own?.fetchImpl ?? fetchImpl }, params, { clip, ring });
        next.recipe = { ...saved.recipe, importId: own?.id ?? null };
      }
      const { visible, opacity, ramp, invert, range, color, lineWidth, labels, labelSize } = saved;
      analysis.updateResult(analysis.addResult(next), { visible, opacity, ramp, invert, range, color, lineWidth, labels, labelSize });
    });
  await attempt('profiles', () => app.profiles?.restore?.(list(state.profiles)));

  // Kamera vor der Basemap: "swisstopo 3D" gilt nur mit der Schweiz im Bild.
  // Importe fliegen zu ihren Daten; dieser Flug endet hier.
  const { destination, orientation } = state.camera ?? {};
  await attempt('camera', () => {
    if (app.map2d?.active) app.map2d.leave();
    if (![destination?.x, destination?.y, destination?.z].every(Number.isFinite)) throw new Error('camera');
    viewer.trackedEntity = undefined;
    viewer.camera.cancelFlight?.();
    viewer.camera.setView({ destination: new Cesium.Cartesian3(destination.x, destination.y, destination.z), orientation });
  });
  await attempt('map viewers', () => app.mapViewers?.restore?.(state.mapViewers));

  // Layer mit Inhalt zuerst einschalten: schaltet das Projekt sie aus, merken
  // sie sich, was beim Einschalten wieder sichtbar wird.
  await Promise.race([
    attempt('layers', async () => {
      const filled = CONTENT_LAYERS.filter((id) => moduleOf(dataManager, id)?.showInTogglePanel);
      await Promise.all(filled.map((id) => dataManager.setEnabled(id, true, { origin: 'user' })));
      for (const { id, params } of list(state.idleParams)) if (dataManager.layers.has(id) && params) dataManager.setLayerParams(id, params, { origin: 'user' });
      await restoreLayers(dataManager, list(state.layers));
    }),
    new Promise((resolve) => setTimeout(resolve, LAYER_WAIT)),
  ]);
  setOpenGroups(list(state.openGroups));
  removedLayers.set(list(state.removedLayers));
  await attempt('basemap', () => restoreBasemap(app.basemap, state.basemap));
  if (state.map2d) await attempt('projection', async () => {
    if (!(await app.map2d?.restore?.(state.map2d))) throw new Error('projection');
  });
  viewer.scene?.requestRender?.();
  return failed;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Basemap wie gespeichert. Die Alpen-Regel (maps/basemapControl.js) wählt
 * nach einem Ortswechsel innert etwa einer Sekunde selbst; die gespeicherte
 * Wahl wird danach nochmals gesetzt.
 */
async function restoreBasemap(basemap, saved) {
  if (!basemap || !saved) return;
  if (basemap.getState().darkCanvas !== Boolean(saved.darkCanvas)) {
    if (saved.darkCanvas && saved.darkCanvasAuto) basemap.requestAutoDarkCanvas();
    else basemap.setDarkCanvas(Boolean(saved.darkCanvas));
  }
  if (!saved.id) return;
  const current = () => basemap.getState().gallery.find((entry) => entry.selected)?.id;
  for (let i = 0; i < 3; i += 1) {
    for (let k = 0; k < 20 && basemap.getState().busy; k += 1) await pause(250);
    if (current() !== saved.id) await basemap.select(saved.id);
    await pause(1300);
    if (current() === saved.id && !basemap.getState().busy) return;
  }
  throw new Error(`basemap ${saved.id}`);
}
