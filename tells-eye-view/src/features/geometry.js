import * as martinezModule from 'martinez-polygon-clipping';
import { inSwissPerimeter, wgs84ToLv95 } from '../data/lv95.js';

/**
 * @file Geometrie-Werkzeuge für das Editieren und Selektieren (ohne Cesium und
 * OpenLayers). Alle Geometrien sind GeoJSON (RFC 7946) in WGS 84 [Länge,
 * Breite]; Polygonringe sind geschlossen.
 *
 * Gerechnet wird in einer lokalen, metrischen Ebene um die Geometrie
 * (`localPlane`, abstandstreu genug für Kartenausschnitte bis einige 100 km);
 * Flächen- und Längenangaben in der Schweiz in LV95 (EPSG:2056).
 * Überlagerungen (Vereinigen, Loch): Martinez, Rueda & Feito (2009),
 * "A new algorithm for computing Boolean operations on polygons".
 * @module features/geometry
 */

// Vite nimmt das ES-Modul (benannte Exporte), Node die UMD-Datei (default).
const both = { ...martinezModule };
const martinez = both.union ? both : both.default;

const RAD = Math.PI / 180;
/** WGS-84-Ellipsoid: grosse Halbachse (m) und erste Exzentrizität². */
const WGS84_A = 6_378_137;
const WGS84_E2 = 0.00669437999014;
/** Punkte näher als das gelten als derselbe (Meter). */
const SAME_M = 1e-4;

export class GeometryError extends Error {}

/**
 * Lokale Ebene in Metern um einen Bezugspunkt [Länge, Breite], mit den
 * Krümmungsradien des Ellipsoids (Meridian M, Querkrümmung N).
 */
export function localPlane([lon0, lat0]) {
  const w = 1 - WGS84_E2 * Math.sin(lat0 * RAD) ** 2;
  const kx = (RAD * WGS84_A * Math.max(1e-6, Math.cos(lat0 * RAD))) / Math.sqrt(w);
  const ky = (RAD * WGS84_A * (1 - WGS84_E2)) / w ** 1.5;
  return {
    forward: ([lon, lat]) => [(lon - lon0) * kx, (lat - lat0) * ky],
    inverse: ([x, y]) => [lon0 + x / kx, lat0 + y / ky],
  };
}

/** Koordinaten einer Geometrie abbilden (Verschachtelung bleibt). */
export function mapCoords(geometry, fn) {
  const walk = (value) => (typeof value[0] === 'number' ? fn(value) : value.map(walk));
  return { type: geometry.type, coordinates: walk(geometry.coordinates) };
}

export function cloneGeometry(geometry) {
  return mapCoords(geometry, (point) => [point[0], point[1]]);
}

/** Punkte, Linien und Polygone (Ringlisten) einer Geometrie. */
export function partsOf(geometry) {
  const c = geometry?.coordinates;
  switch (geometry?.type) {
    case 'Point': return { points: [c], lines: [], polygons: [] };
    case 'MultiPoint': return { points: c, lines: [], polygons: [] };
    case 'LineString': return { points: [], lines: [c], polygons: [] };
    case 'MultiLineString': return { points: [], lines: c, polygons: [] };
    case 'Polygon': return { points: [], lines: [], polygons: [c] };
    case 'MultiPolygon': return { points: [], lines: [], polygons: c };
    default: return { points: [], lines: [], polygons: [] };
  }
}

/** 'point', 'line' oder 'polygon'. */
export function kindOf(geometry) {
  if (/Point$/.test(geometry?.type)) return 'point';
  if (/LineString$/.test(geometry?.type)) return 'line';
  return /Polygon$/.test(geometry?.type) ? 'polygon' : null;
}

/** Alle Stützpunkte (Ringe mit Schlusspunkt). */
export function allPoints(geometry) {
  const { points, lines, polygons } = partsOf(geometry);
  return [...points, ...lines.flat(), ...polygons.flat(2)];
}

/** Rechteck [W, S, O, N]. */
export function bboxOf(geometry) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of allPoints(geometry)) {
    if (x < box[0]) box[0] = x;
    if (y < box[1]) box[1] = y;
    if (x > box[2]) box[2] = x;
    if (y > box[3]) box[3] = y;
  }
  return Number.isFinite(box[0]) ? box : null;
}

