import * as Cesium from 'cesium';
import { WEB_MERCATOR } from '../../data/webMercatorScheme.js';
import { t } from '../../i18n/index.js';
import { NO_IMAGERY_HOST, resolveImageryHost } from '../../maps/imageryHost.js';
import { worldClock } from '../../time/worldClock.js';
import {
  SWISS_IMAGERY_RANK,
  addRankedImageryLayer,
} from '../../data/swissImageryOrder.js';
import {
  RADAR_ARCHIVE_MS,
  RADAR_BOUNDS,
  RADAR_GRID,
  RADAR_MAX_GAP_MS,
  RAIN_CLASSES,
  STAC_COLLECTION_URL,
  nearestByTime,
  paintRainTile,
  rainStats,
  readOdimRainRate,
  rzcAssets,
  stacItemId,
  wgs84ToLv95,
} from './model.js';
import { formatUtc, stacCollectionBrowserUrl } from '../../probe/probeModel.js';

export * from './model.js';

/**
 * @file Datenebene "Niederschlagsradar CH": 5-Minuten-Komposite PRECIP (RZC)
 * von MeteoSchweiz.
 *
 * Ablauf: STAC-Item des UTC-Tages lesen -> passendes `rzc…h5` wählen ->
 * Datei laden und entpacken (`model.js`) -> als Kachel-Imagery auf Globus
 * oder 3D-Kachelsatz legen. Die Kacheln rechnet ein eigener Provider direkt
 * aus dem LV95-Raster (Web Mercator, XYZ): ein Einzelbild
 * (SingleTileImageryProvider) zeichnet Cesium auf dem Google-3D-Kachelsatz
 * nicht, gekachelte Imagery dagegen schon.
 *
 * Zeit: Die Ebene folgt der Weltzeit (`worldClock`). Live zeigt sie das
 * jüngste Komposit; steht die Zeitleiste auf einem anderen Zeitpunkt, das
 * Komposit, das ihm am nächsten liegt (STAC hält 14 Tage vor).
 *
 * Alles läuft im Browser; data.geo.admin.ch erlaubt CORS.
 * Quellenangabe laut Nutzungsbedingungen: "Quelle: MeteoSchweiz".
 * @module layers/meteoswissRadar
 */

export const METEOSWISS_RADAR_LAYER_ID = 'ch-meteoswiss-radar';

const TILE_SIZE = 256;
// Stufe 10: rund 100 m je Pixel in der Schweiz, genug für 1-km-Zellen.
const MAXIMUM_LEVEL = 10;
const CREDIT = 'Quelle: MeteoSchweiz (Open Data, PRECIP)';
const REQUEST_TIMEOUT_MS = 20_000;
/** Wie lange das Tagesverzeichnis des laufenden Tages gilt. */
const TODAY_INDEX_TTL_MS = 60_000;
/** Entpackte Komposite im Speicher (je rund 1.8 MB als Float32). */
const FRAME_CACHE_SIZE = 16;
/** Während des Ziehens an der Zeitleiste nicht jedes Zwischenbild laden. */
const SEEK_DEBOUNCE_MS = 180;

const defaultCanvas = (width, height) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

/**
 * Minimaler Cesium-ImageryProvider, der Web-Mercator-Kacheln aus einem
 * Radarfeld im Speicher malt. Ein Feld je Instanz: für ein anderes Komposit
 * wird die Ebene ersetzt.
 */
function createRadarTileProvider(values, createCanvas) {
  // Auch leere Kacheln in voller Grösse: eine 1x1-Kachel lässt Cesium die
  // ganze Überlagerung auf dem 3D-Kachelsatz verwerfen.
  const empty = createCanvas(TILE_SIZE, TILE_SIZE);
  return {
    tilingScheme: WEB_MERCATOR,
    rectangle: Cesium.Rectangle.fromDegrees(
      RADAR_BOUNDS.west,
      RADAR_BOUNDS.south,
      RADAR_BOUNDS.east,
      RADAR_BOUNDS.north,
    ),
    tileWidth: TILE_SIZE,
    tileHeight: TILE_SIZE,
    minimumLevel: 0,
    maximumLevel: MAXIMUM_LEVEL,
    tileDiscardPolicy: undefined,
    errorEvent: new Cesium.Event(),
    credit: new Cesium.Credit(CREDIT),
    proxy: undefined,
    hasAlphaChannel: true,
    getTileCredits: () => undefined,
    pickFeatures: () => undefined,
    requestImage(x, y, level) {
      const rgba = paintRainTile(values, x, y, level, TILE_SIZE);
      if (!rgba) return Promise.resolve(empty);
      const canvas = createCanvas(TILE_SIZE, TILE_SIZE);
      const context = canvas.getContext('2d');
      const pixels = context.createImageData(TILE_SIZE, TILE_SIZE);
      pixels.data.set(rgba);
      context.putImageData(pixels, 0, 0);
      return Promise.resolve(canvas);
    },
  };
}

