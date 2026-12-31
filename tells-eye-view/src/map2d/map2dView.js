import * as Cesium from 'cesium';
import OlMap from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/Tile.js';
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import Draw from 'ol/interaction/Draw.js';
import DoubleClickZoom from 'ol/interaction/DoubleClickZoom.js';
import Feature from 'ol/Feature.js';
import Point from 'ol/geom/Point.js';
import { Circle, Fill, Stroke, Style } from 'ol/style.js';
import XYZ from 'ol/source/XYZ.js';
import WMTS from 'ol/source/WMTS.js';
import WMTSTileGrid from 'ol/tilegrid/WMTS.js';
import Attribution from 'ol/control/Attribution.js';
import ScaleLine from 'ol/control/ScaleLine.js';
import { getPointResolution, transform, transformExtent } from 'ol/proj.js';
import { getRenderPixel } from 'ol/render.js';
import { SWISSTOPO_OVERLAYS, swisstopoStateFor } from '../data/swisstopoOverlays.js';
import { onSwipeSides, swipeSideOf, swipeSides } from '../geoprocessing/swipeSides.js';
import { onRankedImageryChange, rankedImageryLayers } from '../data/swissImageryOrder.js';
import { cesiumTileSource, drawingFeatures, drawingStyle, providerExtent, vectorFeatures, vectorStyle } from './map2dLayers.js';
import { XYZ_BASEMAP_BY_ID } from '../maps/catalog.js';
import { MIN_LEVEL as POINT_CLOUD_MIN_LEVEL, collectClouds2d, createPointCloud2dProvider } from './pointCloud2d.js';
import { hemisphereDegrees } from '../coordinates/cursorReadout.js';
import { lv95Text, swissNumber } from '../coordinates/lv95Format.js';
import { inSwissPerimeter, wgs84ToLv95 } from '../data/lv95.js';
import { lv95Bbox } from '../geoprocessing/assets.js';
import { worldClock } from '../time/worldClock.js';
import { onLocaleChange, t } from '../i18n/index.js';
import {
  GLOBE_ID,
  PROJECTION_GROUPS,
  PROJECTION_PRESETS,
  SWISS_AREA,
  customProjection,
  ensureProjection,
  parseEpsgCode,
  resolveProjection,
  transformerFor,
} from './projections.js';

/**
 * @file Die 2D-Karte neben dem Globus (Ribbon ▸ Projektion/Modell):
 * eine OpenLayers-Karte über dem Cesium-Canvas, in der gewählten Projektion
 * (projections.js). Solange sie offen ist, ruht der Globus (keine
 * Renderschleife); beim Wechsel übernimmt die eine Ansicht Mitte und Massstab
 * der anderen.
 *
 * In LV95 und LV03 kommen die swisstopo-Kacheln im eigenen Raster des
 * WMTS-Dienstes (TileMatrixSet 2056 bzw. 21781, Ursprung 2'420'000 /
 * 1'350'000, 4000 m … 0.1 m; WMTS-Capabilities von wmts.geo.admin.ch), also
 * ohne Umprojektion und scharf. In jeder anderen Projektion rechnet
 * OpenLayers die Web-Mercator-Kacheln um. Die Grundkarte folgt der Basemap
 * (swisstopo 3D → SWISSIMAGE, OSM, sonst Esri World Imagery; Dark Canvas →
 * Esri Dark Gray), darüber die eingeschalteten Ebenen in der
 * Darstellungsreihenfolge des Contents Pane: die swisstopo-Ebenen im Stand
 * der Zeitachse (in LV95/LV03 nativ), alle übrigen Rasterebenen des Globus
 * mit ihren eigenen Kachelquellen (Spezialbefliegungen, DSM-DIFF,
 * importierte COG, Radar; map2dLayers.js) und die Zeichnungen als Vektoren.
 * Punktwolken und 3D-Objekte gibt es nur im Globus.
 * @module map2d/map2dView
 */

/** Die swisstopo-Ebenen kommen nativ (WMTS), nicht über die Cesium-Kacheln. */
const SWISS_OVERLAY_IDS = new Set(SWISSTOPO_OVERLAYS.map((overlay) => overlay.id));
/** Fortlaufende Nummer je Cesium-Ebene, damit der Schlüssel Wechsel erkennt. */
const imageryIds = new WeakMap();
let nextImageryId = 1;
const imageryIdOf = (layer) => {
  if (!imageryIds.has(layer)) imageryIds.set(layer, nextImageryId++);
  return imageryIds.get(layer);
};

