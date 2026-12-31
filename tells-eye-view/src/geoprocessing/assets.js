import * as Cesium from 'cesium';
import { msg, t } from '../i18n/index.js';
import { wgs84ToLv95 } from '../data/lv95.js';
import { openCog } from '../data/cogReader.js';
import { boxVisible, groundEllipsoid, rankAssets, viewFocus } from './viewFocus.js';
import {
  SPECIAL_FLIGHT_GROUPS,
  SPECIAL_FLIGHT_GROUP_SHORT,
  bboxIntersects,
  footprintContains,
  footprintIntersects,
  paddedFlightBbox,
} from '../layers/swissSpecialFlights/model.js';

/**
 * @file Assets der Spezialbefliegungen im Kartenausschnitt, für die
 * Geoverarbeitung (DSM-Differenz, Höhenprofil, Swipe, Export).
 *
 * Grundlage ist das gemeinsame Befliegungsverzeichnis
 * (layers/swissSpecialFlights/flightIndex.js). Ob eine Befliegung im
 * Ausschnitt liegt, entscheidet ihr Footprint aus der STAC-Geometrie
 * (1-km-Treppenpolygon, im Verzeichnis gespeichert): sofort, ohne eine
 * Datei zu lesen. Nur Einträge ohne Footprint (älterer Verzeichnisstand)
 * nehmen den alten Weg: erweiterte bbox (`paddedFlightBbox`), dann die
 * wahre Ausdehnung aus dem Kopf des COG (`assetsCovering`).
 * @module geoprocessing/assets
 */

/** Schnitt zweier Rechtecke [xmin, ymin, xmax, ymax], oder null. */
function intersectBbox(a, b) {
  const box = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  return box[0] < box[2] && box[1] < box[3] ? box : null;
}

/** Produkte einer Befliegung, wie sie die Werkzeuge anbieten. */
export const ASSET_PRODUCTS = Object.freeze([
  Object.freeze({ key: 'dsmRaster', label: msg('DSM-Raster (heights)'), kind: 'raster', file: 'COG' }),
  Object.freeze({ key: 'hillshade', label: msg('DSM-Hillshade'), kind: 'raster', file: 'COG' }),
  Object.freeze({ key: 'dop', label: msg('DOP mosaic'), kind: 'raster', file: 'COG' }),
  Object.freeze({ key: 'qdop', label: msg('Quick-DOP mosaic'), kind: 'raster', file: 'COG' }),
  Object.freeze({ key: 'pointcloud', label: msg('DSM-PointCloud'), kind: 'pointcloud', file: 'COPC' }),
]);

const productOf = (key) => ASSET_PRODUCTS.find((product) => product.key === key);

/** Datum einer Befliegung (UTC), "2022-09-12". */
export const flightDate = (time) => new Date(time).toISOString().slice(0, 10);

/**
 * Der sichtbare Kartenausschnitt in WGS84 und LV95.
 * @param {object} viewer Cesium-Viewer.
 * @returns {{wgs84: number[], lv95: number[]}|null} [West, Süd, Ost, Nord]
 *   bzw. [Emin, Nmin, Emax, Nmax]; null, wenn der Himmel das Bild füllt.
 */
export function viewExtent(viewer) {
  const ground = groundEllipsoid(viewer);
  const focus = viewFocus(viewer, ground);
  let rectangle = null;
  try {
    rectangle = viewer?.camera?.computeViewRectangle?.(ground);
  } catch {
    rectangle = null;
  }
  if (!rectangle) return null;
  // Kein Himmel im Bild: das Rechteck um das Gelände am Bildrand, sonst jenes der Kamera.
  const wgs84 = focus.ring ? boundsOf(focus.ring) : [
    Cesium.Math.toDegrees(rectangle.west),
    Cesium.Math.toDegrees(rectangle.south),
    Cesium.Math.toDegrees(rectangle.east),
    Cesium.Math.toDegrees(rectangle.north),
  ];
  // Bildmitte und Umriss des Sichtbaren (Reihenfolge und Filter der Auswahllisten).
  return { wgs84, lv95: lv95Bbox(wgs84), ...focus };
}