async function fetchWithTimeout(fetchImpl, url, signal) {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  // Die Dateien wechseln alle 5 Minuten; kein veralteter Browser-Cache.
  const response = await fetchImpl(url, { signal: combined, cache: 'no-store' });
  if (!response.ok) {
    const error = new Error(`MeteoSwiss radar request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return response;
}

/** Eine Radar-Ebene mit eigenem Abruf- und Darstellungszyklus. */
export function createMeteoswissRadarLayer({
  fetchImpl = (...args) => globalThis.fetch(...args),
  host = resolveImageryHost,
  createCanvas = defaultCanvas,
  clock = worldClock,
} = {}) {
  const id = METEOSWISS_RADAR_LAYER_ID;
  let viewer = null;
  let mapStack = null;
  let unsubscribeMap = null;
  let enabled = false;
  // 25 % transparent, damit die Ebenen darunter erkennbar bleiben.
  let opacity = 0.75;
  /** Das gezeigte Komposit: { name, time, wetCells, maxRate, values }. */
  let shown = null;
  /** Für den eingestellten Zeitpunkt gibt es kein Komposit (ausserhalb 14 Tage). */
  let outOfRange = false;
  let lastError = null;
  let loading = false;
  let hostInfo = { collection: null, kind: 'none' };
  let owned = null; // { layer, collection }
  /** Tagesverzeichnisse: Item-ID -> { at, assets }. */
  const dayIndex = new Map();
  /** Entpackte Komposite: Name -> Frame (jüngst benutzt zuletzt). */
  const frames = new Map();
  let releaseFollow = null;
  let unsubscribeClock = null;
  let seekTimer = null;
  let seekAbort = null;
  /** Wonach zuletzt gesucht wurde: 'latest' oder der 5-Minuten-Slot. */
  let requested = null;

  const usable = (collection) => collection && !collection.isDestroyed?.();

  function detach() {
    if (!owned) return;
    const { collection, layer } = owned;
    if (usable(collection) && collection.contains(layer))
      collection.remove(layer, true);
    else if (!layer.isDestroyed?.()) layer.destroy?.();
    owned = null;
  }

  function resolveHost() {
    return (
      host({ viewer, tileset: mapStack?.getImageryHostTileset?.() }) || {
        collection: null,
        kind: 'none',
      }
    );
  }

  /** Das aktuelle Komposit auf die passende Fläche legen (oder entfernen). */
  function attach() {
    detach();
    hostInfo =
      enabled && shown ? resolveHost() : { collection: null, kind: 'none' };
    if (enabled && shown && usable(hostInfo.collection)) {
      const layer = new Cesium.ImageryLayer(
        createRadarTileProvider(shown.values, createCanvas),
      );
      layer.alpha = opacity;
      // Nächster Nachbar: die 1-km-Zellen des Radars bleiben ehrlich sichtbar.
      layer.magnificationFilter = Cesium.TextureMagnificationFilter.NEAREST;
      // Das Radar gehört über Karten und Befliegungsraster.
      addRankedImageryLayer(
        hostInfo.collection,
        layer,
        SWISS_IMAGERY_RANK.radar,
        { layerId: id },
      );
      owned = { layer, collection: hostInfo.collection };
    }
    viewer?.scene?.requestRender?.();
  }

  /** Assets eines UTC-Tages; fehlt das Item (404), eine leere Liste. */
  async function assetsOfDay(day, signal) {
    const itemId = stacItemId(day);
    const isToday = itemId === stacItemId(new Date(clock.wallNow()));
    const cached = dayIndex.get(itemId);
    if (
      cached &&
      (!isToday || clock.wallNow() - cached.at < TODAY_INDEX_TTL_MS)
    )
      return cached.assets;
    let assets = [];
    try {
      const response = await fetchWithTimeout(
        fetchImpl,
        `${STAC_COLLECTION_URL}/items/${itemId}`,
        signal,
      );
      assets = rzcAssets(await response.json());
    } catch (error) {
      // Das Item eines Tages kann (noch) fehlen; alles andere ist ein Fehler.
      if (error?.status !== 404) throw error;
    }
    dayIndex.set(itemId, { at: clock.wallNow(), assets });
    return assets;
  }

  /** Das Asset zum Zeitpunkt `ms`, oder das jüngste für `null` (live). */
  async function findAsset(ms, signal) {
    const anchor = new Date(ms ?? clock.wallNow());
    const before = new Date(anchor.getTime() - 86_400_000);
    if (ms === null) {
      // Kurz nach Mitternacht UTC liegt das jüngste Bild noch im Vortag.
      for (const day of [anchor, before]) {
        const latest = (await assetsOfDay(day, signal)).at(-1);
        if (latest) return latest;
      }
      throw new Error('No MeteoSwiss radar composite available');
    }
    if (ms < clock.wallNow() - RADAR_ARCHIVE_MS - 86_400_000) return null;
    const candidates = [
      ...(await assetsOfDay(before, signal)),
      ...(await assetsOfDay(anchor, signal)),
    ];
    const nearest = nearestByTime(candidates, ms);
    return nearest && Math.abs(nearest.time - ms) <= RADAR_MAX_GAP_MS
      ? nearest
      : null;
  }

  async function loadFrame(asset, signal) {
    const cached = frames.get(asset.name);
    if (cached) {
      frames.delete(asset.name);
      frames.set(asset.name, cached);
      return cached;
    }
    const response = await fetchWithTimeout(fetchImpl, asset.href, signal);
    const rates = await readOdimRainRate(await response.arrayBuffer());
    const frame = {
      name: asset.name,
      href: asset.href,
      time: asset.time,
      ...rainStats(rates),
      // Float32 genügt für mm/h und halbiert den Speicherbedarf.
      values: Float32Array.from(rates),
    };
    frames.set(asset.name, frame);
    while (frames.size > FRAME_CACHE_SIZE)
      frames.delete(frames.keys().next().value);
    return frame;
  }

  /** Den Zeitpunkt der Weltuhr anzeigen: live das jüngste Bild, sonst das nächste. */
  async function refresh(signal) {
    const ms = clock.isLive() ? null : clock.now();
    loading = true;
    try {
      const asset = await findAsset(ms, signal);
      if (signal?.aborted || !enabled) return;
      if (!asset) {
        outOfRange = true;
        shown = null;
        lastError = null;
        attach();
        return;
      }
      outOfRange = false;
      if (shown?.name !== asset.name) {
        const frame = await loadFrame(asset, signal);
        if (signal?.aborted || !enabled) return;
        shown = frame;
        attach();
      }
      lastError = null;
    } catch (error) {
      if (signal?.aborted) return;
      // Das letzte gute Bild bleibt stehen; die Zeile meldet die Störung.
      lastError =
        error?.name === 'TimeoutError'
          ? 'MeteoSwiss radar request timed out'
          : error?.message || 'MeteoSwiss radar unavailable';
      console.warn('[Data:MeteoSwissRadar]', error);
    } finally {
      loading = false;
      clock.coverageChanged?.();
    }
  }

  /** Die Weltzeit hat sich bewegt: nur bei neuem 5-Minuten-Slot nachladen. */
  function onClock(state) {
    if (!enabled) return;
    const wanted = state.live ? 'latest' : Math.round(state.timeMs / 300_000);
    if (wanted === requested) return;
    requested = wanted;
    clearTimeout(seekTimer);
    seekTimer = setTimeout(() => {
      seekAbort?.abort();
      seekAbort = new AbortController();
      void refresh(seekAbort.signal);
    }, SEEK_DEBOUNCE_MS);
  }

  // Einmal registriert; ausgeschaltet hat die Ebene keine Zeit zu zeigen.
  const unregisterCoverage = clock.register({
    id,
    coverage: () =>
      enabled
        ? {
            start: clock.wallNow() - RADAR_ARCHIVE_MS,
            end: clock.wallNow(),
          }
        : null,
  });

  const localTime = (date) =>
    date.toLocaleString([], {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });

  return {
    id,
    name: 'Niederschlagsradar CH',
    icon: '🌧️',
    source: 'MeteoSchweiz · PRECIP',
    // Neue Komposite erscheinen alle 5 Minuten, rund 3 Minuten nach Messende.
    updateInterval: 120_000,
    init(nextViewer) {
      viewer = nextViewer;
    },
    attachMapStackController(controller) {
      unsubscribeMap?.();
      unsubscribeMap = null;
      mapStack = controller || null;
      const off = controller?.subscribe?.(() => {
        if (enabled && shown) attach();
      });
      unsubscribeMap = typeof off === 'function' ? off : null;
    },
    enable() {
      enabled = true;
      requested = clock.isLive() ? 'latest' : Math.round(clock.now() / 300_000);
      releaseFollow ||= clock.hold(id);
      unsubscribeClock ||= clock.subscribe(onClock);
      if (shown) attach();
      clock.coverageChanged?.();
    },
    disable() {
      enabled = false;
      clearTimeout(seekTimer);
      seekAbort?.abort();
      unsubscribeClock?.();
      unsubscribeClock = null;
      releaseFollow?.();
      releaseFollow = null;
      detach();
      hostInfo = { collection: null, kind: 'none' };
      clock.coverageChanged?.();
      viewer?.scene?.requestRender?.();
    },
    async update(_viewer, { signal } = {}) {
      // Der regelmässige Abruf holt nur live neue Bilder; ein eingestellter
      // Zeitpunkt wird über die Weltuhr nachgeführt.
      if (!enabled || (!clock.isLive() && shown)) return true;
      await refresh(signal);
      return true;
    },
    /**
     * Data-Info: Messzeit des gezeigten Komposits und die Niederschlagsrate
     * in der 1-km-Zelle unter dem Punkt.
     * @param {{lon:number, lat:number}} point
     * @returns {object[]} Abschnitte für das Pop-up.
     */
    describeAt(point) {
      if (!enabled || !shown || !Number.isFinite(point?.lon)) return [];
      const [east, north] = wgs84ToLv95(point.lon, point.lat);
      const col = Math.floor((east - RADAR_GRID.eastMin) / RADAR_GRID.cellSize);
      const row = Math.floor((RADAR_GRID.northMax - north) / RADAR_GRID.cellSize);
      if (col < 0 || row < 0 || col >= RADAR_GRID.width || row >= RADAR_GRID.height)
        return [];
      const rate = shown.values[row * RADAR_GRID.width + col];
      const links = [
        {
          label: t('STAC Browser: collection'),
          href: stacCollectionBrowserUrl('ch.meteoschweiz.ogd-radar-precip'),
        },
      ];
      if (shown.href) links.push({ label: t('File (HDF5)'), href: shown.href });
      return [
        {
          rank: 1,
          title: 'Niederschlagsradar CH',
          subtitle: shown.name,
          rows: [
            { label: t('Source'), value: 'MeteoSchweiz · RZC' },
            { label: t('Measured'), value: formatUtc(shown.time) },
            {
              label: t('Rain rate'),
              value:
                Number.isFinite(rate) && rate > 0
                  ? `${rate.toFixed(2)} mm/h`
                  : t('no precipitation'),
            },
            { label: t('Cell size'), value: '1 km · CH1903+ / LV95' },
          ],
          links,
        },
      ];
    },
    getParams() {
      return { opacity };
    },
    setParams(params = {}) {
      if (params.opacity === undefined) return false;
      const value = Number(params.opacity);
      if (!Number.isFinite(value)) return false;
      opacity = Math.min(1, Math.max(0.1, value));
      if (owned) owned.layer.alpha = opacity;
      viewer?.scene?.requestRender?.();
      return true;
    },
    getRowControls() {
      const percent = Math.round(opacity * 100);
      let info = '';
      if (outOfRange) info = t('No radar image for this time (14-day archive)');
      else if (shown)
        info =
          `${t('Rain rate')} mm/h · ${localTime(shown.time)}` +
          (shown.wetCells
            ? ` · max ${shown.maxRate.toFixed(1)} mm/h`
            : ` · ${t('no precipitation')}`);
      return {
        slider: {
          id: 'opacity',
          label: t('Opacity'),
          ariaLabel: `Niederschlagsradar CH · ${t('Opacity')}`,
          min: 10,
          max: 100,
          step: 5,
          value: percent,
          valueText: `${percent}%`,
          params: (value) => ({ opacity: Number(value) / 100 }),
        },
        legend: [0, 2, 4, 6, 8, 10].map((index) => ({
          color: `rgb(${RAIN_CLASSES[index].rgb.join(',')})`,
          label: `≥ ${RAIN_CLASSES[index].label}`,
        })),
        info,
        infoTitle: CREDIT,
      };
    },
    getStats() {
      if (enabled && shown && !unsubscribeMap) {
        const next = resolveHost();
        if (next.collection !== hostInfo.collection) attach();
      }
      return {
        count: enabled && shown ? 1 : 0,
        lastUpdate: shown?.time ?? null,
        loading,
        error:
          lastError ||
          (enabled && shown && hostInfo.kind === 'none'
            ? NO_IMAGERY_HOST
            : null),
      };
    },
    diagnostics() {
      return {
        host: hostInfo.kind,
        shown: shown
          ? {
              name: shown.name,
              time: shown.time.toISOString(),
              wetCells: shown.wetCells,
            }
          : null,
        outOfRange,
        cachedFrames: frames.size,
        error: lastError,
      };
    },
    destroy() {
      this.disable();
      unregisterCoverage?.();
      unsubscribeMap?.();
      unsubscribeMap = null;
      mapStack = null;
      viewer = null;
      shown = null;
      frames.clear();
      dayIndex.clear();
    },
  };
}
