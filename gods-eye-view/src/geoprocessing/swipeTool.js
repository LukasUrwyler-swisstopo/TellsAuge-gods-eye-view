import * as Cesium from 'cesium';
import { onLocaleChange, t } from '../i18n/index.js';
import { sharedSpecialFlightIndex } from '../layers/swissSpecialFlights/flightIndex.js';
import { fetchAssetInfo } from '../layers/swissSpecialFlights/itemInfo.js';
import { SPECIAL_FLIGHT_LAYERS } from '../layers/swissSpecialFlights/model.js';
import { createSingleFlightImageryLayer } from '../layers/swissSpecialFlights/rasterLayer.js';
import { SWISSTOPO_OVERLAYS, SWISSTOPO_WMTS_BOUNDS, swisstopoTileUrl } from '../data/swisstopoOverlays.js';
import { SWISS_IMAGERY_RANK, addRankedImageryLayer } from '../data/swissImageryOrder.js';
import { createImagerySplit } from '../ui/imagerySplit.js';
import { layerRasters, onImportsChange } from '../gisTools/rasterSources.js';
import { ANALYSIS_LAYER_ID } from '../gisTools/analysisLayer.js';
import { IMPORTED_LAYERS_ID } from '../import/importedLayers.js';
import { DSM_DIFF_LAYER_ID } from './dsmDiffLayer.js';
import { assetYearLabel, assetsCovering, viewExtent } from './assets.js';

/**
 * @file Werkzeug "Swipe" (Ribbon ▸ Geoverarbeitung): zwei Bilder links und
 * rechts einer verschiebbaren Linie vergleichen, wie "Swipe" in ArcGIS Pro.
 *
 * Wählbar sind das aktuelle SWISSIMAGE, "nur Basemap", importierte Raster und
 * Raster-Ergebnisse (Temporäre Layer) im Kartenausschnitt und die Assets der
 * Spezialbefliegungs-Layer, die im Contents Pane eingeschaltet sind
 * (DSM-Hillshade, DSM-Raster, DOP, Quick-DOP je GLAMOS bzw. Rapid Mapping):
 * alle Jahre, sofern der Footprint den Kartenausschnitt auch nur teilweise
 * schneidet. Die Liste folgt der Karte und dem Ein- und Ausschalten der
 * Layer. Die Seiten nutzen `ImageryLayer.splitDirection` und
 * `scene.splitPosition` (CesiumJS); das wirkt auf dem Globus, deshalb gilt
 * während des Vergleichs swisstopo 3D (Basemap-Automatik).
 * @module geoprocessing/swipeTool
 */

const NONE = 'none';
const SWISSIMAGE = 'swissimage';
/** Rasterprodukte, die sich als Bild vergleichen lassen (Reihenfolge der Liste). */
const SWIPE_PRODUCTS = Object.freeze(['hillshade', 'dsmRaster', 'dop', 'qdop']);
const ORTHO = new Set(['dop', 'qdop']);

function swissimageLayer() {
  const overlay = SWISSTOPO_OVERLAYS.find((entry) => entry.id === 'ch-swissimage');
  return new Cesium.ImageryLayer(
    new Cesium.UrlTemplateImageryProvider({
      url: swisstopoTileUrl(overlay, null),
      credit: '© swisstopo',
      maximumLevel: overlay.maximumLevel,
      rectangle: Cesium.Rectangle.fromDegrees(
        SWISSTOPO_WMTS_BOUNDS.west,
        SWISSTOPO_WMTS_BOUNDS.south,
        SWISSTOPO_WMTS_BOUNDS.east,
        SWISSTOPO_WMTS_BOUNDS.north,
      ),
    }),
  );
}

