import { MAX_COORD, delaunay } from './delaunay.js';

/**
 * @file TIN aus einer Punktwolke: Punkte ausdünnen, Delaunay-Triangulation,
 * Schwellenwerte (Kantenlänge, Neigung, Ausreisser, Höhentoleranz), Flächen
 * am Perimeter zugeschnitten und ein Höhenraster daraus.
 *
 * - Delaunay: im Dreieck linear zwischen den drei Punkten.
 * - Thiessen (Voronoi, dual zu Delaunay): jede Stelle hat die Höhe des
 *   nächsten Punkts; Zellen reichen höchstens bis zum grössten Abstand.
 *
 * Reine Rechnung ohne App (läuft im Worker, tin.worker.js).
 * @module gisTools/tin
 */

const MM = 1000;
/** Knoten höchstens. */
export const MAX_NODES = 2_000_000;
/** Automatische Kantenlänge: Vielfaches der mittleren Kante (Median). */
export const EDGE_FACTOR = 10;
/** Ecken, mit denen der Umkreis einer Thiessen-Zelle angenähert wird. */
const CIRCLE = 24;

const fail = (code) => Object.assign(new Error(code), { code });

/**
 * Punkte sammeln und auf einen je Zelle ausdünnen: 'centre' der Punkt am
 * nächsten bei der Zellmitte, 'min' der tiefste, 'max' der höchste. Es bleiben
 * gemessene Punkte, nichts wird gemittelt.
 */
export function createThinner([west, south, east, north], spacing, rule = 'centre') {
  const width = Math.max(1, Math.ceil((east - west) / spacing));
  const height = Math.max(1, Math.ceil((north - south) / spacing));
  const slot = new Int32Array(width * height).fill(-1);
  let capacity = 1 << 16;
  let [xs, ys, zs, rank] = [new Float64Array(capacity), new Float64Array(capacity), new Float64Array(capacity), new Float64Array(capacity)];
  let count = 0;
  let seen = 0;
  const grow = (array) => {
    const next = new Float64Array(capacity);
    next.set(array);
    return next;
  };
  return {
    add(px, py, pz, classes, n, test = () => true) {
      for (let i = 0; i < n; i += 1) {
        const [x, y, z] = [px[i], py[i], pz[i]];
        if (!(x >= west && x < east && y >= south && y < north) || !test(classes?.[i] ?? 0, z)) continue;
        seen += 1;
        const [fx, fy] = [(x - west) / spacing, (y - south) / spacing];
        const [col, row] = [Math.floor(fx), Math.floor(fy)];
        const cell = row * width + col;
        const value = rule === 'min' ? z : rule === 'max' ? -z : (fx - col - 0.5) ** 2 + (fy - row - 0.5) ** 2;
        let at = slot[cell];
        if (at < 0) {
          if (count === capacity) {
            capacity *= 2;
            [xs, ys, zs, rank] = [grow(xs), grow(ys), grow(zs), grow(rank)];
          }
          at = count;
          slot[cell] = at;
          count += 1;
        } else if (value >= rank[at]) continue;
        xs[at] = x;
        ys[at] = y;
        zs[at] = z;
        rank[at] = value;
      }
    },
    finish: () => ({ x: xs.slice(0, count), y: ys.slice(0, count), z: zs.slice(0, count), seen }),
  };
}

/** Nach x, y sortierte Knoten in ganzen Millimetern, ohne doppelte Lage. */
function sortNodes(x, y, z, [ox, oy]) {
  const xi = Float64Array.from(x, (v) => Math.round((v - ox) * MM));
  const yi = Float64Array.from(y, (v) => Math.round((v - oy) * MM));
  const order = Uint32Array.from(xi, (_, i) => i).sort((a, b) => xi[a] - xi[b] || yi[a] - yi[b]);
  const kept = order.filter((i, k) => !k || xi[i] !== xi[order[k - 1]] || yi[i] !== yi[order[k - 1]]);
  return pick({ x: xi, y: yi, z }, kept);
}
const pick = (nodes, index) => ({ x: Float64Array.from(index, (i) => nodes.x[i]), y: Float64Array.from(index, (i) => nodes.y[i]), z: Float64Array.from(index, (i) => nodes.z[i]) });

