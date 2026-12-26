import {
  stacCollectionBrowserUrl,
  stacItemBrowserUrl,
  stacItemsAtUrl,
} from '../probe/probeModel.js';
import * as Cesium from 'cesium';
import { t } from '../i18n/index.js';
import { NO_IMAGERY_HOST, resolveImageryHost } from '../maps/imageryHost.js';
import { worldClock } from '../time/worldClock.js';
import { createYearLookup } from './swisstopoYears.js';
import {
  SWISS_IMAGERY_RANK,
  addRankedImageryLayer,
} from './swissImageryOrder.js';

/**
 * @file Rasterlayer von swisstopo (Open Government Data) als eigene Datenebenen.
 *
 * Quelle ist der WMTS-Dienst von geo.admin.ch im TileMatrixSet 3857
 * (Web Mercator, XYZ-kompatibel). Kacheln, Formate, Zoomstufen und die
 * Zeitstände stammen aus
 * https://wmts.geo.admin.ch/EPSG/3857/1.0.0/WMTSCapabilities.xml (Stand
 * November 2026). Der Dienst braucht keinen Schlüssel und sendet
 * `Access-Control-Allow-Origin: *`. Nutzung gemäss den OGD-Bedingungen von
 * swisstopo: frei, mit Quellenangabe.
 *
 * Jede Ebene wird wie die OSM-Overlays (`osmOverlays.js`) auf die Fläche
 * gelegt, die der aktive Kartenstapel anbietet: auf den Globus oder auf die
 * `imageryLayers` des Google-3D-Kachelsatzes.
 *
 * Zeit: Ebenen mit `timeSeries` folgen der Weltzeit (`worldClock`). Live
 * zeigen sie den aktuellen Stand; steht die Zeitleiste auf einem anderen
 * Zeitpunkt, den Datenstand, der ihm am nächsten liegt (SWISSIMAGE Zeitreise
 * 1926–2025, Zeitreise-Kartenwerke 1844–2021).
 *
 * swissALTI3D und swissSURFACE3D sind Höhenmodelle (Raster bzw. Punktwolke);
 * der WMTS liefert davon die offiziellen Reliefschattierungen, jeweils nur
 * im aktuellen Stand. Die Rohdaten (COG/LAZ in LV95) gibt es kachelweise
 * über STAC auf data.geo.admin.ch.
 * @module data/swisstopoOverlays
 */

const WMTS_ROOT = 'https://wmts.geo.admin.ch/1.0.0';

/** Ausdehnung der swisstopo-Kacheln in WGS84 (aus den WMTS-Capabilities). */
export const SWISSTOPO_WMTS_BOUNDS = Object.freeze({
  west: 5.140242,
  south: 45.398181,
  east: 11.47757,
  north: 48.230651,
});

const CREDIT = '© swisstopo (geo.admin.ch)';

const yearRange = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

/**
 * @typedef {object} SwisstopoTimeSeries
 * @property {string} wmtsLayer Zeitabhängige WMTS-Ebene.
 * @property {string} format Kachelformat.
 * @property {number} maximumLevel Höchste Zoomstufe der Zeitreihe.
 * @property {ReadonlyArray<number>} years Verfügbare Jahresstände.
 * @property {(year: number) => string} stamp Wert der WMTS-Dimension `Time`.
 * @property {string} sheets Blatteinteilung mit den wirklichen Aufnahmejahren (swisstopoYears.js).
 * @property {(year: number) => number} at Zeitpunkt des Stands (ms, UTC).
 */