function boundsOf(ring) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < ring.length; i += 2) {
    box[0] = Math.min(box[0], ring[i]);
    box[1] = Math.min(box[1], ring[i + 1]);
    box[2] = Math.max(box[2], ring[i]);
    box[3] = Math.max(box[3], ring[i + 1]);
  }
  return box;
}

/** Ein WGS84-Rechteck als LV95-Rechteck (umschliessend, auf den Meter). */
export function lv95Bbox([west, south, east, north]) {
  const corners = [
    [west, south],
    [west, north],
    [east, south],
    [east, north],
    [(west + east) / 2, south],
    [(west + east) / 2, north],
  ].map(([lon, lat]) => wgs84ToLv95(lon, lat));
  const es = corners.map((corner) => corner[0]);
  const ns = corners.map((corner) => corner[1]);
  return [
    Math.floor(Math.min(...es)),
    Math.floor(Math.min(...ns)),
    Math.ceil(Math.max(...es)),
    Math.ceil(Math.max(...ns)),
  ];
}

/**
 * Die Assets der Befliegungen im Ausschnitt, jüngste zuerst. Mit Footprint
 * genau (`exact: true`), sonst grob über die erweiterte bbox.
 * @param {object[]} entries Befliegungsverzeichnis (`index.entries()`).
 * @param {number[]|null} bboxWgs84 Ausschnitt; null = alle.
 * @param {string[]} [products] Produkt-Schlüssel (`ASSET_PRODUCTS`).
 * @returns {Array<{id:string, flightId:string, group:string, groupLabel:string,
 *   time:number, year:number, date:string, area:string, exact:boolean,
 *   product:string, productLabel:string, kind:string, file:string,
 *   href:string, bbox:number[]}>}
 */
export function assetsInView(entries, bboxWgs84, products = ASSET_PRODUCTS.map((p) => p.key)) {
  const list = [];
  for (const entry of entries || []) {
    const exact = Array.isArray(entry.footprint) && entry.footprint.length > 0;
    if (bboxWgs84) {
      const inView = exact
        ? footprintIntersects(entry.footprint, bboxWgs84)
        : bboxIntersects(paddedFlightBbox(entry), bboxWgs84);
      if (!inView) continue;
    }
    for (const key of products) {
      const href = entry[key];
      if (typeof href !== 'string') continue;
      const product = productOf(key);
      list.push({
        id: `${entry.id}|${key}`,
        flightId: entry.id,
        group: entry.group,
        groupLabel: SPECIAL_FLIGHT_GROUPS[entry.group] || entry.group,
        time: entry.time,
        year: new Date(entry.time).getUTCFullYear(),
        date: flightDate(entry.time),
        area: entry.area || '',
        exact,
        product: key,
        productLabel: product ? t(product.label) : key,
        kind: product?.kind || 'raster',
        file: product?.file || '',
        href,
        bbox: entry.bbox,
        footprint: exact ? entry.footprint : null,
      });
    }
  }
  return list.sort((left, right) => right.time - left.time || left.id.localeCompare(right.id));
}

/** Rechteck um den Footprint (genauer als die bbox des Items), sonst die bbox. */
function footprintBox({ footprint, bbox }) {
  if (!footprint) return null;
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of footprint)
    for (let i = 0; i + 1 < ring.length; i += 2) {
      box[0] = Math.min(box[0], ring[i]);
      box[1] = Math.min(box[1], ring[i + 1]);
      box[2] = Math.max(box[2], ring[i]);
      box[3] = Math.max(box[3], ring[i + 1]);
    }
  return Number.isFinite(box[0]) ? box : bbox;
}

