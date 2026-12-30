import { MAX_COORD, delaunay } from './delaunay.js';
import { maskGrid } from './ringMask.js';
import { clipHalf, clipTin, clipToConvex, createSampler, rasterizeTin, tinStats } from './tinEdit.js';
import { gradient, meshData, planArea } from './tinMesh.js';
import { vipPoints } from './vip.js';

/**
 * @file TIN aus Punkten (Punktwolke oder gewählte Zellen eines Höhenrasters):
 * ausdünnen, wichtige Punkte wählen (vip.js), Delaunay-Triangulation, Schwellenwerte
 * (Kantenlänge, Neigung, Ausreisser, Höhentoleranz), Zuschnitt am Perimeter und ein
 * Höhenraster daraus.
 *
 * - Delaunay: ein Netz mit Topologie (tinMesh.js), im Dreieck linear zwischen den drei Punkten.
 * - Thiessen (Voronoi, dual zu Delaunay): jede Stelle hat die Höhe des
 *   nächsten Punkts; Zellen reichen höchstens bis zum grössten Abstand.
 *
 * Reine Rechnung ohne App (läuft im Worker, tin.worker.js).
 * @module gisTools/tin
 */

/** Knoten höchstens. */
export const MAX_NODES = 4_000_000;
/** Schritte je Meter für die ganzzahligen Koordinaten: Millimeter, in Gebieten über 33 km gröber. */
const UNITS = [1000, 100, 10];
/** Automatische Kantenlänge: Vielfaches der mittleren Kante (Median). */
export const EDGE_FACTOR = 10;
/** Ecken, mit denen der Umkreis einer Thiessen-Zelle angenähert wird. */
const CIRCLE = 24;
/** Höchstens so viele Runden beim Ergänzen bis zur Höhentoleranz. */
const ROUNDS = 80;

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

/** Nach x, y sortierte Knoten in ganzen Schritten, ohne doppelte Lage. */
function sortNodes(x, y, z, { ox, oy, unit }) {
  const xi = Float64Array.from(x, (v) => Math.round((v - ox) * unit));
  const yi = Float64Array.from(y, (v) => Math.round((v - oy) * unit));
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
 * `seeds`: schon gewählte Knoten (VIP), sonst ein weites Gitter; bei `maxPoints`
 * ist Schluss. `error`: verbleibende grösste Abweichung (m).
 */
function decimate(nodes, tin, tolerance, { seeds = null, maxPoints = MAX_NODES, onRound }) {
  const count = nodes.x.length;
  const chosen = new Uint8Array(count);
  let total = 0;
  const choose = (i) => {
    if (chosen[i] || total >= maxPoints) return;
    chosen[i] = 1;
    total += 1;
  };
  tin.hull.forEach(choose);
  if (seeds) seeds.forEach(choose);
  else for (let i = 0; i < count; i += Math.max(1, Math.floor(count / 200))) choose(i);
  for (let round = 0; ; round += 1) {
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
    const add = Array.from(who.keys()).filter((f) => who[f] >= 0);
    let error = 0;
    for (const f of add) error = Math.max(error, worst[f]);
    if (!add.length || total >= maxPoints || round === ROUNDS) return { nodes: part, mesh, error };
    if (total + add.length > maxPoints) add.sort((a, b) => worst[b] - worst[a]);
    for (const f of add) choose(who[f]);
    onRound?.(round);
  }
}

/** Höhe der Dreiecksebene an der Stelle (x, y). */
function heightIn({ x, y, z }, tri, at, px, py) {
  const [a, b, c] = [tri[at], tri[at + 1], tri[at + 2]];
  const det = (x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a]);
  const u = ((px - x[a]) * (y[c] - y[a]) - (py - y[a]) * (x[c] - x[a])) / det;
  const v = ((x[b] - x[a]) * (py - y[a]) - (y[b] - y[a]) * (px - x[a])) / det;
  return z[a] + u * (z[b] - z[a]) + v * (z[c] - z[a]);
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

/** Nullpunkt und Schrittweite der ganzzahligen Koordinaten. */
function frameOf({ x, y }) {
  let [ox, oy, mx, my] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < x.length; i += 1) {
    ox = Math.min(ox, x[i]);
    oy = Math.min(oy, y[i]);
    mx = Math.max(mx, x[i]);
    my = Math.max(my, y[i]);
  }
  [ox, oy] = [Math.floor(ox), Math.floor(oy)];
  const unit = UNITS.find((steps) => Math.max(mx - ox, my - oy) * steps < MAX_COORD * 0.98);
  if (!unit) throw fail('too-large');
  return { ox, oy, unit };
}