const boxesTouch = (a, b, pad = 0) => a[0] - pad <= b[2] && b[0] - pad <= a[2] && a[1] - pad <= b[3] && b[1] - pad <= a[3];
const same = (a, b, eps = 0) => Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
const closeRing = (ring) => (same(ring[0], ring[ring.length - 1]) ? ring : [...ring, [...ring[0]]]);
const openRing = (ring) => (ring.length > 1 && same(ring[0], ring[ring.length - 1]) ? ring.slice(0, -1) : ring);

/** Doppelte, vorzeichenbehaftete Ringfläche (positiv: gegen den Uhrzeigersinn). */
export function area2(ring) {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return sum;
}

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Ob ein Punkt im Polygon (Ringliste, Löcher ausgenommen) liegt. */
export function inPolygon(point, rings) {
  return inRing(point, rings[0]) && !rings.slice(1).some((hole) => inRing(point, hole));
}

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const between = (a, b, p) => Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);

function segmentsTouch(a, b, c, d) {
  const d1 = Math.sign(cross(c, d, a));
  const d2 = Math.sign(cross(c, d, b));
  const d3 = Math.sign(cross(a, b, c));
  const d4 = Math.sign(cross(a, b, d));
  if (d1 * d2 < 0 && d3 * d4 < 0) return true;
  return (d1 === 0 && between(c, d, a)) || (d2 === 0 && between(c, d, b)) || (d3 === 0 && between(a, b, c)) || (d4 === 0 && between(a, b, d));
}

/** Schnittpunkt zweier Strecken mit den Anteilen t (auf ab) und u (auf cd), oder null. */
function crossing(a, b, c, d) {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const det = rx * sy - ry * sx;
  if (Math.abs(det) < 1e-12) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / det;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / det;
  const e = 1e-9;
  if (t < -e || t > 1 + e || u < -e || u > 1 + e) return null;
  const f = Math.min(1, Math.max(0, t));
  return { t: f, u: Math.min(1, Math.max(0, u)), point: [a[0] + rx * f, a[1] + ry * f] };
}

function segmentsOf(geometry) {
  const { lines, polygons } = partsOf(geometry);
  const out = [];
  for (const line of [...lines, ...polygons.flat()]) for (let i = 1; i < line.length; i += 1) out.push([line[i - 1], line[i]]);
  return out;
}

const segBox = ([a, b]) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];

/** Ob sich zwei Geometrien berühren oder überlagern (OGC "Intersects"). */
export function intersects(a, b) {
  const boxA = bboxOf(a);
  const boxB = bboxOf(b);
  if (!boxA || !boxB || !boxesTouch(boxA, boxB)) return false;
  const pa = partsOf(a);
  const pb = partsOf(b);
  // Ein Teil liegt ganz im andern: ein Punkt je Teil genügt.
  const firsts = (parts) => [...parts.points, ...parts.lines.map((line) => line[0]), ...parts.polygons.map((rings) => rings[0][0])];
  if (firsts(pa).some((p) => pb.polygons.some((rings) => inPolygon(p, rings)))) return true;
  if (firsts(pb).some((p) => pa.polygons.some((rings) => inPolygon(p, rings)))) return true;
  const sa = segmentsOf(a).filter((s) => boxesTouch(segBox(s), boxB));
  const sb = segmentsOf(b).filter((s) => boxesTouch(segBox(s), boxA)).map((s) => ({ s, box: segBox(s) }));
  for (const s of sa) {
    const box = segBox(s);
    for (const other of sb) if (boxesTouch(box, other.box) && segmentsTouch(s[0], s[1], other.s[0], other.s[1])) return true;
  }
  const on = (p, segments) => segments.some(([c, d]) => cross(c, d, p) === 0 && between(c, d, p));
  if (pa.points.some((p) => pb.points.some((q) => same(p, q)) || on(p, sb.map((o) => o.s)))) return true;
  return pb.points.some((p) => on(p, sa));
}

