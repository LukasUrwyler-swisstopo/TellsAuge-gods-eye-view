import { interiorOf, localPlane, partsOf } from './geometry.js';

/**
 * @file Lagebezug zweier Geometrien mit Lagetoleranz.
 *
 * Begriffe nach OGC Simple Features (OGC 06-103r4, ISO 19125-1) mit Innerem,
 * Rand und Äusserem (DE-9IM, Clementini et al. 1993). Weil ein Punkt auf einer
 * schrägen Kante gerundet fast nie genau auf ihr liegt, gilt als Rand alles,
 * was höchstens `tolerance` Meter von einer Kante entfernt ist.
 *
 * Verfahren: Der Bereich um eine Kante (Streifen mit runden Enden) ist konvex
 * und schneidet eine Strecke in höchstens einem Intervall. Ohne diese Intervalle
 * bleiben Stücke, die keine Kante erreichen und darum ganz innen oder ganz
 * aussen liegen; ein Punkt je Stück entscheidet.
 *
 * - near:          DE-9IM Intersects (gemeinsamer Punkt)
 * - interiorsMeet: I(A) ∩ I(B) nicht leer
 * - touches:       Touches = near ohne interiorsMeet
 * - covered:       CoveredBy, also Within einschliesslich des Randes
 * @module features/relate
 */

/** Feiner als 0.1 mm wird nicht unterschieden (Rechengenauigkeit). */
export const MIN_TOLERANCE = 1e-4;
export const DEFAULT_TOLERANCE = 0.01;
/** Kürzere Reststücke (m) sind Rechenrauschen. */
const NOISE = 1e-7;

const overlap = (a, b, pad) => a[0] - pad <= b[2] && b[0] - pad <= a[2] && a[1] - pad <= b[3] && b[1] - pad <= a[3];
const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

function edgesOf(paths) {
  const edges = [];
  for (const path of paths)
    for (let i = 1; i < path.length; i += 1) {
      const a = path[i - 1];
      const b = path[i];
      const d = [b[0] - a[0], b[1] - a[1]];
      const length = Math.hypot(d[0], d[1]);
      if (length > 0) edges.push({ a, b, d, length, box: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])] });
    }
  return edges;
}

/** Kanten nach Zeilen (y) geordnet, damit grosse Polygone schnell abgefragt sind. */
function rowsOf(edges) {
  let low = Infinity;
  let high = -Infinity;
  for (const { box } of edges) {
    low = Math.min(low, box[1]);
    high = Math.max(high, box[3]);
  }
  if (!edges.length) low = high = 0;
  const count = Math.max(1, Math.min(256, Math.ceil(Math.sqrt(edges.length))));
  const height = (high - low) / count || 1;
  const rowAt = (y) => Math.min(count - 1, Math.max(0, Math.floor((y - low) / height)));
  const rows = Array.from({ length: count }, () => []);
  for (const edge of edges) for (let r = rowAt(edge.box[1]); r <= rowAt(edge.box[3]); r += 1) rows[r].push(edge);
  return {
    row: (y) => rows[rowAt(y)],
    near(box, pad) {
      const found = [];
      const last = rowAt(box[3] + pad);
      // Eine Kante über mehrere Zeilen kann doppelt kommen; das ändert kein Ergebnis.
      for (let r = rowAt(box[1] - pad); r <= last; r += 1) for (const edge of rows[r]) if (overlap(edge.box, box, pad)) found.push(edge);
      return found;
    },
  };
}

/** Endpunkte einer Linie nach der Mod-2-Regel (geschlossene Linien haben keinen Rand). */
function lineEnds(lines) {
  const ends = [];
  for (const line of lines)
    for (const p of [line[0], line[line.length - 1]]) {
      const known = ends.find((end) => distance(end.p, p) <= MIN_TOLERANCE);
      if (known) known.odd = !known.odd;
      else ends.push({ p, odd: true });
    }
  return ends.filter((end) => end.odd).map((end) => end.p);
}