/** Nachbarn aller Knoten als Liste mit Anfang je Knoten. */
function adjacency(triangles, count) {
  const start = new Uint32Array(count + 1);
  // Jede Kante in beiden Richtungen; innere kommen doppelt vor (stört nicht).
  for (let i = 0; i < triangles.length; i += 1) start[triangles[i] + 1] += 2;
  for (let i = 0; i < count; i += 1) start[i + 1] += start[i];
  const at = start.slice();
  const list = new Uint32Array(triangles.length * 2);
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [triangles[i], triangles[i + 1], triangles[i + 2]];
    list[at[a]++] = b;
    list[at[a]++] = c;
    list[at[b]++] = c;
    list[at[b]++] = a;
    list[at[c]++] = a;
    list[at[c]++] = b;
  }
  return { start, list };
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const m = sorted.length >> 1;
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

/** Knoten, die um mehr als `limit` vom Median ihrer Nachbarn abweichen. */
function dropSpikes(nodes, triangles, limit) {
  const { start, list } = adjacency(triangles, nodes.x.length);
  const kept = [];
  for (let i = 0; i < nodes.x.length; i += 1) {
    const around = Array.from(new Set(list.subarray(start[i], start[i + 1])), (j) => nodes.z[j]);
    if (around.length < 3 || Math.abs(nodes.z[i] - median(around)) <= limit) kept.push(i);
  }
  return kept;
}

/**
 * Nur so viele Knoten, dass jeder weggelassene höchstens `tolerance` vom TIN
 * abweicht: grob beginnen, je Dreieck den schlechtesten Punkt ergänzen, neu
 * triangulieren (gieriges Einfügen, Garland & Heckbert 1995).
 */
function decimate(nodes, tin, tolerance, onRound) {
  const count = nodes.x.length;
  const chosen = new Uint8Array(count);
  for (const i of tin.hull) chosen[i] = 1;
  for (let i = 0; i < count; i += Math.max(1, Math.floor(count / 200))) chosen[i] = 1;
  for (let round = 0; round < 60; round += 1) {
    const index = [];
    for (let i = 0; i < count; i += 1) if (chosen[i]) index.push(i);
    const part = pick(nodes, index);
    const mesh = delaunay(part.x, part.y);
    const { triangles: tri, neighbors } = mesh;
    const worst = new Float64Array(tri.length / 3).fill(tolerance);
    const who = new Int32Array(tri.length / 3).fill(-1);
    let t = 0;
    for (let i = 0; i < count; i += 1) {
      if (chosen[i]) continue;
      const [px, py] = [nodes.x[i], nodes.y[i]];
      // Von Dreieck zu Dreieck zum Punkt (Nachbarpunkte liegen nah beieinander).
      for (let step = 0; step < tri.length; step += 1) {
        let next = -1;
        for (let k = 0; k < 3; k += 1) {
          const [a, b] = [tri[t * 3 + k], tri[t * 3 + ((k + 1) % 3)]];
          if ((part.x[b] - part.x[a]) * (py - part.y[a]) - (part.y[b] - part.y[a]) * (px - part.x[a]) < 0) {
            next = neighbors[t * 3 + k];
            break;
          }
        }
        if (next < 0) break;
        t = next;
      }
      const error = Math.abs(nodes.z[i] - heightIn(part, tri, t * 3, px, py));
      if (error > worst[t]) {
        worst[t] = error;
        who[t] = i;
      }
    }
    const add = who.filter((i) => i >= 0);
    if (!add.length) return { nodes: part, ...mesh };
    for (const i of add) chosen[i] = 1;
    onRound?.(round);
  }
  return null;
}

/** Höhe der Dreiecksebene an der Stelle (x, y). */
function heightIn({ x, y, z }, tri, at, px, py) {
  const [a, b, c] = [tri[at], tri[at + 1], tri[at + 2]];
  const det = (x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a]);
  const u = ((px - x[a]) * (y[c] - y[a]) - (py - y[a]) * (x[c] - x[a])) / det;
  const v = ((x[b] - x[a]) * (py - y[a]) - (y[b] - y[a]) * (px - x[a])) / det;
  return z[a] + u * (z[b] - z[a]) + v * (z[c] - z[a]);
}

