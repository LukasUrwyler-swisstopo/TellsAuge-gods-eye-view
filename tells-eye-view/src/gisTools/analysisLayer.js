import * as Cesium from 'cesium';
import { WEB_MERCATOR } from '../data/webMercatorScheme.js';
import { formatNumber, msg, t } from '../i18n/index.js';
import { NO_IMAGERY_HOST, resolveImageryHost } from '../maps/imageryHost.js';
import { lv95ToWgs84, mercatorTileLattice } from '../data/lv95.js';
import { SWISS_IMAGERY_RANK, addRankedImageryLayer } from '../data/swissImageryOrder.js';
import { geoJsonText } from '../export/exportFormats.js';
import { writeGeoTiff } from '../export/geotiff.js';
import { gridBoundsWgs84 } from '../geoprocessing/dsmDiffLayer.js';
import { contoursToGeoJson, valueRange } from './contours.js';
import { requestExport } from '../export/exportDialog.js';
import { dataDateOrigin, dateFromName, formatDataDate } from '../data/dataDate.js';
import { unionBoxes, zoomToExtent } from '../ui/zoomToLayer.js';
import { crsSync, transformBox } from '../data/crsRegistry.js';
import { mergeAbout, resolveAbout } from '../export/layerMetadata.js';
import { COLOR_RAMPS, rampRgb } from '../data/colorRamps.js';
import { MAX_SELECT_FACES, paintTinTile, tinAt, tinExtent, tinFaces, tinFeatures, tinLook } from './tinLayer.js';
import { applyTinControl, mergeTinStyle } from './tinStyle.js';
import { SCENE_KINDS } from './sceneKinds.js';
import { modelBox } from './splatLayer.js';
import { swipeShaderSide } from '../geoprocessing/swipeSides.js';

/** System eines Ergebnisses (LV95, sonst z.B. UTM ausserhalb der Schweiz). */
const crsOfEntry = (entry) => crsSync(entry.grid?.epsg || entry.epsg || 2056) || crsSync(2056);
/** Ausdehnung eines Rasters in Grad, in jedem System. */
function gridWgs84(grid) {
  if (!grid.epsg || grid.epsg === 2056) return gridBoundsWgs84(grid);
  return transformBox([grid.originX, grid.originY - grid.height * grid.res, grid.originX + grid.width * grid.res, grid.originY], crsSync(grid.epsg), crsSync(4326));
}

/**
 * @file Temporärer Layer "Analyse-Ergebnisse": die Resultate der Raster- und
 * Punktwolken-Funktionen (Höhenlinien, DSM aus Punktwolke, Punktdichte …),
 * je als Unterzeile unter "Temporäre Layer" mit Auge, Transparenz und
 * Papierkorb, wie DSM-DIFF.
 *
 * Gezeichnet wird in Web-Mercator-Kacheln (eigene Cesium-Kachelquelle): auf
 * dem Globus über Gelände und 3D-Kacheln, in der 2D-Karte über dieselbe
 * Quelle (map2d/map2dLayers.js). Raster: Farbverlauf über den Wertebereich
 * mit Schummerung (Höhen) bzw. ohne (Dichte); Linien: Höhenlinien, Zähllinien
 * kräftiger und beschriftet. Nur für die Sitzung; Export als COG bzw. GeoJSON
 * (LV95, EPSG:2056) über "Exportieren".
 *
 * 3D-Splatting und 3D-Kantenmodell stehen als Körper in der Szene (sceneKinds.js);
 * ihr Bildlayer dient nur der 2D-Karte und bleibt auf dem Globus versteckt.
 * @module gisTools/analysisLayer
 */

export const ANALYSIS_LAYER_ID = 'analysis-results';
let groupCount = 0;
/** Gemeinsame Gruppe für die Ergebnisse einer Berechnung (`addResult({group})`). */
export const newResultGroup = (name) => ({ id: `run-${Date.now().toString(36)}-${(groupCount += 1)}`, name });
const MEASURE_NAMES = Object.freeze({ hillshade: msg('Hillshade'), slope: msg('Slope'), aspect: msg('Aspect') });
const TILE_SIZE = 256;
/** So lange bleibt beim Wechsel eines Zeitbilds das alte unter dem neuen liegen (ms). */
const SWAP_MS = 600;
const RAD = Math.PI / 180;

/** Farbverläufe: Höhen (hypsometrisch) und Dichte (viridis), von tief nach hoch. */
export const RAMPS = Object.freeze({
  terrain: [
    [38, 115, 77],
    [120, 170, 90],
    [232, 214, 125],
    [196, 140, 82],
    [140, 100, 80],
    [245, 245, 245],
  ],
  viridis: [
    [68, 1, 84],
    [59, 82, 139],
    [33, 145, 140],
    [94, 201, 98],
    [253, 231, 37],
  ],
});

/** Farbe eines Werts im Verlauf (0 … 1). */
export function rampColor(ramp, fraction) {
  const stops = RAMPS[ramp] || RAMPS.terrain;
  const f = Math.min(1, Math.max(0, fraction)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(f));
  const w = f - i;
  return [0, 1, 2].map((c) => Math.round(stops[i][c] * (1 - w) + stops[i + 1][c] * w));
}

/**
 * Schummerung (0 … 1) eines Rasters, Licht aus Nordwesten (Azimut 315°) in
 * 45° Höhe; Formel nach Horn (1981) bzw. ESRI ("How Hillshade works").
 */
export function hillshade({ width, height, res, values }) {
  const shade = new Float32Array(width * height).fill(1);
  // Azimut in mathematischer Richtung (ab Osten, gegen den Uhrzeigersinn).
  const azimuthMath = ((360 - 315 + 90) % 360) * RAD;
  const zenith = (90 - 45) * RAD;
  const at = (col, row) => {
    const c = Math.min(width - 1, Math.max(0, col));
    const r = Math.min(height - 1, Math.max(0, row));
    const v = values[r * width + c];
    return v === v ? v : null;
  };
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      const centre = at(col, row);
      if (centre === null) continue;
      const v = (dc, dr) => at(col + dc, row + dr) ?? centre;
      // Horn (1981): Gradient aus den acht Nachbarn.
      const dzdx = (v(1, -1) + 2 * v(1, 0) + v(1, 1) - (v(-1, -1) + 2 * v(-1, 0) + v(-1, 1))) / (8 * res);
      const dzdy = (v(-1, 1) + 2 * v(0, 1) + v(1, 1) - (v(-1, -1) + 2 * v(0, -1) + v(1, -1))) / (8 * res);
      const slope = Math.atan(Math.hypot(dzdx, dzdy));
      const aspect = Math.atan2(dzdy, -dzdx);
      const value =
        Math.cos(zenith) * Math.cos(slope) + Math.sin(zenith) * Math.sin(slope) * Math.cos(azimuthMath - aspect);
      shade[row * width + col] = Math.min(1, Math.max(0, value));
    }
  return shade;
}

/** Web-Mercator-Pixel (in der Kachel) einer Länge/Breite. */
function tilePixel(lon, lat, x, y, n) {
  const px = ((lon + 180) / 360) * n - x;
  const s = Math.sin(lat * RAD);
  const py = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - y;
  return [px * TILE_SIZE, py * TILE_SIZE];
}