function shapeOf(geometry, plane) {
  const parts = partsOf(geometry);
  const flat = (path) => path.map(plane.forward);
  const lines = parts.lines.map(flat);
  const polygons = parts.polygons.map((rings) => rings.map(flat));
  const paths = [...lines, ...polygons.flat()];
  const faces = polygons.map((rings) => ({ rings, rows: rowsOf(edgesOf(rings)) }));
  const inFace = ([x, y], { rows }) => {
    let inside = false;
    for (const { a, b } of rows.row(y)) if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    return inside;
  };
  return {
    points: parts.points.map(plane.forward),
    lines,
    faces,
    paths,
    ends: lineEnds(lines),
    rows: rowsOf(edgesOf(paths)),
    inside: (p) => faces.some((face) => inFace(p, face)),
  };
}

/**
 * Geometrie für viele Vergleiche vorbereiten. Gerechnet wird in einer Ebene je
 * Breitengrad: Die Lagebezüge sind davon unabhängig, der Massstab der Toleranz
 * stimmt so in der Schweiz auf 1 %.
 */
export function prepare(geometry) {
  const shapes = new Map();
  return (latitude) => {
    const band = Math.round(latitude);
    if (!shapes.has(band)) shapes.set(band, shapeOf(geometry, localPlane([0, band])));
    return shapes.get(band);
  };
}

/** Teil [von, bis] von t in 0…1, in dem low <= c0 + c1·t <= high gilt. */
function clip(range, c0, c1, low, high) {
  if (!range) return null;
  if (c1 === 0) return c0 >= low && c0 <= high ? range : null;
  const t1 = (low - c0) / c1;
  const t2 = (high - c0) / c1;
  const from = Math.max(range[0], Math.min(t1, t2));
  const to = Math.min(range[1], Math.max(t1, t2));
  return from <= to ? [from, to] : null;
}

/** Teil der Strecke `s`, der höchstens `tol` vom Punkt entfernt ist. */
function nearPoint(s, p, tol) {
  const fx = p[0] - s.a[0];
  const fy = p[1] - s.a[1];
  const off = (s.d[0] * fy - s.d[1] * fx) / s.length;
  if (Math.abs(off) > tol) return null;
  const along = (s.d[0] * fx + s.d[1] * fy) / s.length;
  const half = Math.sqrt(tol * tol - off * off);
  return clip([0, 1], 0, s.length, along - half, along + half);
}

/** Teil der Strecke `s`, der höchstens `tol` von der Kante `e` entfernt ist. */
function nearEdge(s, e, tol) {
  const ux = e.d[0] / e.length;
  const uy = e.d[1] / e.length;
  const fx = s.a[0] - e.a[0];
  const fy = s.a[1] - e.a[1];
  const beside = clip(clip([0, 1], ux * fy - uy * fx, ux * s.d[1] - uy * s.d[0], -tol, tol), ux * fx + uy * fy, ux * s.d[0] + uy * s.d[1], 0, e.length);
  const found = [beside, nearPoint(s, e.a, tol), nearPoint(s, e.b, tol)].filter(Boolean);
  return found.length ? [Math.min(...found.map((r) => r[0])), Math.max(...found.map((r) => r[1]))] : null;
}

/** Nächster Punkt einer Kante. */
function footOn({ a, d, length }, p) {
  const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (length * length)));
  return [a[0] + d[0] * t, a[1] + d[1] * t];
}
const atEdge = (shape, p, tol) => shape.rows.near([p[0], p[1], p[0], p[1]], tol).some((edge) => distance(footOn(edge, p), p) <= tol);

/** Ob ein Stück der Pfade, abseits aller Kanten von `other`, innen (`wanted`) oder aussen liegt. */
function hasPiece(paths, other, tol, wanted) {
  for (const path of paths) {
    // Ohne Kante dazwischen bleibt die Lage von Strecke zu Strecke gleich.
    let known = null;
    for (const s of edgesOf([path])) {
      const at = (t) => [s.a[0] + s.d[0] * t, s.a[1] + s.d[1] * t];
      const covered = other.rows.near(s.box, tol).map((edge) => nearEdge(s, edge, tol)).filter(Boolean).sort((a, b) => a[0] - b[0]);
      let from = 0;
      let last = null;
      for (const [start, end] of [...covered, [1, 1]]) {
        if ((start - from) * s.length > NOISE) {
          last = from === 0 && known !== null ? known : other.inside(at((from + start) / 2));
          if (last === wanted) return true;
          if (start < 1) last = null;
        }
        from = Math.max(from, end);
      }
      known = covered.some((range) => range[1] >= 1) ? null : last;
    }
  }
  return false;
}