const WMTS_ROOT = 'https://wmts.geo.admin.ch/1.0.0';
/** Auflösungen (m/px) des swisstopo-Kachelrasters LV95/LV03, Stufe 0 … 28. */
export const SWISS_RESOLUTIONS = Object.freeze([
  4000, 3750, 3500, 3250, 3000, 2750, 2500, 2250, 2000, 1750, 1500, 1250, 1000, 750, 650, 500, 250, 100, 50, 20,
  10, 5, 2.5, 2, 1.5, 1, 0.5, 0.25, 0.1,
]);
const SWISS_GRIDS = Object.freeze({
  'EPSG:2056': Object.freeze({ matrixSet: '2056', origin: [2420000, 1350000] }),
  'EPSG:21781': Object.freeze({ matrixSet: '21781', origin: [420000, 350000] }),
});
/** Feinste Stufe je Ebene im swisstopo-Raster (TileMatrixSet 2056_28 / _27 / _26). */
const SWISS_MAX_LEVEL = Object.freeze({
  'ch.swisstopo.swissimage': 28,
  'ch.swisstopo.swissimage-product': 28,
  'ch.swisstopo.pixelkarte-farbe': 27,
  'ch.swisstopo.zeitreihen': 26,
  'ch.swisstopo.swissalti3d-reliefschattierung': 26,
  'ch.swisstopo.swisssurface3d-reliefschattierung-multidirektional': 26,
});
const ESRI_ROOT = 'https://services.arcgisonline.com/ArcGIS/rest/services';
const BASEMAPS = Object.freeze({
  imagery: { url: `${ESRI_ROOT}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, credit: '© Esri, Maxar, Earthstar Geographics', maxZoom: 19 },
  osm: { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', credit: '© OpenStreetMap contributors', maxZoom: 19 },
});
/** Die Basemap zeichnet in ein eigenes Element: Dark Canvas dunkelt nur sie ab (map2d.css). */
const GROUND = Object.freeze({ className: 'ol-layer map2d-ground' });
const SWISS_CREDIT = '© swisstopo';
const DEG = 180 / Math.PI;

/**
 * Die Statuszeile für einen Punkt der 2D-Karte: zuerst in der Projektion der
 * Karte, dann WGS 84 (wie coordinates/cursorReadout.js).
 * @param {{code: string, label: string, swiss?: boolean}} spec
 * @param {number[]} xy Koordinate in der Projektion.
 * @param {number[]} lonLat Grad.
 * @param {string} [units] Einheiten der Projektion ('m', 'degrees').
 */
export function cursorText2d(spec, xy, lonLat, units = 'm') {
  const groups = [];
  const [lon, lat] = lonLat;
  if (spec.code !== 'EPSG:4326') {
    // Kurz: ohne Klammerzusatz ("Mollweide (flächentreue Weltkarte)" → "Mollweide").
    const label = t(spec.label).replace(/\s*\([^)]*\)\s*$/, '') || spec.code;
    const system = label === spec.code ? spec.code : `${label} · ${spec.code}`;
    let parts;
    if (units === 'degrees') parts = [hemisphereDegrees(xy[1], 'N', 'S'), hemisphereDegrees(xy[0], 'E', 'W')];
    else if (spec.swiss) parts = [`E ${lv95Text(xy[0])}`, `N ${lv95Text(xy[1])}`];
    else parts = [`X ${swissNumber(xy[0])} m`, `Y ${swissNumber(xy[1])} m`];
    groups.push({ system, parts });
  }
  groups.push({
    system: 'WGS 84 · EPSG:4326',
    parts: [hemisphereDegrees(lat, 'N', 'S'), hemisphereDegrees(lon, 'E', 'W')],
  });
  return { system: groups[0].system, parts: groups[0].parts, groups };
}

/**
 * Umriss der Welt in einer Projektion (Rand des Gebiets, vorwärts gerechnet),
 * zum Abschneiden der umgerechneten Kacheln: ohne ihn endet eine Weltkarte
 * (Mollweide, Robinson …) an den Kanten der Web-Mercator-Kacheln gezackt.
 * Die Kacheln reichen bis ±85.06°; geschnitten wird knapp davor (±84°),
 * damit ihr umgerechneter Rand nicht als Zacken stehen bleibt.
 * @param {(lonLat: number[]) => number[]} forward
 * @param {number[]} area [W, S, O, N] in Grad.
 * @returns {number[][]} Punkte in Projektionseinheiten (ohne ungültige).
 */
export function worldOutline(forward, [west, south, east, north], steps = 90) {
  const s = Math.max(south, -84);
  const n = Math.min(north, 84);
  const ring = [];
  const push = (lon, lat) => {
    const xy = forward([lon, lat]);
    if (xy && Number.isFinite(xy[0]) && Number.isFinite(xy[1])) ring.push(xy);
  };
  for (let i = 0; i <= steps; i += 1) push(west + ((east - west) * i) / steps, s);
  for (let i = 1; i <= steps; i += 1) push(east, s + ((n - s) * i) / steps);
  for (let i = 1; i <= steps; i += 1) push(east - ((east - west) * i) / steps, n);
  for (let i = 1; i < steps; i += 1) push(west, n - ((n - s) * i) / steps);
  return ring;
}

/**
 * Anteil eines Fensters, der in der Schweiz liegt (LV95-Perimeter): ein Raster
 * von 9 × 7 Bildpunkten; `lonLatAt(fx, fy)` gibt für einen Bruchteil der
 * Fensterbreite/-höhe [Länge, Breite] oder null (kein Boden, z.B. Himmel).
 */
export function swissShare(lonLatAt, columns = 9, rows = 7) {
  let inside = 0;
  for (let i = 0; i < columns; i += 1)
    for (let j = 0; j < rows; j += 1) {
      const point = lonLatAt((i + 0.5) / columns, (j + 0.5) / rows);
      if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) continue;
      const [east, north] = wgs84ToLv95(point[0], point[1]);
      if (inSwissPerimeter(east, north)) inside += 1;
    }
  return inside / (columns * rows);
}

/**
 * Die Projektion der Automatik (Knopf "Projektion"): LV95, wenn die Schweiz
 * das Fenster grösstenteils füllt, sonst Web Mercator. Mit Puffer, damit die
 * Karte beim Verschieben nicht hin- und herspringt: aus LV95 erst unter 35 %,
 * aus Web Mercator erst ab 60 %; beim Einschalten ab 50 %.
 * @param {number} share Anteil 0…1 (`swissShare`).
 * @param {string|null} current Die gezeigte Projektion, oder null.
 */
export function autoProjectionId(share, current) {
  if (current === 'lv95') return share < 0.35 ? 'web-mercator' : 'lv95';
  if (current === 'web-mercator') return share >= 0.6 ? 'lv95' : 'web-mercator';
  return share >= 0.5 ? 'lv95' : 'web-mercator';
}

/** Auflösung in Projektionseinheiten für `metersPerPixel` am Punkt `center`. */
export function resolutionFor(projection, metersPerPixel, center) {
  const unit = projection.getMetersPerUnit?.() || 1;
  let point = Number.NaN;
  try {
    point = getPointResolution(projection, 1, center, 'm');
  } catch {
    /* ausserhalb der Projektion */
  }
  return Number.isFinite(point) && point > 0 ? metersPerPixel / point : metersPerPixel / unit;
}

/**
 * @param {object} options
 * @param {Cesium.Viewer} options.viewer Der Globus.
 * @param {object} options.dataManager Die Datenebenen (getAll, isEnabled, getLayerParams, subscribe).
 * @param {object} [options.basemap] Basemap-Steuerung (getState, subscribe).
 * @param {(view: object) => void} options.publish Menü "Projektion".
 * @param {(view: object|null) => void} [options.publishCursor] Statuszeile.
 * @param {(actions: object) => () => void} [options.connect] Knöpfe des Menüs.
 * @param {(active: boolean) => void} [options.onActiveChange] 2D an/aus.
 * @param {Function} [options.fetchImpl] Für "Koordinatensystem…" (epsg.io).
 * @param {{rankOf: Function, subscribe: Function}} [options.drawOrder]
 *   Darstellungsreihenfolge des Contents Pane (ui/layerPanel/drawOrder.js).
 * @param {{list: Function, onChange: Function}} [options.annotations]
 *   Whiteboard (Zeichnungen) für die Vektorebene.
 * @param {{drawn: Function, subscribe: Function}} [options.features]
 *   Alle Vektor-Layer mit ihrer Symbologie (features/featureHub.js); ersetzt
 *   dann die Vektorebene des Whiteboards.
 */
export function initMap2d({
  viewer,
  dataManager,
  drawOrder = null,
  annotations = null,
  features = null,
  basemap = null,
  publish = () => {},
  publishCursor = () => {},
  connect = () => () => {},
  onActiveChange = () => {},
  fetchImpl,
}) {
  if (!viewer?.container) return null;
  let destroyed = false;
  let active = GLOBE_ID;
  let spec = null;
  /** Automatik: LV95, solange die Schweiz das Fenster grösstenteils füllt, sonst Web Mercator. */
  let auto = false;
  let entryGround = 0;
  /** Mitte, für die eine Projektion "aus der Ansicht" gewählt wurde. */
  let chosenAt = null;
  let busy = false;
  let error = '';
  let layerKey = '';
  let olMap = null;
  /** Weltumriss der aktuellen Projektion (Projektionseinheiten), oder null. */
  let outline = null;
  /** Nachgeschlagene Koordinatensysteme dieser Sitzung (epsg:<code> → spec). */
  const customs = new Map();

  const element = document.createElement('div');
  element.id = 'map2d';
  element.className = 'map2d';
  element.hidden = true;
  element.setAttribute('role', 'application');
  viewer.container.appendChild(element);

  // Für das Menü genügt die Mitte ohne Geländehöhe (sampleHeight kostet).
  const centerNow = () =>
    (active === GLOBE_ID ? globeView({ sample: false }).center : map2dState()?.center) || null;

  function present() {
    if (destroyed) return;
    const center = centerNow();
    const groups = PROJECTION_GROUPS.map((group) => ({
      id: group.id,
      label: t(group.label),
      options: PROJECTION_PRESETS.filter((entry) => entry.group === group.id).map((entry) => {
        const resolved = entry.dynamic && center ? resolveProjection(entry.id, { center }) : entry;
        return {
          id: entry.id,
          label: t(entry.label),
          code: entry.dynamic ? resolved?.code?.startsWith('EPSG:') ? resolved.code : resolved?.detail || '' : entry.code,
          selected: active === entry.id,
        };
      }),
    }));
    if (customs.size)
      groups.push({
        id: 'custom',
        label: t('Coordinate systems'),
        options: [...customs.values()].map((entry) => ({
          id: entry.id,
          label: entry.label,
          code: entry.code,
          selected: active === entry.id,
        })),
      });
    const next = active === GLOBE_ID ? resolveProjection(autoProjectionId(globeSwissShare(), null)) : null;
    publish({
      active,
      is2d: active !== GLOBE_ID,
      auto,
      activeLabel: spec ? t(spec.label) : t('Geoid'),
      activeCode: spec?.code || '',
      // Was der Knopf "Projektion" jetzt wählen würde.
      defaultLabel: next ? t(next.label) : '',
      groups,
      busy,
      error,
    });
  }

  function setError(text) {
    error = text || '';
    present();
  }

  // ── Kamera: Globus ↔ 2D ──
  const frustumFovy = () => viewer.camera.frustum?.fovy ?? Cesium.Math.toRadians(60);
  const canvasHeight = () => viewer.scene.canvas.clientHeight || viewer.scene.canvas.height || 1;

  /** Mitte, Massstab und (mit `sample`) Geländehöhe der Globusansicht. */
  function globeView({ sample = true } = {}) {
    const { scene, camera } = viewer;
    const canvas = scene.canvas;
    const screenCenter = new Cesium.Cartesian2((canvas.clientWidth || canvas.width) / 2, canvasHeight() / 2);
    const ellipsoid = Cesium.Ellipsoid.WGS84;
    let target = camera.pickEllipsoid(screenCenter, ellipsoid);
    if (target) {
      let ground = 0;
      try {
        if (sample && scene.sampleHeightSupported) {
          const sampled = scene.sampleHeight(Cesium.Cartographic.fromCartesian(target));
          if (Number.isFinite(sampled)) ground = sampled;
        }
      } catch {
        /* ohne Höhe: auf dem Ellipsoid */
      }
      if (ground) {
        const radii = ellipsoid.radii;
        const lifted = new Cesium.Ellipsoid(radii.x + ground, radii.y + ground, radii.z + ground);
        target = camera.pickEllipsoid(screenCenter, lifted) ?? target;
      }
      const carto = Cesium.Cartographic.fromCartesian(target);
      const distance = Cesium.Cartesian3.distance(camera.positionWC, target);
      return {
        center: { lon: carto.longitude * DEG, lat: carto.latitude * DEG },
        metersPerPixel: (2 * distance * Math.tan(frustumFovy() / 2)) / canvasHeight(),
        ground,
      };
    }
    // Blick über den Horizont: senkrecht unter der Kamera.
    const camCarto = camera.positionCartographic;
    return {
      center: { lon: camCarto.longitude * DEG, lat: camCarto.latitude * DEG },
      metersPerPixel: (2 * Math.max(camCarto.height, 1000) * Math.tan(frustumFovy() / 2)) / canvasHeight(),
      ground: 0,
    };
  }

  /** Anteil des Globus-Fensters in der Schweiz (Raster von Bildpunkten; Himmel zählt als aussen). */
  function globeSwissShare() {
    const { scene, camera } = viewer;
    const canvas = scene.canvas;
    const width = canvas.clientWidth || canvas.width || 1;
    const height = canvasHeight();
    return swissShare((fx, fy) => {
      const hit = camera.pickEllipsoid(new Cesium.Cartesian2(fx * width, fy * height), Cesium.Ellipsoid.WGS84);
      if (!hit) return null;
      const carto = Cesium.Cartographic.fromCartesian(hit);
      return [carto.longitude * DEG, carto.latitude * DEG];
    });
  }

  /** Anteil des 2D-Fensters in der Schweiz. */
  function mapSwissShare() {
    const size = olMap?.getSize();
    if (!size) return 0;
    const projection = olMap.getView().getProjection();
    return swissShare((fx, fy) => {
      const coordinate = olMap.getCoordinateFromPixel([fx * size[0], fy * size[1]]);
      return coordinate ? transform(coordinate, projection, 'EPSG:4326') : null;
    });
  }

  /** Mitte und Massstab der 2D-Karte, oder null. */
  function map2dState() {
    const view = olMap?.getView();
    const center = view?.getCenter();
    const resolution = view?.getResolution();
    if (!center || !Number.isFinite(resolution)) return null;
    const projection = view.getProjection();
    const [lon, lat] = transform(center, projection, 'EPSG:4326');
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    let metersPerPixel = resolution * (projection.getMetersPerUnit?.() || 1);
    try {
      const point = getPointResolution(projection, resolution, center, 'm');
      if (Number.isFinite(point) && point > 0) metersPerPixel = point;
    } catch {
      /* Näherung über die Einheit */
    }
    return { center: { lon, lat }, metersPerPixel };
  }

  function pauseGlobe() {
    viewer.useDefaultRenderLoop = false;
  }
  function resumeGlobe() {
    viewer.useDefaultRenderLoop = !document.hidden;
    viewer.scene.requestRender?.();
  }

  // ── Ebenen ──
  const xyzLayer = ({ url, credit, maxZoom }, extra = {}) =>
    new TileLayer({
      source: new XYZ({ url, maxZoom, attributions: credit, crossOrigin: 'anonymous' }),
      ...extra,
    });

  /** Eine swisstopo-Ebene: im LV95/LV03-Raster nativ, sonst Web Mercator umgerechnet. */
  function swissLayer({ wmtsLayer, format, time = 'current' }, projection, extra = {}) {
    const grid = SWISS_GRIDS[spec.code];
    if (grid) {
      const resolutions = SWISS_RESOLUTIONS.slice(0, (SWISS_MAX_LEVEL[wmtsLayer] ?? 26) + 1);
      return new TileLayer({
        source: new WMTS({
          url: `${WMTS_ROOT}/${wmtsLayer}/default/{Time}/${grid.matrixSet}/{TileMatrix}/{TileCol}/{TileRow}.${format}`,
          requestEncoding: 'REST',
          layer: wmtsLayer,
          matrixSet: grid.matrixSet,
          format: `image/${format}`,
          style: 'default',
          dimensions: { Time: time },
          projection,
          tileGrid: new WMTSTileGrid({
            origin: grid.origin,
            resolutions,
            matrixIds: resolutions.map((_, index) => String(index)),
          }),
          attributions: SWISS_CREDIT,
          crossOrigin: 'anonymous',
          wrapX: false,
        }),
        extent: projection.getExtent() || undefined,
        ...extra,
      });
    }
    let extent;
    try {
      extent = transformExtent([...SWISS_AREA], 'EPSG:4326', projection);
      if (!extent.every(Number.isFinite)) extent = undefined;
    } catch {
      extent = undefined;
    }
    const url =
      time === 'current'
        ? `${WMTS_ROOT}/${wmtsLayer}/default/current/3857/{z}/{x}/{y}.${format}`
        : `${WMTS_ROOT}/${wmtsLayer}/default/${time}/3857/{z}/{x}/{y}.${format}`;
    return xyzLayer({ url, credit: SWISS_CREDIT, maxZoom: 20 }, { extent, ...extra });
  }

  /** Die eingeschalteten swisstopo-Ebenen im Stand der Zeitachse. */
  function overlayEntries() {
    const live = worldClock.isLive?.() !== false;
    const ms = live ? null : worldClock.now?.();
    const wall = worldClock.wallNow?.() ?? Date.now();
    const entries = [];
    for (const overlay of SWISSTOPO_OVERLAYS) {
      if (!dataManager?.isEnabled?.(overlay.id)) continue;
      const params = dataManager.getLayerParams?.(overlay.id) || {};
      const opacity = Number.isFinite(Number(params.opacity)) ? Number(params.opacity) : overlay.opacity;
      const year = swisstopoStateFor(overlay, ms, wall);
      const series = year !== null ? overlay.timeSeries : null;
      entries.push({
        id: overlay.id,
        wmtsLayer: series ? series.wmtsLayer : overlay.wmtsLayer,
        format: series ? series.format : overlay.format,
        time: series ? series.stamp(year) : 'current',
        opacity,
        rank: drawOrder?.rankOf?.(overlay.id) ?? 0,
      });
    }
    // Darstellungsreihenfolge: unterste zuerst (OpenLayers zeichnet spätere darüber).
    return entries.sort((a, b) => a.rank - b.rank);
  }

  function basemapEntry() {
    const state = basemap?.getState?.() || {};
    const selected = state.options?.find((option) => option.selected)?.id || '';
    return { selected, dark: Boolean(state.darkCanvas) };
  }

  /**
   * Die übrigen Rasterebenen des Globus (mit Layer-Id, gezeigt, nicht
   * swisstopo): dieselben Cesium-Kachelquellen in der 2D-Karte.
   */
  function imageryEntries() {
    return rankedImageryLayers()
      .filter(({ layer, layerId }) => !SWISS_OVERLAY_IDS.has(layerId) && (layer.show !== false || layer.gevFlatOnly) && layer.imageryProvider)
      .map(({ layer, layerId, rank }) => ({
        kind: 'cesium',
        id: `${layerId}#${imageryIdOf(layer)}`,
        rank,
        opacity: Number.isFinite(layer.alpha) ? layer.alpha : 1,
        layer,
      }));
  }

  /** OpenLayers-Ebene je Cesium-Ebene (bleibt, solange die Cesium-Ebene bleibt). */
  const cesiumLayers = new WeakMap();
  function cesiumLayer(entry, projection) {
    let item = cesiumLayers.get(entry.layer);
    if (!item || item.code !== spec.code) {
      const source = cesiumTileSource(entry.layer.imageryProvider);
      if (!source) return null;
      item = {
        code: spec.code,
        layer: new TileLayer({ source, extent: providerExtent(entry.layer.imageryProvider, projection) }),
      };
      cesiumLayers.set(entry.layer, item);
    }
    item.layer.setOpacity(entry.opacity);
    return item.layer;
  }

  // Zeichnungen: eine Vektorebene, die dem Whiteboard folgt.
  const drawingsSource = new VectorSource();
  const drawingsLayer = new VectorLayer({ source: drawingsSource, style: features ? vectorStyle : drawingStyle, zIndex: 0 });
  // Feature-Layer und lokale Dateien: je eine Vektorebene an ihrer Stelle im Contents Pane.
  const vectorLayers = {
    drawings: drawingsLayer,
    'feature-layers': new VectorLayer({ source: new VectorSource(), style: vectorStyle, zIndex: 0 }),
    'imported-layers': new VectorLayer({ source: new VectorSource(), style: vectorStyle, zIndex: 0 }),
  };
  const VECTOR_LAYER_OF = { drawings: 'drawings', feature: 'feature-layers', import: 'imported-layers' };
  function syncDrawings() {
    if (!olMap || active === GLOBE_ID) return;
    if (features) {
      const projection = olMap.getView().getProjection();
      const lists = { drawings: [], 'feature-layers': [], 'imported-layers': [] };
      for (const { layer, items } of features.drawn({ all: true })) lists[VECTOR_LAYER_OF[layer.kind]]?.push(...vectorFeatures(items, projection).map((entry) => (entry.setId(`${layer.id}|${entry.getId()}`), entry)));
      for (const [id, list] of Object.entries(lists)) {
        const source = vectorLayers[id].getSource();
        source.clear(true);
        source.addFeatures(list);
      }
      return;
    }
    drawingsSource.clear(true);
    drawingsSource.addFeatures(drawingFeatures(annotations?.list?.() || [], olMap.getView().getProjection()));
  }

  // ── Werkzeuge in der 2D-Karte (Zeichnen, Messen, Abfragen) ──
  const SKETCH_COLOR = '#2f96e0';
  const sketchSource = new VectorSource();
  const sketchLayer = new VectorLayer({
    source: sketchSource,
    // Weisser Saum unter der Linie: auch auf bunten Hintergrundkarten gut zu sehen.
    style: [
      new Style({ stroke: new Stroke({ color: '#fff', width: 7 }) }),
      new Style({
        stroke: new Stroke({ color: SKETCH_COLOR, width: 3 }),
        fill: new Fill({ color: 'rgba(47, 150, 224, 0.2)' }),
        image: new Circle({ radius: 6, fill: new Fill({ color: SKETCH_COLOR }), stroke: new Stroke({ color: '#fff', width: 2 }) }),
      }),
    ],
  });
  /** @type {{kind: string, type?: string, onDone?: Function, onClick?: Function}|null} */
  let tool = null;
  let drawInteraction = null;

  /** Die Punkte einer gezeichneten Geometrie in Grad (Fläche ohne Schlusspunkt). */
  function lonLatsOf(geometry) {
    const projection = olMap.getView().getProjection();
    const type = geometry.getType();
    let coordinates = [];
    if (type === 'Point') coordinates = [geometry.getCoordinates()];
    else if (type === 'LineString') coordinates = geometry.getCoordinates();
    else if (type === 'Polygon') coordinates = geometry.getCoordinates()[0].slice(0, -1);
    return coordinates.map((coordinate) => transform(coordinate, projection, 'EPSG:4326'));
  }

  /** Das Werkzeug in der 2D-Karte an- bzw. abhängen (auch nach jedem Wechsel der Projektion). */
  function applyTool() {
    if (!olMap) return;
    if (drawInteraction) {
      olMap.removeInteraction(drawInteraction);
      drawInteraction = null;
    }
    if (!tool) sketchSource.clear();
    if (!tool?.type || active === GLOBE_ID) return;
    drawInteraction = new Draw({ source: sketchSource, type: tool.type, style: sketchLayer.getStyle() });
    drawInteraction.on('drawstart', () => sketchSource.clear());
    drawInteraction.on('drawend', (event) => {
      const current = tool;
      const coordinates = lonLatsOf(event.feature.getGeometry());
      current?.onDone?.(coordinates);
      // Gezeichnetes erscheint als Zeichnung (Whiteboard); Gemessenes bleibt stehen.
      if (current?.kind === 'draw') setTimeout(() => sketchSource.clear(), 0);
    });
    olMap.addInteraction(drawInteraction);
  }

  /** Enter schliesst eine Zeichnung ab, wie auf dem Globus. */
  function onDrawKey(event) {
    if (event.key !== 'Enter' || !drawInteraction || event.target?.closest?.('input, textarea, select, button')) return;
    drawInteraction.finishDrawing();
  }
  globalThis.document?.addEventListener?.('keydown', onDrawKey);

  function setTool(next) {
    tool = next || null;
    applyTool();
  }

  /** Klick für die Abfragen (Data-Info, Info-XYZ), mit Markierung an der Stelle. */
  function onMapClick(event) {
    if (!tool?.onClick || !spec) return;
    const projection = olMap.getView().getProjection();
    const [lon, lat] = transform(event.coordinate, projection, 'EPSG:4326');
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    sketchSource.clear();
    sketchSource.addFeature(new Feature({ geometry: new Point(event.coordinate) }));
    const original = event.originalEvent;
    tool.onClick({ lon, lat }, { x: original?.clientX ?? 0, y: original?.clientY ?? 0 });
  }

  /** Ebenen neu zusammenstellen, wenn sich etwas geändert hat. */
  // Punktwolken als Draufsicht (pointCloud2d.js), unter den Zeichnungen.
  // Je Seite von Swipe eine Ebene; ohne Swipe nur `both`.
  const pointClouds = ['both', 'left', 'right'].map((side) => {
    const collect = () => collectClouds2d(dataManager, (id) => swipeSideOf(id) === side);
    const source = cesiumTileSource(createPointCloud2dProvider({ getClouds: collect }));
    return { side, collect, source, key: '', layer: new TileLayer({ source, minZoom: POINT_CLOUD_MIN_LEVEL - 0.5, zIndex: 0 }) };
  });

  /**
   * Kachelebenen, die schon in der Karte sind, bleiben dieselben Objekte: Sonst
   * lüde die Basemap neu, sobald ein Layer dazukommt.
   */
  let kept = new Map();

  function syncLayers(force = false) {
    if (!olMap || active === GLOBE_ID || !spec) return;
    const base = basemapEntry();
    const overlays = overlayEntries().map((entry) => ({ kind: 'swiss', ...entry }));
    const imagery = imageryEntries();
    const vectorIds = features ? Object.keys(vectorLayers) : ['drawings'];
    // Darstellungsreihenfolge: unterste zuerst (OpenLayers zeichnet spätere darüber).
    // Swipe: jede Ebene auf ihrer Seite; die einzelnen Aufnahmen über allen Rastern.
    const extras = (swipeSides()?.extras ?? []).map(({ layer, side }) => ({ kind: 'cesium', id: `swipe#${imageryIdOf(layer)}`, rank: 1e7, opacity: 1, layer, side }));
    const stack = [...overlays, ...imagery, ...extras, ...vectorIds.map((id) => ({ kind: 'drawings', id, rank: drawOrder?.rankOf?.(id) ?? Number.MAX_SAFE_INTEGER }))]
      .map((entry) => ({ ...entry, side: entry.side ?? swipeSideOf(entry.id.split('#')[0]) }))
      .filter((entry) => entry.side !== 'none')
      .sort((a, b) => (extras.length ? (a.kind === 'drawings') - (b.kind === 'drawings') : 0) || a.rank - b.rank);
    const clouds = pointClouds.map((item) => {
      const ids = item.collect().map((cloud) => cloud.id).join(',');
      if (ids !== item.key) {
        item.key = ids;
        item.source?.refresh();
      }
      return ids;
    });
    const key = JSON.stringify([
      spec.code,
      base,
      stack.map(({ kind, id, rank, opacity, time, wmtsLayer, side }) => [kind, id, rank, opacity, time, wmtsLayer, side]),
      clouds,
    ]);
    if (!force && key === layerKey) return;
    layerKey = key;
    const projection = olMap.getView().getProjection();
    const layers = [];
    const next = new Map();
    const keep = (parts, create) => {
      const id = JSON.stringify([spec.code, ...parts]);
      const layer = next.get(id) ?? kept.get(id) ?? create();
      next.set(id, layer);
      return layer;
    };
    // 2D-Basemaps aus dem Katalog (Ribbon ▸ Viewer ▸ Basemap) wie auf dem Globus.
    const tiles = XYZ_BASEMAP_BY_ID[base.selected];
    const chosen = tiles
      ? { url: tiles.url.replace('{s}', `{${tiles.subdomains?.[0] || 'a'}-${tiles.subdomains?.at(-1) || 'c'}}`), credit: tiles.credit, maxZoom: tiles.maxZoom }
      : null;
    const ground = chosen || (base.selected === 'osm' ? BASEMAPS.osm : BASEMAPS.imagery);
    // Karten von swisstopo im eigenen Gitter (LV95): 1:1 und scharf statt umgerechnet.
    const swissBase = /\/1\.0\.0\/(ch\.swisstopo[^/]+)\//.exec(tiles?.url)?.[1];
    layers.push(
      swissBase
        ? keep(['basemap', swissBase], () => swissLayer({ wmtsLayer: swissBase, format: 'jpeg' }, projection, GROUND))
        : keep(['xyz', ground.url], () => xyzLayer(ground, GROUND)),
    );
    // Dark Canvas wie auf dem Globus: dasselbe Bild, grau und dunkel, die Layer in Farbe.
    element.classList.toggle('is-dark-canvas', base.dark);
    if (base.selected === 'swisstopo')
      layers.push(keep(['basemap', 'ch.swisstopo.swissimage'], () => swissLayer({ wmtsLayer: 'ch.swisstopo.swissimage', format: 'jpeg' }, projection, GROUND)));
    const addClouds = () => {
      for (const { side, key: ids, source, layer } of pointClouds) if (ids && source && !layers.includes(layer)) layers.push(onSide(layer, side));
    };
    for (const entry of stack) {
      if (entry.kind === 'swiss') {
        const layer = keep(['swiss', entry.id, entry.wmtsLayer, entry.time, entry.format], () => swissLayer(entry, projection));
        layer.setOpacity(entry.opacity ?? 1);
        layers.push(onSide(layer, entry.side));
      } else if (entry.kind === 'cesium') {
        const layer = cesiumLayer(entry, projection);
        if (layer) layers.push(onSide(layer, entry.side));
      } else {
        addClouds();
        layers.push(onSide(vectorLayers[entry.id], entry.side));
      }
    }
    addClouds();
    if (outline) for (const layer of layers) if (!Object.values(vectorLayers).includes(layer)) clipToOutline(layer);
    // Zuoberst: was ein Werkzeug gerade zeichnet bzw. abfragt.
    layers.push(sketchLayer);
    kept = next;
    // Nur ändern, was anders ist; was bleibt, behält seine geladenen Kacheln.
    const shown = olMap.getLayers();
    for (const layer of [...shown.getArray()]) if (!layers.includes(layer)) shown.remove(layer);
    layers.forEach((layer, index) => {
      if (shown.item(index) === layer) return;
      shown.remove(layer);
      shown.insertAt(index, layer);
    });
    syncDrawings();
  }

  /** Swipe: eine Ebene nur auf ihrer Seite der Trennlinie zeichnen. */
  const sideByLayer = new WeakMap();
  function onSide(layer, side) {
    if (!sideByLayer.has(layer)) {
      if (side === 'both') return layer;
      let saved = false;
      layer.on('prerender', (event) => {
        const own = sideByLayer.get(layer);
        const { context } = event;
        saved = Boolean(context && own !== 'both' && swipeSides());
        if (!saved) return;
        const [width, height] = olMap.getSize();
        const x = Math.min(width, Math.max(0, swipeSides().x() - element.getBoundingClientRect().left));
        const [from, to] = own === 'left' ? [0, x] : [x, width];
        context.save();
        context.beginPath();
        [[from, 0], [to, 0], [to, height], [from, height]].forEach((pixel, index) => {
          const [px, py] = getRenderPixel(event, pixel);
          if (index) context.lineTo(px, py);
          else context.moveTo(px, py);
        });
        context.closePath();
        context.clip();
      });
      layer.on('postrender', (event) => {
        if (saved) event.context?.restore();
        saved = false;
      });
    }
    sideByLayer.set(layer, side);
    return layer;
  }

  /** Eine Ebene beim Zeichnen auf den Weltumriss beschneiden (einmal je Ebene). */
  const clipped = new WeakSet();
  function clipToOutline(layer) {
    if (clipped.has(layer)) return;
    clipped.add(layer);
    layer.on('prerender', (event) => {
      const context = event.context;
      if (!outline?.length || !context) return;
      context.save();
      context.beginPath();
      outline.forEach((coordinate, index) => {
        const [x, y] = getRenderPixel(event, olMap.getPixelFromCoordinate(coordinate));
        if (index) context.lineTo(x, y);
        else context.moveTo(x, y);
      });
      context.closePath();
      context.clip();
    });
    layer.on('postrender', (event) => {
      if (outline?.length) event.context?.restore();
    });
  }

  /** Die 2D-Karte für Selektion und Editieren (features/surface.js): Bildpunkte ↔ Grad. */
  const frameListeners = new Set();
  const moveListeners = new Set();
  const mapSurface = {
    kind: '2d',
    element,
    toLonLat({ x, y }) {
      const coordinate = olMap?.getCoordinateFromPixel([x, y]);
      const lonLat = coordinate && transform(coordinate, olMap.getView().getProjection(), 'EPSG:4326');
      return lonLat?.every(Number.isFinite) ? lonLat.slice(0, 2) : null;
    },
    toScreen(lonLat) {
      const coordinate = transform(lonLat, 'EPSG:4326', olMap.getView().getProjection());
      const pixel = coordinate.every(Number.isFinite) ? olMap.getPixelFromCoordinate(coordinate) : null;
      return pixel ? { x: pixel[0], y: pixel[1] } : null;
    },
    requestFrame: () => olMap?.render(),
    setZoomOnDoubleClick(on) {
      olMap?.getInteractions().forEach((interaction) => {
        if (interaction instanceof DoubleClickZoom) interaction.setActive(on);
      });
    },
  };

  function ensureMap() {
    if (olMap) return;
    olMap = new OlMap({
      target: element,
      controls: [new Attribution({ collapsible: false }), new ScaleLine({ units: 'metric', bar: false })],
      layers: [],
    });
    olMap.on('postrender', () => {
      if (active !== GLOBE_ID) for (const listener of frameListeners) listener();
    });
    olMap.on('moveend', () => {
      if (active !== GLOBE_ID) for (const listener of moveListeners) listener();
    });
    olMap.on('pointermove', (event) => {
      if (event.dragging || !spec) return;
      const projection = olMap.getView().getProjection();
      const lonLat = transform(event.coordinate, projection, 'EPSG:4326');
      // Ausserhalb der Karte liefert die Umkehrung den Rand: die Rückrechnung
      // landet dann nicht wieder unter dem Zeiger.
      const back = lonLat.every(Number.isFinite) ? transform(lonLat, 'EPSG:4326', projection) : null;
      const tolerance = (olMap.getView().getResolution() || 1) * 2;
      if (
        !back?.every(Number.isFinite) ||
        Math.hypot(back[0] - event.coordinate[0], back[1] - event.coordinate[1]) > tolerance
      ) {
        publishCursor({ system: '', parts: [] });
        return;
      }
      publishCursor(cursorText2d(spec, event.coordinate, lonLat, projection.getUnits()));
    });
    element.addEventListener('pointerleave', () => publishCursor(null));
    // Die Automatik richtet sich nach dem Fenster (LV95 ↔ Web Mercator).
    olMap.on('moveend', () => followView());
    // Abfragen (Data-Info, Info-XYZ) per Klick, solange sie aktiv sind.
    olMap.on('singleclick', onMapClick);
  }

  /** Die 2D-Karte in `next` zeigen, mit Mitte und Massstab von `from`. */
  function show(next, from) {
    const projection = ensureProjection(next);
    spec = next;
    // Welt- und Polarkarten: am Umriss abschneiden (Web Mercator füllt ihr Rechteck).
    outline =
      (next.group === 'world' || next.group === 'polar') && next.code !== 'EPSG:3857'
        ? worldOutline(transformerFor(next).forward, next.area)
        : null;
    ensureMap();
    element.hidden = false;
    document.body.classList.add('gev-map2d');
    olMap.updateSize();
    const size = olMap.getSize() || [element.clientWidth || 1, element.clientHeight || 1];
    const extent = projection.getExtent();
    const unit = projection.getMetersPerUnit?.() || 1;
    const maxResolution = extent
      ? Math.max((extent[2] - extent[0]) / size[0], (extent[3] - extent[1]) / size[1]) * 1.5
      : undefined;
    // LV95/LV03: auf den Stufen des swisstopo-Rasters, damit die Kacheln 1:1
    // und scharf erscheinen (wie map.geo.admin.ch); sonst stufenlos.
    const view = new View({
      projection,
      extent: next.swiss ? extent : undefined,
      constrainOnlyCenter: true,
      showFullExtent: true,
      ...(next.swiss
        ? { resolutions: [...SWISS_RESOLUTIONS], constrainResolution: true }
        : { maxResolution, minResolution: 0.02 / unit }),
    });
    olMap.setView(view);
    let center = from?.center ? transform([from.center.lon, from.center.lat], 'EPSG:4326', projection) : null;
    const inside =
      center?.every(Number.isFinite) &&
      (!extent || (center[0] >= extent[0] && center[0] <= extent[2] && center[1] >= extent[1] && center[1] <= extent[3]));
    if (inside && from?.metersPerPixel) {
      view.setCenter(center);
      const resolution = resolutionFor(projection, from.metersPerPixel, center);
      if (next.swiss) view.setResolution(view.getConstrainedResolution(resolution));
      else view.setResolution(Math.min(maxResolution ?? Infinity, Math.max(0.02 / unit, resolution)));
    } else if (extent) view.fit(extent, { size });
    else view.setCenter([0, 0]);
    layerKey = '';
    // Skizzen gehören zur vorigen Projektion.
    sketchSource.clear();
    syncLayers(true);
    applyTool();
  }

  /**
   * Projektion wählen (oder `globe` für den Globus). Aus dem Menü gewählt
   * endet die Automatik; `auto` hält sie (Knopf "Projektion", Nachführung).
   */
  function choose(id, { auto: keepAuto = false, view = null, at = null } = {}) {
    if (destroyed) return false;
    if (id === GLOBE_ID) return leave();
    const from = view ?? (active === GLOBE_ID ? globeView() : map2dState() || globeView());
    const center = at ?? from.center;
    const next = resolveProjection(id, { center, custom: customs.get(id) });
    if (!next) return false;
    try {
      ensureProjection(next);
    } catch (failure) {
      console.warn('[Map2D] projection failed:', failure);
      setError(t('This projection cannot be shown: {error}', { error: failure?.message || failure }));
      return false;
    }
    const entering = active === GLOBE_ID;
    if (entering) {
      entryGround = from.ground || 0;
      pauseGlobe();
    }
    error = '';
    active = id;
    chosenAt = center;
    auto = keepAuto;
    try {
      show(next, from);
    } catch (failure) {
      console.warn('[Map2D] map failed:', failure);
      active = GLOBE_ID;
      spec = null;
      element.hidden = true;
      document.body.classList.remove('gev-map2d');
      resumeGlobe();
      setError(t('This projection cannot be shown: {error}', { error: failure?.message || failure }));
      return false;
    }
    present();
    if (entering) notifyActive(true);
    return true;
  }

  /** Wer den Wechsel zwischen Globus und 2D-Karte wissen will. */
  const activeListeners = new Set();
  function notifyActive(on) {
    onActiveChange(on);
    for (const listener of [...activeListeners]) listener(on);
  }

  /** Zurück zum Globus, mit Mitte und Massstab der 2D-Karte (nordwärts, senkrecht). */
  function leave() {
    if (active === GLOBE_ID) return true;
    const state = map2dState();
    active = GLOBE_ID;
    auto = false;
    spec = null;
    element.hidden = true;
    document.body.classList.remove('gev-map2d');
    publishCursor(null);
    resumeGlobe();
    if (state) {
      const distance = (state.metersPerPixel * canvasHeight()) / (2 * Math.tan(frustumFovy() / 2));
      const height = Math.min(2.5e7, Math.max(entryGround + 150, entryGround + distance));
      viewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(state.center.lon, state.center.lat, height),
        orientation: { heading: 0, pitch: -Cesium.Math.PI_OVER_TWO, roll: 0 },
      });
    }
    present();
    notifyActive(false);
    return true;
  }

  /**
   * Knopf "Projektion": die 2D-Karte mit der Automatik (LV95, wenn die
   * Schweiz das Fenster grösstenteils füllt, sonst Web Mercator). Schon in
   * 2D mit einer Projektion aus dem Menü: zurück zur Automatik.
   */
  function activate() {
    if (active === GLOBE_ID) return choose(autoProjectionId(globeSwissShare(), null), { auto: true });
    if (auto) return true;
    const current = active === 'lv95' || active === 'web-mercator' ? active : null;
    return choose(autoProjectionId(mapSwissShare(), current), { auto: true });
  }

  /** Nach jedem Verschieben/Zoomen: die Automatik wählt nach dem Fenster. */
  function followView() {
    if (!auto || active === GLOBE_ID || destroyed) return;
    const next = autoProjectionId(mapSwissShare(), active);
    if (next !== active) choose(next, { auto: true });
  }

  /** Die 2D-Karte als Wert (Projektdatei), oder null auf dem Globus. */
  function snapshot() {
    const state = active === GLOBE_ID ? null : map2dState();
    return state && { ...state, id: active, auto, at: chosenAt, ground: entryGround, epsg: customs.has(active) ? spec.code : null, rotation: olMap.getView().getRotation() };
  }
  async function restore(saved) {
    if (saved.epsg && !customs.has(saved.id)) {
      const next = await customProjection(parseEpsgCode(saved.epsg), fetchImpl ? { fetchImpl } : {});
      if (destroyed) return false;
      if (next.group === 'custom') customs.set(next.id, next);
    }
    if (!choose(saved.id, { auto: Boolean(saved.auto), view: saved, at: saved.at })) return false;
    olMap.getView().setRotation(Number(saved.rotation) || 0);
    return true;
  }

  /** "Koordinatensystem…": einen EPSG-Code nachschlagen und zeigen. */
  async function lookup(text) {
    const code = parseEpsgCode(text);
    if (!code) {
      setError(t('Please enter an EPSG code, e.g. 2056.'));
      return false;
    }
    busy = true;
    setError('');
    try {
      const next = await customProjection(code, fetchImpl ? { fetchImpl } : {});
      if (destroyed) return false;
      if (next.group === 'custom') customs.set(next.id, next);
      busy = false;
      return choose(next.id);
    } catch (failure) {
      busy = false;
      setError(t('EPSG:{code} could not be loaded ({error}).', { code, error: failure?.message || failure }));
      return false;
    }
  }

  const disconnect = connect({
    chooseProjection: (id) => choose(id),
    activateProjection: () => activate(),
    // Knopf "Geoid": zurück zum Globus.
    showGlobe: () => leave(),
    lookupProjection: (text) => lookup(text),
    // Beim Öffnen des Menüs: die Projektionen "aus der Ansicht" neu benennen.
    presentProjections: () => present(),
    // Nord-Knopf in der 2D-Karte (gedreht wird mit Alt+Shift+Ziehen).
    northUpMap2d: () => olMap?.getView().animate({ rotation: 0, duration: 250 }),
  });
  const refresh = () => {
    if (active !== GLOBE_ID) syncLayers();
  };
  const offData = dataManager?.subscribe?.(refresh) || (() => {});
  // Importierte Punktwolken kommen und gehen ohne den Datenmanager.
  const offImports = dataManager?.layers?.get?.('imported-layers')?.module?.subscribe?.(refresh) || (() => {});
  const offBasemap = basemap?.subscribe?.(refresh) || (() => {});
  const offClock = worldClock.subscribe?.(refresh) || (() => {});
  const offOrder = drawOrder?.subscribe?.(refresh) || (() => {});
  // Rasterebenen des Globus kommen und gehen (Jahr, Ergebnis, Import).
  const offImagery = onRankedImageryChange(refresh);
  const offSwipe = onSwipeSides(() => {
    refresh();
    if (active !== GLOBE_ID) olMap?.render();
  });
  const offDrawings =
    (features ? features.subscribe(({ what }) => what !== 'selection' && syncDrawings()) : annotations?.onChange?.(() => syncDrawings())) || (() => {});
  const offLocale = onLocaleChange(() => present());
  present();

  const api = {
    get active() {
      return active !== GLOBE_ID;
    },
    get projectionId() {
      return active;
    },
    choose,
    activate,
    leave,
    lookup,
    snapshot,
    restore,
    /**
     * Ein Werkzeug in der 2D-Karte: `type` ('Polygon', 'LineString',
     * 'Point') zeichnen und `onDone([[lon, lat], …])` melden, oder
     * `onClick({lon, lat}, {x, y})` je Klick; null hängt es ab.
     */
    setTool,
    /** Einen Punkt in der 2D-Karte markieren (Ansicht ▸ Ort / Koordinaten), null entfernt ihn. */
    mark(point) {
      if (!olMap || active === GLOBE_ID) return;
      sketchSource.clear();
      if (point) sketchSource.addFeature(new Feature({ geometry: new Point(transform([point.lon, point.lat], 'EPSG:4326', olMap.getView().getProjection())) }));
    },
    /** Mitte, Massstab und Drehung merken und wieder zeigen (Bookmarks, Verlauf). */
    viewState() {
      const state = active === GLOBE_ID ? null : map2dState();
      return state && { center: state.center, metersPerPixel: state.metersPerPixel, rotation: olMap.getView().getRotation() };
    },
    showViewState({ center, metersPerPixel, rotation = 0 }) {
      if (!olMap || active === GLOBE_ID) return false;
      const view = olMap.getView();
      const projection = view.getProjection();
      const at = transform([center.lon, center.lat], 'EPSG:4326', projection);
      if (!at.every(Number.isFinite)) return false;
      view.animate({ center: at, resolution: resolutionFor(projection, metersPerPixel, at), rotation, duration: 400 });
      return true;
    },
    /** Die nächste Kachelstufe von swisstopo zu einem Massstab (m je Bildpunkt). */
    swissResolution: (metersPerPixel) => SWISS_RESOLUTIONS.reduce((best, next) => (Math.abs(Math.log(next / metersPerPixel)) < Math.abs(Math.log(best / metersPerPixel)) ? next : best)),
    /** Das Element der 2D-Karte und wann sie fertig gezeichnet ist (app/introProjection.js). */
    element,
    settled: () => (olMap && active !== GLOBE_ID ? new Promise((resolve) => olMap.once('rendercomplete', () => resolve())) : Promise.resolve()),
    surface: () => mapSurface,
    /** Nach jedem Bild der 2D-Karte. */
    onFrame(listener) {
      frameListeners.add(listener);
      return () => frameListeners.delete(listener);
    },
    /** Wechsel zwischen Globus und 2D-Karte. */
    onActive(listener) {
      activeListeners.add(listener);
      return () => activeListeners.delete(listener);
    },
    /** Nach jeder Bewegung der 2D-Karte (Ribbon ▸ Ansicht, ui/viewHistory.js). */
    onMoveEnd(listener) {
      moveListeners.add(listener);
      return () => moveListeners.delete(listener);
    },
    /** Der Ausschnitt der 2D-Karte in WGS84 und LV95 (wie geoprocessing/assets.js viewExtent), oder null. */
    viewExtent() {
      if (!olMap || active === GLOBE_ID) return null;
      const view = olMap.getView();
      let wgs84;
      try {
        wgs84 = transformExtent(view.calculateExtent(olMap.getSize()), view.getProjection(), 'EPSG:4326');
      } catch {
        return null;
      }
      return wgs84.every(Number.isFinite) ? { wgs84, lv95: lv95Bbox(wgs84), centre: [(wgs84[0] + wgs84[2]) / 2, (wgs84[1] + wgs84[3]) / 2], ring: null } : null;
    },
    /** Auf ein Rechteck [W, S, O, N] (Grad) zoomen; `margin` in Pixeln. */
    fitWgs84(bbox, margin = 48) {
      const view = olMap?.getView();
      if (!view || active === GLOBE_ID) return;
      try {
        view.fit(transformExtent(bbox, 'EPSG:4326', view.getProjection()), { padding: [margin, margin, margin, margin], duration: 400 });
      } catch (error) {
        console.warn('[Map2D] fit failed:', error);
      }
    },
    /** Für Tests und die Konsole: Mitte und Massstab der 2D-Karte. */
    state: map2dState,
    diagnostics: () => ({
      active,
      auto,
      code: spec?.code || null,
      layers: olMap?.getLayers().getLength() ?? 0,
      // Übernommene Rasterebenen des Globus und Zeichnungen in der 2D-Karte.
      imagery: active === GLOBE_ID ? 0 : imageryEntries().map((entry) => entry.id),
      drawings: drawingsSource.getFeatures().length,
      tool: tool ? tool.kind : null,
      globeLoop: viewer.useDefaultRenderLoop,
    }),
    destroy() {
      globalThis.document?.removeEventListener?.('keydown', onDrawKey);
      if (destroyed) return;
      if (active !== GLOBE_ID) leave();
      destroyed = true;
      disconnect?.();
      offData();
      offBasemap();
      offImports();
      offClock();
      offOrder();
      offImagery();
      offSwipe();
      offDrawings();
      offLocale();
      olMap?.setTarget(undefined);
      olMap = null;
      element.remove();
      if (window.__gevMap2d === api) delete window.__gevMap2d;
    },
  };
  window.__gevMap2d = api;
  return api;
}