export function createAnalysisLayer({ host = resolveImageryHost } = {}) {
  let viewer = null;
  let mapStack = null;
  let unsubscribeMap = null;
  let enabled = false;
  let counter = 0;
  let results = [];
  const owned = new Map();
  let hostInfo = { collection: null, kind: 'none' };
  let rowListener = null;
  const listeners = new Set();

  const usable = (collection) => collection && !collection.isDestroyed?.();
  const byId = (id) => results.find((entry) => entry.id === id) ?? null;
  const changed = () => {
    rowListener?.();
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        console.warn('[Analyse] listener failed:', error);
      }
    }
  };

  /** Ergebnisse, deren Bild gerade wechselt; true: ein neueres wartet (replaceValues). */
  const swapping = new Map();

  function detach(id) {
    const item = owned.get(id);
    if (!item) return;
    if (usable(item.collection) && item.collection.contains(item.layer)) item.collection.remove(item.layer, true);
    owned.delete(id);
  }

  /** Kachelquelle eines Rasters: Farbverlauf (mit Schummerung bei Höhen). */
  function gridProvider(entry) {
    // `rgba`: ein Farbbild statt eines Verlaufs (Data Cube).
    const { originX, originY, width, height, res, values, rgba: photo } = entry.grid;
    const [west, south, east, north] = gridWgs84(entry.grid);
    const crs = crsOfEntry(entry);
    const [min, max] = entry.range;
    const span = Math.max(1e-9, max - min);
    const shade = entry.ramp === 'terrain' ? (entry.shade ||= hillshade(entry.grid)) : null;
    return {
      tilingScheme: WEB_MERCATOR,
      rectangle: Cesium.Rectangle.fromDegrees(west, south, east, north),
      tileWidth: TILE_SIZE,
      tileHeight: TILE_SIZE,
      minimumLevel: 0,
      maximumLevel: 22,
      errorEvent: new Cesium.Event(),
      credit: new Cesium.Credit(t('Analysis results · own calculation')),
      hasAlphaChannel: true,
      getTileCredits: () => undefined,
      pickFeatures: () => undefined,
      async requestImage(x, y, level) {
        const { step, nodes, eastAt, northAt } = mercatorTileLattice(x, y, level, TILE_SIZE, 8, crs.forward);
        const rgba = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
        let painted = false;
        for (let py = 0; py < TILE_SIZE; py += 1) {
          const r = Math.floor(py / step);
          const fy = (py - r * step) / step;
          for (let px = 0; px < TILE_SIZE; px += 1) {
            const c = Math.floor(px / step);
            const fx = (px - c * step) / step;
            const i00 = r * nodes + c;
            const i01 = i00 + nodes;
            const e = (eastAt[i00] * (1 - fx) + eastAt[i00 + 1] * fx) * (1 - fy) + (eastAt[i01] * (1 - fx) + eastAt[i01 + 1] * fx) * fy;
            const n = (northAt[i00] * (1 - fx) + northAt[i00 + 1] * fx) * (1 - fy) + (northAt[i01] * (1 - fx) + northAt[i01 + 1] * fx) * fy;
            const col = Math.floor((e - originX) / res);
            const row = Math.floor((originY - n) / res);
            if (col < 0 || row < 0 || col >= width || row >= height) continue;
            const cell = row * width + col;
            const v = values[cell];
            if (v !== v) continue;
            if (photo) {
              rgba.set(photo.subarray(cell * 4, cell * 4 + 4), (py * TILE_SIZE + px) * 4);
              painted = true;
              continue;
            }
            // Verläufe aus data/colorRamps.js (Symbolisierung); "terrain" wie bisher.
            const [cr, cg, cb] = COLOR_RAMPS[entry.ramp] && entry.ramp !== 'terrain' ? rampRgb(entry.ramp, (v - min) / span, entry.invert) : rampColor(entry.ramp, entry.invert ? 1 - (v - min) / span : (v - min) / span);
            const light = shade ? 0.45 + 0.55 * shade[cell] : 1;
            const o = (py * TILE_SIZE + px) * 4;
            rgba[o] = cr * light;
            rgba[o + 1] = cg * light;
            rgba[o + 2] = cb * light;
            rgba[o + 3] = 255;
            painted = true;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = TILE_SIZE;
        canvas.height = TILE_SIZE;
        if (painted) {
          const context = canvas.getContext('2d');
          const image = context.createImageData(TILE_SIZE, TILE_SIZE);
          image.data.set(rgba);
          context.putImageData(image, 0, 0);
        }
        return canvas;
      },
    };
  }

  /**
   * Kachelquelle einer Raster-Funktion (Hillshade, Neigung, Exposition): je
   * Kachel aus dem Eingangsraster gerechnet, in jeder Ausdehnung und bis zur
   * vollen Auflösung.
   */
  function functionProvider(entry) {
    const [west, south, east, north] = entry.fn.bbox;
    return {
      tilingScheme: WEB_MERCATOR,
      rectangle: Cesium.Rectangle.fromDegrees(west, south, east, north),
      tileWidth: TILE_SIZE,
      tileHeight: TILE_SIZE,
      minimumLevel: 0,
      maximumLevel: 22,
      errorEvent: new Cesium.Event(),
      credit: new Cesium.Credit(t('Analysis results · own calculation')),
      hasAlphaChannel: true,
      getTileCredits: () => undefined,
      pickFeatures: () => undefined,
      async requestImage(x, y, level) {
        const canvas = document.createElement('canvas');
        canvas.width = TILE_SIZE;
        canvas.height = TILE_SIZE;
        let values = null;
        try {
          values = await entry.fn.tileValues(x, y, level);
        } catch (error) {
          console.warn('[Analysis] function tile failed:', error);
        }
        if (!values) return canvas;
        const [min, max] = entry.range;
        const span = Math.max(1e-9, max - min);
        const context = canvas.getContext('2d');
        const image = context.createImageData(TILE_SIZE, TILE_SIZE);
        for (let i = 0; i < values.length; i += 1) {
          const v = values[i];
          if (v !== v) continue;
          const [r, g, b] = rampRgb(entry.ramp, (v - min) / span, entry.invert);
          image.data[i * 4] = r;
          image.data[i * 4 + 1] = g;
          image.data[i * 4 + 2] = b;
          image.data[i * 4 + 3] = 255;
        }
        context.putImageData(image, 0, 0);
        return canvas;
      },
    };
  }

  /** Kachelquelle von Linien (Höhenlinien): Zähllinien kräftiger und beschriftet. */
  function lineProvider(entry) {
    // Lage einmal in Grad, mit Ausdehnung je Linie.
    entry.lonLat ||= entry.lines.map((line) => {
      const coords = line.coords.map(([e, n]) => crsOfEntry(entry).inverse(e, n));
      let w = Infinity;
      let s = Infinity;
      let ea = -Infinity;
      let no = -Infinity;
      for (const [lon, lat] of coords) {
        if (lon < w) w = lon;
        if (lat < s) s = lat;
        if (lon > ea) ea = lon;
        if (lat > no) no = lat;
      }
      return { coords, bbox: [w, s, ea, no], level: line.level, index: line.index };
    });
    const all = entry.lonLat;
    const bounds = all.reduce(
      (box, line) => [Math.min(box[0], line.bbox[0]), Math.min(box[1], line.bbox[1]), Math.max(box[2], line.bbox[2]), Math.max(box[3], line.bbox[3])],
      [Infinity, Infinity, -Infinity, -Infinity],
    );
    return {
      tilingScheme: WEB_MERCATOR,
      rectangle: Cesium.Rectangle.fromDegrees(...bounds),
      tileWidth: TILE_SIZE,
      tileHeight: TILE_SIZE,
      minimumLevel: 0,
      maximumLevel: 22,
      errorEvent: new Cesium.Event(),
      credit: new Cesium.Credit(t('Analysis results · own calculation')),
      hasAlphaChannel: true,
      getTileCredits: () => undefined,
      pickFeatures: () => undefined,
      async requestImage(x, y, level) {
        const n = 2 ** level;
        const lonW = (x / n) * 360 - 180;
        const lonE = ((x + 1) / n) * 360 - 180;
        const latN = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) / RAD;
        const latS = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) / RAD;
        const canvas = document.createElement('canvas');
        canvas.width = TILE_SIZE;
        canvas.height = TILE_SIZE;
        const context = canvas.getContext('2d');
        if (!context) return canvas;
        context.lineJoin = 'round';
        if (entry.mesh) {
          // Alle Kanten in einem Zug; was kleiner als ein Bildpunkt wäre, bleibt weg.
          const least = (1.5 * 360) / (n * TILE_SIZE);
          context.beginPath();
          for (const { coords, bbox: [w, s, e, no] } of all) {
            if (e < lonW || w > lonE || no < latS || s > latN || (e - w < least && no - s < least)) continue;
            coords.forEach(([lon, lat], i) => {
              const [px, py] = tilePixel(lon, lat, x, y, n);
              if (i) context.lineTo(px, py);
              else context.moveTo(px, py);
            });
          }
          // Dicht an dicht (Übersicht) feiner gezeichnet, sonst deckte das Netz alles zu.
          entry.faceWidth ||= all.reduce((sum, { bbox: [w, , e] }) => sum + e - w, 0) / all.length;
          context.globalAlpha = Math.min(1, Math.max(0.12, (entry.faceWidth * n * TILE_SIZE) / 360 / 14));
          context.strokeStyle = entry.color;
          context.lineWidth = entry.lineWidth;
          context.stroke();
          return canvas;
        }
        const labels = level >= 14;
        for (const line of all) {
          const [w, s, e, no] = line.bbox;
          if (e < lonW || w > lonE || no < latS || s > latN) continue;
          context.beginPath();
          line.coords.forEach(([lon, lat], i) => {
            const [px, py] = tilePixel(lon, lat, x, y, n);
            if (i) context.lineTo(px, py);
            else context.moveTo(px, py);
          });
          context.strokeStyle = 'rgba(20, 20, 20, 0.55)';
          context.lineWidth = (line.index ? entry.lineWidth * 2 : entry.lineWidth) + 1.3;
          context.stroke();
          context.strokeStyle = entry.color;
          context.lineWidth = line.index ? entry.lineWidth * 2 : entry.lineWidth;
          context.stroke();
          if (labels && entry.labels && line.index && line.coords.length > 2) {
            const [lon, lat] = line.coords[Math.floor(line.coords.length / 2)];
            const [px, py] = tilePixel(lon, lat, x, y, n);
            if (px < 8 || py < 8 || px > TILE_SIZE - 8 || py > TILE_SIZE - 8) continue;
            const text = formatNumber(line.level);
            context.font = `600 ${entry.labelSize}px "Segoe UI", sans-serif`;
            context.textAlign = 'center';
            context.textBaseline = 'middle';
            context.lineWidth = 3;
            context.strokeStyle = 'rgba(20, 20, 20, 0.85)';
            context.strokeText(text, px, py);
            context.fillStyle = '#fff';
            context.fillText(text, px, py);
          }
        }
        return canvas;
      },
    };
  }

  /** Kachelquelle eines TIN: Oberfläche, Höhenlinien, Kanten und Punkte (gisTools/tinPainter.js). */
  function tinProvider(entry) {
    const crs = crsOfEntry(entry);
    return {
      tilingScheme: WEB_MERCATOR,
      rectangle: Cesium.Rectangle.fromDegrees(...bboxOf(entry)),
      tileWidth: TILE_SIZE,
      tileHeight: TILE_SIZE,
      minimumLevel: 0,
      maximumLevel: 22,
      errorEvent: new Cesium.Event(),
      credit: new Cesium.Credit(t('Analysis results · own calculation')),
      hasAlphaChannel: true,
      getTileCredits: () => undefined,
      pickFeatures: () => undefined,
      async requestImage(x, y, level) {
        const canvas = document.createElement('canvas');
        canvas.width = TILE_SIZE;
        canvas.height = TILE_SIZE;
        try {
          paintTinTile(entry, crs, canvas, x, y, level, TILE_SIZE);
        } catch (error) {
          console.warn('[Analysis] TIN tile failed:', error);
        }
        return canvas;
      },
    };
  }
  /** Draufsicht eines 3D-Ergebnisses für die 2D-Karte (gisTools/sceneKinds.js). */
  function flatProvider(entry) {
    const crs = crsOfEntry(entry);
    return {
      ...tinProvider(entry),
      async requestImage(x, y, level) {
        const canvas = document.createElement('canvas');
        canvas.width = TILE_SIZE;
        canvas.height = TILE_SIZE;
        try {
          SCENE_KINDS[entry.kind].paintTile(entry, crs.forward, canvas, x, y, level, TILE_SIZE);
        } catch (error) {
          console.warn('[Analysis] 3D tile failed:', error);
        }
        return canvas;
      },
    };
  }
  const PROVIDERS = { lines: lineProvider, function: functionProvider, tin: tinProvider, grid: gridProvider, ...Object.fromEntries(Object.keys(SCENE_KINDS).map((kind) => [kind, flatProvider])) };
  const imageryOf = (entry) => {
    const layer = new Cesium.ImageryLayer(PROVIDERS[entry.kind](entry));
    if (SCENE_KINDS[entry.kind]) {
      layer.show = false;
      layer.gevFlatOnly = true;
    }
    return layer;
  };

  /** 3D-Ergebnisse in der Szene: Id → Szene (`remove()`). */
  const bodies = new Map();
  function syncBodies() {
    for (const [id, body] of [...bodies])
      if (!enabled || !byId(id)?.visible) {
        body.remove();
        bodies.delete(id);
      }
    if (!enabled || !viewer.scene?.primitives) return;
    for (const entry of results)
      if (SCENE_KINDS[entry.kind] && entry.visible && !bodies.has(entry.id))
        bodies.set(entry.id, SCENE_KINDS[entry.kind].scene({ scene: viewer.scene, entry, credit: entry.credit, split: () => swipeShaderSide(ANALYSIS_LAYER_ID) }));
  }

  function sync() {
    if (!viewer) return;
    syncBodies();
    const any = enabled && results.some((entry) => entry.visible);
    hostInfo = any
      ? host({ viewer, tileset: mapStack?.getImageryHostTileset?.() }) || { collection: null, kind: 'none' }
      : { collection: null, kind: 'none' };
    const collection = usable(hostInfo.collection) ? hostInfo.collection : null;
    for (const [id, item] of [...owned]) {
      const entry = byId(id);
      if (!enabled || !entry?.visible || !collection || item.collection !== collection) detach(id);
    }
    if (collection && enabled)
      results.forEach((entry, index) => {
        if (!entry.visible) return;
        const item = owned.get(entry.id);
        if (item) {
          item.layer.alpha = entry.opacity;
          return;
        }
        const layer = imageryOf(entry);
        layer.alpha = entry.opacity;
        addRankedImageryLayer(collection, layer, SWISS_IMAGERY_RANK.survey + 0.7 + index / 1000, {
          layerId: ANALYSIS_LAYER_ID,
          offset: index / 1000,
        });
        owned.set(entry.id, { layer, collection });
      });
    viewer.scene?.requestRender?.();
  }

  /**
   * Ein Ergebnis hinzufügen.
   * @param {object} next `{kind: 'grid', grid, ramp, unit}`, `{kind: 'lines', lines, color}` oder
   *   `{kind: 'tin', tin, symbology}` (Netz aus gisTools/tinMesh.js) oder
   *   `{kind: 'splat' | 'wire' | 'brep', model, place, symbology}` (gisTools/sceneKinds.js),
   *   dazu `name`, `info` (Text der Unterzeile), `source` (Herkunft).
   * @returns {string} Id
   */
  function addResult(next) {
    counter += 1;
    const id = `analysis-${counter}`;
    const entry = {
      id,
      kind: next.kind in PROVIDERS ? next.kind : 'grid',
      tin: next.tin || null,
      symbology: next.kind === 'tin' ? mergeTinStyle(next.symbology) : (SCENE_KINDS[next.kind]?.style(null, next.symbology) ?? null),
      // 3D-Ergebnisse: Daten, Lage auf dem Globus und Urheber der Farben.
      model: next.model || null,
      place: next.place || null,
      credit: next.credit || '',
      // Stand des Netzes: zählt mit jeder Bearbeitung (features/featureHub.js).
      version: 1,
      // Höhenraster aus einem TIN derselben Gruppe: folgt dessen Bearbeitung.
      fromTin: Boolean(next.fromTin),
      // Netz (gisTools/tinTool.js): geschlossene Ringe mit Höhe je Ecke, als Polygone exportiert.
      mesh: next.kind === 'lines' && Boolean(next.mesh),
      // Bewegungspfeile (dataCube/cubeTool.js): je Linie `shaft`, `level` = Geschwindigkeit, `azimuth`.
      arrows: next.kind === 'lines' && Boolean(next.arrows),
      // Dynamische Raster-Funktion (gisTools/rasterFunction.js): je Kachel gerechnet.
      fn: next.fn || null,
      // Rechenrezept der Funktion (Projektdatei): Eingang, Angaben, Ausdehnung.
      recipe: next.recipe || null,
      // Ergebnisse derselben Berechnung stehen im Contents Pane zusammen (`newResultGroup`).
      group: next.group?.id && next.group.name ? { id: String(next.group.id), name: String(next.group.name).slice(0, 120) } : null,
      name: String(next.name || `${t('Result')} ${counter}`).slice(0, 120),
      info: next.info || '',
      source: next.source || '',
      // Für die Metadaten beim Export: Rechenweg und Angaben über die Eingangsdaten.
      method: next.method || '',
      origin: next.origin ?? null,
      // Datum der Eingangsdaten (aus dem Werkzeug oder aus dem Namen der Quelle).
      dataDate: next.dataDate || (dateFromName(next.source) ? { ...dateFromName(next.source), origin: 'source' } : null),
      unit: next.unit || 'm',
      // Messgrösse (hillshade | slope | aspect) für die Anzeige der Zellwerte.
      measure: next.measure || '',
      ramp: next.ramp || 'terrain',
      invert: Boolean(next.invert),
      epsg: next.epsg || next.grid?.epsg || 2056,
      color: next.color || '#ffb14a',
      // Linien (Höhenlinien): Breite der normalen Linie; Zähllinien doppelt so breit.
      lineWidth: next.arrows ? 1.5 : 1,
      labels: !next.mesh && !next.arrows,
      labelSize: 11,
      grid: next.grid || null,
      lines: next.lines || null,
      visible: true,
      // Deckend als Vorgabe (Transparenz 0 %), wie Importe und DSM-DIFF.
      opacity: 1,
      created: Date.now(),
    };
    if (entry.kind === 'function' || SCENE_KINDS[entry.kind]) entry.range = Array.isArray(next.range) ? [...next.range] : [0, 1];
    // Fester Bereich (z.B. Hillshade 0…255, Index −1…1), sonst Min/Max der Werte.
    if (entry.kind === 'grid') entry.range = (Array.isArray(next.range) && next.range[1] > next.range[0] ? [...next.range] : null) || valueRange(entry.grid.values) || [0, 1];
    results = [...results, entry];
    sync();
    changed();
    return id;
  }

  /**
   * Andere Werte im selben Gitter zeigen (Zeitbilder einer Simulation). Die
   * alten Kacheln bleiben, bis die neuen stehen: kein Blinken. Kommt bis dahin
   * schon das nächste Bild, wartet es (nur das letzte): nie mehr als zwei Ebenen.
   */
  function replaceValues(id, values, { rgba = null, info, dataDate } = {}) {
    const entry = byId(id);
    if (entry?.kind !== 'grid' || values.length !== entry.grid.values.length) return false;
    entry.grid = { ...entry.grid, values, ...(rgba ? { rgba } : {}) };
    entry.shade = null;
    if (dataDate) entry.dataDate = dataDate;
    renew(id);
    if (info !== undefined && info !== entry.info) {
      entry.info = info;
      changed();
    }
    return true;
  }
  /** Neu zeichnen, ohne dass das alte Bild vorher verschwindet. */
  function renew(id) {
    if (swapping.has(id)) swapping.set(id, true);
    else swap(id);
  }
  /** Die Draufsicht der 2D-Karte neu zeichnen, sobald ein Regler kurz ruht. */
  const flatTimers = new Map();
  function renewFlat(id) {
    clearTimeout(flatTimers.get(id));
    flatTimers.set(
      id,
      setTimeout(() => {
        flatTimers.delete(id);
        if (!viewer || !owned.has(id)) return;
        detach(id);
        sync();
      }, 250),
    );
  }
  function swap(id) {
    const old = owned.get(id);
    owned.delete(id);
    sync();
    if (!old) return;
    swapping.set(id, false);
    setTimeout(() => {
      if (usable(old.collection) && old.collection.contains(old.layer)) old.collection.remove(old.layer, true);
      const waiting = swapping.get(id);
      swapping.delete(id);
      if (waiting && viewer && byId(id)) swap(id);
      viewer?.scene?.requestRender?.();
    }, SWAP_MS);
  }

  /** Das Höhenraster, das zu einem TIN gehört (dieselbe Berechnung), oder null. */
  const gridOfTin = (entry) => results.find((other) => other.fromTin && other.kind === 'grid' && other.group && other.group.id === entry.group?.id) ?? null;
  /**
   * Ein bearbeitetes Netz einsetzen (gisTools/editTinTool.js), samt seinem Höhenraster.
   * @param {{tin: object, grid?: object|null, info?: string, method?: string}} next
   */
  function replaceTin(id, { tin, grid = null, info, method }) {
    const entry = byId(id);
    if (entry?.kind !== 'tin') return false;
    entry.tin = tin;
    entry.cache = null;
    entry.version += 1;
    if (info) entry.info = info;
    if (method !== undefined) entry.method = method;
    const raster = grid && gridOfTin(entry);
    if (raster) {
      raster.grid = { ...raster.grid, ...grid };
      raster.shade = null;
      renew(raster.id);
    }
    renew(id);
    changed();
    return true;
  }

  // ── Gruppen im Contents Pane: eine Zeile je Berechnung ("Analyse-…") ──────
  const groupIdOf = (entry) => entry.group?.id ?? entry.id;
  /** Beim Ausschalten einer Gruppe gemerkt: welche Ergebnisse sichtbar waren. */
  const shownBefore = new Map();
  function showGroup(groupId, on) {
    const members = results.filter((entry) => groupIdOf(entry) === groupId);
    const shown = members.filter((entry) => entry.visible);
    if (on === shown.length > 0) return;
    if (on) {
      const before = members.filter((entry) => shownBefore.get(groupId)?.includes(entry.id));
      // Nichts gemerkt: das oberste, bei Simulationen das Hauptergebnis.
      for (const entry of before.length ? before : members.slice(-1)) entry.visible = true;
    } else {
      shownBefore.set(groupId, shown.map((entry) => entry.id));
      for (const entry of shown) entry.visible = false;
    }
  }
  /** Name ohne den der Gruppe: "Ablagerung · Bergsturz X" → "Ablagerung"; `join` setzt ihn wieder zusammen. */
  function shortNameOf({ name, group }) {
    const mark = group && ` · ${group.name}`;
    if (mark && name.endsWith(mark) && name.length > mark.length) return { short: name.slice(0, -mark.length), join: (next) => `${next}${mark}` };
    const lead = group && `${group.name} · `;
    if (lead && name.startsWith(lead) && name.length > lead.length) return { short: name.slice(lead.length), join: (next) => `${lead}${next}` };
    return { short: name, join: (next) => next };
  }
  function resultGroups() {
    const groups = new Map();
    for (const entry of [...results].reverse()) {
      const id = groupIdOf(entry);
      if (!groups.has(id)) groups.set(id, { id, name: t('Analysis-{name}', { name: entry.group?.name ?? entry.name }), ids: [], visible: false });
      const group = groups.get(id);
      group.ids.push(entry.id);
      group.visible ||= entry.visible;
    }
    const apply = (change) => {
      change();
      sync();
      changed();
    };
    return [...groups.values()].map((group) => ({
      ...group,
      onToggle: () => apply(() => showGroup(group.id, !results.some((entry) => groupIdOf(entry) === group.id && entry.visible))),
      /** Der ganze Layer war aus: nur diese Gruppe kommt zurück. */
      onSolo: () => apply(() => {
        for (const other of groups.keys()) showGroup(other, other === group.id);
      }),
      onZoom: () => zoomToExtent(unionBoxes(results.filter((entry) => groupIdOf(entry) === group.id).map(bboxOf))),
    }));
  }

  function removeResult(id) {
    if (!byId(id)) return false;
    detach(id);
    results = results.filter((entry) => entry.id !== id);
    sync();
    changed();
    return true;
  }

  function updateResult(id, patch = {}) {
    const entry = byId(id);
    if (!entry) return false;
    if (typeof patch.visible === 'boolean') entry.visible = patch.visible;
    if (Number.isFinite(Number(patch.opacity)) && patch.opacity !== undefined)
      entry.opacity = Math.min(1, Math.max(0.05, Number(patch.opacity)));
    if (typeof patch.name === 'string' && patch.name.trim()) entry.name = patch.name.trim().slice(0, 120);
    // Symbolisierung (Raster-Darstellung ▸ Symbolisierung): Verlauf, Bereich, umkehren.
    let restyle = false;
    if (typeof patch.ramp === 'string' && (COLOR_RAMPS[patch.ramp] || RAMPS[patch.ramp])) {
      entry.ramp = patch.ramp;
      restyle = true;
    }
    if (Array.isArray(patch.range) && patch.range.every(Number.isFinite) && patch.range[1] > patch.range[0]) {
      entry.range = [...patch.range];
      restyle = true;
    }
    if (typeof patch.invert === 'boolean') {
      entry.invert = patch.invert;
      restyle = true;
    }
    if (entry.kind === 'tin' && patch.symbology) {
      const next = Array.isArray(patch.symbology) ? applyTinControl(entry.symbology, tinLook(entry), ...patch.symbology) : mergeTinStyle(patch.symbology);
      if (next) {
        entry.symbology = next;
        if (owned.has(id)) renew(id);
      }
    }
    if (SCENE_KINDS[entry.kind]) {
      if (patch.symbology) {
        const style = Array.isArray(patch.symbology) ? { [patch.symbology[0]]: patch.symbology[1] } : patch.symbology;
        entry.symbology = SCENE_KINDS[entry.kind].style(entry.symbology, style);
      }
      // Der Globus liest den Stil je Bild; neu entsteht nur die Draufsicht (einmal, wenn der Regler ruht).
      if (restyle || patch.symbology) renewFlat(id);
      restyle = false;
    }
    if (entry.kind === 'lines') {
      if (/^#[0-9a-f]{6}$/i.test(patch.color || '')) {
        entry.color = patch.color;
        restyle = true;
      }
      for (const [key, min, max] of [['lineWidth', 0.5, 6], ['labelSize', 8, 24]])
        if (Number.isFinite(patch[key])) {
          entry[key] = Math.min(max, Math.max(min, patch[key]));
          restyle = true;
        }
      if (typeof patch.labels === 'boolean') {
        entry.labels = patch.labels;
        restyle = true;
      }
    }
    if (restyle) detach(id);
    sync();
    changed();
    return true;
  }

  /** Grundriss eines 3D-Ergebnisses in seinem System. */
  const planBox = ({ model }) => {
    const [x0, y0, , x1, y1] = modelBox(model);
    return [x0, y0, x1, y1];
  };
  /** Ausdehnung in Grad [W, S, O, N]. */
  function bboxOf(entry) {
    if (entry.kind === 'grid') return gridWgs84(entry.grid);
    if (entry.kind === 'function') return entry.fn.bbox;
    const crs = crsOfEntry(entry);
    if (entry.kind === 'tin') return transformBox(tinExtent(entry) ?? [0, 0, 1, 1], crs, crsSync(4326));
    if (SCENE_KINDS[entry.kind]) return (entry.box ??= transformBox(planBox(entry), crs, crsSync(4326)));
    if (entry.box) return entry.box;
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { coords } of entry.lines)
      for (const [e, n] of entry.mesh ? coords : [coords[0], coords.at(-1)]) {
        const [lon, lat] = crs.inverse(e, n);
        if (lon < box[0]) box[0] = lon;
        if (lat < box[1]) box[1] = lat;
        if (lon > box[2]) box[2] = lon;
        if (lat > box[3]) box[3] = lat;
      }
    entry.box = box;
    return box;
  }

  const safeName = (entry) => entry.name.replace(/[^\w.-]+/g, '_');
  /** Metadaten eines Ergebnisses: eigene Angaben, dazu jene der Eingangsdaten. */
  const aboutOf = async (entry) =>
    mergeAbout(
      {
        abstract: entry.info,
        source: entry.source,
        dataDate: entry.dataDate,
        keywords: [MEASURE_NAMES[entry.measure] ? t(MEASURE_NAMES[entry.measure]) : ''].filter(Boolean),
        history: [entry.method || entry.info].filter(Boolean),
      },
      entry.origin ? [await resolveAbout(entry.origin)] : [],
    );

  /** Linien eines Ergebnisses als Features in WGS 84: Höhenlinien, oder Bewegungspfeile als Schaft in Fliessrichtung. */
  function lineFeatures(entry, contour) {
    const { inverse } = crsOfEntry(entry);
    return entry.lines
      .filter((line) => line.coords.length > 1)
      .map((line, i) => {
        const base = { id: `l${i + 1}`, name: entry.arrows ? unitText(entry, line.level) : `${formatNumber(line.level)} m` };
        if (!entry.arrows) return { ...base, ...contour(line, inverse) };
        const properties = { geschwindigkeit_m_a: Math.round(line.level * 100) / 100, richtung_grad: Math.round(line.azimuth * 10) / 10 };
        return { ...base, kind: 'line', color: 'primary', properties, geometry: { type: 'LineString', coordinates: line.shaft.map(([e, n]) => inverse(e, n).slice(0, 2)) } };
      });
  }

  /** Dreiecke bzw. Zellen eines Netzes als Polygone in WGS 84 mit der Höhe als Z. */
  function meshFeatures(entry) {
    const { inverse } = crsOfEntry(entry);
    if (entry.kind === 'tin') return tinFeatures(entry, inverse);
    return entry.lines.map((line, i) => ({
      id: `l${i + 1}`,
      name: `${formatNumber(line.level)} m`,
      kind: 'polygon',
      color: 'primary',
      properties: { elevation: Math.round(line.level * 1000) / 1000, slope: Math.round(line.slope * 100) / 100, layer: 'tin' },
      geometry: { type: 'Polygon', coordinates: [line.coords.map(([e, n, z]) => [...inverse(e, n).slice(0, 2), z])] },
    }));
  }

  /** Die Beschreibung für das Pop-up "Export-Eigenschaften". */
  function exportDescriptor(entry) {
    const bbox = bboxOf(entry);
    if (SCENE_KINDS[entry.kind])
      return { about: () => aboutOf(entry), title: entry.name, baseName: safeName(entry), bbox, sourceEpsg: entry.epsg, ...SCENE_KINDS[entry.kind].exportOf(entry, crsOfEntry(entry), () => aboutOf(entry)) };
    if (entry.kind === 'function')
      return {
        kind: 'raster',
        about: () => aboutOf(entry),
        title: entry.name,
        baseName: safeName(entry),
        bbox,
        sourceEpsg: entry.fn.crs.epsg,
        // Blockweise in voller Auflösung (export/exportDialog.js).
        raster: { function: entry.fn, heights: false, unit: entry.unit || '', style: { mode: 'single', bands: [0], ramp: entry.ramp, invert: entry.invert, min: [entry.range[0]], max: [entry.range[1]] } },
      };
    if (entry.kind === 'grid')
      return {
        kind: 'raster',
        about: () => aboutOf(entry),
        title: entry.name,
        baseName: safeName(entry),
        bbox,
        sourceEpsg: entry.grid.epsg || 2056,
        raster: {
          grid: entry.grid,
          heights: entry.ramp === 'terrain',
          unit: entry.unit || '',
          style: entry.grid.rgba ? { mode: 'rgb', bands: [0, 1, 2], min: [0, 0, 0], max: [255, 255, 255] } : { mode: 'single', bands: [0], ramp: entry.ramp, min: [entry.range[0]], max: [entry.range[1]] },
        },
      };
    return {
      kind: 'vector',
      about: () => aboutOf(entry),
      title: entry.name,
      baseName: safeName(entry),
      bbox,
      sourceEpsg: entry.epsg || 2056,
      vector: {
        layerId: entry.id,
        // Höhenlinien in WGS 84 mit der Höhe als Z (DXF/Shapefile/GeoJSON).
        features: () =>
          // Dieselben Kennungen wie `lineResults` (Selektion).
          entry.mesh || entry.kind === 'tin' ? meshFeatures(entry) : lineFeatures(entry, (line, inverse) => ({
            kind: 'line',
            color: 'primary',
            properties: { elevation: line.level, index: line.index ? 1 : 0, layer: line.index ? 'index_contours' : 'contours' },
            geometry: { type: 'LineString', coordinates: line.coords.map(([e, n]) => [...inverse(e, n).slice(0, 2), line.level]) },
          })),
      },
    };
  }
  const exportOf = (entry) => {
    const file = entry.kind === 'grid' ? `${safeName(entry)}.tif` : `${safeName(entry)}.geojson`;
    return {
      id: `temp:${ANALYSIS_LAYER_ID}:${entry.id}`,
      title: entry.name,
      label: entry.info,
      file,
      bbox: bboxOf(entry),
      files: async () =>
        entry.kind === 'grid'
          ? [
              {
                name: file,
                bytes: await writeGeoTiff({
                  ...entry.grid,
                  cog: true,
                  description: entry.name,
                  metadata: { SOURCE: entry.source, UNIT: entry.unit, SOFTWARE: "Tell's Auge", CREATED: new Date().toISOString() },
                }),
                type: 'image/tiff',
              },
            ]
          : [
              {
                name: file,
                bytes: new TextEncoder().encode(entry.arrows ? geoJsonText(lineFeatures(entry), 4326, 8) : entry.mesh || entry.kind === 'tin' ? geoJsonText(meshFeatures(entry), 4326, 8) : JSON.stringify(contoursToGeoJson(entry.lines, entry.name, entry.epsg))),
                type: 'application/geo+json',
              },
            ],
    };
  };

  /**
   * Zellwert eines Raster-Ergebnisses (statisches Grid oder dynamische
   * Funktion) an einem LV95-Punkt, im Bezugssystem des Ergebnisses gelesen.
   * @returns {Promise<{value: number, crs: object, res: number, face?: object}|null>} NaN = keine Daten, null = ausserhalb
   */
  async function cellAt(entry, point) {
    if (entry.kind === 'lines' || SCENE_KINDS[entry.kind]) return null;
    const crs = entry.kind === 'function' ? entry.fn.crs : crsOfEntry(entry);
    let x = point.east;
    let y = point.north;
    if (crs.epsg !== 2056) [x, y] = crs.forward(...crsSync(2056).inverse(point.east, point.north));
    if (entry.kind === 'tin') {
      const face = tinAt(entry, x, y);
      return face && { value: face.height, crs, res: Number.NaN, face };
    }
    if (entry.kind === 'grid') {
      const g = entry.grid;
      const col = Math.floor((x - g.originX) / g.res);
      const row = Math.floor((g.originY - y) / g.res);
      if (col < 0 || row < 0 || col >= g.width || row >= g.height) return null;
      return { value: g.values[row * g.width + col], crs, res: g.res };
    }
    const value = await entry.fn.valueAt(x, y).catch((error) => {
      console.warn('[Analysis] cell value failed:', error);
      return null;
    });
    return value === null || value === undefined ? null : { value, crs, res: entry.fn.nativeRes };
  }

  const unitText = (entry, value) =>
    entry.unit === 'm' ? `${formatNumber(value, { maximumFractionDigits: 2 })} m` : `${formatNumber(value, { maximumFractionDigits: 2 })} ${entry.unit}`;

  /** Zellgrösse in Metern bzw. Grad (geographisches Bezugssystem). */
  const resText = (cell) =>
    !Number.isFinite(cell.res) ? '—' : cell.crs.geographic ? `${formatNumber(cell.res, { maximumSignificantDigits: 3 })}°` : `${formatNumber(cell.res, { maximumFractionDigits: 3 })} m`;

  const isGreyShade = (entry) => entry.measure === 'hillshade' || (entry.ramp === 'gray' && entry.range?.[1] === 255);
  const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

  /** Zellwert als Text: Grauwert 0–255, Exposition mit Himmelsrichtung, sonst mit Einheit. */
  function cellText(entry, value) {
    if (!Number.isFinite(value)) return entry.measure === 'aspect' ? t('flat (no aspect)') : t('No data');
    if (isGreyShade(entry)) return `${Math.round(value)} / 255`;
    if (entry.measure === 'aspect') {
      const direction = COMPASS[Math.round((((value % 360) + 360) % 360) / 45) % 8];
      return `${formatNumber(value, { maximumFractionDigits: 1 })}° · ${t(direction, { context: 'compass' })}`;
    }
    return unitText(entry, value);
  }

  return {
    id: ANALYSIS_LAYER_ID,
    name: 'Analysis results',
    icon: 'Σ',
    source: 'Analysis',
    updateInterval: 0,
    get showInTogglePanel() {
      return results.length > 0;
    },
    init(nextViewer) {
      viewer = nextViewer;
    },
    attachMapStackController(controller) {
      unsubscribeMap?.();
      mapStack = controller || null;
      const off = controller?.subscribe?.(() => {
        if (enabled) sync();
      });
      unsubscribeMap = typeof off === 'function' ? off : null;
    },
    enable() {
      enabled = true;
      sync();
      changed();
    },
    disable() {
      enabled = false;
      sync();
      changed();
    },
    update() {
      return true;
    },
    addResult,
    removeResult,
    updateResult,
    replaceValues,
    replaceTin,
    /** Sichtbare TINs für "Edit TIN" (gisTools/editTinTool.js), das oberste zuerst; `grid`: ihr Höhenraster. */
    tins: () =>
      !enabled
        ? []
        : [...results]
            .reverse()
            .filter((entry) => entry.kind === 'tin' && entry.visible)
            .map((entry) => ({ id: entry.id, name: entry.name, tin: entry.tin, epsg: entry.epsg, bbox: bboxOf(entry), method: entry.method, grid: gridOfTin(entry)?.grid ?? null })),
    getResultById: (id) => byId(id),
    /** Für die Werkzeuge: Ergebnisse mit Raster (Zonenstatistik), ohne Rohdaten zu kopieren. */
    getResults: () =>
      results.map((entry) => ({ id: entry.id, name: entry.name, kind: entry.kind, grid: entry.grid, ramp: entry.ramp, dataDate: entry.dataDate, origin: entry.origin, visible: entry.visible, unit: entry.unit, info: entry.info, measure: entry.measure })),
    /** Ein eigener Bildlayer eines Raster-Ergebnisses (Swipe); der Aufrufer hängt ihn ein und ab. */
    imageryFor(id) {
      const entry = byId(id);
      if (!entry || entry.kind === 'lines' || SCENE_KINDS[entry.kind]) return null;
      return imageryOf(entry);
    },
    /** Linien-Ergebnisse (Höhenlinien) für Selektion und Editieren (features/featureHub.js). */
    lineResults: () =>
      results
        .filter((entry) => entry.kind === 'lines' || (entry.kind === 'tin' && tinFaces(entry) <= MAX_SELECT_FACES))
        .map((entry) => ({
          id: entry.id,
          name: entry.name,
          visible: enabled && entry.visible,
          version: entry.version,
          color: entry.color,
          features: () =>
            entry.mesh || entry.kind === 'tin' ? meshFeatures(entry).map(({ id, name, geometry, properties: { elevation, slope, tag } }) => ({ id, name, geometry, properties: { hoehe: elevation, neigung: slope, ...(tag === undefined ? {} : { tag }) } })) : lineFeatures(entry, (line, inverse) => ({
                geometry: { type: 'LineString', coordinates: line.coords.map(([e, n]) => inverse(e, n).slice(0, 2)) },
                properties: { hoehe: line.level, zaehllinie: Boolean(line.index) },
              })),
        })),
    /** Darstellung der sichtbaren Ergebnisse (Register "Symbology", settings/activeLayerSettings.js). */
    styles: () =>
      !enabled
        ? []
        : [...results]
            .reverse()
            .filter((entry) => entry.visible)
            .map((entry) => {
              const { id, name, kind, mesh, arrows, ramp, invert, range, opacity, color, lineWidth, labels, labelSize, unit, symbology } = entry;
              return { id, name, kind, mesh, arrows, ramp, invert, range, opacity, color, lineWidth, labels, labelSize, unit, photo: Boolean(entry.grid?.rgba), ...(kind === 'tin' ? { symbology, look: tinLook(entry) } : {}), ...(SCENE_KINDS[kind] ? { symbology, icon: SCENE_KINDS[kind].icon, hasPhoto: Boolean(entry.model.rgb) } : {}) };
            }),
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // Raster-Funktionen (blockweise) und 3D-Ergebnisse gehen über das Pop-up "Export-Eigenschaften".
    getExports: () => results.filter((entry) => entry.kind !== 'function' && !SCENE_KINDS[entry.kind]).map(exportOf),
    /** Zoom auf Layer: alle Ergebnisse. */
    getExtent() {
      return unionBoxes(
        results.map((entry) => {
          try {
            return bboxOf(entry);
          } catch {
            return null;
          }
        }),
      );
    },
    getParams: () => ({}),
    setParams: () => false,
    setRowControlsListener(listener) {
      rowListener = typeof listener === 'function' ? listener : null;
    },
    /** Alles für das Pop-up "Layer-Eigenschaften" (features/layerDetails.js). */
    factsOf(id) {
      const entry = results.find((result) => result.id === id);
      if (!entry) return null;
      const { grid, fn } = entry;
      return {
        source: [
          { label: t('Data type'), value: SCENE_KINDS[entry.kind] ? t(SCENE_KINDS[entry.kind].dataType, { n: formatNumber(SCENE_KINDS[entry.kind].size(entry)) }) : entry.kind === 'tin' ? t('Calculated TIN of this session ({n} triangles)', { n: formatNumber(tinFaces(entry)) }) : entry.kind === 'lines' ? t('Calculated lines of this session') : t('Calculated raster of this session') },
          { label: t('Input'), value: entry.source },
          { label: t('Information'), value: entry.info },
          { label: t('Method'), value: entry.method },
        ].filter(({ value }) => value),
        bbox: bboxOf(entry),
        box: grid ? [grid.originX, grid.originY - grid.height * grid.res, grid.originX + grid.width * grid.res, grid.originY] : (fn?.box ?? (entry.kind === 'tin' ? tinExtent(entry) : SCENE_KINDS[entry.kind] ? planBox(entry) : null)),
        epsg: fn?.crs.epsg ?? grid?.epsg ?? entry.epsg,
        grid: entry.kind === 'grid' ? grid : null,
        res: fn?.nativeRes ?? null,
        unit: entry.unit,
        about: () => aboutOf(entry),
      };
    },
    getRowControls() {
      if (!results.length) return null;
      const sublayers = [...results].reverse().map((entry) => {
        const transparency = Math.round((1 - entry.opacity) * 100);
        const { short, join } = shortNameOf(entry);
        return {
          id: entry.id,
          name: entry.name,
          shortName: short,
          onRenameShort: (name) => updateResult(entry.id, { name: join(name) }),
          title: entry.source || entry.info,
          // Register "Kontext": womit und wie gerechnet.
          facts: [
            { label: t('Input'), value: entry.source },
            { label: t('Method'), value: entry.method },
            { label: t('Date of the data'), value: entry.dataDate },
            { label: t('Reference system'), value: `${(entry.fn?.crs ?? crsOfEntry(entry)).name} (EPSG:${(entry.fn?.crs ?? crsOfEntry(entry)).epsg})` },
          ].filter(({ value }) => value),
          visible: entry.visible,
          visibleLabel: t('Show {name} on the map', { name: entry.name }),
          removeLabel: t('Delete {name}', { name: entry.name }),
          slider: {
            id: `transparency:${entry.id}`,
            label: t('Transparency'),
            ariaLabel: `${entry.name} · ${t('Transparency')}`,
            min: 0,
            max: 95,
            step: 5,
            value: transparency,
            valueText: `${transparency}%`,
          },
          info: entry.info,
          onToggle: () => updateResult(entry.id, { visible: !entry.visible }),
          onTransparency: (value) => updateResult(entry.id, { opacity: 1 - Number(value) / 100 }),
          onRename: (name) => updateResult(entry.id, { name }),
          onRemove: () => removeResult(entry.id),
          exportLabel: t('Export {name}', { name: entry.name }),
          onExport: () => requestExport(exportDescriptor(entry)),
          onZoom: () => zoomToExtent(bboxOf(entry)),
        };
      });
      return { sublayers, groups: resultGroups() };
    },
    getStats() {
      return {
        count: results.length,
        lastUpdate: null,
        source: t('{count} results', { count: results.length }),
        sourceVerbatim: true,
        error: enabled && results.some((entry) => entry.visible && !SCENE_KINDS[entry.kind]) && hostInfo.kind === 'none' ? NO_IMAGERY_HOST : null,
      };
    },
    /** Data-Info: Werte der Raster-Ergebnisse an der Stelle. */
    /**
     * Info-XYZ: der Zellwert jedes sichtbaren Raster-Ergebnisses (Hillshade:
     * Grauwert 0–255, Neigung in ° bzw. %, Exposition in °, sonst der Wert).
     */
    async probeSection(point) {
      if (!enabled || !Number.isFinite(point?.east)) return null;
      const visible = results.filter((entry) => entry.visible).reverse();
      const cells = await Promise.all(visible.map((entry) => cellAt(entry, point)));
      const rows = [];
      visible.forEach((entry, index) => {
        if (!cells[index]) return;
        rows.push({
          label: isGreyShade(entry) ? `${entry.name} · ${t('grey value')}` : entry.name,
          value: cellText(entry, cells[index].value),
        });
      });
      return rows.length ? { title: t('Analysis results'), accent: true, rows, copy: rows.map((row) => row.value).join('\t') } : null;
    },
    /** Sichtbare Ergebnisse mit Daten an der Stelle, oberstes zuerst (assetPick.js). */
    async assetsAt(point) {
      if (!enabled || !Number.isFinite(point?.east)) return [];
      const visible = results.filter((entry) => entry.visible).reverse();
      const cells = await Promise.all(visible.map((entry) => cellAt(entry, point)));
      return visible.filter((_, i) => Number.isFinite(cells[i]?.value)).map((entry) => `analysis:${entry.id}`);
    },
    /**
     * Data-Info: Zellinformation (Pixel) jedes sichtbaren temporären
     * Raster-Ergebnisses, auch der dynamischen (Neigung, Hillshade, Exposition).
     */
    async describeAt(point) {
      if (!enabled || !Number.isFinite(point?.east)) return [];
      const visible = results.filter((entry) => entry.visible).reverse();
      const cells = await Promise.all(visible.map((entry) => cellAt(entry, point)));
      const list = [];
      visible.forEach((entry, index) => {
        const cell = cells[index];
        if (!cell) return;
        const dynamic = entry.kind === 'function';
        const when = formatDataDate(entry.dataDate);
        list.push({
          rank: 0,
          title: entry.name,
          subtitle: [when, entry.source, entry.info].filter(Boolean).join(' · '),
          rows: [
            { label: isGreyShade(entry) ? t('grey value') : cell.face ? t('Elevation') : t('Value'), value: cellText(entry, cell.value) },
            ...(cell.face
              ? [
                  { label: t('Slope'), value: `${formatNumber(cell.face.slope, { maximumFractionDigits: 1 })}°` },
                  { label: t('Aspect'), value: cellText({ measure: 'aspect' }, cell.face.aspect) },
                  { label: t('Tag value'), value: String(cell.face.tag) },
                ]
              : [{ label: t('Cell size'), value: resText(cell) }]),
            { label: t('Reference system'), value: cell.crs.epsg === 2056 ? 'LV95 (EPSG:2056) · LN02' : `EPSG:${cell.crs.epsg} · ${cell.crs.name || ''}` },
            { label: t('Type'), value: cell.face ? t('TIN (triangle at this place)') : dynamic ? t('Dynamic raster function (computed per tile)') : t('Raster (computed once)') },
            { label: t('Date of the data'), value: when ? `${when} (${dataDateOrigin(entry.dataDate)})` : t('unknown') },
            { label: t('Created'), value: formatDataDate({ start: new Date(entry.created).toISOString(), time: true }) },
          ],
        });
      });
      return list;
    },
    diagnostics: () => ({ enabled, results: results.length, owned: owned.size, bodies: [...bodies].map(([id, body]) => ({ id, failed: body.failed, drawn: body.drawn })) }),
    destroy() {
      enabled = false;
      for (const id of [...owned.keys()]) detach(id);
      for (const timer of flatTimers.values()) clearTimeout(timer);
      for (const body of bodies.values()) body.remove();
      bodies.clear();
      unsubscribeMap?.();
      results = [];
      listeners.clear();
      viewer = null;
    },
  };
}