/** Ob `a` ganz in den Polygonen von `b` liegt (OGC "Within"; Rand erlaubt). */
export function within(a, b) {
  const { polygons } = partsOf(b);
  if (!polygons.length) return false;
  const boxA = bboxOf(a);
  const boxB = bboxOf(b);
  if (!boxA || !boxB || !boxesTouch(boxA, boxB)) return false;
  const edges = segmentsOf(b);
  const covered = (p) => polygons.some((rings) => inPolygon(p, rings)) || edges.some(([c, d]) => Math.abs(cross(c, d, p)) < 1e-15 && between(c, d, p));
  if (!allPoints(a).every(covered)) return false;
  // Kanten an den Schnittpunkten teilen: jedes Stück muss innen liegen.
  for (const [p, q] of segmentsOf(a)) {
    const cuts = [0, 1];
    for (const [c, d] of edges) {
      const hit = crossing(p, q, c, d);
      if (hit) cuts.push(hit.t);
    }
    cuts.sort((x, y) => x - y);
    for (let i = 1; i < cuts.length; i += 1) {
      if (cuts[i] - cuts[i - 1] < 1e-9) continue;
      const t = (cuts[i] + cuts[i - 1]) / 2;
      if (!covered([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t])) return false;
    }
  }
  // Ein Loch von `b`, das ganz in `a` liegt, gehört nicht zu `b`.
  const inner = partsOf(a).polygons;
  return !polygons.some((rings) => rings.slice(1).some((hole) => inner.some((own) => inPolygon(interiorPoint(hole), own))));
}

/** Abstand Punkt–Strecke mit Fusspunkt (Ebene). */
export function nearestOnSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  const point = [a[0] + dx * t, a[1] + dy * t];
  return { t, point, distance: Math.hypot(p[0] - point[0], p[1] - point[1]) };
}

/** Kürzester Abstand zweier Geometrien in Metern (0, wenn sie sich berühren). */
export function distanceBetween(a, b) {
  if (intersects(a, b)) return 0;
  const plane = localPlane(allPoints(a)[0]);
  const ga = mapCoords(a, plane.forward);
  const gb = mapCoords(b, plane.forward);
  let best = Infinity;
  const measure = (points, segments, others) => {
    for (const p of points) {
      for (const [c, d] of segments) best = Math.min(best, nearestOnSegment(p, c, d).distance);
      for (const q of others) best = Math.min(best, Math.hypot(p[0] - q[0], p[1] - q[1]));
    }
  };
  measure(allPoints(ga), segmentsOf(gb), partsOf(gb).points);
  measure(allPoints(gb), segmentsOf(ga), partsOf(ga).points);
  return best;
}

/** Ob zwei Rechtecke (Grad) höchstens `metres` auseinander liegen (Vorprüfung). */
export function boxesWithin(a, b, metres) {
  const lat = Math.min(89, Math.max(Math.abs(a[1]), Math.abs(a[3]), Math.abs(b[1]), Math.abs(b[3])));
  return boxesTouch(a, b, (metres * 1.01) / (RAD * WGS84_A * Math.cos(lat * RAD)));
}

// ── Stützpunkte ────────────────────────────────────────────────────────────

/** Linien und Ringe mit ihrem Pfad im Koordinatenbaum. */
function pathsOf(geometry) {
  const c = geometry.coordinates;
  switch (geometry.type) {
    case 'LineString': return [{ path: [], coords: c, ring: false }];
    case 'MultiLineString': return c.map((coords, i) => ({ path: [i], coords, ring: false }));
    case 'Polygon': return c.map((coords, i) => ({ path: [i], coords, ring: true }));
    case 'MultiPolygon': return c.flatMap((rings, p) => rings.map((coords, i) => ({ path: [p, i], coords, ring: true })));
    default: return [];
  }
}

/** Bearbeitbare Stützpunkte: `{path, coord}` (Ringe ohne den Schlusspunkt). */
export function verticesOf(geometry) {
  if (geometry.type === 'Point') return [{ path: [], coord: geometry.coordinates }];
  if (geometry.type === 'MultiPoint') return geometry.coordinates.map((coord, i) => ({ path: [i], coord }));
  return pathsOf(geometry).flatMap(({ path, coords, ring }) => (ring ? coords.slice(0, -1) : coords).map((coord, i) => ({ path: [...path, i], coord })));
}

/** Kantenmitten: `path` ist die Stelle, an der ein neuer Stützpunkt entsteht. */
export function midpointsOf(geometry) {
  return pathsOf(geometry).flatMap(({ path, coords }) =>
    coords.slice(1).map((b, i) => ({ path: [...path, i + 1], coord: [(coords[i][0] + b[0]) / 2, (coords[i][1] + b[1]) / 2] })),
  );
}

const isRingType = (geometry) => /Polygon$/.test(geometry.type);
function editPath(geometry, path, edit) {
  const next = cloneGeometry(geometry);
  let list = next.coordinates;
  for (const index of path.slice(0, -1)) list = list[index];
  edit(list, path[path.length - 1], next);
  return next;
}

