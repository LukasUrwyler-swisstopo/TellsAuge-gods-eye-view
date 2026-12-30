import { h, render as renderVue } from 'vue';
import LayerRows from './layerPanel/LayerRows.vue';
import { useLayerPanesStore } from './stores/layerPanes.js';
import { applicationPinia } from './vueRuntime.js';
import { layerFeedState } from '../data/feedState.js';
export { layerFeedState } from '../data/feedState.js';
import { GUIDANCE_STATUSES } from '../loadingFeedback.js';
import { keyGuidanceText, keyRequirementText } from './keyGuidance.js';
import {
  LAYER_NAME_KEYS,
  PANEL_LABEL_KEYS as PANEL_LABELS,
  PANEL_META_KEYS,
  sourceLabel,
} from './layerNames.js';
export { localizeLayerName } from './layerNames.js';
import { createWeatherPanel } from './weatherPanel.js';
import { ROOT_KEY, createDrawOrder, groupKey } from './layerPanel/drawOrder.js';
import { removedLayers } from './layerPanel/removedLayers.js';
import {
  translateFeedError,
  translateStatusLine,
  translateStatusMessage,
} from './statusText.js';
import {
  formatNumber,
  getLocale,
  msg,
  onLocaleChange,
  t,
} from '../i18n/index.js';

// Feed-state values are machine ids (QA hooks, CSS feed-* classes); only the
// label translates.
const FEED_STATE_LABEL_KEYS = Object.freeze({
  nominal: msg('ON'),
  loading: msg('LOADING'),
  degraded: msg('DEGRADED'),
  stale: msg('STALE'),
  partial: msg('PARTIAL'),
  fallback: msg('FALLBACK'),
  unavailable: msg('UNAVAILABLE'),
});

function lifecycleStateLabel(lifecycleState) {
  return t(lifecycleState === 'enabling' ? msg('ENABLING') : msg('DISABLING'));
}

/**
 * Text einer Gruppenüberschrift in der aktiven Sprache. Den Gruppenlayer
 * "World" (über Bewegung bis Audio) gibt es im Katalog schon als Radio-Genre
 * ("Weltmusik"); als Gruppenname hat er einen eigenen Kontext.
 */
function headingText(label) {
  return label === 'World' ? t('World', { context: 'layer group' }) : t(label);
}

// Presentation order is independent of catalog registration and startup order.
// Die Liste ist die Darstellungsreihenfolge (ui/layerPanel/drawOrder.js): was
// weiter oben steht, wird im Viewer darüber gezeichnet; Layer und Group Layer
// lassen sich im Contents Pane unter ihren Geschwistern verschieben. Diese
// Reihenfolge ist die Vorgabe: (Temporäre Layer), (Importierte Layer), Schweiz
// (swisstopo über MeteoSchweiz; in swisstopo die Spezialbefliegungen,
// Kryosphäre / GLAMOS vor Rapid Mapping, über den Standardbefliegungen),
// Gesamte Erde ("World"); der Abschnitt "Hintergrund Modelle" (Basemap) steht
// zuunterst (LayerRows.vue).
// A group with `parents` sits inside those groups (outermost first), e.g.
// Schweiz › swisstopo › Spezialbefliegungen - swisstopo › Rapid Mapping. Groups
// of one parent follow each other here, the parent's own layers before its sub-groups.
const PANEL_GROUPS = [
  // Resultate der Geoverarbeitung und Zeichnungen (nur diese Sitzung); die
  // Gruppe steht erst da, wenn ein Resultat existiert.
  {
    label: msg('Temporary layers'),
    ids: ['ch-dsm-diff', 'analysis-results', 'feature-layers', 'drawings'],
  },
  // Daten ▸ Import (lokal und online); die Gruppe steht erst mit einem Import.
  {
    label: msg('Imported layers'),
    ids: ['imported-layers'],
  },
  // Gruppenlayer "Schweiz" › "swisstopo": die Spezialbefliegungen mit einer
  // Untergruppe je Auftrag, darunter die Standardbefliegungen mit einer
  // Untergruppe je Höhenmodell.
  {
    label: msg('Cryosphere / GLAMOS'),
    parents: [msg('Switzerland'), msg('swisstopo'), msg('Special flights - swisstopo')],
    ids: ['ch-glamos-dsm', 'ch-glamos-dsm-raster', 'ch-glamos-pointcloud', 'ch-glamos-dop'],
  },
  {
    label: msg('Rapid Mapping'),
    parents: [msg('Switzerland'), msg('swisstopo'), msg('Special flights - swisstopo')],
    ids: ['ch-rm-dsm', 'ch-rm-dsm-raster', 'ch-rm-dsm-diff', 'ch-rm-pointcloud', 'ch-rm-dop', 'ch-rm-qdop'],
  },
  {
    label: msg('Standard flights - swisstopo'),
    parents: [msg('Switzerland'), msg('swisstopo')],
    ids: [
      'ch-swissimage',
      'ch-landeskarte',
    ],
  },
  {
    label: msg('swissALTI3D'),
    parents: [msg('Switzerland'), msg('swisstopo'), msg('Standard flights - swisstopo')],
    ids: ['ch-swissalti3d-relief', 'ch-swissalti3d-raster'],
  },
  {
    label: msg('swissSURFACE3D'),
    parents: [msg('Switzerland'), msg('swisstopo'), msg('Standard flights - swisstopo')],
    ids: ['ch-swisssurface3d-relief', 'ch-swisssurface3d-raster'],
  },
  {
    label: msg('MeteoSchweiz'),
    parents: [msg('Switzerland')],
    ids: ['ch-meteoswiss-radar'],
  },
  {
    label: msg('Movement'),
    parents: [msg('World')],
    ids: [
      'satellites',
      'flights',
      'military',
      'local-adsb',
      'ais-live-vessels',
      'traffic',
      'transit',
      'bikeshare',
    ],
  },
  {
    label: msg('Cameras'),
    parents: [msg('World')],
    ids: ['cctv', 'recent-imagery', 'street-level'],
  },
  {
    label: msg('Infrastructure'),
    parents: [msg('World')],
    ids: [
      'alpr-cameras',
      'military-installations',
      'drone-airspace',
      'local-datacenters',
      'telegeography-submarine-cables',
      'local-dams',
      'sea-marks',
      'ski-pistes',
    ],
  },
  {
    label: msg('Events'),
    parents: [msg('World')],
    ids: [
      'rocket-launches',
      'earthquakes',
      'local-firms',
      'fire-perimeters',
      'gnss-integrity',
      's2-ghostmaps',
    ],
  },
  {
    label: msg('Wildlife'),
    parents: [msg('World')],
    ids: ['wildlife-sightings'],
  },
  {
    label: msg('Weather'),
    parents: [msg('World')],
    ids: [
      'air-quality',
      'wind',
      'weather-radar',
      'weather-satellite',
      'weather-lightning',
      'weather-cyclones',
    ],
  },
  // Route und OSM-Orte: in einer Liste #utilities-toggles ohne Überschrift,
  // wenn es sie gibt; Tell’s Auge hat keine (der Bereich "Werkzeuge" zeigt
  // die Ribbon-Werkzeuge), dort stehen sie unter "Gesamte Erde".
  {
    label: msg('Directions and places'),
    parents: [msg('World')],
    ids: ['directions', 'osm-places'],
    containerId: 'utilities-toggles',
  },
  {
    label: msg('Audio'),
    parents: [msg('World')],
    ids: ['radio'],
  },
];
const PANEL_ORDER = PANEL_GROUPS.flatMap(
  ({ label, parents = [], ids, containerId }) =>
    ids.map((id) => ({ id, label, path: [...parents, label], containerId })),
);
const PANEL_POSITIONS = new Map(
  PANEL_ORDER.map(({ id }, index) => [id, index]),
);
const OTHER_PATH = [msg('Other layers')];
/** Umbenannte bzw. verschobene Group Layer: gemerkte Reihenfolgen übernehmen. */
const MOVED_GROUPS = [
  [
    'group:Switzerland/swisstopo/Special flights - Rapid Mapping',
    'group:Switzerland/swisstopo/Special flights - swisstopo/Rapid Mapping',
  ],
  [
    'group:Switzerland/swisstopo/Special flights - GLAMOS',
    'group:Switzerland/swisstopo/Special flights - swisstopo/Cryosphere / GLAMOS',
  ],
];