/**
 * @param {{x: Float64Array, y: Float64Array, z: Float64Array}} points ausgedünnte bzw. gewählte Punkte (m)
 * @param {object} options
 * @param {'delaunay'|'thiessen'} options.method
 * @param {number[][]|null} options.ring Perimeter in denselben Koordinaten; null: so weit die Punkte reichen
 * @param {{originX: number, originY: number, width: number, height: number, res: number}|null} options.grid Raster des Ergebnisses
 * @param {{window: number, degree: number, threshold: number|null, bbox: number[], spacing: number}|null} [options.vip]
 *   nur wichtige Punkte (vip.js); `bbox` und `spacing` wie beim Ausdünnen
 * @param {{originX, originY, width, height, res, mask: Uint8Array}|null} [options.cover] wo das Ausgangsraster Höhen hat
 *   (Dreiecke über Lücken fallen weg); dann gibt es keine automatische Kantenlänge
 * @param {number|null} [options.maxEdge] längste Kante bzw. (Thiessen) grösster Abstand zum Punkt (m); null: automatisch
 * @param {number|null} [options.maxSlope] steilere Dreiecke weglassen (Grad)
 * @param {number|null} [options.spike] Ausreisser: Abweichung vom Median der Nachbarn (m)
 * @param {number|'auto'|null} [options.tolerance] Z-Toleranz (m): nur so viele Knoten, dass jeder weggelassene
 *   Punkt so nah am TIN liegt; mit `vip` ergänzend. 'auto': ein Hundertstel des Höhenbereichs
 * @param {number} [options.maxPoints] Knoten höchstens, die VIP und Z-Toleranz wählen
 * @param {number} [options.zFactor] Höhen des Ergebnisses mal diesen Faktor; Schwellenwerte gelten davor
 * @param {object|null} [options.check] Gitter, auf dem die Thiessen-Zellen zusätzlich gerechnet werden (`checked`)
 * @param {((tin: object, info: {limit: number}) => object)|null} [options.refine] das TIN vor dem Zuschnitt ändern
 *   (Bruchkanten, weitere Knoten, Polygone; tinSession.js); `limit`: längste zulässige Kante (m)
 * @param {number} [options.maxFaces] Thiessen-Zellen höchstens (mehr: `faces` bleibt leer); 0 = keine
 * @returns {{values: Float32Array|null, tin: object|null, faces: object|null, stats: object}}
 */