/** Einen Stützpunkt versetzen (der Schlusspunkt des Rings folgt). */
export function moveVertex(geometry, path, coord) {
  if (geometry.type === 'Point') return { type: 'Point', coordinates: [...coord] };
  return editPath(geometry, path, (list, i) => {
    list[i] = [...coord];
    if (isRingType(geometry) && i === 0) list[list.length - 1] = [...coord];
  });
}

/** Einen Stützpunkt einfügen (`path` wie in `midpointsOf`). */
export function insertVertex(geometry, path, coord) {
  return editPath(geometry, path, (list, i) => list.splice(i, 0, [...coord]));
}

/** Einen Stützpunkt entfernen; null, wenn die Geometrie sonst zu klein würde. */
export function removeVertex(geometry, path) {
  if (geometry.type === 'Point') return null;
  let ok = true;
  const next = editPath(geometry, path, (list, i, whole) => {
    if (whole.type === 'MultiPoint') {
      if (list.length < 2) ok = false;
      else list.splice(i, 1);
      return;
    }
    if (isRingType(geometry)) {
      if (list.length > 4) {
        const open = list.slice(0, -1);
        open.splice(i, 1);
        list.splice(0, list.length, ...open, [...open[0]]);
        return;
      }
      // Ein Dreieck als Loch fällt ganz weg, als Aussenring bleibt es.
      const ringIndex = path[path.length - 2];
      if (ringIndex > 0) {
        let rings = whole.coordinates;
        for (const index of path.slice(0, -2)) rings = rings[index];
        rings.splice(ringIndex, 1);
        return;
      }
      ok = false;
      return;
    }
    if (list.length < 3) ok = false;
    else list.splice(i, 1);
  });
  return ok ? next : null;
}

export function translate(geometry, dLon, dLat) {
  return mapCoords(geometry, ([lon, lat]) => [lon + dLon, lat + dLat]);
}

/** Drehen (Grad, im Uhrzeigersinn) und skalieren um die Mitte des Rechtecks. */
export function rotateScale(geometry, degrees, factor = 1, centre = null) {
  const box = bboxOf(geometry);
  const plane = localPlane(centre || [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]);
  const s = Math.sin(-degrees * RAD) * factor;
  const c = Math.cos(-degrees * RAD) * factor;
  return mapCoords(geometry, (point) => {
    const [x, y] = plane.forward(point);
    return plane.inverse([x * c - y * s, x * s + y * c]);
  });
}

// ── Prüfen und Messen ──────────────────────────────────────────────────────

/** Ob sich ein Ring selbst schneidet (nur nicht benachbarte Kanten). */
function selfCrossing(ring) {
  const n = ring.length - 1;
  for (let i = 0; i < n; i += 1)
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsTouch(ring[i], ring[i + 1], ring[j], ring[j + 1])) return true;
    }
  return false;
}

/** Fehler einer Geometrie: 'empty', 'self-intersection' oder null (gültig nach OGC, soweit geprüft). */
export function problemOf(geometry) {
  const points = allPoints(geometry);
  if (!points.length || !points.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[1]) <= 90)) return 'empty';
  const plane = localPlane(points[0]);
  const { lines, polygons } = partsOf(mapCoords(geometry, plane.forward));
  for (const line of lines) if (line.length < 2 || line.every((p) => same(p, line[0], SAME_M))) return 'empty';
  for (const rings of polygons)
    for (const ring of rings) {
      if (ring.length < 4) return 'empty';
      // Quadratisch: sehr grosse Ringe (Importe) nicht prüfen.
      if (ring.length <= 3000 && selfCrossing(ring)) return 'self-intersection';
      if (Math.abs(area2(ring)) < 1e-6) return 'empty';
    }
  return null;
}

/** Projektion fürs Messen: LV95 in der Schweiz, sonst die lokale Ebene. */
function measurePlane(geometry) {
  const points = allPoints(geometry);
  const swiss = points.every(([lon, lat]) => inSwissPerimeter(...wgs84ToLv95(lon, lat).slice(0, 2)));
  if (swiss) return { crs: 'LV95', forward: ([lon, lat]) => wgs84ToLv95(lon, lat).slice(0, 2) };
  const box = bboxOf(geometry);
  return { crs: 'local', forward: localPlane([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]).forward };
}