/** Ob sich zwei Linien im Innern treffen: Kreuzung, gemeinsamer Punkt oder gemeinsames Stück. */
function linesMeet(a, b, tol) {
  const inner = (p, ends) => ends.every((end) => distance(end, p) > tol);
  for (const s of edgesOf(a.lines))
    for (const e of b.rows.near(s.box, tol)) {
      const range = nearEdge(s, e, tol);
      if (!range) continue;
      const contacts = [s.a, s.b].map((p) => [p, footOn(e, p)]).concat([e.a, e.b].map((q) => [footOn(s, q), q]));
      const det = s.d[0] * e.d[1] - s.d[1] * e.d[0];
      if (det !== 0) {
        const t = ((e.a[0] - s.a[0]) * e.d[1] - (e.a[1] - s.a[1]) * e.d[0]) / det;
        const p = [s.a[0] + s.d[0] * t, s.a[1] + s.d[1] * t];
        if (t >= 0 && t <= 1) contacts.push([p, footOn(e, p)]);
      }
      const met = contacts.filter(([p, q]) => distance(p, q) <= tol);
      // Zwischen zwei Kontakten derselben Strecken liegt ein gemeinsames Stück.
      const shared = met.flatMap(([p], i) => met.slice(i + 1).map(([q]) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])).map((p) => [p, footOn(e, p)]);
      if ([...met, ...shared].some(([p, q]) => inner(p, a.ends) && inner(q, b.ends))) return true;
    }
  return false;
}

/** Ob die Geometrien mindestens einen Punkt gemeinsam haben. */
export function near(a, b, tol) {
  const holds = (shape, p) => shape.inside(p) || atEdge(shape, p, tol) || shape.points.some((q) => distance(p, q) <= tol);
  if (a.points.some((p) => holds(b, p)) || b.points.some((p) => holds(a, p))) return true;
  if (a.paths.some((path) => b.inside(path[0])) || b.paths.some((path) => a.inside(path[0]))) return true;
  return edgesOf(a.paths).some((s) => b.rows.near(s.box, tol).some((edge) => nearEdge(s, edge, tol)));
}

/** Ob sich das Innere beider Geometrien trifft (tiefer als die Toleranz). */
export function interiorsMeet(a, b, tol) {
  const pointIn = (p, shape) => {
    if (shape.faces.length) return shape.inside(p) && !atEdge(shape, p, tol);
    if (shape.lines.length) return atEdge(shape, p, tol) && shape.ends.every((end) => distance(end, p) > tol);
    return shape.points.some((q) => distance(p, q) <= tol);
  };
  if (a.points.length) return a.points.some((p) => pointIn(p, b));
  if (b.points.length) return b.points.some((p) => pointIn(p, a));
  if (a.lines.length && b.lines.length) return linesMeet(a, b, tol);
  if (b.faces.length && hasPiece(a.paths, b, tol, true)) return true;
  if (a.faces.length && hasPiece(b.paths, a, tol, true)) return true;
  // Kein Rand im andern Innern: Die Flächen sind deckungsgleich oder getrennt.
  return a.faces.length > 0 && b.faces.length > 0 && a.faces.some(({ rings }) => b.inside(interiorOf(rings)));
}

/** Ob sich nur die Ränder berühren (OGC "Touches"). */
export const touches = (a, b, tol) => near(a, b, tol) && !interiorsMeet(a, b, tol);

/** Ob `a` ganz in `b` liegt, der Rand zählt dazu (DE-9IM "CoveredBy"). */
export function covered(a, b, tol) {
  const holds = (p) => b.inside(p) || atEdge(b, p, tol) || b.points.some((q) => distance(p, q) <= tol);
  if (a.points.length) return a.points.every(holds);
  if (!a.paths.length || (a.faces.length && !b.faces.length) || !a.paths.every((path) => holds(path[0]))) return false;
  if (hasPiece(a.paths, b, tol, false)) return false;
  // `a` kann ein Loch von `b` füllen oder umschliessen, ohne dass sein Rand hinausgeht.
  if (!a.faces.every(({ rings }) => holds(interiorOf(rings)))) return false;
  return !b.faces.some(({ rings }) => rings.slice(1).some((hole) => {
    const p = interiorOf([hole]);
    return a.inside(p) && !atEdge(b, p, tol);
  }));
}