/** @type {ReadonlyArray<object>} */
export const SWISSTOPO_OVERLAYS = Object.freeze([
  Object.freeze({
    id: 'ch-swissimage',
    name: 'SWISSIMAGE',
    icon: '📷',
    source: 'swisstopo · Orthofoto 10 cm',
    wmtsLayer: 'ch.swisstopo.swissimage',
    // Die Kacheln (1 km) dieses Produkts im STAC, für die Data-Info.
    stacCollection: 'ch.swisstopo.swissimage-dop10',
    format: 'jpeg',
    maximumLevel: 20,
    opacity: 1,
    timeSeries: Object.freeze({
      wmtsLayer: 'ch.swisstopo.swissimage-product',
      sheets: 'ch.swisstopo.swissimage-product.metadata',
      format: 'jpeg',
      maximumLevel: 20,
      years: Object.freeze([1926, 1927, ...yearRange(1929, 2025)]),
      stamp: (year) => String(year),
      // Bildflüge finden im Sommerhalbjahr statt.
      at: (year) => Date.UTC(year, 6, 1),
    }),
  }),
  Object.freeze({
    id: 'ch-landeskarte',
    name: 'Landeskarte',
    icon: '🗺️',
    source: 'swisstopo · Landeskarten farbig',
    wmtsLayer: 'ch.swisstopo.pixelkarte-farbe',
    format: 'jpeg',
    maximumLevel: 19,
    opacity: 1,
    timeSeries: Object.freeze({
      wmtsLayer: 'ch.swisstopo.zeitreihen',
      sheets: 'ch.swisstopo.zeitreihen',
      format: 'png',
      maximumLevel: 18,
      years: Object.freeze(yearRange(1844, 2021)),
      stamp: (year) => `${year}1231`,
      at: (year) => Date.UTC(year, 11, 31),
    }),
  }),
  Object.freeze({
    id: 'ch-swissalti3d-relief',
    name: 'swissALTI3D Relief',
    icon: '⛰️',
    source: 'swisstopo · DTM-Reliefschattierung',
    wmtsLayer: 'ch.swisstopo.swissalti3d-reliefschattierung',
    stacCollection: 'ch.swisstopo.swissalti3d',
    format: 'png',
    maximumLevel: 18,
    opacity: 1,
  }),
  Object.freeze({
    id: 'ch-swisssurface3d-relief',
    name: 'swissSURFACE3D Relief',
    icon: '🌲',
    source: 'swisstopo · DOM-Reliefschattierung',
    wmtsLayer: 'ch.swisstopo.swisssurface3d-reliefschattierung-multidirektional',
    stacCollection: 'ch.swisstopo.swisssurface3d-raster',
    format: 'png',
    maximumLevel: 18,
    opacity: 1,
  }),
]);

/**
 * Der Datenstand einer Ebene für einen Zeitpunkt: `null` steht für den
 * aktuellen Stand, sonst das Jahr, dessen Stand `ms` am nächsten liegt. Der
 * aktuelle Stand zählt dabei als Stand "jetzt".
 * @param {object} overlay Deskriptor aus `SWISSTOPO_OVERLAYS`.
 * @param {number|null} ms Zeitpunkt, oder null für live.
 * @param {number} nowMs Wanduhr.
 * @returns {number|null}
 */
export function swisstopoStateFor(overlay, ms, nowMs) {
  const series = overlay.timeSeries;
  if (!series || ms === null || !Number.isFinite(ms)) return null;
  // Das Kalenderjahr des Zeitpunkts geht vor (Jahreseingabe der Zeitachse:
  // "1990" zeigt den Stand 1990, egal an welchem Tag er erhoben wurde).
  const calendarYear = new Date(ms).getUTCFullYear();
  if (series.years.includes(calendarYear)) return calendarYear;
  let best = null;
  let bestGap = Math.abs(nowMs - ms);
  for (const year of series.years) {
    const gap = Math.abs(series.at(year) - ms);
    if (gap < bestGap) {
      best = year;
      bestGap = gap;
    }
  }
  return best;
}

/** Kachel-URL einer Ebene im aktuellen Stand oder im Jahresstand `year`. */
export function swisstopoTileUrl(overlay, year = null) {
  const series = overlay.timeSeries;
  return year === null || !series
    ? `${WMTS_ROOT}/${overlay.wmtsLayer}/default/current/3857/{z}/{x}/{y}.${overlay.format}`
    : `${WMTS_ROOT}/${series.wmtsLayer}/default/${series.stamp(year)}/3857/{z}/{x}/{y}.${series.format}`;
}

const clampOpacity = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(1, Math.max(0.05, number)) : fallback;
};

/**
 * Ebene für einen Deskriptor erzeugen. Die Cesium-Fabriken und die Uhr sind
 * injizierbar, damit sich die Logik ohne WebGL prüfen lässt.
 */