/** COG-Ausdehnungen (LV95) je Datei, gecacht über alle Werkzeuge. */
const extents = new Map();

/**
 * Die echte Ausdehnung eines COG-Assets in LV95 [Emin, Nmin, Emax, Nmax] aus
 * seinem Kopf, oder null, wenn er sich nicht lesen lässt.
 */
export function assetExtent(href, { fetchImpl, open = openCog } = {}) {
  let pending = extents.get(href);
  if (!pending) {
    pending = open(href, fetchImpl ? { fetchImpl } : {})
      .then((cog) => [cog.originX, cog.originY - cog.height * cog.pixelSize, cog.originX + cog.width * cog.pixelSize, cog.originY])
      .catch(() => {
        // Später erneut versuchen dürfen.
        setTimeout(() => extents.delete(href), 60_000).unref?.();
        return null;
      });
    extents.set(href, pending);
  }
  return pending;
}

/** Produkte mit COG, deren Kopf die Ausdehnung einer Befliegung verrät. */
const EXTENT_PRODUCTS = ['dsmRaster', 'hillshade', 'dop', 'qdop'];

/**
 * Die Assets, die das Gebiet wirklich schneiden (auch nur angeschnitten),
 * jüngste zuerst (mit Bildmitte: das nächste Gebiet zuerst). Mit Footprint steht das schon fest; nur Einträge ohne
 * Footprint brauchen die echte Ausdehnung aus dem COG-Kopf (Punktwolken
 * nehmen die eines COG derselben Befliegung). Lässt sich keine Ausdehnung
 * lesen, bleibt das Asset in der Liste (lieber eines zu viel als eines zu
 * wenig).
 * @param {object[]} entries Befliegungsverzeichnis.
 * @param {{wgs84: number[], lv95: number[]}|null} area Gebiet (WGS84 und LV95).
 * @param {string[]} [products]
 * @param {{fetchImpl?: Function, open?: Function, concurrency?: number}} [options]
 */
export async function assetsCovering(entries, area, products, { fetchImpl, open, concurrency = 6 } = {}) {
  const candidates = assetsInView(entries, area?.wgs84 ?? null, products).filter((asset) => !area?.ring || boxVisible(footprintBox(asset), area));
  if (!area?.lv95) return candidates;
  const byId = new Map((entries || []).map((entry) => [entry.id, entry]));
  const keep = new Array(candidates.length).fill(true);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < candidates.length; i = next++) {
      const asset = candidates[i];
      if (asset.exact) continue;
      const entry = byId.get(asset.flightId);
      const href = EXTENT_PRODUCTS.includes(asset.product)
        ? asset.href
        : EXTENT_PRODUCTS.map((key) => entry?.[key]).find(Boolean);
      if (!href) continue;
      const extent = await assetExtent(href, { fetchImpl, open });
      if (extent) keep[i] = Boolean(intersectBbox(extent, area.lv95));
    }
  };
  const unsure = candidates.filter((asset) => !asset.exact).length;
  await Promise.all(Array.from({ length: Math.min(concurrency, unsure) }, worker));
  const covering = candidates.filter((_, i) => keep[i]);
  // Das nächste Gebiet zur Bildmitte zuerst, darin das Neuste.
  return area.centre ? rankAssets(covering, area) : covering;
}

/**
 * Punkte entlang einer Linie (lon/lat und east/north), höchstens `step` m
 * auseinander, mit allen Eckpunkten.
 */
export function lineSamples(points, step = 20) {
  const samples = [];
  points.forEach((point, i) => {
    if (i === 0) {
      samples.push(point);
      return;
    }
    const prev = points[i - 1];
    const length = Math.hypot(point.east - prev.east, point.north - prev.north);
    const n = Math.max(1, Math.ceil(length / step));
    for (let k = 1; k <= n; k += 1) {
      const f = k / n;
      samples.push({
        lon: prev.lon + (point.lon - prev.lon) * f,
        lat: prev.lat + (point.lat - prev.lat) * f,
        east: prev.east + (point.east - prev.east) * f,
        north: prev.north + (point.north - prev.north) * f,
      });
    }
  });
  return samples;
}