/** Fläche (m²), Umfang bzw. Länge (m) und Zahl der Stützpunkte. */
export function measureGeometry(geometry) {
  const plane = measurePlane(geometry);
  const { lines, polygons } = partsOf(mapCoords(geometry, plane.forward));
  const length = (line) => line.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - line[i][0], p[1] - line[i][1]), 0);
  // Relativ zum ersten Punkt rechnen: LV95-Koordinaten sind gross.
  const area = (ring) => Math.abs(area2(ring.map((p) => [p[0] - ring[0][0], p[1] - ring[0][1]]))) / 2;
  return {
    crs: plane.crs,
    area: polygons.reduce((sum, rings) => sum + area(rings[0]) - rings.slice(1).reduce((s, hole) => s + area(hole), 0), 0),
    length: [...lines, ...polygons.flat()].reduce((sum, line) => sum + length(line), 0),
    vertices: verticesOf(geometry).length,
  };
}

/** Ein Punkt sicher im Innern eines Rings (Mitte der längsten Sehne). */
function interiorPoint(ring) {
  return interiorOf([ring]);
}
function interiorOf(rings) {
  const ys = rings[0].map((p) => p[1]);
  const low = Math.min(...ys);
  const high = Math.max(...ys);
  let best = null;
  for (const f of [0.5, 0.31, 0.69, 0.13, 0.87]) {
    const y = low + (high - low) * f;
    const xs = [];
    for (const ring of rings)
      for (let i = 1; i < ring.length; i += 1) {
        const [x1, y1] = ring[i - 1];
        const [x2, y2] = ring[i];
        if (y1 > y !== y2 > y) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
      }
    xs.sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i += 2) if (!best || xs[i] - xs[i - 1] > best.width) best = { width: xs[i] - xs[i - 1], point: [(xs[i] + xs[i - 1]) / 2, y] };
    if (best && f === 0.5) break;
  }
  return best?.point ?? rings[0][0];
}

/** Ankerpunkt der Beschriftung: im Polygon, auf der Linienmitte, am Punkt. */
export function labelPoint(geometry) {
  const { points, lines, polygons } = partsOf(geometry);
  if (points.length) return points[0];
  if (lines.length) {
    const line = lines.reduce((a, b) => (b.length > a.length ? b : a));
    const plane = localPlane(line[0]);
    const flat = line.map(plane.forward);
    const steps = flat.slice(1).map((p, i) => Math.hypot(p[0] - flat[i][0], p[1] - flat[i][1]));
    let rest = steps.reduce((a, b) => a + b, 0) / 2;
    for (let i = 0; i < steps.length; i += 1) {
      if (rest <= steps[i]) {
        const f = steps[i] ? rest / steps[i] : 0;
        return [line[i][0] + (line[i + 1][0] - line[i][0]) * f, line[i][1] + (line[i + 1][1] - line[i][1]) * f];
      }
      rest -= steps[i];
    }
    return line[0];
  }
  if (!polygons.length) return null;
  const largest = polygons.reduce((a, b) => (Math.abs(area2(b[0])) > Math.abs(area2(a[0])) ? b : a));
  return interiorOf(largest);
}

// ── Überlagern ─────────────────────────────────────────────────────────────

const multiOf = (geometry) => partsOf(geometry).polygons;

/** Ringliste(n) als Polygon oder MultiPolygon; ohne Splitter. */
function asPolygon(polygons) {
  const kept = polygons
    .map((rings) => rings.filter((ring) => ring.length >= 4 && Math.abs(area2(ring)) > 1e-4))
    .filter((rings) => rings.length);
  if (!kept.length) return null;
  return kept.length === 1 ? { type: 'Polygon', coordinates: kept[0] } : { type: 'MultiPolygon', coordinates: kept };
}

/** In der lokalen Ebene rechnen; unveränderte Punkte behalten ihre genauen Koordinaten. */
function inPlane(inputs, compute) {
  const plane = localPlane(allPoints(inputs[0])[0]);
  const known = new Map();
  const key = ([x, y]) => `${Math.round(x / SAME_M)},${Math.round(y / SAME_M)}`;
  const flat = inputs.map((geometry) =>
    mapCoords(geometry, (point) => {
      const xy = plane.forward(point);
      if (!known.has(key(xy))) known.set(key(xy), { point, xy });
      return known.get(key(xy)).xy.slice();
    }),
  );
  const back = (xy) => (known.get(key(xy))?.point || plane.inverse(xy)).slice(0, 2);
  const result = compute(...flat);
  return Array.isArray(result) ? result.map((geometry) => mapCoords(geometry, back)) : result && mapCoords(result, back);
}

