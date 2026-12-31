import * as Cesium from 'cesium';
import { onLocaleChange, t } from '../i18n/index.js';
import { sharedSpecialFlightIndex } from '../layers/swissSpecialFlights/flightIndex.js';
import { fetchAssetInfo } from '../layers/swissSpecialFlights/itemInfo.js';
import { SPECIAL_FLIGHT_LAYERS } from '../layers/swissSpecialFlights/model.js';
import { createSingleFlightImageryLayer } from '../layers/swissSpecialFlights/rasterLayer.js';
import { SWISSTOPO_OVERLAYS, SWISSTOPO_WMTS_BOUNDS, swisstopoTileUrl } from '../data/swisstopoOverlays.js';
import { SWISS_IMAGERY_RANK, addRankedImageryLayer, drawRankOf, onRankedImageryChange, rankedImageryLayers } from '../data/swissImageryOrder.js';
import { DRAWINGS_LAYER_ID } from '../annotations/drawingsLayer.js';
import { FEATURE_LAYERS_ID } from '../features/featureLayersLayer.js';
import { localizeLayerName } from '../ui/layerPanel.js';
import { createImagerySplit } from '../ui/imagerySplit.js';
import { layerRasters, onImportsChange } from '../gisTools/rasterSources.js';
import { ANALYSIS_LAYER_ID } from '../gisTools/analysisLayer.js';
import { IMPORTED_LAYERS_ID } from '../import/importedLayers.js';
import { DSM_DIFF_LAYER_ID } from './dsmDiffLayer.js';
import { assetYearLabel, assetsCovering, viewExtent } from './assets.js';
import { setEntitySide, setSwipeSides, splitDirectionOf, swipeSideOf } from './swipeSides.js';