/**
 * Die Assets entlang einer Linie, getrennt nach Abdeckung: `full` deckt die
 * ganze Linie ab (jeder Punkt alle 20 m im STAC-Footprint, ohne Footprint in
 * der Ausdehnung aus dem COG-Kopf), `partial` nur einen Teil. Jedes Asset
 * trägt `coverage` (Anteil der Linie, 0–1; null, wenn sich die Ausdehnung
 * nicht lesen lässt – dann gilt es als teilweise).
 * @returns {Promise<{full: object[], partial: object[]}>} jüngste zuerst.
 */
export async function assetsAlongLine(entries, points, products, { fetchImpl, open, concurrency = 6 } = {}) {
  const candidates = assetsInView(entries, lineArea(points).wgs84, products);
  const samples = lineSamples(points);
  const byId = new Map((entries || []).map((entry) => [entry.id, entry]));
  const cover = new Array(candidates.length).fill('none');
  const shares = new Array(candidates.length).fill(null);
  const share = (i, inside) => {
    const hits = samples.filter(inside).length;
    shares[i] = hits / samples.length;
    return hits === samples.length ? 'full' : hits > 0 ? 'partial' : 'none';
  };
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < candidates.length; i = next++) {
      const asset = candidates[i];
      const footprint = byId.get(asset.flightId)?.footprint;
      if (asset.exact && footprint) {
        cover[i] = share(i, (p) => footprintContains(footprint, p.lon, p.lat));
        continue;
      }
      const extent = await assetExtent(asset.href, { fetchImpl, open });
      cover[i] = extent
        ? share(i, (p) => p.east >= extent[0] && p.east <= extent[2] && p.north >= extent[1] && p.north <= extent[3])
        : 'partial';
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, worker));
  const pick = (kind) =>
    candidates.flatMap((asset, i) => (cover[i] === kind ? [{ ...asset, coverage: shares[i] }] : []));
  return { full: pick('full'), partial: pick('partial') };
}

/** Gebiet einer Linie (Punkte mit lon/lat und east/north) als WGS84 und LV95. */
export function lineArea(points) {
  const span = (key) => [Math.min(...points.map((p) => p[key])), Math.max(...points.map((p) => p[key]))];
  const [west, east] = span('lon');
  const [south, north] = span('lat');
  const [emin, emax] = span('east');
  const [nmin, nmax] = span('north');
  return { wgs84: [west, south, east, north], lv95: [emin, nmin, emax, nmax] };
}

/**
 * Beschriftung eines Assets in einer Auswahlliste:
 * "2022-09-12 · Kryosphäre / GLAMOS · SILVRETTA_2nd".
 * @param {object} asset Aus `assetsInView`.
 * @param {string} [area] Gebiet aus der Asset-Beschreibung, wenn bekannt.
 */
export function assetLabel(asset, area = '') {
  return [asset.date, asset.groupLabel, area || asset.flightId].join(' · ');
}

/**
 * Kurze Beschriftung (DSM-Differenz, Swipe): Jahr · Gebiet · GLAMOS|RM ·
 * Item-ID, z.B. "2025 · WEISSMIES · GLAMOS · kry-2025-09-06t11260000".
 * Ein unbekanntes Gebiet fällt weg.
 * @param {object} asset Aus `assetsInView`.
 * @param {string} [area] Gebiet, wenn es nicht im Verzeichnis steht.
 */
export function assetYearLabel(asset, area = '') {
  return [
    asset.year,
    asset.area || area,
    SPECIAL_FLIGHT_GROUP_SHORT[asset.group] || asset.group,
    asset.flightId,
  ]
    .filter(Boolean)
    .join(' · ');
}