/** Mehrere Polygone zu einem vereinigen. */
export function unionPolygons(geometries) {
  if (geometries.length === 1) return cloneGeometry(geometries[0]);
  const result = inPlane(geometries, (...flat) => asPolygon(flat.slice(1).reduce((sum, geometry) => martinez.union(sum, multiOf(geometry)), multiOf(flat[0])) || []));
  if (!result) throw new GeometryError('empty');
  return result;
}

/** `a` ohne `b`; null, wenn nichts bleibt. */
export function subtractPolygon(a, b) {
  return inPlane([a, b], (fa, fb) => asPolygon(martinez.diff(multiOf(fa), multiOf(fb)) || []));
}

/** Mehrere Linien verbinden: gemeinsame Endpunkte werden zu einer Linie. */
export function joinLines(geometries) {
  const plane = localPlane(allPoints(geometries[0])[0]);
  const meets = (p, q) => same(plane.forward(p), plane.forward(q), 0.01);
  const parts = geometries.flatMap((geometry) => partsOf(geometry).lines.map((line) => line.map((p) => [...p])));
  for (let merged = true; merged; ) {
    merged = false;
    outer: for (let i = 0; i < parts.length; i += 1)
      for (let j = i + 1; j < parts.length; j += 1) {
        const a = parts[i];
        const b = parts[j];
        let joined = null;
        if (meets(a.at(-1), b[0])) joined = [...a, ...b.slice(1)];
        else if (meets(a.at(-1), b.at(-1))) joined = [...a, ...b.slice(0, -1).reverse()];
        else if (meets(a[0], b.at(-1))) joined = [...b, ...a.slice(1)];
        else if (meets(a[0], b[0])) joined = [...[...b].reverse(), ...a.slice(1)];
        if (!joined) continue;
        parts[i] = joined;
        parts.splice(j, 1);
        merged = true;
        break outer;
      }
  }
  return parts.length === 1 ? { type: 'LineString', coordinates: parts[0] } : { type: 'MultiLineString', coordinates: parts };
}

/** Objekte gleicher Art zusammenführen (Polygone vereinigt, Linien verbunden). */
export function mergeGeometries(geometries) {
  const kinds = new Set(geometries.map(kindOf));
  if (kinds.size !== 1) throw new GeometryError('mixed');
  const [kind] = kinds;
  if (kind === 'polygon') return unionPolygons(geometries);
  if (kind === 'line') return joinLines(geometries);
  return { type: 'MultiPoint', coordinates: geometries.flatMap((geometry) => partsOf(geometry).points.map((p) => [...p])) };
}

/** Die Teile einer Multi-Geometrie einzeln. */
export function explodeGeometry(geometry) {
  const { points, lines, polygons } = partsOf(geometry);
  return [
    ...points.map((c) => ({ type: 'Point', coordinates: [...c] })),
    ...lines.map((c) => cloneGeometry({ type: 'LineString', coordinates: c })),
    ...polygons.map((c) => cloneGeometry({ type: 'Polygon', coordinates: c })),
  ];
}

/** Ein Loch (Ring) ausschneiden; Fehler 'no-overlap', wenn es daneben liegt, 'empty', wenn nichts bleibt. */
export function cutHole(geometry, ring) {
  const hole = { type: 'Polygon', coordinates: [closeRing(ring)] };
  if (!intersects(geometry, hole)) throw new GeometryError('no-overlap');
  const result = subtractPolygon(geometry, hole);
  if (!result) throw new GeometryError('empty');
  return result;
}

/**
 * Ein Polygon (Ringliste, Ebene) entlang einer Linie teilen: Kanten an allen
 * Schnittpunkten brechen, lose Enden entfernen und die Maschen des Graphen
 * ablaufen (Polygonize).
 */