/**
 * Die Darstellungsreihenfolge der Seite: Vorgabe wie `PANEL_GROUPS`, eigene
 * Verschiebungen im Browser gemerkt. Die Rasterebenen und die 2D-Karte richten
 * sich danach (app/tools.js).
 */
export const drawOrder = createDrawOrder({
  entries: PANEL_ORDER,
  otherPath: OTHER_PATH,
  movedGroups: MOVED_GROUPS,
});

/** Der Group Layer über einem Pfad-Stück (Wurzel für die obersten). */
const parentOfPath = (path, length) => (length > 0 ? groupKey(path.slice(0, length)) : ROOT_KEY);

/** Die sichtbaren Zeilen als Schlüssel (sortiert, unabhängig von der Reihenfolge). */
/**
 * Ein Layer kann sich in mehrere Zeilen teilen (`groups` der Row Controls,
 * z.B. je Berechnung eine): Schlüssel "Layer-Id#Gruppe".
 */
const groupRowKey = (layerId, groupId) => `${layerId}#${groupId}`;
const splitRowKey = (key) => {
  const at = String(key).indexOf('#');
  return at < 0 ? [key, null] : [key.slice(0, at), key.slice(at + 1)];
};

/** Hat der Layer eine Zeile? Vom Benutzer entfernte Katalog-Layer nicht. */
const isListed = (layer) => layer.showInTogglePanel && !removedLayers.has(layer.id);

function visibleRowsKey(layers) {
  return layers
    .filter(isListed)
    .map((layer) => layer.id)
    .sort()
    .join('\n');
}

function englishPanelLabel(layer) {
  return PANEL_LABELS[layer.id] || LAYER_NAME_KEYS[layer.id] || layer.name;
}

// PANEL_LABELS win over layer-name keys; otherwise the module's own name.
function panelLabel(layer) {
  if (PANEL_LABELS[layer.id]) return t(PANEL_LABELS[layer.id]);
  const key = LAYER_NAME_KEYS[layer.id];
  return key ? t(key) : layer.name;
}

/**
 * Guidance for a control a missing provider key is holding back.
 *
 * The key registry already owns what each key is called and which environment
 * variables enable it, so a layer only declares WHICH key it needs
 * (`requiresKeyId`) and reports `stats.keyRequired` while that key is absent.
 * Naming the variable turns an unexplained dead control into a next step.
 *
 * An unnamed or unknown key returns '' rather than guessing: guidance naming
 * the wrong variable sends the operator to the wrong provider.
 *
 * @param {object} [layer] Row from the layer manager's getAll().
 * @returns {string} Guidance text, or '' when no key guidance applies.
 */
export function layerKeyRequirementTooltip(layer = {}) {
  if (layer?.stats?.keyRequired !== true) return '';
  const requiresKeyId = String(layer.requiresKeyId || '').trim();
  // A layer with several sources also names the ones it could use instead.
  return keyGuidanceText(
    requiresKeyId ? keyRequirementText(requiresKeyId) : '',
    layer.stats.keyAlternatives || [],
  );
}