export function buildTin(points, { method = 'delaunay', ring = null, grid = null, vip = null, cover = null, maxEdge = null, maxSlope = null, spike = null, tolerance = null, maxFaces = 0, maxPoints = MAX_NODES, zFactor = 1, check = null, refine = null, onProgress = () => {} }) {
  if (points.x.length < 3) throw fail('no-points');
  if (points.x.length > MAX_NODES) throw fail('too-many-nodes');
  const frame = frameOf(points);
  const { ox, oy, unit } = frame;
  let nodes = sortNodes(points.x, points.y, points.z, frame);
  onProgress(0.1);
  let mesh = null;
  const triangulate = () => {
    mesh = delaunay(nodes.x, nodes.y);
    if (!mesh.triangles.length) throw fail('no-points');
  };
  triangulate();
  onProgress(0.4);
  let removed = 0;
  if (spike > 0) {
    const kept = dropSpikes(nodes, mesh.triangles, spike);
    removed = nodes.x.length - kept.length;
    if (removed) {
      nodes = pick(nodes, kept);
      triangulate();
    }
  }
  // Die mittlere Kante aus höchstens etwa 100 000 Kanten, vor dem Weglassen von Punkten.
  const lengths = [];
  const stride = Math.max(1, Math.floor(mesh.triangles.length / 100_000));
  const edge = (a, b) => Math.hypot(nodes.x[a] - nodes.x[b], nodes.y[a] - nodes.y[b]) / unit;
  for (let i = 0; i < mesh.triangles.length; i += stride) lengths.push(edge(mesh.triangles[i], mesh.triangles[i - (i % 3) + ((i + 1) % 3)]));
  const spacing = median(lengths);
  const limit = maxEdge > 0 ? maxEdge : cover ? Infinity : spacing * EDGE_FACTOR * (method === 'thiessen' ? 0.5 : 1);
  // Mit weniger Punkten sind lange Kanten gewollt: Lücken misst dann die Lage aller Punkte.
  let sparse = false;
  const facts = { threshold: null, capped: false, important: null, tolerance: null, error: null };
  const all = nodes;
  let seeds = null;
  if (vip) {
    const metres = { x: nodes.x.map((v) => ox + v / unit), y: nodes.y.map((v) => oy + v / unit), z: nodes.z };
    const { index, threshold, capped } = vipPoints(metres, { ...vip, maxPoints });
    if (index.length < 3) throw fail('no-points');
    Object.assign(facts, { threshold, capped, important: index.length });
    seeds = index;
    sparse = true;
    onProgress(0.5);
  }
  if (tolerance === 'auto' || tolerance > 0) {
    facts.tolerance = tolerance === 'auto' ? Math.max(0.01, heightRange(nodes.z) / 100) : tolerance;
    const level = decimate(nodes, mesh, facts.tolerance, { seeds, maxPoints, onRound: (round) => onProgress(0.5 + 0.1 * (1 - 0.8 ** round)) });
    ({ nodes, mesh } = level);
    facts.error = level.error;
    sparse = true;
  } else if (seeds) {
    nodes = pick(nodes, seeds);
    triangulate();
  }
  // Abweichung der weggelassenen Punkte von der Oberfläche.
  const fitOf = (heightAt) => (sparse && !cover ? deviation(all, frame, heightAt) : null);
  const scale = (z) => (zFactor === 1 ? z : z.map((v) => v * zFactor));
  onProgress(0.6);
  const common = { points: points.x.length, removed, spacing, limit, ...facts };
  if (method === 'thiessen') {
    // Weit auseinander liegende Punkte brauchen grosse Zellen: Lücken misst dann die Lage aller Punkte.
    const held = cover ?? (sparse && !(maxEdge > 0) ? createCover(points, spacing, limit) : null);
    const cells = thiessen({ ...nodes, z: scale(nodes.z) }, mesh.triangles, { frame, ring, grid, check, cover: held, limit: maxEdge > 0 || !held ? limit : Infinity, maxFaces, common, onProgress });
    return { ...cells, fit: fitOf(createNearest(nodes, mesh.triangles, frame)) };
  }

  let tin = meshData(frame, nodes, mesh);
  const steepest = maxSlope > 0 ? Math.tan((maxSlope * Math.PI) / 180) : Infinity;
  const gap = sparse && !cover ? createGapTest(points, ox, oy, unit, spacing, limit) : null;
  const bare = cover ? createCoverTest(cover, tin) : () => false;
  const [stats, { x, y, tri }] = [{ long: 0, steep: 0 }, tin];
  for (let t = 0; t < tin.inside.length; t += 1) {
    const [a, b, c] = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]];
    if (Math.max(edge(a, b), edge(b, c), edge(c, a)) > limit && (!gap || gap([[x[a], y[a]], [x[b], y[b]], [x[c], y[c]]]))) stats.long += 1;
    else if (steepest < Infinity && Math.hypot(...gradient(tin, t)) > steepest) stats.steep += 1;
    else if (!bare(t)) continue;
    tin.inside[t] = 0;
  }
  onProgress(0.75);
  const fit = fitOf(createSampler(tin).at);
  tin.z = scale(tin.z);
  if (refine) tin = refine(tin, { limit });
  if (ring) tin = clipTin(tin, [ring]).data;
  onProgress(0.9);
  const values = grid ? rasterizeTin(tin, grid) : null;
  onProgress(1);
  return { values, tin, faces: null, fit, stats: { ...stats, ...tinStats(tin), ...common } };
}

function heightRange(z) {
  let [min, max] = [Infinity, -Infinity];
  for (const v of z) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return max - min;
}