function splitRings(rings, line) {
  const nodes = [];
  const nodeIndex = new Map();
  const nodeOf = (p) => {
    const gx = Math.round(p[0] / SAME_M);
    const gy = Math.round(p[1] / SAME_M);
    for (let dx = -1; dx <= 1; dx += 1)
      for (let dy = -1; dy <= 1; dy += 1) {
        const found = nodeIndex.get(`${gx + dx},${gy + dy}`);
        if (found !== undefined) return found;
      }
    nodeIndex.set(`${gx},${gy}`, nodes.length);
    nodes.push(p);
    return nodes.length - 1;
  };
  const ringEdges = rings.flatMap((ring) => ring.slice(1).map((b, i) => [ring[i], b]));
  const cutEdges = line.slice(1).map((b, i) => [line[i], b]).filter(([a, b]) => !same(a, b, SAME_M));
  const edges = new Map();
  const addPieces = ([a, b], others, keep) => {
    const cuts = [{ t: 0, point: a }, { t: 1, point: b }];
    for (const [c, d] of others) {
      const hit = crossing(a, b, c, d);
      if (hit) cuts.push(hit);
    }
    cuts.sort((x, y) => x.t - y.t);
    for (let i = 1; i < cuts.length; i += 1) {
      const from = nodeOf(cuts[i - 1].point);
      const to = nodeOf(cuts[i].point);
      if (from === to) continue;
      if (!keep([(cuts[i - 1].point[0] + cuts[i].point[0]) / 2, (cuts[i - 1].point[1] + cuts[i].point[1]) / 2])) continue;
      edges.set(from < to ? `${from}-${to}` : `${to}-${from}`, [from, to]);
    }
  };
  for (const edge of ringEdges) addPieces(edge, cutEdges, () => true);
  for (const edge of cutEdges) addPieces(edge, [...ringEdges, ...cutEdges.filter((other) => other !== edge)], (mid) => inPolygon(mid, rings));

  const neighbours = nodes.map(() => new Set());
  for (const [a, b] of edges.values()) {
    neighbours[a].add(b);
    neighbours[b].add(a);
  }
  // Lose Enden (die Linie hört im Polygon auf) teilen nichts.
  const loose = neighbours.map((set, i) => (set.size === 1 ? i : -1)).filter((i) => i >= 0);
  while (loose.length) {
    const i = loose.pop();
    if (neighbours[i].size !== 1) continue;
    const [j] = neighbours[i];
    neighbours[i].clear();
    neighbours[j].delete(i);
    if (neighbours[j].size === 1) loose.push(j);
  }
  // Maschen: an jedem Knoten die nächste Kante im Uhrzeigersinn → Innenflächen gegen den Uhrzeigersinn.
  const angle = (from, to) => Math.atan2(nodes[to][1] - nodes[from][1], nodes[to][0] - nodes[from][0]);
  const sorted = neighbours.map((set, i) => [...set].sort((a, b) => angle(i, a) - angle(i, b)));
  const used = new Set();
  const faces = [];
  const outers = [];
  sorted.forEach((list, start) => {
    for (const first of list) {
      if (used.has(`${start}>${first}`)) continue;
      const ring = [];
      let from = start;
      let to = first;
      while (!used.has(`${from}>${to}`)) {
        used.add(`${from}>${to}`);
        ring.push(nodes[from]);
        const around = sorted[to];
        const next = around[(around.indexOf(from) - 1 + around.length) % around.length];
        from = to;
        to = next;
      }
      const closed = closeRing(ring);
      const twice = area2(closed);
      if (twice > 1e-6) faces.push([closed]);
      else if (twice < -1e-6) outers.push(closed);
    }
  });
  // Nicht berührte Löcher: Aussenrand ihrer Komponente als Loch der kleinsten Masche darum.
  for (const outer of outers) {
    const home = faces
      .filter((face) => Math.abs(area2(face[0])) > Math.abs(area2(outer)) + 1e-6 && inRing(interiorPoint(outer), face[0]))
      .sort((a, b) => Math.abs(area2(a[0])) - Math.abs(area2(b[0])))[0];
    if (home) home.push(outer);
  }
  return faces.filter((face) => inPolygon(interiorOf(face), rings));
}

/**
 * Eine Linie oder ein Polygon entlang einer gezeichneten Linie teilen.
 * @returns {object[]} mindestens zwei Geometrien; sonst Fehler 'no-split'.
 */
export function splitGeometry(geometry, line) {
  const cut = { type: 'LineString', coordinates: line };
  const kind = kindOf(geometry);
  const parts = inPlane([geometry, cut], (flat, flatCut) => {
    if (kind === 'polygon')
      return partsOf(flat).polygons.flatMap((rings) => splitRings(rings, flatCut.coordinates).map((coordinates) => ({ type: 'Polygon', coordinates })));
    const cutter = segmentsOf(flatCut);
    return partsOf(flat).lines.flatMap((coords) => {
      const pieces = [[coords[0]]];
      for (let i = 1; i < coords.length; i += 1) {
        const hits = cutter.map(([c, d]) => crossing(coords[i - 1], coords[i], c, d)).filter(Boolean).sort((a, b) => a.t - b.t);
        for (const { point } of hits) {
          const last = pieces.at(-1);
          if (last.length === 1 && same(last[0], point, SAME_M)) continue;
          if (!same(last.at(-1), point, SAME_M)) last.push(point);
          pieces.push([point]);
        }
        if (!same(pieces.at(-1).at(-1), coords[i], SAME_M)) pieces.at(-1).push(coords[i]);
      }
      return pieces.filter((piece) => piece.length > 1).map((coordinates) => ({ type: 'LineString', coordinates }));
    });
  });
  if (parts.length <= Math.max(partsOf(geometry).polygons.length, partsOf(geometry).lines.length)) throw new GeometryError('no-split');
  return parts;
}