/** Anzahl Befliegungen und Jahr eines Layers der Spezialbefliegungen, sonst null. */
export function flightCountOf(layer) {
  const stats = layer?.stats || {};
  return PANEL_META_KEYS[layer?.id] && Number.isInteger(stats.year) && Number.isInteger(stats.count) && stats.count > 0
    ? { count: stats.count, year: stats.year }
    : null;
}

function formatCount(n) {
  if (n >= 1000)
    return `${formatNumber(n / 1000, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
      useGrouping: false,
    })}K`;
  return String(n);
}

/** Qualify a loaded count when it does not mean items currently on screen. */
function layerCountText(stats) {
  if (typeof stats.countLabel === 'string' && stats.countLabel.trim())
    return stats.countLabel;
  return stats.count ? formatCount(stats.count) : '—';
}

/**
 * A row's count. Outside English a count phrase ("24 nearby · 2 on screen")
 * gets its own line (`countLine`), or it squeezes a longer translated name to
 * a word per line. "—" is marked `empty` so a wide status chip can replace it
 * (radio.css).
 * @param {object} stats Layer stats.
 * @returns {{text: string, empty: boolean, countLine: boolean}}
 */
export function presentLayerCount(stats = {}) {
  const text = layerCountText(stats);
  return {
    text,
    empty: text === '—',
    countLine:
      getLocale() !== 'en' &&
      typeof stats.countLabel === 'string' &&
      /\d/.test(stats.countLabel),
  };
}

/**
 * A row's lifecycle toggle: its classes, feed state, label and accessible
 * name. A busy or unavailable toggle is `ariaDisabled` and stays focusable;
 * native `disabled` would evict keyboard focus in Chromium.
 * @param {object} layer Row from the layer manager's getAll().
 */
export function presentLayerToggle(layer) {
  const unavailable = layer.stats?.sourceUnavailable === true;
  const feedState = unavailable
    ? 'unavailable'
    : layer.enabled
      ? layerFeedState(layer.stats)
      : 'off';
  const transitioning =
    layer.lifecycleState === 'enabling' || layer.lifecycleState === 'disabling';
  const uncertain = Boolean(layer.lifecycleUncertain);
  const classes = {
    active: Boolean(layer.enabled),
    transitioning,
    enabling: layer.lifecycleState === 'enabling',
    disabling: layer.lifecycleState === 'disabling',
    'lifecycle-uncertain': uncertain,
  };
  for (const state of Object.keys(FEED_STATE_LABEL_KEYS))
    classes[`feed-${state}`] =
      (layer.enabled || unavailable) && !uncertain && feedState === state;
  const showsFeedState =
    !transitioning && !uncertain && (layer.enabled || unavailable);
  const stateText = transitioning
    ? lifecycleStateLabel(layer.lifecycleState)
    : uncertain
      ? t('UNCERTAIN')
      : showsFeedState
        ? t(FEED_STATE_LABEL_KEYS[feedState])
        : t('OFF');
  // Name the missing key on the control itself: a row reading KEY REQUIRED
  // without saying WHICH key leaves a dead control and no next step. Empty
  // when the layer needs no key, or already has one.
  const keyGuidance = unavailable
    ? String(
        translateFeedError(layer.stats.error) || t('Data source unavailable'),
      )
    : layerKeyRequirementTooltip(layer);
  const ariaLabel = t('{name}: {state}', {
    name: panelLabel(layer),
    state: stateText,
  });
  return {
    classes,
    feedState: transitioning
      ? layer.lifecycleState
      : uncertain
        ? 'uncertain'
        : feedState,
    ariaDisabled: transitioning || (unavailable && !layer.enabled),
    ariaBusy: transitioning,
    // The chip may abbreviate where a language's word is wider than the
    // status column; the meta line and the accessible name keep the full word.
    text:
      showsFeedState && feedState === 'unavailable'
        ? t('UNAVAILABLE', { context: 'status chip' })
        : stateText,
    title: keyGuidance,
    ariaLabel: keyGuidance ? `${ariaLabel}. ${keyGuidance}` : ariaLabel,
  };
}