/** Ring auf eine Halbebene zuschneiden (links der Geraden a → b). */
function clipHalf(ring, ax, ay, bx, by) {
  const out = [];
  const side = ([x, y]) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  for (let i = 0; i < ring.length; i += 1) {
    const [p, q] = [ring[i], ring[(i + 1) % ring.length]];
    const [sp, sq] = [side(p), side(q)];
    if (sp >= 0) out.push(p);
    if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
      const f = sp / (sp - sq);
      out.push([p[0] + f * (q[0] - p[0]), p[1] + f * (q[1] - p[1])]);
    }
  }
  return out;
}
/** Der Perimeter (beliebig) geschnitten mit einem konvexen Vieleck (gegen den Uhrzeigersinn). */
export function clipToConvex(ring, convex) {
  let out = ring;
  for (let i = 0; i < convex.length && out.length; i += 1) {
    const [a, b] = [convex[i], convex[(i + 1) % convex.length]];
    out = clipHalf(out, a[0], a[1], b[0], b[1]);
  }
  return out;
}
const area = (ring) => ring.reduce((sum, [x, y], i) => sum + x * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * y, 0) / 2;

/** Lage zum Perimeter: 1 ganz darin, 0 am Rand (zuschneiden), −1 ausserhalb. */
function createPlace(ring) {
  const boxes = ring.map((p, i) => [p, ring[(i + 1) % ring.length]]);
  return ([x0, y0, x1, y1]) => {
    let inside = false;
    const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
    for (const [[ax, ay], [bx, by]] of boxes) {
      if (Math.max(ax, bx) >= x0 && Math.min(ax, bx) <= x1 && Math.max(ay, by) >= y0 && Math.min(ay, by) <= y1) {
        // Das Rechteck liegt nur dann ganz auf einer Seite, wenn alle vier Ecken es tun.
        const side = (x, y) => Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
        if (Math.abs(side(x0, y0) + side(x1, y0) + side(x1, y1) + side(x0, y1)) < 4) return 0;
      }
      if (ay > cy !== by > cy && cx < ((bx - ax) * (cy - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside ? 1 : -1;
  };
}

/**
 * @param {{x: Float64Array, y: Float64Array, z: Float64Array}} points ausgedünnte Punkte (m)
 * @param {object} options
 * @param {'delaunay'|'thiessen'} options.method
 * @param {number[][]} options.ring Perimeter in denselben Koordinaten
 * @param {{originX: number, originY: number, width: number, height: number, res: number}} options.grid
 * @param {number|null} [options.maxEdge] längste Kante bzw. (Thiessen) grösster Abstand zum Punkt (m); null: automatisch
 * @param {number|null} [options.maxSlope] steilere Dreiecke weglassen (Grad)
 * @param {number|null} [options.spike] Ausreisser: Abweichung vom Median der Nachbarn (m)
 * @param {number|null} [options.tolerance] Höhentoleranz für weniger Knoten (m)
 * @param {number} [options.maxFaces] Flächen höchstens (mehr: `faces` bleibt leer); 0 = keine
 */
export function buildTin(points, { method = 'delaunay', ring, grid, maxEdge = null, maxSlope = null, spike = null, tolerance = null, maxFaces = 0, onProgress = () => {} }) {
  if (points.x.length < 3) throw fail('no-points');
  if (points.x.length > MAX_NODES) throw fail('too-many-nodes');
  let [ox, oy] = [Infinity, Infinity];
  let [mx, my] = [-Infinity, -Infinity];
  for (let i = 0; i < points.x.length; i += 1) {
    ox = Math.min(ox, points.x[i]);
    oy = Math.min(oy, points.y[i]);
    mx = Math.max(mx, points.x[i]);
    my = Math.max(my, points.y[i]);
  }
  [ox, oy] = [Math.floor(ox), Math.floor(oy)];
  if (Math.max(mx - ox, my - oy) * MM >= MAX_COORD) throw fail('too-large');
  let nodes = sortNodes(points.x, points.y, points.z, [ox, oy]);
  onProgress(0.1);
  let tin = delaunay(nodes.x, nodes.y);
  if (!tin.triangles.length) throw fail('no-points');
  onProgress(0.4);
  let removed = 0;
  if (spike > 0) {
    const kept = dropSpikes(nodes, tin.triangles, spike);
    removed = nodes.x.length - kept.length;
    if (removed) {
      nodes = pick(nodes, kept);
      tin = delaunay(nodes.x, nodes.y);
      if (!tin.triangles.length) throw fail('no-points');
    }
  }
  // Die mittlere Kante aus höchstens etwa 100 000 Kanten.
  const lengths = [];
  const stride = Math.max(1, Math.floor(tin.triangles.length / 100_000));
  const edge = (a, b) => Math.hypot(nodes.x[a] - nodes.x[b], nodes.y[a] - nodes.y[b]) / MM;
  for (let i = 0; i < tin.triangles.length; i += stride) lengths.push(edge(tin.triangles[i], tin.triangles[i - (i % 3) + ((i + 1) % 3)]));
  const spacing = median(lengths);
  const limit = maxEdge > 0 ? maxEdge : spacing * EDGE_FACTOR * (method === 'thiessen' ? 0.5 : 1);
  let level = null;
  if (tolerance > 0) {
    level = decimate(nodes, tin, tolerance, (round) => onProgress(0.4 + 0.2 * (1 - 0.8 ** round)));
    if (level) ({ nodes } = level);
    // Mit Toleranz sind lange Kanten gewollt: Lücken misst die Triangulation aller Punkte.
  }
  const mesh = level ?? tin;
  const { x, y, z } = nodes;
  const tri = mesh.triangles;
  onProgress(0.6);

  const local = ring.map(([px, py]) => [(px - ox) * MM, (py - oy) * MM]);
  if (area(local) < 0) local.reverse();
  const place = createPlace(local);
  const values = new Float32Array(grid.width * grid.height).fill(Number.NaN);
  const [gx, gy, cell] = [(grid.originX - ox) * MM, (grid.originY - oy) * MM, grid.res * MM];
  const stats = { faces: 0, long: 0, steep: 0, area: 0, surface: 0, min: Infinity, max: -Infinity };
  const [heads, coords] = [[], []];
  const wanted = maxFaces > 0;
  let full = false;
  /** Eine Fläche zählen und, solange Platz ist, aufnehmen; `heightAt` gibt die Höhe in Rohkoordinaten. */
  function put(face, box, heightAt, stretch) {
    const at = place(box);
    if (at < 0) return;
    const shape = at ? face : clipToConvex(local, face);
    const size = shape.length > 2 ? Math.abs(area(shape)) / (MM * MM) : 0;
    if (size < 1e-6) return;
    stats.faces += 1;
    stats.area += size;
    stats.surface += size * stretch;
    let sum = 0;
    const heights = shape.map(([px, py]) => heightAt(px, py));
    for (const h of heights) {
      sum += h;
      stats.min = Math.min(stats.min, h);
      stats.max = Math.max(stats.max, h);
    }
    if (!wanted || full) return;
    if (stats.faces > maxFaces) {
      full = true;
      return;
    }
    heads.push(shape.length, sum / heights.length, stretch);
    shape.forEach(([px, py], i) => coords.push(ox + px / MM, oy + py / MM, heights[i]));
  }

  if (method === 'thiessen') {
    const { start, list } = adjacency(tri, x.length);
    const radius = limit * MM;
    for (let i = 0; i < x.length; i += 1) {
      // Vom Kreis mit dem grössten Abstand bleibt, was näher bei diesem Punkt liegt als bei den Nachbarn.
      let face = Array.from({ length: CIRCLE }, (_, k) => [x[i] + radius * Math.cos((2 * Math.PI * k) / CIRCLE), y[i] + radius * Math.sin((2 * Math.PI * k) / CIRCLE)]);
      for (const j of new Set(list.subarray(start[i], start[i + 1]))) {
        const [mxi, myi] = [(x[i] + x[j]) / 2, (y[i] + y[j]) / 2];
        const [dx, dy] = [x[j] - x[i], y[j] - y[i]];
        face = clipHalf(face, mxi, myi, mxi - dy, myi + dx);
      }
      if (face.length < 3) continue;
      const box = boxOf(face);
      put(face, box, () => z[i], 1);
      paint(box, (px, py) => inConvex(face, px, py), () => z[i]);
      if (i % 50_000 === 0) onProgress(0.6 + (0.4 * i) / x.length);
    }
  } else {
    const steepest = maxSlope > 0 ? Math.tan((maxSlope * Math.PI) / 180) : Infinity;
    // Lücken: mit Höhentoleranz zählt, ob dort überhaupt Punkte liegen.
    const gap = level ? createGapTest(points, ox, oy, spacing, limit) : null;
    for (let i = 0; i < tri.length; i += 3) {
      const [a, b, c] = [tri[i], tri[i + 1], tri[i + 2]];
      const longest = Math.max(edge(a, b), edge(b, c), edge(c, a));
      const det = (x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a]);
      const sx = (((z[b] - z[a]) * (y[c] - y[a]) - (z[c] - z[a]) * (y[b] - y[a])) / det) * MM;
      const sy = (((z[c] - z[a]) * (x[b] - x[a]) - (z[b] - z[a]) * (x[c] - x[a])) / det) * MM;
      const slope = Math.hypot(sx, sy);
      const face = [[x[a], y[a]], [x[b], y[b]], [x[c], y[c]]];
      if (longest > limit && (!gap || gap(face))) {
        stats.long += 1;
        continue;
      }
      if (slope > steepest) {
        stats.steep += 1;
        continue;
      }
      const box = boxOf(face);
      const heightAt = (px, py) => z[a] + ((px - x[a]) * sx + (py - y[a]) * sy) / MM;
      put(face, box, heightAt, Math.sqrt(1 + slope * slope));
      paint(box, (px, py) => inConvex(face, px, py), heightAt);
      if (i % 150_000 === 0) onProgress(0.6 + (0.4 * i) / tri.length);
    }
  }

  /** Rasterzellen, deren Mitte in der Fläche liegt. */
  function paint([x0, y0, x1, y1], inside, heightAt) {
    const [c0, c1] = [Math.max(0, Math.ceil((x0 - gx) / cell - 0.5)), Math.min(grid.width - 1, Math.floor((x1 - gx) / cell - 0.5))];
    const [r0, r1] = [Math.max(0, Math.ceil((gy - y1) / cell - 0.5)), Math.min(grid.height - 1, Math.floor((gy - y0) / cell - 0.5))];
    for (let row = r0; row <= r1; row += 1) {
      const py = gy - (row + 0.5) * cell;
      for (let col = c0; col <= c1; col += 1) {
        const px = gx + (col + 0.5) * cell;
        if (inside(px, py)) values[row * grid.width + col] = heightAt(px, py);
      }
    }
  }

  onProgress(1);
  return {
    values,
    faces: wanted && !full ? { heads: Float64Array.from(heads), coords: Float64Array.from(coords) } : null,
    stats: { ...stats, nodes: x.length, points: points.x.length, removed, spacing, limit },
  };
}

function boxOf(face) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of face) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}
function inConvex(face, px, py) {
  for (let i = 0; i < face.length; i += 1) {
    const [a, b] = [face[i], face[(i + 1) % face.length]];
    if ((b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]) < 0) return false;
  }
  return true;
}