/** Schnittstellen einer Skizzenlinie mit einer Linie/einem Ring, in Skizzenrichtung. */
function sketchCrossings(sketch, coords) {
  const hits = [];
  for (let i = 1; i < sketch.length; i += 1)
    for (let j = 1; j < coords.length; j += 1) {
      const hit = crossing(sketch[i - 1], sketch[i], coords[j - 1], coords[j]);
      if (hit) hits.push({ along: i - 1 + hit.t, at: j - 1 + hit.u, point: hit.point });
    }
  hits.sort((a, b) => a.along - b.along);
  return hits.filter((hit, i) => !i || !same(hit.point, hits[i - 1].point, SAME_M));
}

/** Stück einer Punktfolge zwischen zwei Stellen (Index + Anteil), aufsteigend. */
const stretch = (coords, from, to) => coords.filter((_, i) => i > from + 1e-9 && i < to - 1e-9);
const dedupe = (coords) => coords.filter((p, i) => !i || !same(p, coords[i - 1], SAME_M));

/**
 * Reshape (wie ArcGIS Pro): die gezeichnete Linie ersetzt das Stück der
 * Grenze zwischen ihrer ersten und letzten Kreuzung. Bei Polygonen bleibt der
 * grössere Teil; Löcher ausserhalb des neuen Rands fallen weg.
 */
export function reshapeGeometry(geometry, line) {
  const result = inPlane([geometry, { type: 'LineString', coordinates: line }], (flat, { coordinates: sketch }) => {
    let best = null;
    for (const entry of pathsOf(flat)) {
      const hits = sketchCrossings(sketch, entry.coords);
      if (hits.length >= 2 && (!best || hits.length > best.hits.length)) best = { ...entry, hits };
    }
    if (!best) return null;
    let a = best.hits[0];
    let b = best.hits.at(-1);
    let path = [a.point, ...stretch(sketch, a.along, b.along), b.point];
    if (a.at > b.at) {
      [a, b] = [b, a];
      path = [...path].reverse();
    }
    const { coords, ring } = best;
    if (!ring) {
      const next = dedupe([...stretch(coords, -1, a.at), ...path, ...stretch(coords, b.at, coords.length)]);
      if (flat.type === 'LineString') return { type: 'LineString', coordinates: next };
      const lines = flat.coordinates.slice();
      lines[best.path[0]] = next;
      return { type: 'MultiLineString', coordinates: lines };
    }
    const outside = closeRing(dedupe([...stretch(coords, -1, a.at), ...path, ...stretch(coords, b.at, coords.length - 1)]));
    const inside = closeRing(dedupe([...path, ...stretch(coords, a.at, b.at).reverse()]));
    const next = Math.abs(area2(outside)) >= Math.abs(area2(inside)) ? outside : inside;
    const polygons = partsOf(flat).polygons.map((rings) => rings.slice());
    const [p, r] = flat.type === 'Polygon' ? [0, best.path[0]] : best.path;
    polygons[p][r] = next;
    const [outer, ...holes] = polygons[p];
    if (!holes.length) return asPolygon(polygons);
    const clipped = martinez.diff([[outer]], holes.map((hole) => [hole])) || [];
    polygons.splice(p, 1, ...clipped);
    return asPolygon(polygons);
  });
  if (!result) throw new GeometryError('no-crossing');
  return result;
}

/** Ringe eines Polygons als ein Ring mit Schlitzen zu Löchern und Teilen (für Werkzeuge, die nur einen Ring kennen). */
export function keyholeRing(polygons) {
  const orient = (ring, ccw) => (area2(ring) > 0 === ccw ? ring : [...ring].reverse());
  const ring = [];
  let start = null;
  for (const rings of polygons)
    rings.forEach((part, index) => {
      const closed = closeRing(openRing(orient(part, index === 0)));
      ring.push(...closed);
      if (!start) start = closed[0];
      else ring.push(start);
    });
  return ring;
}