/** Mittlere (RMSE) und grösste Abweichung der Punkte von einer Oberfläche `heightAt(x, y)` in Metern. */
function deviation({ x, y, z }, { ox, oy, unit }, heightAt) {
  let [n, square, max] = [0, 0, 0];
  for (let i = 0; i < x.length; i += 1) {
    const d = Math.abs(heightAt(ox + x[i] / unit, oy + y[i] / unit) - z[i]);
    if (d !== d) continue;
    n += 1;
    square += d * d;
    if (d > max) max = d;
  }
  return n ? { rmse: Math.sqrt(square / n), max, cells: n } : null;
}

/** Höhe des nächsten Knotens: in einer Delaunay-Triangulation führt der Weg zum jeweils näheren Nachbarn immer hin. */
function createNearest({ x, y, z }, triangles, { ox, oy, unit }) {
  const { start, list } = adjacency(triangles, x.length);
  let at = triangles[0];
  return (mx, my) => {
    const [px, py] = [(mx - ox) * unit, (my - oy) * unit];
    let best = (x[at] - px) ** 2 + (y[at] - py) ** 2;
    for (let moved = true; moved; ) {
      moved = false;
      for (let k = start[at], end = start[at + 1]; k < end; k += 1) {
        const j = list[k];
        const d = (x[j] - px) ** 2 + (y[j] - py) ** 2;
        if (d < best) [best, at, moved] = [d, j, true];
      }
    }
    return z[at];
  };
}

/** Wo eine Punktwolke Punkte hat: Zellen, in denen oder neben denen einer liegt (bis etwa `limit` Meter). */
function createCover({ x, y }, spacing, limit) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < x.length; i += 1) {
    if (x[i] < x0) x0 = x[i];
    if (x[i] > x1) x1 = x[i];
    if (y[i] < y0) y0 = y[i];
    if (y[i] > y1) y1 = y[i];
  }
  const res = Math.max(spacing, limit / 2, Math.sqrt(((x1 - x0) * (y1 - y0)) / 16_000_000));
  const [width, height] = [Math.floor((x1 - x0) / res) + 3, Math.floor((y1 - y0) / res) + 3];
  const [originX, originY] = [x0 - res, y1 + res];
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < x.length; i += 1) {
    const [col, row] = [Math.floor((x[i] - originX) / res), Math.floor((originY - y[i]) / res)];
    for (let r = Math.max(0, row - 1); r <= Math.min(height - 1, row + 1); r += 1) for (let c = Math.max(0, col - 1); c <= Math.min(width - 1, col + 1); c += 1) mask[r * width + c] = 1;
  }
  return { originX, originY, width, height, res, mask };
}

/**
 * Ob ein Dreieck grösstenteils über einer Lücke des Ausgangsrasters liegt: geprüft
 * an höchstens einigen Hundert Stellen darin.
 */
function createCoverTest({ originX, originY, width, height, res, mask }, tin) {
  const { x, y, tri, ox, oy, unit } = tin;
  const has = (mx, my) => {
    const [col, row] = [Math.floor((mx - originX) / res), Math.floor((originY - my) / res)];
    return col >= 0 && row >= 0 && col < width && row < height && mask[row * width + col] === 1;
  };
  return (t) => {
    const [a, b, c] = [0, 1, 2].map((k) => [ox + x[tri[t * 3 + k]] / unit, oy + y[tri[t * 3 + k]] / unit]);
    const n = Math.min(24, Math.max(3, Math.ceil(Math.sqrt(planArea(tin, t)) / res)));
    let [seen, bare] = [0, 0];
    for (let i = 0; i < n; i += 1)
      for (let j = 0; i + j < n; j += 1) {
        const [u, v] = [(i + 1 / 3) / n, (j + 1 / 3) / n];
        seen += 1;
        if (!has(a[0] + u * (b[0] - a[0]) + v * (c[0] - a[0]), a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]))) bare += 1;
      }
    return bare * 2 > seen;
  };
}

/**
 * Zeilen eines Gitters, die eine konvexe Fläche trifft: `visit(row, c0, c1)` mit den
 * Spalten, deren Mitte darin liegt (auch ausserhalb des Gitters).
 */