export function initSwipeTool({
  viewer,
  basemap = null,
  dataManager = null,
  publish,
  connect,
  index = sharedSpecialFlightIndex(),
  fetchImpl = (...args) => globalThis.fetch(...args),
}) {
  let destroyed = false;
  let state = null;
  let split = null;
  let offMove = null;
  let offIndex = null;
  let offLayers = null;
  let listedFrom = null;
  let listToken = 0;
  const layers = [];
  const infos = new Map();

  let offImports = null;
  const imports = () => dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module ?? null;
  /** Importierte Raster und Raster-Ergebnisse im Ausschnitt; eine gewählte Seite bleibt auch ausserhalb. */
  function ownRasters() {
    const { front, unnamed, back } = layerRasters({ view: viewExtent(viewer)?.wgs84 ?? null, dataManager, imports: imports(), include: 'all' });
    const chosen = back.filter(({ id }) => id === state?.left || id === state?.right);
    // Dynamische Funktionen (Hillshade, Neigung) haben kein Raster im Speicher.
    const analysis = dataManager?.layers?.get(ANALYSIS_LAYER_ID)?.module;
    const functions = (analysis?.getResults?.() ?? []).filter((entry) => entry.kind === 'function').map((entry) => ({ id: `analysis:${entry.id}`, label: `${t('Result')} · ${entry.name}` }));
    return [...front, ...unnamed, ...chosen, ...functions].map(({ id, label }) => ({ id, label }));
  }
  /** Der Bildlayer eines eigenen Rasters: `import:`, `diff:` oder `analysis:`. */
  function ownLayer(id) {
    const [kind, key] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    const module = { import: imports(), diff: dataManager?.layers?.get(DSM_DIFF_LAYER_ID)?.module, analysis: dataManager?.layers?.get(ANALYSIS_LAYER_ID)?.module }[kind];
    return module?.imageryFor?.(key) ?? null;
  }

  const optionLabel = (id) => {
    if (id === NONE) return t('Basemap only');
    if (id === SWISSIMAGE) return t('SWISSIMAGE (current)');
    const own = state?.own.find((entry) => entry.id === id);
    if (own) return own.label;
    const asset = state?.assets.find((entry) => entry.id === id);
    return asset ? `${asset.productLabel} · ${assetYearLabel(asset, infos.get(asset.flightId)?.Area)}` : id;
  };

  const isOn = (id) => {
    try {
      return dataManager?.isEnabled?.(id) === true;
    } catch {
      return false;
    }
  };
  /** Die eingeschalteten Spezialbefliegungs-Layer mit Bildern (Contents Pane). */
  const activeLayers = () =>
    SPECIAL_FLIGHT_LAYERS.filter((layer) => SWIPE_PRODUCTS.includes(layer.product) && isOn(layer.id));
  const layerActive = (asset, active) =>
    active.some((layer) => layer.group === asset.group && layer.product === asset.product);
  const swipeLayerIds = new Set(
    SPECIAL_FLIGHT_LAYERS.filter((layer) => SWIPE_PRODUCTS.includes(layer.product)).map((layer) => layer.id),
  );

  function present() {
    if (destroyed) return;
    if (!state) {
      publish(null);
      return;
    }
    const options = [NONE, SWISSIMAGE, ...state.own.map(({ id }) => id), ...state.assets.map((asset) => asset.id)].map((id) => ({
      id,
      label: optionLabel(id),
    }));
    publish({
      open: true,
      loading: state.loading,
      options,
      left: state.left,
      right: state.right,
      active: Boolean(split),
      message: state.message,
    });
  }

  function layerFor(id) {
    if (id === NONE) return null;
    if (id === SWISSIMAGE) return swissimageLayer();
    if (state.own.some((entry) => entry.id === id)) return ownLayer(id);
    const asset = state.assets.find((entry) => entry.id === id);
    if (!asset) return null;
    const flight = index.entries().find((entry) => entry.id === asset.flightId);
    const descriptor =
      SPECIAL_FLIGHT_LAYERS.find((entry) => entry.group === asset.group && entry.product === asset.product) ||
      SPECIAL_FLIGHT_LAYERS.find((entry) => entry.product === asset.product);
    return flight && descriptor
      ? createSingleFlightImageryLayer(descriptor, flight, { fetchImpl })
      : null;
  }

  function clearLayers() {
    const collection = viewer.imageryLayers;
    for (const layer of layers.splice(0))
      if (collection && !collection.isDestroyed?.() && collection.contains(layer)) collection.remove(layer, true);
    split?.destroy();
    split = null;
    viewer.scene.requestRender?.();
  }

  function apply() {
    clearLayers();
    if (!state || (state.left === NONE && state.right === NONE)) {
      present();
      return;
    }
    // Der Vergleich braucht den Globus (swisstopo 3D).
    basemap?.requestAutoSwiss?.('swipe');
    const collection = viewer.imageryLayers;
    for (const [id, direction] of [
      [state.left, Cesium.SplitDirection.LEFT],
      [state.right, Cesium.SplitDirection.RIGHT],
    ]) {
      const layer = layerFor(id);
      if (!layer) continue;
      layer.splitDirection = direction;
      // Der Vergleich liegt über allen Ebenen der Liste.
      addRankedImageryLayer(collection, layer, SWISS_IMAGERY_RANK.tool);
      layers.push(layer);
    }
    split = createImagerySplit({
      scene: viewer.scene,
      initialValue: 0.5,
      id: 'gev-swipe-line',
      handleClass: 'gev-swipe-handle',
      cssTarget: document.documentElement,
      cssProperty: '--gev-swipe',
      beforeLabel: () => optionLabel(state?.left ?? NONE),
      afterLabel: () => optionLabel(state?.right ?? NONE),
      ariaLabel: t('Swipe divider'),
      formatValueText: (left, right) => t('Left {left} percent, right {right} percent', { left, right }),
      getViewportWidth: () =>
        Number(viewer?.scene?.canvas?.clientWidth) || Number(document.documentElement?.clientWidth) || 0,
      requestRender: () => viewer.scene.requestRender?.(),
    });
    present();
  }

  async function open() {
    if (state) {
      present();
      return;
    }
    // `chosen`: die Seiten sind gesetzt (Vorgabe oder Wahl); danach ändert
    // die Liste sie nur noch, wenn ein gewähltes Asset wegfällt.
    state = { loading: true, assets: [], own: [], left: NONE, right: SWISSIMAGE, message: '', chosen: false };
    present();
    // Die Liste folgt dem Kartenausschnitt, dem Verzeichnis und den Layern
    // im Contents Pane – auch schon, während das Verzeichnis noch lädt.
    offMove?.();
    offMove = viewer.camera.moveEnd.addEventListener(() => void refreshList());
    offIndex?.();
    offIndex =
      index.subscribe?.(() => {
        if (state && index.entries() !== listedFrom) void refreshList();
      }) ?? null;
    offLayers?.();
    offLayers =
      dataManager?.subscribe?.((change) => {
        if (state && change?.type === 'visibility' && swipeLayerIds.has(change.layerId)) void refreshList();
      }) ?? null;
    offImports?.();
    offImports = onImportsChange(imports(), () => void refreshList());
    try {
      await index.ensure();
    } catch {
      /* das Verzeichnis meldet seinen Fehler selbst */
    }
    if (!state) return;
    if (!(await refreshList())) apply();
  }

  /**
   * Die Assets der eingeschalteten Layer, alle Jahre, deren Footprint den
   * Ausschnitt schneidet; nach Produkt, dann jüngste zuerst. Gewählte Assets
   * bleiben, solange ihr Layer an ist (auch ausserhalb des Ausschnitts).
   * @returns {Promise<boolean>} ob die Seiten neu gesetzt wurden (apply).
   */
  async function refreshList() {
    if (!state) return false;
    const token = ++listToken;
    const entries = index.entries();
    listedFrom = entries;
    state.own = ownRasters();
    // Das Verzeichnis wird erst eingelesen: die Befliegungen kommen mit ihm.
    if (!entries.length && index.status?.().loading) {
      state.loading = true;
      present();
      return false;
    }
    const active = activeLayers();
    const products = SWIPE_PRODUCTS.filter((product) => active.some((layer) => layer.product === product));
    let assets = [];
    if (products.length) {
      try {
        assets = await assetsCovering(entries, viewExtent(viewer), products, { fetchImpl });
      } catch (error) {
        console.warn('[Swipe] image list failed:', error);
      }
    }
    if (!state || token !== listToken) return false;
    assets = assets.filter((asset) => layerActive(asset, active));
    for (const id of [state.left, state.right]) {
      const kept = state.assets.find((asset) => asset.id === id);
      if (kept && layerActive(kept, active) && !assets.some((asset) => asset.id === id)) assets.push(kept);
    }
    assets.sort(
      (left, right) =>
        SWIPE_PRODUCTS.indexOf(left.product) - SWIPE_PRODUCTS.indexOf(right.product) ||
        right.time - left.time ||
        left.id.localeCompare(right.id),
    );
    state.assets = assets;
    state.loading = false;
    state.message = !active.length && !state.own.length
      ? t('Turn on DSM-Hillshade, DSM-Raster, DOP or Quick-DOP in the Contents Pane: their assets of all years in the map view are listed here.')
      : assets.length || state.own.length
        ? t('Drag the round handle to move the divider.')
        : t('No special flight images in this view; SWISSIMAGE and the basemap can still be compared.');
    // Ein gewähltes Asset ist weggefallen (Layer aus): die Seite leeren.
    let changed = false;
    const listed = (id) => id === NONE || id === SWISSIMAGE || state.own.some((entry) => entry.id === id) || assets.some((asset) => asset.id === id);
    if (!listed(state.left)) [state.left, changed] = [NONE, true];
    if (!listed(state.right)) [state.right, changed] = [SWISSIMAGE, true];
    // Vorgabe: das jüngste Orthofoto (sonst das erste Asset) links,
    // SWISSIMAGE rechts.
    if (!state.chosen && (assets.length || state.own.length)) {
      state.left = (assets.find((asset) => ORTHO.has(asset.product)) ?? assets[0] ?? state.own[0]).id;
      state.chosen = true;
      changed = true;
    }
    // Gebiete nur nachladen, wo das Verzeichnis keines kennt (älterer Stand).
    for (const asset of assets) {
      if (asset.area || infos.has(asset.flightId)) continue;
      infos.set(asset.flightId, null);
      void fetchAssetInfo(asset.flightId, asset.href, { fetchImpl }).then((info) => {
        infos.set(asset.flightId, info);
        present();
      });
    }
    if (changed) apply();
    else present();
    return changed;
  }

  function update(patch = {}) {
    if (!state) return;
    if (typeof patch.left === 'string') state.left = patch.left;
    if (typeof patch.right === 'string') state.right = patch.right;
    if (patch.swap) [state.left, state.right] = [state.right, state.left];
    state.chosen = true;
    apply();
  }

  function close() {
    offMove?.();
    offMove = null;
    offIndex?.();
    offIndex = null;
    offLayers?.();
    offLayers = null;
    offImports?.();
    offImports = null;
    listedFrom = null;
    clearLayers();
    if (state) basemap?.releaseAutoSwiss?.('swipe');
    state = null;
    present();
  }

  const disconnect = connect({
    openSwipe: () => void open(),
    setSwipe: update,
    closeSwipe: close,
  });
  const offLocale = onLocaleChange(present);
  publish(null);

  return {
    open,
    close,
    destroy() {
      if (destroyed) return;
      close();
      destroyed = true;
      disconnect?.();
      offLocale?.();
    },
  };
}