export function createSwisstopoOverlayLayer(
  overlay,
  {
    host = resolveImageryHost,
    clock = worldClock,
    createProvider = (descriptor, year) =>
      new Cesium.UrlTemplateImageryProvider({
        url: swisstopoTileUrl(descriptor, year),
        credit: CREDIT,
        maximumLevel:
          year === null
            ? descriptor.maximumLevel
            : descriptor.timeSeries.maximumLevel,
        // Ausserhalb der Schweiz gibt es keine Kacheln: gar nicht erst anfragen.
        rectangle: Cesium.Rectangle.fromDegrees(
          SWISSTOPO_WMTS_BOUNDS.west,
          SWISSTOPO_WMTS_BOUNDS.south,
          SWISSTOPO_WMTS_BOUNDS.east,
          SWISSTOPO_WMTS_BOUNDS.north,
        ),
      }),
    createImageryLayer = (provider) => new Cesium.ImageryLayer(provider),
    fetchImpl = (...args) => globalThis.fetch(...args),
  } = {},
) {
  if (!SWISSTOPO_OVERLAYS.includes(overlay))
    throw new TypeError(`Unbekannte swisstopo-Ebene: ${overlay?.id}`);
  const series = overlay.timeSeries || null;
  let viewer = null;
  let mapStack = null;
  let unsubscribeMap = null;
  let enabled = false;
  let opacity = overlay.opacity;
  let hostInfo = { collection: null, kind: 'none' };
  /** Die eigene Imagery-Ebene, wo sie liegt und welchen Stand sie zeigt. */
  let owned = null; // { layer, collection, year }
  /** Der gewünschte Stand: null = aktuell, sonst ein Jahr. */
  let year = null;
  let releaseFollow = null;
  let unsubscribeClock = null;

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

  /** Imagery-Ebene passend zu Zustand, Fläche und Datenstand halten. */
  function sync() {
    if (!viewer) return;
    hostInfo = enabled ? resolveHost() : { collection: null, kind: 'none' };
    if (!enabled) {
      detach();
    } else if (
      !owned ||
      owned.collection !== hostInfo.collection ||
      owned.year !== year
    ) {
      detach();
      if (usable(hostInfo.collection)) {
        try {
          const layer = createImageryLayer(createProvider(overlay, year));
          layer.alpha = opacity;
          // Grundkarten bleiben unter Befliegungsrastern und Radar.
          addRankedImageryLayer(
            hostInfo.collection,
            layer,
            SWISS_IMAGERY_RANK.base,
            { layerId: overlay.id },
          );
          owned = { layer, collection: hostInfo.collection, year };
        } catch (error) {
          console.warn(`[Data:${overlay.id}] Imagery-Ebene nicht anlegbar:`, error);
        }
      }
    }
    viewer.scene?.requestRender?.();
  }

  /** Die Weltzeit hat sich bewegt: nur bei neuem Datenstand umschalten. */
  function onClock(state) {
    if (!enabled || !series) return;
    const next = swisstopoStateFor(
      overlay,
      state.live ? null : state.timeMs,
      clock.wallNow(),
    );
    if (next === year) return;
    year = next;
    sync();
  }

  const lookup = series ? createYearLookup({ layer: series.sheets, fetchImpl, onChange: () => enabled && clock.coverageChanged?.() }) : null;

  // Einmal registriert; ausgeschaltet hat die Ebene keine Zeit zu zeigen.
  const unregisterCoverage = series
    ? clock.register({
        id: overlay.id,
        name: overlay.name,
        coverage: () =>
          enabled
            ? {
                start: series.at(series.years[0]),
                end: clock.wallNow(),
              }
            : null,
        // Nur Jahre, in denen hier wirklich neu aufgenommen wurde.
        assetsIn: (box) =>
          [...lookup.statesIn(box)]
            .filter(([, state]) => series.years.includes(state))
            .map(([made, state]) => ({ id: String(made), time: series.at(state), year: true, label: String(made) })),
      })
    : null;

  return {
    id: overlay.id,
    name: overlay.name,
    icon: overlay.icon,
    source: overlay.source,
    updateInterval: 0,
    init(nextViewer) {
      viewer = nextViewer;
    },
    /** Wechsel des Kartenstapels mitmachen, damit die Ebene sichtbar bleibt. */
    attachMapStackController(controller) {
      unsubscribeMap?.();
      unsubscribeMap = null;
      mapStack = controller || null;
      const off = controller?.subscribe?.(() => {
        if (enabled) sync();
      });
      unsubscribeMap = typeof off === 'function' ? off : null;
    },
    enable() {
      enabled = true;
      if (series) {
        year = swisstopoStateFor(
          overlay,
          clock.isLive() ? null : clock.now(),
          clock.wallNow(),
        );
        releaseFollow ||= clock.hold(overlay.id);
        unsubscribeClock ||= clock.subscribe(onClock);
      }
      sync();
      clock.coverageChanged?.();
    },
    disable() {
      enabled = false;
      unsubscribeClock?.();
      unsubscribeClock = null;
      releaseFollow?.();
      releaseFollow = null;
      sync();
      clock.coverageChanged?.();
    },
    update() {
      return true;
    },
    getParams() {
      return { opacity };
    },
    setParams(params = {}) {
      if (params.opacity === undefined) return false;
      opacity = clampOpacity(params.opacity, opacity);
      if (owned) owned.layer.alpha = opacity;
      viewer?.scene?.requestRender?.();
      return true;
    },
    /**
     * Data-Info: Quelle und Datenstand der Ebene und, wo das Produkt im STAC
     * gekachelt vorliegt, die Kachel (das Item) unter dem Punkt.
     * @param {{lon:number, lat:number, east:number|null, north:number|null}} point
     * @returns {Promise<object[]>} Abschnitte für das Pop-up.
     */
    async describeAt(point) {
      if (
        !enabled ||
        !Number.isFinite(point?.lon) ||
        point.lon < SWISSTOPO_WMTS_BOUNDS.west ||
        point.lon > SWISSTOPO_WMTS_BOUNDS.east ||
        point.lat < SWISSTOPO_WMTS_BOUNDS.south ||
        point.lat > SWISSTOPO_WMTS_BOUNDS.north
      )
        return [];
      const wmtsLayer = year === null || !series ? overlay.wmtsLayer : series.wmtsLayer;
      const rows = [
        { label: t('Source'), value: overlay.source },
        { label: t('WMTS layer'), value: wmtsLayer },
        {
          label: t('Data state'),
          value: year === null ? t('current') : String(year),
        },
      ];
      const links = [];
      const collection = overlay.stacCollection;
      if (collection) {
        try {
          const response = await fetchImpl(
            stacItemsAtUrl(collection, point.lon, point.lat),
            { signal: AbortSignal.timeout(8000) },
          );
          const items = response.ok ? (await response.json()).features || [] : [];
          const dated = items
            .map((item) => ({
              id: String(item.id),
              time: Date.parse(item.properties?.datetime),
            }))
            .filter((item) => Number.isFinite(item.time))
            .sort((left, right) => right.time - left.time);
          // Der Stand des gezeigten Jahres, sonst der jüngste.
          const item =
            dated.find(
              (entry) =>
                year !== null && new Date(entry.time).getUTCFullYear() === year,
            ) || dated[0];
          if (item) {
            rows.push({ label: t('STAC item (tile)'), value: item.id });
            rows.push({
              label: t('Year of the tile'),
              value: String(new Date(item.time).getUTCFullYear()),
            });
            links.push({
              label: t('STAC Browser: item'),
              href: stacItemBrowserUrl(collection, item.id),
            });
          }
        } catch {
          /* ohne Kachelangabe weiter: die Ebene selbst ist beschrieben */
        }
        links.push({
          label: t('STAC Browser: collection'),
          href: stacCollectionBrowserUrl(collection),
        });
      }
      if (Number.isFinite(point.east))
        links.push({
          label: 'map.geo.admin.ch',
          href: `https://map.geo.admin.ch/#/map?lang=de&center=${point.east.toFixed(0)},${point.north.toFixed(0)}&z=8&layers=${wmtsLayer}`,
        });
      return [{ rank: 2, title: overlay.name, rows, links }];
    },
    /**
     * Datenstand in der Layer-Zeile, nur wenn ein älterer Stand gezeigt wird
     * (Zeitachse nicht live); der aktuelle Stand braucht keine Zeile, die
     * Liste bleibt kompakt. Ohne Deckkraft-Regler (Vorgabe für die
     * swisstopo-Ebenen); die Deckkraft bleibt über setParams einstellbar.
     */
    getRowControls() {
      if (year === null) return null;
      return {
        info: `${t('Data state')}: ${year}`,
        infoTitle: CREDIT,
      };
    },
    getStats() {
      if (enabled && !unsubscribeMap) {
        const next = resolveHost();
        if (next.collection !== hostInfo.collection) sync();
      }
      return {
        count: enabled ? 1 : 0,
        error: enabled && hostInfo.kind === 'none' ? NO_IMAGERY_HOST : null,
      };
    },
    /** Eigene Ebenen, Host und Datenstand, für Tests und Diagnosen. */
    diagnostics() {
      return {
        host: hostInfo.kind,
        ownedCount: owned ? 1 : 0,
        opacity,
        year,
      };
    },
    destroy() {
      this.disable();
      detach();
      unregisterCoverage?.();
      unsubscribeMap?.();
      unsubscribeMap = null;
      mapStack = null;
      viewer = null;
      hostInfo = { collection: null, kind: 'none' };
    },
  };
}

/** Eine Ebene pro Deskriptor, in Panel-Reihenfolge. */
export function createSwisstopoOverlayLayers(options) {
  return SWISSTOPO_OVERLAYS.map((overlay) =>
    createSwisstopoOverlayLayer(overlay, options),
  );
}