/**
 * @file Werkzeug "Swipe" (Ribbon ▸ Data Analyse): links und rechts einer
 * verschiebbaren Linie vergleichen, wie "Swipe" in ArcGIS Pro.
 *
 * Je Seite lassen sich alle eingeschalteten Layer beliebig kombinieren
 * (Raster, Punktwolken, Vektoren; swipeSides.js), auf dem Globus und in der
 * 2D-Karte. Was auf keiner Seite angehakt ist, bleibt ausgeblendet.
 *
 * Dazu ist je Seite eine einzelne Aufnahme wählbar: das aktuelle SWISSIMAGE, "nur Basemap", importierte Raster und
 * Raster-Ergebnisse (Temporäre Layer) im Kartenausschnitt und die Assets der
 * Spezialbefliegungs-Layer, die im Contents Pane eingeschaltet sind
 * (DSM-Hillshade, DSM-Raster, DOP, Quick-DOP je GLAMOS bzw. Rapid Mapping):
 * alle Jahre, sofern der Footprint den Kartenausschnitt auch nur teilweise
 * schneidet. Die Liste folgt der Karte und dem Ein- und Ausschalten der
 * Layer. Die Seiten nutzen `ImageryLayer.splitDirection` und
 * `scene.splitPosition` (CesiumJS); das wirkt nicht auf Google 3D, deshalb gilt
 * auf dem Globus während des Vergleichs swisstopo 3D (Basemap-Automatik).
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
  map2d = null,
  hub = null,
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

  /** Abmelden von Karte, Rasterebenen und Vektoren, solange Swipe offen ist. */
  const offs = [];
  /** Von Swipe ausgeblendete Rasterebenen (zeigen, sobald es sie freigibt). */
  const hidden = new Set();
  let enforcing = false;

  let offImports = null;
  const imports = () => dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module ?? null;
  const extent = () => map2d?.viewExtent?.() ?? viewExtent(viewer);
  /** Importierte Raster und Raster-Ergebnisse im Ausschnitt; eine gewählte Seite bleibt auch ausserhalb. */
  function ownRasters() {
    const { front, unnamed, back = [] } = layerRasters({ area: extent(), dataManager, imports: imports(), include: 'all' });
    const chosen = back.filter(({ id }) => id === state?.left || id === state?.right);
    // Dynamische Funktionen (Hillshade, Neigung) haben kein Raster im Speicher.
    const analysis = dataManager?.layers?.get(ANALYSIS_LAYER_ID)?.module;
    const functions = (analysis?.getResults?.() ?? []).filter((entry) => entry.kind === 'function').map((entry) => ({ id: `analysis:${entry.id}`, label: entry.name }));
    return [...front, ...unnamed, ...chosen, ...functions].map(({ id, label }) => ({ id, label }));
  }
  /** Der Bildlayer eines eigenen Rasters: `import:`, `diff:` oder `analysis:`. */
  function ownLayer(id) {
    const [kind, key] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    const module = { import: imports(), diff: dataManager?.layers?.get(DSM_DIFF_LAYER_ID)?.module, analysis: dataManager?.layers?.get(ANALYSIS_LAYER_ID)?.module }[kind];
    return module?.imageryFor?.(key) ?? null;
  }

  const optionLabel = (id) => {
    if (id === NONE) return t('None');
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

  // ── Eingeschaltete Layer je Seite ──
  /** Vektor-Layer der Karte: Hub-Layer → Layer im Contents Pane. */
  const KIND_LAYER = { drawings: DRAWINGS_LAYER_ID, feature: FEATURE_LAYERS_ID, import: IMPORTED_LAYERS_ID };
  const drawnVectors = () => (hub?.drawn?.({ all: true }) ?? []).filter(({ items }) => items.length);
  const layerName = (id) =>
    localizeLayerName(SPECIAL_FLIGHT_LAYERS.find((layer) => layer.id === id)?.name ?? dataManager?.layers?.get(id)?.name ?? dataManager?.layers?.get(id)?.module?.name ?? id);
  /** Alle eingeschalteten Layer, die sich teilen lassen, oberster zuerst. */
  function liveLayers() {
    const ids = new Set([
      ...SWISSTOPO_OVERLAYS.map(({ id }) => id),
      ...SPECIAL_FLIGHT_LAYERS.map(({ id }) => id),
      ...rankedImageryLayers().map(({ layerId }) => layerId),
      ...drawnVectors().map(({ layer }) => KIND_LAYER[layer.kind]).filter(Boolean),
      ...((imports()?.pointClouds?.() ?? []).length ? [IMPORTED_LAYERS_ID] : []),
    ]);
    return [...ids]
      .filter(isOn)
      .sort((a, b) => (drawRankOf(b) ?? 0) - (drawRankOf(a) ?? 0))
      .map((id) => ({ id, label: layerName(id) }));
  }
  /** Die Liste der Layer nachführen; neu eingeschaltete erscheinen beidseits. */
  function syncLive() {
    const before = new Set(state.live.map(({ id }) => id));
    state.live = liveLayers();
    const now = new Set(state.live.map(({ id }) => id));
    const same = before.size === now.size && [...before].every((id) => now.has(id));
    for (const side of [state.leftLayers, state.rightLayers]) {
      for (const id of [...side]) if (!now.has(id)) side.delete(id);
      if (state.chosen) for (const id of now) if (!before.has(id)) side.add(id);
    }
    return !same;
  }
  /** Vorgabe: die zwei obersten Layer gegeneinander, einer allein gegen SWISSIMAGE. */
  function chooseDefault() {
    if (state.chosen || !(state.live.length || state.assets.length || state.own.length)) return false;
    state.chosen = true;
    const [first, second] = state.live;
    state.leftLayers = new Set(first ? [first.id] : []);
    state.rightLayers = new Set(second ? [second.id] : []);
    state.left = first ? NONE : (state.assets.find((asset) => ORTHO.has(asset.product)) ?? state.assets[0] ?? state.own[0]).id;
    state.right = second || first?.id === 'ch-swissimage' ? NONE : SWISSIMAGE;
    return true;
  }
  /** Rasterebenen und Vektoren des Globus auf ihre Seite legen (auch neu geladene). */
  function enforce() {
    if (enforcing) return;
    enforcing = true;
    try {
      for (const { layer, layerId } of rankedImageryLayers()) {
        const side = swipeSideOf(layerId);
        const direction = splitDirectionOf(side);
        if (layer.splitDirection !== direction) layer.splitDirection = direction;
        if (side === 'none' && layer.show !== false) {
          layer.show = false;
          hidden.add(layer);
        } else if (side !== 'none' && hidden.delete(layer) && isOn(layerId)) layer.show = true;
      }
      const kinds = new Map(drawnVectors().map(({ layer }) => [String(layer.id), KIND_LAYER[layer.kind]]));
      const sources = viewer.dataSources;
      for (let i = 0; i < (sources?.length ?? 0); i += 1) {
        const source = sources.get(i);
        const own = source.gevLayerId;
        if (!own && source.name !== 'gev-features') continue;
        for (const entity of source.entities.values) {
          const key = own ? null : String(entity.properties?.featureKey?.getValue?.() ?? '');
          setEntitySide(entity, swipeSideOf(own ?? kinds.get(key.slice(0, key.lastIndexOf('|')))));
        }
      }
    } finally {
      enforcing = false;
    }
    viewer.scene.requestRender?.();
  }
  /** Beschriftung einer Seite an der Trennlinie. */
  function sideLabel(side) {
    const names = state ? state.live.filter(({ id }) => state[`${side}Layers`].has(id)).map(({ label }) => label) : [];
    if (state && state[side] !== NONE) names.unshift(optionLabel(state[side]));
    return names.length ? names.join(' + ') : t('Basemap only');
  }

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
      live: state.live.map(({ id, label }) => ({ id, label, left: state.leftLayers.has(id), right: state.rightLayers.has(id) })),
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
    setSwipeSides(null);
    enforce();
  }

  const viewportWidth = () =>
    Number(viewer?.scene?.canvas?.clientWidth) || Number(document.documentElement?.clientWidth) || 0;
  let sides = null;
  const publishSides = () => setSwipeSides(sides);

  function apply() {
    const position = split?.getValue() ?? 0.5;
    clearLayers();
    if (!state || (state.left === NONE && state.right === NONE && !state.live.length)) {
      present();
      return;
    }
    // Auf dem Globus braucht der Vergleich swisstopo 3D statt Google 3D.
    if (!map2d?.active) basemap?.requestAutoSwiss?.('swipe');
    const extras = [];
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
      extras.push({ layer, side: direction === Cesium.SplitDirection.LEFT ? 'left' : 'right' });
    }
    split = createImagerySplit({
      scene: viewer.scene,
      initialValue: position,
      id: 'gev-swipe-line',
      handleClass: 'gev-swipe-handle',
      cssTarget: document.documentElement,
      cssProperty: '--gev-swipe',
      beforeLabel: () => sideLabel('left'),
      afterLabel: () => sideLabel('right'),
      ariaLabel: () => t('Swipe divider'),
      formatValueText: (left, right) => t('Left {left} percent, right {right} percent', { left, right }),
      getViewportWidth: viewportWidth,
      onChange: publishSides,
      requestRender: () => viewer.scene.requestRender?.(),
    });
    sides = {
      governed: new Set(state.live.map(({ id }) => id)),
      left: state.leftLayers,
      right: state.rightLayers,
      extras,
      x: () => (split?.getValue() ?? 0.5) * viewportWidth(),
    };
    publishSides();
    enforce();
    present();
  }

  async function open() {
    if (state) {
      present();
      return;
    }
    // `chosen`: die Seiten sind gesetzt (Vorgabe oder Wahl); danach ändert
    // die Liste sie nur noch, wenn ein gewähltes Asset wegfällt.
    state = { loading: true, assets: [], own: [], live: [], leftLayers: new Set(), rightLayers: new Set(), left: NONE, right: SWISSIMAGE, message: '', chosen: false };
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
        if (state && change?.type === 'visibility') void refreshList();
      }) ?? null;
    offImports?.();
    offImports = onImportsChange(imports(), () => void refreshList());
    for (const off of offs.splice(0)) off?.();
    offs.push(
      onRankedImageryChange(() => {
        // Neue Kachelebenen (Zeitachse, Nachladen) gleich auf ihre Seite legen.
        if (state && split) enforce();
      }),
      map2d?.onMoveEnd?.(() => void refreshList()),
      map2d?.onActive?.(() => state && apply()),
      hub?.subscribe?.(({ what }) => {
        if (state && what !== 'selection') void refreshList().then(() => split && enforce());
      }),
    );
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
    const relayered = syncLive();
    // Das Verzeichnis wird erst eingelesen: die Befliegungen kommen mit ihm.
    if (!entries.length && index.status?.().loading) {
      state.loading = true;
      if (relayered && (chooseDefault() || split)) apply();
      else present();
      return false;
    }
    const active = activeLayers();
    const products = SWIPE_PRODUCTS.filter((product) => active.some((layer) => layer.product === product));
    let assets = [];
    if (products.length) {
      try {
        assets = await assetsCovering(entries, extent(), products, { fetchImpl });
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
    // Je Produkt das nächste Gebiet zur Bildmitte zuerst, darin das Neuste (assetsCovering).
    assets.sort((left, right) => SWIPE_PRODUCTS.indexOf(left.product) - SWIPE_PRODUCTS.indexOf(right.product));
    state.assets = assets;
    state.loading = false;
    state.message = state.live.length || state.own.length
      ? t('Drag the round handle to move the divider.')
      : t('Turn on layers in the Contents Pane: they can be combined on each side.');
    // Ein gewähltes Asset ist weggefallen (Layer aus): die Seite leeren.
    let changed = relayered;
    const listed = (id) => id === NONE || id === SWISSIMAGE || state.own.some((entry) => entry.id === id) || assets.some((asset) => asset.id === id);
    if (!listed(state.left)) [state.left, changed] = [NONE, true];
    if (!listed(state.right)) [state.right, changed] = [NONE, true];
    if (chooseDefault()) changed = true;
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
    for (const side of ['left', 'right']) {
      const { id, on } = patch[`${side}Layer`] ?? {};
      if (id) state[`${side}Layers`][on ? 'add' : 'delete'](id);
    }
    if (patch.swap) {
      [state.left, state.right] = [state.right, state.left];
      [state.leftLayers, state.rightLayers] = [state.rightLayers, state.leftLayers];
    }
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
    for (const off of offs.splice(0)) off?.();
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
    update,
    destroy() {
      if (destroyed) return;
      close();
      destroyed = true;
      disconnect?.();
      offLocale?.();
    },
  };
}