function eachRow(face, { gx, gy, cell }, visit) {
  const [, y0, , y1] = boxOf(face);
  for (let row = Math.ceil((gy - y1) / cell - 0.5); row <= (gy - y0) / cell - 0.5; row += 1) {
    const py = gy - (row + 0.5) * cell;
    let [from, to] = [Infinity, -Infinity];
    for (let i = 0; i < face.length; i += 1) {
      const [[ax, ay], [bx, by]] = [face[i], face[(i + 1) % face.length]];
      if ((ay < py && by < py) || (ay > py && by > py)) continue;
      const cut = ay === by ? ax : ax + ((bx - ax) * (py - ay)) / (by - ay);
      from = Math.min(from, cut, ay === by ? bx : cut);
      to = Math.max(to, cut, ay === by ? bx : cut);
    }
    const [c0, c1] = [Math.ceil((from - gx) / cell - 0.5 - 1e-6), Math.floor((to - gx) / cell - 0.5 + 1e-6)];
    if (c0 <= c1) visit(row, c0, c1);
  }
}

/** Konvexe Hülle gegen den Uhrzeigersinn (Andrew 1979). */
function convexHull(points) {
  points.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const half = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length > 1 && (out.at(-1)[0] - out.at(-2)[0]) * (p[1] - out.at(-2)[1]) - (out.at(-1)[1] - out.at(-2)[1]) * (p[0] - out.at(-2)[0]) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(points), ...half(points.slice().reverse())];
}

/**
 * Thiessen-Zellen um die Knoten, am Perimeter zugeschnitten. `cover`: wo es Daten gibt;
 * eine Zelle am Rand einer Lücke reicht nur so weit wie die Daten in ihr.
 */
function thiessen({ x, y, z }, tri, { frame: { ox, oy, unit }, ring, grid, check, cover, limit, maxFaces, common, onProgress }) {
  const frameIn = ({ originX, originY, res }) => ({ gx: (originX - ox) * unit, gy: (originY - oy) * unit, cell: res * unit });
  const held = cover && frameIn(cover);
  const extent = cover ? [held.gx, held.gy - cover.height * held.cell, held.gx + cover.width * held.cell, held.gy] : boxOf(Array.from(x, (v, i) => [v, y[i]]));
  const local = ring ? ring.map(([px, py]) => [(px - ox) * unit, (py - oy) * unit]) : rectangle(extent);
  if (area(local) < 0) local.reverse();
  const place = createPlace(local);
  const targets = [grid, check].filter(Boolean).map((target) => ({ target, frame: frameIn(target), values: new Float32Array(target.width * target.height).fill(Number.NaN) }));
  const stats = { faces: 0, long: 0, steep: 0, area: 0, surface: 0, min: Infinity, max: -Infinity };
  const [heads, coords] = [[], []];
  const { start, list } = adjacency(tri, x.length);
  // Ohne grössten Abstand begrenzen Perimeter und Daten die Zelle.
  const [lx0, ly0, lx1, ly1] = boxOf([...local, ...rectangle(extent)]);
  const radius = limit * unit;
  const startFace = (i) => (radius < Infinity ? Array.from({ length: CIRCLE }, (_, k) => [x[i] + radius * Math.cos((2 * Math.PI * k) / CIRCLE), y[i] + radius * Math.sin((2 * Math.PI * k) / CIRCLE)]) : rectangle([lx0, ly0, lx1, ly1]));
  for (let i = 0; i < x.length; i += 1) {
    // Von der Anfangsfläche bleibt, was näher bei diesem Punkt liegt als bei den Nachbarn.
    let face = startFace(i);
    for (const j of new Set(list.subarray(start[i], start[i + 1]))) {
      const [mx, my] = [(x[i] + x[j]) / 2, (y[i] + y[j]) / 2];
      face = clipHalf(face, mx, my, mx - (y[j] - y[i]), my + (x[j] - x[i]));
    }
    if (cover && face.length > 2) face = withinCover(face);
    if (face.length < 3) continue;
    for (const target of targets) paint(target, face, z[i]);
    if (i % 50_000 === 0) onProgress(0.6 + (0.4 * i) / x.length);
    const at = place(boxOf(face));
    if (at < 0) continue;
    const shape = at ? face : clipToConvex(local, face);
    const size = shape.length > 2 ? Math.abs(area(shape)) / (unit * unit) : 0;
    if (size < 1e-6) continue;
    stats.faces += 1;
    stats.area += size;
    stats.min = Math.min(stats.min, z[i]);
    stats.max = Math.max(stats.max, z[i]);
    if (stats.faces > maxFaces) continue;
    heads.push(shape.length, z[i], 1);
    for (const [px, py] of shape) coords.push(ox + px / unit, oy + py / unit, z[i]);
  }
  /** Die Fläche, wenn überall Daten liegen, sonst ihr Teil in der Hülle der Zellen mit Daten. */
  function withinCover(face) {
    const corners = [];
    let whole = true;
    eachRow(face, held, (row, c0, c1) => {
      let [first, last] = [-1, -1];
      if (row >= 0 && row < cover.height)
        for (let col = Math.max(0, c0); col <= Math.min(cover.width - 1, c1); col += 1) {
          if (!cover.mask[row * cover.width + col]) {
            whole = false;
            continue;
          }
          if (first < 0) first = col;
          last = col;
        }
      if (first !== c0 || last !== c1) whole = false;
      if (first < 0) return;
      for (const col of [first, last + 1]) for (const edge of [row, row + 1]) corners.push([held.gx + col * held.cell, held.gy - edge * held.cell]);
    });
    if (whole) return face;
    return corners.length ? clipToConvex(face, convexHull(corners)) : [];
  }
  /** Rasterzellen, deren Mitte in der Fläche liegt, wo es Daten gibt. */
  function paint({ target, frame, values }, face, height) {
    eachRow(face, frame, (row, from, to) => {
      if (row < 0 || row >= target.height) return;
      const [c0, c1] = [Math.max(0, from), Math.min(target.width - 1, to)];
      if (!cover) {
        if (c0 <= c1) values.fill(height, row * target.width + c0, row * target.width + c1 + 1);
        return;
      }
      const line = Math.floor((held.gy - frame.gy + (row + 0.5) * frame.cell) / held.cell);
      if (line < 0 || line >= cover.height) return;
      for (let col = c0; col <= c1; col += 1) {
        const c = Math.floor((frame.gx + (col + 0.5) * frame.cell - held.gx) / held.cell);
        if (c >= 0 && c < cover.width && cover.mask[line * cover.width + c]) values[row * target.width + col] = height;
      }
    });
  }
  for (const { target, values } of targets) if (ring) maskGrid({ ...target, values }, { maskRing: ring });
  const valuesOf = (target) => targets.find((entry) => target && entry.target === target)?.values ?? null;
  onProgress(1);
  return {
    values: valuesOf(grid),
    checked: valuesOf(check),
    tin: null,
    faces: maxFaces > 0 && stats.faces <= maxFaces ? { heads: Float64Array.from(heads), coords: Float64Array.from(coords) } : null,
    stats: { ...stats, surface: stats.area, nodes: x.length, ...common },
  };
}