/** Layer row presentation over supplied state and actions; no layer imports. */
export class LayerPanel {
  constructor({
    getLayers,
    isEnabled,
    setEnabled,
    setLayerParams,
    getRowControls,
    hasRowControls,
    subscribeRowControls,
    onHiddenRefresh = () => {},
    weatherClock,
    basemap = null,
    zoomToLayer = null,
  }) {
    this.weatherClock = weatherClock;
    // Basemap-Auswahl über den Datenebenen (maps/basemapControl.js).
    this.basemap = basemap;
    this.getAll = getLayers;
    this.isEnabled = isEnabled;
    this.setEnabled = setEnabled;
    this.setLayerParams = setLayerParams;
    this._rowControlsFor = getRowControls;
    this.hasRowControls = hasRowControls;
    this.subscribeRowControls = subscribeRowControls;
    this.onHiddenRefresh = onHiddenRefresh;
    // Zoom auf Layer (ui/zoomToLayer.js); ohne: kein Symbol.
    this.zoomToLayer = typeof zoomToLayer === 'function' ? zoomToLayer : null;
    this._generation = 0;
    this._removers = [];
    this._destroyed = false;
    /** @type {Map<string, HTMLElement>} lists of their own, by element id */
    this._groupContainers = new Map();
    this._cancelRowControlsRefresh = null;
    this._recentImageryFactory = null;
    this._recentImageryPanel = null;
    this._rows = [];
    this._rowViews = new Map();
    this._pending = new Set();
  }
  mount(container) {
    if (this._destroyed) return;
    this._releaseBindings();
    if (this._toggleContainer && this._toggleContainer !== container)
      renderVue(null, this._toggleContainer);
    for (const element of this._groupContainers.values())
      renderVue(null, element);
    // The rows replace whatever the container held before.
    if (container && !container._vnode) container.replaceChildren();
    this._toggleContainer = container;
    // A group with a list of its own (Directions in Utilities) renders there;
    // without that list it stays in Data Layers under its heading.
    this._groupContainers = new Map();
    for (const { containerId } of PANEL_GROUPS) {
      const element =
        containerId && container?.ownerDocument?.getElementById?.(containerId);
      if (!element) continue;
      if (!element._vnode) element.replaceChildren();
      this._groupContainers.set(containerId, element);
    }
    this._weatherPanel?.destroy();
    this._weatherPanel = createWeatherPanel({
      clock: this.weatherClock,
      container:
        container?.ownerDocument?.getElementById?.('weather-panel-body'),
      setLayerParams: this.setLayerParams,
    });
    this._mountRecentImagery();
    this._renderToggles();
  }
  /**
   * Host the Recent Imagery readout in its rail body, like the weather
   * readout. The application supplies the factory once the layer, viewer and
   * box tool exist; a remount rebuilds the readout in place.
   * @param {((container: HTMLElement) => { destroy: () => void } | null) | null} factory
   */
  attachRecentImagery(factory) {
    if (this._destroyed) return;
    this._recentImageryFactory = typeof factory === 'function' ? factory : null;
    this._mountRecentImagery();
  }
  _mountRecentImagery() {
    this._recentImageryPanel?.destroy();
    this._recentImageryPanel = null;
    const container = this._toggleContainer?.ownerDocument?.getElementById?.(
      'recent-imagery-panel-body',
    );
    if (container && this._recentImageryFactory)
      this._recentImageryPanel = this._recentImageryFactory(container) || null;
  }
  _releaseBindings() {
    this._generation++;
    this._cancelRowControlsRefresh?.();
    this._cancelRowControlsRefresh = null;
    for (const remove of this._removers.splice(0)) remove();
  }
  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    this._releaseBindings();
    this._weatherPanel?.destroy();
    this._weatherPanel = null;
    this._recentImageryPanel?.destroy();
    this._recentImageryPanel = null;
    this._recentImageryFactory = null;
    if (this._toggleContainer) renderVue(null, this._toggleContainer);
    for (const element of this._groupContainers.values())
      renderVue(null, element);
    this._groupContainers = new Map();
    this._toggleContainer = null;
    this._publishPanes(new Map(), null, this._generation);
  }
  _renderToggles() {
    if (this._destroyed || !this._toggleContainer) return;
    this._releaseBindings();
    // The rows are fixed here, in drawing order under their group headings
    // (ui/layerPanel/drawOrder.js); refreshes repaint them. A layer whose row
    // is a rail readout keeps only its toggle and metadata.
    const layers = this.getAll()
      .slice()
      .sort((a, b) => drawOrder.indexOf(a.id) - drawOrder.indexOf(b.id));
    // Eine Verschiebung im Contents Pane ordnet die Zeilen neu.
    this._removers.push(drawOrder.subscribe(() => this._renderToggles()));
    this._removers.push(removedLayers.subscribe(() => this._paint()));
    this._rows = [];
    this._rowViews = new Map();
    // Welche Zeilen sichtbar sind; eine temporäre Ebene (DSM-DIFF) erscheint
    // erst mit ihrem Resultat, dann baut _paint() die Zeilen neu.
    this._visibleKey = visibleRowsKey(layers);
    // The heading path of the previous row: a heading is written for each
    // level where the path changes (Schweiz › swisstopo › …).
    let previousPath = [];
    for (const layer of layers) {
      if (!layer.showInTogglePanel) continue;
      if (removedLayers.has(layer.id)) continue;
      const position = PANEL_ORDER[PANEL_POSITIONS.get(layer.id)];
      const path = position?.path ?? OTHER_PATH;
      const containerId = position?.containerId;
      const container = this._groupContainers.has(containerId)
        ? containerId
        : null;
      // A group in a list of its own needs no heading there. Die Hauptliste
      // behält ihren Pfad: Audio nach Utilities steht weiter unter "World",
      // ohne die Überschrift "World" ein zweites Mal.
      if (!container) {
        let level = 0;
        while (level < path.length && path[level] === previousPath[level])
          level += 1;
        for (; level < path.length; level += 1)
          this._rows.push({
            key: groupKey(path.slice(0, level + 1)),
            heading: path[level],
            level,
            parent: parentOfPath(path, level),
          });
        previousPath = path;
      }
      const readout = Boolean(this._rowControlsFor(layer.id)?.readout);
      const controls = this.hasRowControls(layer.id);
      if (controls) {
        // A layer whose controls settle asynchronously (a chunked catalog load
        // that can also fail) pushes a re-render through this; nothing else
        // would repaint the row before its next scheduled refresh.
        const unsubscribe = this.subscribeRowControls(layer.id, () =>
          this._scheduleRowControlsRefresh(),
        );
        if (unsubscribe) this._removers.push(unsubscribe);
      }
      this._rows.push({
        key: layer.id,
        id: layer.id,
        container,
        count: !readout,
        controls: controls && !readout,
        info: false,
        parent: parentOfPath(path, path.length),
      });
    }
    const offBasemap = this.basemap?.subscribe?.(() => this._paint());
    if (offBasemap) this._removers.push(offBasemap);
    // The rows carry text this panel translates; show it in a new locale.
    this._removers.push(
      onLocaleChange(() => {
        this._paint();
        this._refreshWeatherPanel();
      }),
    );
    this._paint();
    this._refreshWeatherPanel();
  }

  /** Present every row from the layers' current state and render them. */
  _paint() {
    if (this._destroyed || !this._toggleContainer) return;
    const all = this.getAll();
    // Anderswo wieder eingeschaltet (z.B. "Zoom to Asset"): zurück in die Liste.
    if (removedLayers.size) removedLayers.reclaim(all.filter((layer) => layer.enabled).map((layer) => layer.id));
    if (visibleRowsKey(all) !== this._visibleKey) {
      this._renderToggles();
      return;
    }
    const layers = new Map(all.map((layer) => [layer.id, layer]));
    // Each list renders its own rows: Data Layers, and any group's own list.
    const lists = new Map([[null, []]]);
    for (const id of this._groupContainers.keys()) lists.set(id, []);
    for (const row of this._rows) {
      let item;
      let parts = null;
      if (row.heading)
        item = {
          key: row.key,
          heading: headingText(row.heading),
          level: row.level || 0,
          parent: row.parent,
        };
      else {
        const layer = layers.get(row.id);
        if (layer) this._rowViews.set(row.id, this._presentRow(row, layer));
        item = this._rowViews.get(row.id);
        if (layer && item) parts = this._splitRow(item, layer);
      }
      if (parts) lists.get(row.container ?? null).push(...parts);
      else if (item) lists.get(row.container ?? null).push(item);
    }
    const generation = this._generation;
    let basemap = null;
    try {
      basemap = this.basemap?.getState?.() || null;
    } catch (error) {
      console.warn('[Data] basemap state error:', error);
    }
    for (const [id, items] of lists)
      renderVue(
        h(LayerRows, {
          items,
          // Der Basemap-Abschnitt steht nur in der Hauptliste.
          basemap: id === null ? basemap : null,
          onBasemap: (stackId) => {
            if (this._generation === generation)
              void this.basemap?.select?.(stackId);
          },
          onDarkCanvas: (enabled) => {
            if (this._generation === generation)
              this.basemap?.setDarkCanvas?.(enabled);
          },
          onToggle: (layerId) => this._toggle(layerId, generation),
          onZoom: (layerId) => this._zoom(layerId, generation),
          onChip: (layerId, chipId) =>
            this._selectChip(layerId, chipId, generation),
          onListItem: (layerId, itemId) =>
            this._selectListItem(layerId, itemId, generation),
          onSlider: (layerId, sliderId, value) =>
            this._moveSlider(layerId, sliderId, value, generation),
          // Umbenannt wird der gezeigte Name; in einer Gruppe ohne deren Zusatz.
          onSublayer: (layerId, subId, action, value) =>
            this._sublayerAction(layerId, subId, action === 'rename' ? 'renameShort' : action, value, generation),
          onRemove: (key) => void this._remove(key, generation),
          removed: id === null ? removedLayers.size : 0,
          onRestore: () => {
            if (this._generation === generation) removedLayers.set();
          },
          // Darstellungsreihenfolge: unter Geschwistern verschieben (Ziehen
          // und Ablegen bzw. Alt+↑/↓); nur die gezeigten Zeilen zählen.
          onMove: (key, target, place) => {
            const [from, to] = [splitRowKey(key)[0], splitRowKey(target)[0]];
            if (this._generation === generation && from !== to) drawOrder.move(from, { [place === 'after' ? 'after' : 'before']: to });
          },
          onMoveBy: (key, delta) => {
            if (this._generation !== generation) return;
            const shown = new Set(this._rows.map((row) => row.key));
            drawOrder.moveBy(splitRowKey(key)[0], delta, (sibling) => shown.has(sibling));
          },
        }),
        id === null ? this._toggleContainer : this._groupContainers.get(id),
      );
    this._publishPanes(layers, basemap, generation);
  }

  /**
   * Die eingeschalteten Layer in der Reihenfolge des Contents Pane, mit
   * denselben Zeilen und Einstellungen, für die rechten Register
   * (Layer-Kontext und ein Register je Layer, ui/stores/layerPanes.js).
   */
  _publishPanes(layers, basemap, generation) {
    let store = null;
    try {
      store = useLayerPanesStore(applicationPinia());
    } catch {
      return; // ohne Vue-Laufzeit (Tests)
    }
    if (this._destroyed) {
      store.publish(null);
      return;
    }
    const views = this._rows
      .filter((row) => !row.heading && layers.get(row.id)?.enabled)
      .map((row) => this._rowViews.get(row.id))
      .filter(Boolean);
    // Gleiche Namen (z.B. "DOP-8BIT" bei GLAMOS und Rapid Mapping): mit Gruppe,
    // "DOP · Kryosphäre / GLAMOS".
    const counts = new Map();
    for (const view of views) counts.set(view.name, (counts.get(view.name) || 0) + 1);
    // `group`: übersetzte Gruppe des Contents Pane (für das Register "Kontext").
    const named = views.map((view) => {
      const group = PANEL_ORDER[PANEL_POSITIONS.get(view.id)]?.label;
      const withGroup = { ...view, group: group ? t(group) : '' };
      return counts.get(view.name) > 1 && group
        ? { ...withGroup, name: `${view.name} · ${t(group)}` }
        : withGroup;
    });
    const current = () => this._generation === generation;
    store.publish({
      basemap,
      layers: named,
      actions: {
        toggle: (layerId) => current() && this._toggle(layerId, generation),
        zoom: (layerId) => current() && this._zoom(layerId, generation),
        chip: (layerId, chipId) => this._selectChip(layerId, chipId, generation),
        slider: (layerId, sliderId, value) =>
          this._moveSlider(layerId, sliderId, value, generation),
        listItem: (layerId, itemId) =>
          this._selectListItem(layerId, itemId, generation),
        sublayer: (layerId, subId, action, value) =>
          this._sublayerAction(layerId, subId, action, value, generation),
        remove: (key) => void this._remove(key, generation),
      },
    });
  }

  _presentRow(row, layer) {
    const toggle = presentLayerToggle(layer);
    if (this._pending.has(layer.id)) {
      // A busy toggle keeps keyboard focus: `aria-disabled` and the click
      // guard prevent repeat activation, where native `disabled` would evict
      // focus in Chromium.
      toggle.ariaDisabled = true;
      toggle.ariaBusy = true;
    }
    return {
      key: layer.id,
      id: layer.id,
      // Group Layer der Zeile (Darstellungsreihenfolge: nur darin verschiebbar).
      parent: row.parent,
      // English name for voice tools, which must not receive translated text.
      englishName: englishPanelLabel(layer),
      icon: layer.icon,
      name: panelLabel(layer),
      count: row.count ? presentLayerCount(layer.stats) : null,
      toggle,
      // Zoom auf Layer: Symbol rechts neben der Checkbox.
      ...(this.zoomToLayer ? { zoomLabel: t('Zoom to layer {name}', { name: panelLabel(layer) }) } : {}),
      meta: this._buildMetaText(layer),
      // Spezialbefliegungen: Anzahl Befliegungen und Jahr (Register "Kontext").
      flightCount: flightCountOf(layer),
      controls: row.controls ? this._presentControls(row, layer) : null,
    };
  }

  /**
   * Ein Layer mit `groups` als eine Zeile je Gruppe: eigener Name, eigene
   * Checkbox, eigener Zoom, darunter nur die Unterzeilen der Gruppe.
   * @returns {object[]|null} null: der Layer bleibt eine Zeile
   */
  _splitRow(item, layer) {
    const groups = this._rowControlsFor(layer.id)?.groups;
    if (!groups?.length) return null;
    return groups.map((group) => {
      const toggle = presentLayerToggle({ ...layer, enabled: Boolean(layer.enabled && group.visible) });
      const subs = item.controls?.sublayers?.filter((sub) => group.ids.includes(sub.id)) ?? null;
      return {
        ...item,
        key: groupRowKey(layer.id, group.id),
        name: group.name,
        count: null,
        toggle: {
          ...toggle,
          ariaDisabled: item.toggle.ariaDisabled,
          ariaBusy: item.toggle.ariaBusy,
          ariaLabel: t('{name}: {state}', { name: group.name, state: toggle.text }),
        },
        ...(item.zoomLabel ? { zoomLabel: t('Zoom to layer {name}', { name: group.name }) } : {}),
        controls: item.controls && {
          ...item.controls,
          sublayers: subs?.map((sub) => ({ ...sub, name: sub.shortName ?? sub.name })) ?? null,
        },
      };
    });
  }

  /** Die Gruppe zu einem Zeilenschlüssel, nach dem aktuellen Stand; null für gewöhnliche Zeilen. */
  _groupOf(key) {
    const [id, groupId] = splitRowKey(key);
    return groupId === null ? null : (this._rowControlsFor(id)?.groups?.find((group) => group.id === groupId) ?? null);
  }

  /**
   * A layer's row chips, one-of-many switch, slider, color legend, info line
   * and ordered list. The block
   * is hidden while the layer is off (or while a dependency owner has
   * surrendered it), so a quiet row stays quiet. Chips and list items are
   * keyed, so the refresh a chip's own click triggers keeps keyboard focus.
   * It records on `row` what persists across paints: a readout drops the
   * controls for good, and a shown info line stays.
   */
  _presentControls(row, layer) {
    const controls = layer.enabled ? this._rowControlsFor(layer.id) : null;
    if (controls?.readout) {
      // The row became a rail readout: its controls go for good.
      row.controls = false;
      return null;
    }
    const chips = controls?.chips || [];
    const legend = (controls?.legend || []).map((item) => ({
      color: item.color,
      blurb: item.blurb,
      text:
        item.count == null
          ? String(item.label)
          : `${item.label} ${formatCount(item.count)}`,
    }));
    const infoText = controls?.info ? String(controls.info) : '';
    const segmented = controls?.segmented || null;
    const slider = controls?.slider || null;
    // Mehrere Ergebnisse eines Layers (DSM-DIFF): je eine Unterzeile.
    // Mit `onExport`: ein Export-Symbol neben dem Namen (Pop-up "Export-Eigenschaften").
    const sublayers = controls?.sublayers?.length
      ? controls.sublayers.map((sub) => ({
          ...sub,
          exportable: typeof sub.onExport === 'function',
          zoomable: typeof sub.onZoom === 'function',
          renamable: typeof sub.onRename === 'function',
          zoomLabel: sub.zoomLabel || t('Zoom to {name}', { name: sub.name }),
        }))
      : null;
    // The info line, once shown, stays in place and hides when empty.
    if (infoText) row.info = true;
    return {
      hidden:
        chips.length === 0 &&
        legend.length === 0 &&
        !infoText &&
        !segmented &&
        !slider &&
        !sublayers,
      chips,
      segmented,
      slider,
      legend,
      info: row.info
        ? { text: infoText, title: controls?.infoTitle || '' }
        : null,
      list: controls?.list || null,
      sublayers,
    };
  }

  /** Zoom auf Layer: die Ausdehnung liefert das Modul (ui/zoomToLayer.js). */
  _zoom(key, generation = this._generation) {
    if (this._destroyed || this._generation !== generation || !this.zoomToLayer) return;
    const [id, groupId] = splitRowKey(key);
    if (groupId !== null) {
      this._groupOf(key)?.onZoom?.();
      return;
    }
    Promise.resolve()
      .then(() => this.zoomToLayer(id))
      .catch((error) => console.warn(`[Data] ${id} zoom error:`, error));
  }

  async _toggle(key, generation) {
    const [id, groupId] = splitRowKey(key);
    const layer = this.getAll().find((entry) => entry.id === id);
    if (
      this._destroyed ||
      this._generation !== generation ||
      !layer ||
      this._pending.has(id) ||
      presentLayerToggle(layer).ariaDisabled
    )
      return;
    if (groupId !== null) {
      const group = this._groupOf(key);
      if (!group) return;
      if (layer.enabled) {
        group.onToggle();
        return;
      }
      group.onSolo();
    }
    this._pending.add(id);
    this._paint();
    try {
      await this.setEnabled(id, !this.isEnabled(id), { origin: 'user' });
    } catch (error) {
      console.warn(`[Data] ${id} toggle error:`, error);
    } finally {
      this._pending.delete(id);
      // Repaint even after a remount: the new rows were painted busy while
      // this toggle was pending.
      if (!this._destroyed) this._paint();
    }
  }

  /**
   * "Layer entfernen": Ergebnisse, Zeichnungen und Importe werden gelöscht (ein
   * Layer aus mehreren erst nach Rückfrage), ein Katalog-Layer wird
   * ausgeschaltet und verlässt die Liste (layerPanel/removedLayers.js).
   */
  async _remove(key, generation) {
    const [id, groupId] = splitRowKey(key);
    const layer = this.getAll().find((entry) => entry.id === id);
    if (this._destroyed || this._generation !== generation || !layer || this._pending.has(id)) return;
    const group = this._groupOf(key);
    if (groupId !== null && !group) return;
    const subs = (this._rowControlsFor(id)?.sublayers ?? []).filter((sub) => !group || group.ids.includes(sub.id));
    if (subs.length) {
      if (!group && subs.length > 1 && !globalThis.confirm(t('Remove the layer "{name}" with all its {n} entries?', { name: panelLabel(layer), n: subs.length }))) return;
      for (const sub of subs)
        try {
          sub.onRemove?.();
        } catch (error) {
          console.warn(`[Data] ${id} remove error:`, error);
        }
      return;
    }
    if (this.isEnabled(id)) await this._toggle(id, generation);
    // Nicht ausgeschaltet (Fehler oder schon im Wechsel): die Zeile bleibt.
    if (!this._destroyed && !this.isEnabled(id)) removedLayers.add(id);
  }

  // Re-read the live descriptor rather than trusting the rendered chip, so a
  // stale row can never apply an inverted toggle. Unmounted rows keep their
  // listeners, so a click from a released generation is dropped.
  _selectChip(id, chipId, generation = this._generation) {
    if (this._destroyed || this._generation !== generation) return;
    // A switch option carries the same fields as a chip.
    const live = this._rowControlsFor(id);
    const chip = [
      ...(live?.chips || []),
      ...(live?.segmented?.options || []),
    ].find((entry) => entry.id === chipId);
    if (!chip || chip.disabled || !this.isEnabled(id)) return;
    if (typeof chip.onClick === 'function') chip.onClick();
    else if (chip.params)
      this.setLayerParams(id, chip.params, { origin: 'user' });
  }

  // A row slider (e.g. the Active Fires minimum-FRP filter) maps its position
  // to params through the live descriptor on every tick.
  _moveSlider(id, sliderId, value, generation = this._generation) {
    if (this._destroyed || this._generation !== generation) return;
    const slider = this._rowControlsFor(id)?.slider;
    if (
      !slider ||
      slider.id !== sliderId ||
      typeof slider.params !== 'function' ||
      !this.isEnabled(id)
    )
      return;
    this.setLayerParams(id, slider.params(value), { origin: 'user' });
  }

  // Unterzeile (sublayers): Auge, Regler oder Papierkorb, über den aktuellen
  // Stand des Layers, nie über eine veraltete Zeile.
  _sublayerAction(id, subId, action, value, generation = this._generation) {
    if (this._destroyed || this._generation !== generation || !this.isEnabled(id)) return;
    const sub = this._rowControlsFor(id)?.sublayers?.find((entry) => entry.id === subId);
    if (!sub) return;
    try {
      if (action === 'toggle') sub.onToggle?.();
      else if (action === 'remove') sub.onRemove?.();
      else if (action === 'export') sub.onExport?.();
      else if (action === 'zoom') sub.onZoom?.();
      else if (action === 'rename') sub.onRename?.(value);
      else if (action === 'renameShort') (sub.onRenameShort ?? sub.onRename)?.(value);
      else if (action === 'slider') sub.onTransparency?.(value);
    } catch (error) {
      console.warn(`[Data] ${id} sublayer ${action} error:`, error);
    }
  }

  _selectListItem(id, itemId, generation = this._generation) {
    if (this._destroyed || this._generation !== generation) return;
    const item = this._rowControlsFor(id)?.list?.items?.find(
      (entry) => entry.id === itemId,
    );
    if (item && !item.disabled && item.params)
      this.setLayerParams(id, item.params, { origin: 'user' });
  }

  _scheduleRowControlsRefresh() {
    if (this._destroyed || this._cancelRowControlsRefresh) return;
    const refresh = () => {
      this._cancelRowControlsRefresh = null;
      if (!this._destroyed) this._refreshTogglePanel();
    };
    if (typeof requestAnimationFrame === 'function') {
      const frame = requestAnimationFrame(refresh);
      this._cancelRowControlsRefresh = () => cancelAnimationFrame(frame);
    } else {
      const timer = setTimeout(refresh, 0);
      this._cancelRowControlsRefresh = () => clearTimeout(timer);
    }
  }

  /** Synchronously flush a pending row-controls refresh, including in tests. */
  _flushRowControlsRefresh() {
    if (this._destroyed || !this._cancelRowControlsRefresh) return;
    this._cancelRowControlsRefresh();
    this._cancelRowControlsRefresh = null;
    this._refreshTogglePanel();
  }

  _refreshWeatherPanel() {
    this._weatherPanel?.update(
      this.getAll()
        .filter(
          (layer) =>
            layer.enabled &&
            [
              'wind',
              'weather-radar',
              'weather-satellite',
              'weather-lightning',
              'weather-cyclones',
              'air-quality',
            ].includes(layer.id),
        )
        .map((layer) => ({
          id: layer.id,
          icon: layer.icon,
          ...this._rowControlsFor(layer.id),
        })),
    );
  }

  _refreshTogglePanel() {
    if (this._destroyed || !this._toggleContainer) return;
    // Skip DOM churn while hidden; visibilitychange (main.js) triggers one
    // refresh on return. (perf wave 2)
    if (typeof document !== 'undefined' && document.hidden) {
      this.onHiddenRefresh();
      return;
    }
    this._paint();
    this._refreshWeatherPanel();
  }

  _buildMetaText(layer) {
    const stats = layer.stats || {};
    const feedState = layerFeedState(stats);
    const stateLabel = t(FEED_STATE_LABEL_KEYS[feedState]);
    // Schweizer Layer: der Datentyp statt Anbieter (layerNames.js).
    const dataType = PANEL_META_KEYS[layer.id];
    // Spezialbefliegungen: dahinter das Jahr der Zeitachse ("DSM-Raster
    // (Höhen) - 2025"); die Anzahl Befliegungen steht im Register "Kontext"
    // (flightCount in _presentRow). A layer marks source text that is data
    // rather than a catalog name.
    const source = dataType
      ? Number.isInteger(stats.year)
        ? `${t(dataType)} - ${stats.year}`
        : t(dataType)
      : stats.sourceVerbatim === true && stats.source
        ? stats.source
        : sourceLabel(stats.source || layer.source);
    const lifecycleState =
      layer.lifecycleState || (layer.enabled ? 'enabled' : 'disabled');
    if (lifecycleState === 'enabling' || lifecycleState === 'disabling') {
      return t('{state} · {source}', {
        state: lifecycleStateLabel(lifecycleState),
        source,
      });
    }
    if (layer.lifecycleUncertain) {
      return t(
        'UNCERTAIN · {source} · lifecycle state requires reconciliation',
        { source },
      );
    }
    const presentedError = translateFeedError(
      stats.error || stats.lastError || stats.managerRefreshError,
    );
    if (presentedError) {
      if (typeof stats.retryInSec === 'number' && stats.retryInSec > 0) {
        return t('{state} · {source} · {detail} · retry {seconds}s', {
          state: stateLabel,
          source,
          detail: presentedError,
          seconds: stats.retryInSec,
        });
      }
      return t('{state} · {source} · {detail}', {
        state: stateLabel,
        source,
        detail: presentedError,
      });
    }
    // A guidance status carries its prompt in `statusMessage`, not `error`, so
    // the row still tells the operator what to do without reporting a fault.
    if (
      GUIDANCE_STATUSES.includes(String(stats.status || '').toLowerCase()) &&
      typeof stats.statusMessage === 'string' &&
      stats.statusMessage.trim()
    ) {
      return `${source} · ${translateStatusMessage(stats.statusMessage.trim())}`;
    }
    const ago = stats.lastUpdate ? this._timeAgo(stats.lastUpdate) : t('never');
    if (stats.loading) {
      const loadingLabel =
        typeof stats.loadingLabel === 'string' && stats.loadingLabel.trim()
          ? translateStatusLine(stats.loadingLabel.trim())
          : t('loading...');
      return t('{source} · {loadingLabel}', { source, loadingLabel });
    }
    if (feedState === 'fallback') {
      const detail =
        typeof stats.loadingLabel === 'string' && stats.loadingLabel.trim()
          ? translateStatusLine(stats.loadingLabel.trim())
          : stats.coverage || ago;
      return t('{state} · {source} · {detail}', {
        state: stateLabel,
        source,
        detail,
      });
    }
    if (feedState === 'partial') {
      const { acceptedRowCount, rawRowCount } = stats;
      const detail =
        Number.isInteger(acceptedRowCount) &&
        Number.isInteger(rawRowCount) &&
        acceptedRowCount >= 0 &&
        rawRowCount > acceptedRowCount
          ? t('{accepted} of {raw} records accepted', {
              accepted: acceptedRowCount,
              raw: rawRowCount,
            })
          : t('incomplete snapshot');
      return t('{state} · {source} · {detail} · {ago}', {
        state: stateLabel,
        source,
        detail,
        ago,
      });
    }
    if (feedState === 'stale') {
      // A layer drawing cached upstream data (Traffic's proxy tiles) dates the
      // row by the oldest of it, not by the load that re-served it.
      const dataAgo =
        Number(stats.oldestTileAt) > 0
          ? this._timeAgo(stats.oldestTileAt)
          : ago;
      if (typeof stats.retryInSec === 'number' && stats.retryInSec > 0) {
        return t('{state} · {source} · {ago} · retrying in {seconds}s', {
          state: stateLabel,
          source,
          ago: dataAgo,
          seconds: stats.retryInSec,
        });
      }
      return t('{state} · {source} · {ago}', {
        state: stateLabel,
        source,
        ago: dataAgo,
      });
    }
    if (typeof stats.loadingLabel === 'string' && stats.loadingLabel.trim()) {
      return t('{source} · {loadingLabel}', {
        source,
        loadingLabel: translateStatusLine(stats.loadingLabel.trim()),
      });
    }
    // Ohne Zeitangabe: beim Datentyp (eine Befliegung hat keinen Live-Stand)
    // und solange noch nie geladen wurde (statt "· nie").
    if (dataType || !stats.lastUpdate) return source;
    return t('{source} · {ago}', { source, ago });
  }

  _timeAgo(timestamp) {
    const diff = Math.floor((Date.now() - timestamp) / 1000);
    if (diff < 5) return t('just now');
    if (diff < 60) return t('{count}s ago', { count: diff });
    if (diff < 3600) return t('{count}m ago', { count: Math.floor(diff / 60) });
    return t('{count}h ago', { count: Math.floor(diff / 3600) });
  }
}