/**
 * Ob ein Dreieck über eine Lücke reicht: ein Teil seiner Fläche ist weiter als
 * die halbe zulässige Kante von jedem Punkt entfernt (Raster belegter Zellen).
 */
function createGapTest(points, ox, oy, spacing, limit) {
  const size = Math.max(spacing * 2, limit / 2);
  const taken = new Set();
  const key = (col, row) => col * 67_108_864 + row;
  for (let i = 0; i < points.x.length; i += 1) taken.add(key(Math.floor((points.x[i] - ox) / size), Math.floor((points.y[i] - oy) / size)));
  return (face) => {
    const [x0, y0, x1, y1] = boxOf(face).map((v) => v / MM / size);
    for (let col = Math.floor(x0); col <= x1; col += 1)
      for (let row = Math.floor(y0); row <= y1; row += 1)
        if (!taken.has(key(col, row)) && inConvex(face, (col + 0.5) * size * MM, (row + 0.5) * size * MM)) return true;
    return false;
  };
}

/** Die Flächen als Linienliste des Ergebnis-Layers: geschlossene Ringe mit Höhe. */
export function facesToLines({ heads, coords }) {
  const lines = [];
  for (let i = 0, at = 0; i < heads.length; i += 3) {
    const ring = [];
    for (let k = 0; k < heads[i]; k += 1, at += 3) ring.push([coords[at], coords[at + 1], coords[at + 2]]);
    ring.push([...ring[0]]);
    lines.push({ level: heads[i + 1], slope: (Math.acos(1 / heads[i + 2]) * 180) / Math.PI, index: false, coords: ring });
  }
  return lines;
}