const rectangle = ([x0, y0, x1, y1]) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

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
function createGapTest(points, ox, oy, unit, spacing, limit) {
  const size = Math.max(spacing * 2, limit / 2);
  const taken = new Set();
  const key = (col, row) => col * 67_108_864 + row;
  for (let i = 0; i < points.x.length; i += 1) taken.add(key(Math.floor((points.x[i] - ox) / size), Math.floor((points.y[i] - oy) / size)));
  return (face) => {
    const [x0, y0, x1, y1] = boxOf(face).map((v) => v / unit / size);
    for (let col = Math.floor(x0); col <= x1; col += 1)
      for (let row = Math.floor(y0); row <= y1; row += 1)
        if (!taken.has(key(col, row)) && inConvex(face, (col + 0.5) * size * unit, (row + 0.5) * size * unit)) return true;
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

/** Die Dreiecke eines TIN in derselben Form (Selektion, Attribute, Export). */
export function tinToLines(tin) {
  const { x, y, z, tri, inside, ox, oy, unit, tag } = tin;
  const lines = [];
  for (let t = 0; t < inside.length; t += 1) {
    if (!inside[t]) continue;
    const ring = [0, 1, 2, 0].map((k) => {
      const v = tri[t * 3 + k];
      return [ox + x[v] / unit, oy + y[v] / unit, z[v]];
    });
    lines.push({ level: (ring[0][2] + ring[1][2] + ring[2][2]) / 3, slope: (Math.atan(Math.hypot(...gradient(tin, t))) * 180) / Math.PI, tag: tag[t], index: false, coords: ring });
  }
  return lines;
}
