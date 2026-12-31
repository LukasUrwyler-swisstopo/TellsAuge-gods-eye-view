import earcut from 'earcut';
import { eigen3 } from './splatModel.js';

/**
 * @file 3D-BRep (Boundary Representation): ein Objekt aus ebenen, geschlossenen
 * Polygonen, mit Koordinaten der Eckpunkte und den Beziehungen zwischen
 * Flächen, Kanten und Ecken. Aus einem TIN in fünf Schritten:
 * 1. Dreiecke zu ebenen Flächen verschmelzen: hierarchisch, immer das Paar mit
 *    der kleinsten Zunahme des Fehlers (Garland, Willmott & Heckbert 2001;
 *    Attene, Falcidieno & Spagnuolo 2006), solange die Fläche innerhalb der
 *    Toleranz (mittlere Abweichung, RMS) eben bleibt.
 * 2. Zu kleine Flächen in die am besten passende Nachbarfläche.
 * 3. Grenzen gerade ziehen: Punkte weglassen, solange die Grenze innerhalb der
 *    Kantentoleranz bleibt und sich im Grundriss nichts überschneidet (de Berg,
 *    van Kreveld & Schirra 1998). Zwei Nachbarn teilen dieselbe Kante: keine Spalten.
 * 4. Ecken auf den Schnitt der angrenzenden Ebenen setzen (kleinste Quadrate).
 * 5. Auf Wunsch Wände am Rand und eine Grundfläche: ein geschlossener Körper.
 * Rein, läuft im Worker (tinSession.js).
 * @module gisTools/brepModel
 */

export const FACE_KINDS = Object.freeze({ surface: 0, wall: 1, base: 2 });

/** Binärer Heap (kleinster Schlüssel zuerst). */
function createHeap() {
  const keys = [];
  const items = [];
  return {
    get size() {
      return keys.length;
    },
    push(key, item) {
      let i = keys.length;
      keys.push(key);
      items.push(item);
      while (i > 0) {
        const up = (i - 1) >> 1;
        if (keys[up] <= key) break;
        keys[i] = keys[up];
        items[i] = items[up];
        i = up;
      }
      keys[i] = key;
      items[i] = item;
    },
    pop() {
      const top = items[0];
      const [key, item] = [keys.pop(), items.pop()];
      const n = keys.length;
      if (n) {
        let i = 0;
        for (;;) {
          let next = 2 * i + 1;
          if (next >= n) break;
          if (next + 1 < n && keys[next + 1] < keys[next]) next += 1;
          if (keys[next] >= key) break;
          keys[i] = keys[next];
          items[i] = items[next];
          i = next;
        }
        keys[i] = key;
        items[i] = item;
      }
      return top;
    },
  };
}

/** Schritte 1 und 2: Flächennummer je Dreieck (−1 = ausserhalb) und die Ebenen. */
function planarFaces(points, tri, nbr, inside, { tolerance, minArea, onProgress }) {
  const n = inside.length;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  // Je Fläche: Flächeninhalt, erste und zweite Momente über die Dreiecke (genau integriert).
  const moments = new Float64Array(n * 10);
  const energy = new Float64Array(n);
  const stamp = new Uint32Array(n);
  for (let f = 0; f < n; f += 1) {
    if (!inside[f]) continue;
    const [a, b, c] = [0, 1, 2].map((k) => tri[f * 3 + k] * 3);
    const u = [0, 1, 2].map((k) => points[b + k] - points[a + k]);
    const v = [0, 1, 2].map((k) => points[c + k] - points[a + k]);
    const area = Math.max(1e-9, Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2);
    const sum = [0, 1, 2].map((k) => points[a + k] + points[b + k] + points[c + k]);
    const second = (i, j) => (area / 12) * (points[a + i] * points[a + j] + points[b + i] * points[b + j] + points[c + i] * points[c + j] + sum[i] * sum[j]);
    moments.set([area, (area * sum[0]) / 3, (area * sum[1]) / 3, (area * sum[2]) / 3, second(0, 0), second(0, 1), second(0, 2), second(1, 1), second(1, 2), second(2, 2)], f * 10);
  }
  const m = new Float64Array(10);
  const [values, vectors] = [new Float64Array(3), new Float64Array(9)];
  /** Kleinster Eigenwert der Kovarianz von `m`: mittlerer quadratischer Abstand zur Ebene. */
  const flatness = () => {
    const w = m[0];
    const [x, y, z] = [m[1] / w, m[2] / w, m[3] / w];
    eigen3([m[4] / w - x * x, m[5] / w - x * y, m[6] / w - x * z, m[7] / w - y * y, m[8] / w - y * z, m[9] / w - z * z], values, vectors);
    return Math.max(0, values[2]);
  };
  /** Mittlerer quadratischer Abstand der Fläche `a` zur eben bestimmten Ebene von `m`. */
  const apart = (a) => {
    const at = a * 10;
    const w = moments[at];
    const [nx, ny, nz] = [vectors[6], vectors[7], vectors[8]];
    const [cx, cy, cz] = [m[1] / m[0], m[2] / m[0], m[3] / m[0]];
    const [x, y, z] = [moments[at + 1] / w, moments[at + 2] / w, moments[at + 3] / w];
    const second = (nx * nx * moments[at + 4] + 2 * nx * ny * moments[at + 5] + 2 * nx * nz * moments[at + 6] + ny * ny * moments[at + 7] + 2 * ny * nz * moments[at + 8] + nz * nz * moments[at + 9]) / w;
    const mean = nx * x + ny * y + nz * z;
    return Math.max(0, second - mean * mean) + (mean - nx * cx - ny * cy - nz * cz) ** 2;
  };
  const pairs = [];
  for (let f = 0; f < n; f += 1) if (inside[f]) for (let k = 0; k < 3; k += 1) if (nbr[f * 3 + k] > f && inside[nbr[f * 3 + k]]) pairs.push(f, nbr[f * 3 + k]);
  const seen = new Uint32Array(pairs.length / 2);
  let regions = inside.reduce((sum, value) => sum + (value ? 1 : 0), 0);
  const start = regions;

  /** `cost(a, b, msd)`: Schlüssel eines Paars, oder null (nicht verschmelzen). */
  function mergeAll(cost, wanted = () => true) {
    const heap = createHeap();
    const weigh = (pair) => {
      const [a, b] = [find(pairs[pair * 2]), find(pairs[pair * 2 + 1])];
      if (a === b || !wanted(a, b)) return;
      for (let i = 0; i < 10; i += 1) m[i] = moments[a * 10 + i] + moments[b * 10 + i];
      const key = cost(a, b, flatness());
      if (key === null) return;
      seen[pair] = stamp[a] + stamp[b];
      heap.push(key, pair);
    };
    for (let pair = 0; pair < seen.length; pair += 1) weigh(pair);
    while (heap.size) {
      const pair = heap.pop();
      const [a, b] = [find(pairs[pair * 2]), find(pairs[pair * 2 + 1])];
      if (a === b) continue;
      // Seit dem Wägen gewachsen: neu wägen statt alle Nachbarn nachzuführen.
      if (seen[pair] !== stamp[a] + stamp[b]) {
        weigh(pair);
        continue;
      }
      const [big, small] = moments[a * 10] >= moments[b * 10] ? [a, b] : [b, a];
      for (let i = 0; i < 10; i += 1) m[i] = moments[big * 10 + i] += moments[small * 10 + i];
      energy[big] = flatness() * m[0];
      parent[small] = big;
      stamp[big] += stamp[small] + 1;
      regions -= 1;
      if (regions % 4096 === 0) onProgress(1 - regions / start);
    }
  }
  const limit = tolerance * tolerance;
  // Auch jeder Teil für sich muss passen: In einer grossen Fläche ginge der
  // Fehler einer kleinen Wand sonst im Mittel unter.
  mergeAll((a, b, msd) => (msd > limit || Math.max(apart(a), apart(b)) > 4 * limit ? null : msd * (moments[a * 10] + moments[b * 10]) - energy[a] - energy[b]));
  // Kleine Flächen: dorthin, wo sie am wenigsten stören, auch über der Toleranz.
  if (minArea > 0) mergeAll((a, b) => Math.max(apart(a), apart(b)), (a, b) => Math.min(moments[a * 10], moments[b * 10]) < minArea);

  const label = new Int32Array(n).fill(-1);
  const number = new Map();
  const planes = [];
  for (let f = 0; f < n; f += 1) {
    if (!inside[f]) continue;
    const root = find(f);
    if (!number.has(root)) {
      number.set(root, number.size);
      m.set(moments.subarray(root * 10, root * 10 + 10));
      const msd = flatness();
      let normal = [vectors[6], vectors[7], vectors[8]];
      if (normal[2] < 0) normal = normal.map((value) => -value);
      planes.push([...normal, (normal[0] * m[1] + normal[1] * m[2] + normal[2] * m[3]) / m[0], Math.sqrt(msd), m[0]]);
    }
    label[f] = number.get(root);
  }
  return { label, planes };
}

/** So genau folgt der Rand einem gezeichneten Perimeter im Grundriss (m). */
const PERIMETER_TOLERANCE = 0.01;

/**
 * Schritt 3: Grenzpunkte weglassen. Gibt die Knoten zurück, die bleiben. Punkte in `fixed`
 * (Rand am gezeichneten Perimeter) fallen nur weg, wo der Rand im Grundriss gerade ist.
 */
function straighten(points, links, tolerance, fixed) {
  const live = new Set(links.keys());
  const cell = Math.max(tolerance * 4, 1e-6);
  const cells = new Map();
  const cellKey = (cx, cy) => (cx + 1048576) * 2097152 + (cy + 1048576);
  const place = (node) => cellKey(Math.floor(points[node * 3] / cell), Math.floor(points[node * 3 + 1] / cell));
  for (const node of live) {
    const key = place(node);
    if (!cells.has(key)) cells.set(key, new Set());
    cells.get(key).add(node);
  }
  const inTriangle = (node, a, b, c) => {
    const side = (p, q) => (points[q * 3] - points[p * 3]) * (points[node * 3 + 1] - points[p * 3 + 1]) - (points[q * 3 + 1] - points[p * 3 + 1]) * (points[node * 3] - points[p * 3]);
    const [s, t, u] = [side(a, b), side(b, c), side(c, a)];
    if ((s < 0 || t < 0 || u < 0) && (s > 0 || t > 0 || u > 0)) return false;
    // Liegen alle auf einer Geraden, zählt nur, was zwischen den drei Punkten liegt.
    return [0, 1].every((axis) => {
      const [value, p, q, r] = [node, a, b, c].map((i) => points[i * 3 + axis]);
      return value >= Math.min(p, q, r) && value <= Math.max(p, q, r);
    });
  };
  /** Liegt ein anderer Grenzpunkt im Dreieck (Rand zählt)? */
  const occupied = (a, b, c) => {
    const span = (axis) => [a, b, c].map((node) => Math.floor(points[node * 3 + axis] / cell));
    const [xs, ys] = [span(0), span(1)];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const test = (nodes) => {
      for (const node of nodes) if (node !== a && node !== b && node !== c && inTriangle(node, a, b, c)) return true;
      return false;
    };
    // Sehr grosse Dreiecke: einmal über alle Punkte ist kürzer als über alle Zellen.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > live.size) return test(live);
    for (let cx = x0; cx <= x1; cx += 1)
      for (let cy = y0; cy <= y1; cy += 1) {
        const nodes = cells.get(cellKey(cx, cy));
        if (nodes && test(nodes)) return true;
      }
    return false;
  };
  const distance = (node, a, b) => {
    const [ux, uy, uz] = [0, 1, 2].map((k) => points[b * 3 + k] - points[a * 3 + k]);
    const [vx, vy, vz] = [0, 1, 2].map((k) => points[node * 3 + k] - points[a * 3 + k]);
    const length = ux * ux + uy * uy + uz * uz;
    const s = length ? Math.min(1, Math.max(0, (ux * vx + uy * vy + uz * vz) / length)) : 0;
    return Math.hypot(vx - s * ux, vy - s * uy, vz - s * uz);
  };
  const planDistance = (node, a, b) => {
    const [ux, uy] = [points[b * 3] - points[a * 3], points[b * 3 + 1] - points[a * 3 + 1]];
    const [vx, vy] = [points[node * 3] - points[a * 3], points[node * 3 + 1] - points[a * 3 + 1]];
    const length = ux * ux + uy * uy;
    const s = length ? Math.min(1, Math.max(0, (ux * vx + uy * vy) / length)) : 0;
    return Math.hypot(vx - s * ux, vy - s * uy);
  };
  const misses = (node, a, b) => (fixed?.has(node) && planDistance(node, a, b) > PERIMETER_TOLERANCE ? Infinity : distance(node, a, b));
  // Weggelassene Punkte je Kante: Die neue Kante muss auch an ihnen nahe vorbeiführen.
  const edgeKey = (a, b) => (a < b ? a * 67108864 + b : b * 67108864 + a);
  const dropped = new Map();
  const deviation = (node) => {
    const [a, b] = links.get(node);
    if (a === b) return Infinity;
    let worst = misses(node, a, b);
    for (const other of [a, b]) for (const gone of dropped.get(edgeKey(node, other)) ?? []) if ((worst = Math.max(worst, misses(gone, a, b))) > tolerance) return Infinity;
    return worst;
  };
  const heap = createHeap();
  const version = new Map();
  const weigh = (node) => {
    if (links.get(node).length !== 2) return;
    const cost = deviation(node);
    version.set(node, (version.get(node) ?? 0) + 1);
    if (cost <= tolerance) heap.push(cost, [node, version.get(node)]);
  };
  for (const node of links.keys()) weigh(node);
  while (heap.size) {
    const [node, at] = heap.pop();
    if (!live.has(node) || version.get(node) !== at) continue;
    const [a, b] = links.get(node);
    // Die Kante gibt es schon (Fläche fiele zusammen), oder sie überspränge einen Punkt.
    if (links.get(a).includes(b) || occupied(a, node, b)) continue;
    live.delete(node);
    cells.get(place(node)).delete(node);
    const gone = [...(dropped.get(edgeKey(a, node)) ?? []), node, ...(dropped.get(edgeKey(node, b)) ?? [])];
    dropped.set(edgeKey(a, b), gone);
    for (const [end, other] of [[a, b], [b, a]]) {
      const list = links.get(end);
      list[list.indexOf(node)] = other;
      weigh(end);
    }
    links.delete(node);
  }
  return live;
}

/** Schritt 4: Ecken auf den Schnitt ihrer Ebenen, ohne dass sich im Grundriss etwas kreuzt. */
function snapCorners(points, links, facesAt, border, planes, reach) {
  const cell = Math.max(reach * 4, 1e-6);
  const cells = new Map();
  const visit = (x0, y0, x1, y1, use) => {
    for (let cx = Math.floor(Math.min(x0, x1) / cell); cx <= Math.floor(Math.max(x0, x1) / cell); cx += 1)
      for (let cy = Math.floor(Math.min(y0, y1) / cell); cy <= Math.floor(Math.max(y0, y1) / cell); cy += 1) if (use(`${cx},${cy}`)) return true;
    return false;
  };
  // Jede Kante liegt in den Zellen ihres Rechtecks, erweitert um den grössten Weg ihrer Ecken.
  for (const [a, list] of links)
    for (const b of list)
      if (a < b) {
        const [ax, ay, bx, by] = [points[a * 3], points[a * 3 + 1], points[b * 3], points[b * 3 + 1]];
        visit(Math.min(ax, bx) - reach, Math.min(ay, by) - reach, Math.max(ax, bx) + reach, Math.max(ay, by) + reach, (key) => {
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push([a, b]);
          return false;
        });
      }
  const side = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const xy = (node) => [points[node * 3], points[node * 3 + 1]];
  const crosses = ([ax, ay], [bx, by], [cx, cy], [dx, dy]) => {
    const [s, t] = [side(ax, ay, bx, by, cx, cy), side(ax, ay, bx, by, dx, dy)];
    const [u, v] = [side(cx, cy, dx, dy, ax, ay), side(cx, cy, dx, dy, bx, by)];
    return s * t <= 0 && u * v <= 0;
  };
  const within = ([px, py], [ax, ay], [bx, by], [cx, cy]) => {
    const [s, t, u] = [side(ax, ay, bx, by, px, py), side(bx, by, cx, cy, px, py), side(cx, cy, ax, ay, px, py)];
    return !((s < 0 || t < 0 || u < 0) && (s > 0 || t > 0 || u > 0));
  };
  /** Darf die Ecke dorthin, ohne eine Kante zu kreuzen oder einen Punkt zu überstreichen? */
  const free = (node, next) => {
    const from = xy(node);
    for (const end of links.get(node)) {
      const to = xy(end);
      const box = [Math.min(from[0], to[0], next[0]), Math.min(from[1], to[1], next[1]), Math.max(from[0], to[0], next[0]), Math.max(from[1], to[1], next[1])];
      const hit = visit(...box, (key) =>
        (cells.get(key) ?? []).some(([a, b]) => {
          if (a === node || b === node) {
            // Die eigenen Kanten dürfen nicht aufeinander fallen.
            const other = a === node ? b : a;
            return other !== end && within(xy(other), from, to, next);
          }
          if (a === end || b === end) return within(xy(a === end ? b : a), from, to, next);
          return crosses(next, to, xy(a), xy(b)) || within(xy(a), from, to, next) || within(xy(b), from, to, next);
        }),
      );
      if (hit) return false;
    }
    return true;
  };
  for (const node of links.keys()) {
    const own = [...facesAt.get(node)].map((face) => planes[face]);
    if (!own.length) continue;
    const p = [0, 1, 2].map((k) => points[node * 3 + k]);
    // (Σ n·nᵀ + µ·I)·Δ = Σ n·(d − n·p): kleinster Weg, der alle Ebenen möglichst trifft.
    const mu = 0.02;
    const a = [mu, 0, 0, mu, 0, mu];
    const r = [0, 0, 0];
    let [zz, rz] = [mu, 0];
    for (const [nx, ny, nz, d] of own) {
      const miss = d - nx * p[0] - ny * p[1] - nz * p[2];
      a[0] += nx * nx;
      a[1] += nx * ny;
      a[2] += nx * nz;
      a[3] += ny * ny;
      a[4] += ny * nz;
      a[5] += nz * nz;
      r[0] += nx * miss;
      r[1] += ny * miss;
      r[2] += nz * miss;
      zz += nz * nz;
      rz += nz * miss;
    }
    const cap = (step) => {
      const length = Math.hypot(...step);
      return length > reach ? step.map((value) => (value * reach) / length) : step;
    };
    const upright = cap([0, 0, rz / zz]);
    let step = upright;
    // Am Rand bleibt der Grundriss stehen (strenger Zuschnitt).
    if (!border.has(node) && own.length > 1) {
      const [xx, xy_, xz, yy, yz, zz_] = a;
      const det = xx * (yy * zz_ - yz * yz) - xy_ * (xy_ * zz_ - yz * xz) + xz * (xy_ * yz - yy * xz);
      const full = cap([
        ((yy * zz_ - yz * yz) * r[0] + (xz * yz - xy_ * zz_) * r[1] + (xy_ * yz - xz * yy) * r[2]) / det,
        ((xz * yz - xy_ * zz_) * r[0] + (xx * zz_ - xz * xz) * r[1] + (xy_ * xz - xx * yz) * r[2]) / det,
        ((xy_ * yz - xz * yy) * r[0] + (xy_ * xz - xx * yz) * r[1] + (xx * yy - xy_ * xy_) * r[2]) / det,
      ]);
      if (free(node, [p[0] + full[0], p[1] + full[1]])) step = full;
    }
    for (let k = 0; k < 3; k += 1) points[node * 3 + k] = p[k] + step[k];
  }
}

const planArea = (points, ring) => ring.reduce((sum, a, i) => {
  const b = ring[(i + 1) % ring.length];
  return sum + (points[a * 3] * points[b * 3 + 1] - points[b * 3] * points[a * 3 + 1]) / 2;
}, 0);

function inRing(points, node, ring) {
  let inside = false;
  const [x, y] = [points[node * 3], points[node * 3 + 1]];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi, xj, yj] = [points[ring[i] * 3], points[ring[i] * 3 + 1], points[ring[j] * 3], points[ring[j] * 3 + 1]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Ein Polygon mit Löchern im Grundriss in Dreiecke zerlegen, nach oben (`up`) oder unten gerichtet. */
function triangulate(points, rings, up, out) {
  const nodes = rings.flat();
  const flat = nodes.flatMap((node) => [points[node * 3], points[node * 3 + 1]]);
  const holes = [];
  for (let i = 1, at = rings[0].length; i < rings.length; at += rings[i].length, i += 1) holes.push(at);
  const list = earcut(flat, holes);
  for (let i = 0; i < list.length; i += 3) {
    const [a, b, c] = [nodes[list[i]], nodes[list[i + 1]], nodes[list[i + 2]]];
    if (planArea(points, [a, b, c]) > 0 === up) out.push(a, b, c);
    else out.push(a, c, b);
  }
}

/**
 * @param {import('./tinMesh.js').TinData} tin
 * @param {object} options
 * @param {number} options.tolerance mittlere Abweichung (RMS, m), bis zu der eine Fläche als eben gilt
 * @param {number} [options.minArea] kleinste Fläche (m²)
 * @param {number} options.edgeTolerance so weit darf eine gerade gezogene Kante abweichen (m)
 * @param {boolean} [options.strict] der Rand ist ein gezeichneter Perimeter und bleibt im Grundriss stehen
 * @param {boolean} [options.closed] Wände und Grundfläche ergänzen
 * @param {number|null} [options.base] Höhe der Grundfläche; leer = tiefster Punkt
 * @returns {object} `pos` Ecken (Abstände von `origin`), `rings`/`ringAt`/`faceAt` Polygone je
 *   Fläche (erster Ring aussen), `ends`/`sides` Kanten mit ihren zwei Flächen (−1 = keine),
 *   `tri`/`triFace` Dreiecke zum Zeichnen, `normals`, `areas` (m²), `kinds`, `stats`
 */
export function buildBrep({ ox, oy, unit, x, y, z, tri, nbr, inside }, { tolerance, minArea = 0, edgeTolerance, closed = false, base = null, strict = false, onProgress = () => {} }) {
  const [x0, y0, x1, y1, z0, z1] = [Infinity, Infinity, -Infinity, -Infinity, Infinity, -Infinity];
  const box = { x0, y0, x1, y1, z0, z1 };
  for (let f = 0; f < inside.length; f += 1)
    if (inside[f])
      for (let k = 0; k < 3; k += 1) {
        const node = tri[f * 3 + k];
        box.x0 = Math.min(box.x0, x[node]);
        box.x1 = Math.max(box.x1, x[node]);
        box.y0 = Math.min(box.y0, y[node]);
        box.y1 = Math.max(box.y1, y[node]);
        box.z0 = Math.min(box.z0, z[node]);
        box.z1 = Math.max(box.z1, z[node]);
      }
  if (!Number.isFinite(box.z0)) throw Object.assign(new Error('no faces'), { code: 'no-points' });
  const origin = [Math.round(ox + (box.x0 + box.x1) / 2 / unit), Math.round(oy + (box.y0 + box.y1) / 2 / unit), Math.round((box.z0 + box.z1) / 2)];
  const points = new Float64Array(x.length * 3);
  for (let i = 0; i < x.length; i += 1) points.set([ox + x[i] / unit - origin[0], oy + y[i] / unit - origin[1], z[i] - origin[2]], i * 3);

  const { label, planes } = planarFaces(points, tri, nbr, inside, { tolerance, minArea, onProgress: (value) => onProgress(0.7 * value) });
  // Grösste Abweichung eines Punkts von seiner Fläche.
  let [deviation, squares, weight] = [0, 0, 0];
  for (const plane of planes) {
    squares += plane[4] ** 2 * plane[5];
    weight += plane[5];
  }
  const facesAt = new Map();
  const labelAt = (f, k) => (nbr[f * 3 + k] < 0 ? -1 : label[nbr[f * 3 + k]]);
  const links = new Map();
  const border = new Set();
  for (let f = 0; f < label.length; f += 1) {
    if (label[f] < 0) continue;
    const [nx, ny, nz, d] = planes[label[f]];
    for (let k = 0; k < 3; k += 1) {
      const node = tri[f * 3 + k];
      deviation = Math.max(deviation, Math.abs(nx * points[node * 3] + ny * points[node * 3 + 1] + nz * points[node * 3 + 2] - d));
      const other = labelAt(f, k);
      if (other === label[f]) continue;
      const end = tri[f * 3 + (k === 2 ? 0 : k + 1)];
      if (other < 0) {
        border.add(node);
        border.add(end);
      }
      // Innere Grenzen kommen von beiden Seiten: einmal genügt.
      if (other >= 0 && other < label[f]) continue;
      for (const [a, b] of [[node, end], [end, node]]) {
        if (!links.has(a)) links.set(a, []);
        links.get(a).push(b);
      }
    }
  }
  for (const node of links.keys()) facesAt.set(node, new Set());
  for (let f = 0; f < label.length; f += 1) if (label[f] >= 0) for (let k = 0; k < 3; k += 1) facesAt.get(tri[f * 3 + k])?.add(label[f]);

  // Ringe je Fläche: der Grenze entlang, um jeden Knoten innerhalb der Fläche.
  const outlines = Array.from({ length: planes.length }, () => []);
  const done = new Uint8Array(label.length * 3);
  for (let s = 0; s < done.length; s += 1) {
    const own = label[Math.floor(s / 3)];
    if (own < 0 || done[s] || labelAt(Math.floor(s / 3), s % 3) === own) continue;
    const ring = [];
    let [f, k] = [Math.floor(s / 3), s % 3];
    while (!done[f * 3 + k]) {
      done[f * 3 + k] = 1;
      ring.push(tri[f * 3 + k]);
      k = k === 2 ? 0 : k + 1;
      while (labelAt(f, k) === own) {
        const next = nbr[f * 3 + k];
        const pivot = tri[f * 3 + k];
        f = next;
        k = [0, 1, 2].find((j) => tri[f * 3 + j] === pivot);
      }
    }
    outlines[own].push(ring);
  }
  onProgress(0.75);
  const live = straighten(points, links, edgeTolerance, strict ? border : null);
  onProgress(0.88);
  snapCorners(points, links, facesAt, border, planes, edgeTolerance);
  onProgress(0.94);

  const faces = planes.map((plane, face) => {
    const rings = outlines[face].map((ring) => ring.filter((node) => live.has(node))).filter((ring) => ring.length > 2);
    rings.sort((a, b) => planArea(points, b) - planArea(points, a));
    return { kind: FACE_KINDS.surface, normal: plane.slice(0, 3), rings };
  }).filter((face) => face.rings.length);

  // Ecken neu nummerieren; Fusspunkte des Körpers kommen dazu.
  const number = new Map();
  const corner = [];
  const cornerOf = (node) => {
    if (!number.has(node)) {
      number.set(node, corner.length / 3);
      corner.push(points[node * 3], points[node * 3 + 1], points[node * 3 + 2]);
    }
    return number.get(node);
  };
  for (const face of faces) face.rings = face.rings.map((ring) => ring.map(cornerOf));
  if (closed) {
    const lowest = corner.reduce((min, value, i) => (i % 3 === 2 ? Math.min(min, value) : min), Infinity);
    const floor = base === null ? lowest : base - origin[2];
    if (floor > lowest + 1e-6) throw Object.assign(new Error('base'), { code: 'base-too-high', lowest: lowest + origin[2] });
    // Randkanten: von genau einer Fläche benutzt, in deren Umlaufsinn.
    const used = new Set(faces.flatMap((face) => face.rings.flatMap((ring) => ring.map((a, i) => `${a},${ring[(i + 1) % ring.length]}`))));
    const next = new Map();
    const walls = [];
    const foot = new Map();
    const footOf = (a) => {
      if (!foot.has(a)) {
        foot.set(a, corner.length / 3);
        corner.push(corner[a * 3], corner[a * 3 + 1], floor);
      }
      return foot.get(a);
    };
    for (const key of used) {
      const [a, b] = key.split(',').map(Number);
      if (used.has(`${b},${a}`)) continue;
      const [ux, uy] = [corner[b * 3] - corner[a * 3], corner[b * 3 + 1] - corner[a * 3 + 1]];
      const length = Math.hypot(ux, uy) || 1;
      walls.push({ kind: FACE_KINDS.wall, normal: [uy / length, -ux / length, 0], rings: [[footOf(a), footOf(b), b, a]] });
      if (!next.has(a)) next.set(a, []);
      next.get(a).push(b);
    }
    const loops = [];
    for (const [from, list] of next)
      while (list.length) {
        const ring = [];
        let at = from;
        while (next.get(at)?.length) {
          ring.push(at);
          at = next.get(at).pop();
        }
        loops.push(ring);
      }
    const outer = loops.filter((ring) => planArea(corner, ring) > 0).map((ring) => ({ ring, holes: [] })).sort((a, b) => planArea(corner, a.ring) - planArea(corner, b.ring));
    for (const hole of loops) if (planArea(corner, hole) <= 0) outer.find(({ ring }) => inRing(corner, hole[0], ring) || ring.includes(hole[0]))?.holes.push(hole);
    faces.push(...walls, ...outer.map(({ ring, holes }) => ({ kind: FACE_KINDS.base, normal: [0, 0, -1], rings: [ring, ...holes].map((loop) => loop.map(footOf).reverse()) })));
  }

  const [triangles, triFace, rings, ringAt, faceAt, areas] = [[], [], [], [0], [0], []];
  const edges = new Map();
  faces.forEach((face, f) => {
    const from = triangles.length;
    if (face.kind === FACE_KINDS.wall) {
      const [a, b, c, d] = face.rings[0];
      triangles.push(a, b, c, a, c, d);
    } else triangulate(corner, face.rings, face.kind === FACE_KINDS.surface, triangles);
    let area = 0;
    for (let i = from; i < triangles.length; i += 3) {
      const [a, b, c] = [triangles[i] * 3, triangles[i + 1] * 3, triangles[i + 2] * 3];
      const u = [0, 1, 2].map((k) => corner[b + k] - corner[a + k]);
      const v = [0, 1, 2].map((k) => corner[c + k] - corner[a + k]);
      area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
      triFace.push(f);
    }
    areas.push(area);
    for (const ring of face.rings) {
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length];
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        const edge = edges.get(key);
        if (edge) edge.push(f);
        else edges.set(key, [a, b, f]);
      });
      rings.push(...ring);
      ringAt.push(rings.length);
    }
    faceAt.push(ringAt.length - 1);
  });
  const list = [...edges.values()];
  const pos = Float32Array.from(corner);
  // Volumen nach dem Divergenzsatz: nur mit geschlossener Hülle sinnvoll.
  let volume = 0;
  let plan = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [triangles[i], triangles[i + 1], triangles[i + 2]].map((node) => corner.slice(node * 3, node * 3 + 3));
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    if (faces[triFace[i / 3]].kind === FACE_KINDS.surface) plan += ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  }
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 1) {
    bounds[i % 3] = Math.min(bounds[i % 3], pos[i]);
    bounds[(i % 3) + 3] = Math.max(bounds[(i % 3) + 3], pos[i]);
  }
  const tight = closed && list.every((edge) => edge.length > 3 && edge.length % 2 === 0);
  onProgress(1);
  return {
    origin,
    pos,
    rings: Uint32Array.from(rings),
    ringAt: Uint32Array.from(ringAt),
    faceAt: Uint32Array.from(faceAt),
    kinds: Uint8Array.from(faces, (face) => face.kind),
    normals: Float32Array.from(faces.flatMap((face) => face.normal)),
    areas: Float64Array.from(areas),
    ends: Uint32Array.from(list.flatMap((edge) => edge.slice(0, 2))),
    sides: Int32Array.from(list.flatMap((edge) => [edge[2], edge[3] ?? -1])),
    tri: Uint32Array.from(triangles),
    triFace: Uint32Array.from(triFace),
    boxes: Float32Array.from(bounds),
    stats: { rms: Math.sqrt(squares / Math.max(1e-9, weight)), deviation, plan, closed: tight, volume: tight ? volume : null },
  };
}

/** Ringe einer Fläche als Listen von Ecken; der erste ist aussen. */
export function ringsOf({ rings, ringAt, faceAt }, face) {
  const list = [];
  for (let r = faceAt[face]; r < faceAt[face + 1]; r += 1) list.push(Array.from(rings.subarray(ringAt[r], ringAt[r + 1])));
  return list;
}

/** Prüft ein BRep aus einer Projektdatei. */
export function checkBrep(model) {
  const [nodes, faces, edges] = [(model?.pos?.length ?? 0) / 3, model?.kinds?.length ?? 0, (model?.ends?.length ?? 0) / 2];
  const shape =
    Number.isInteger(nodes) && nodes > 2 && faces > 0 && edges > 2 && model.boxes?.length === 6 && model.origin?.length === 3 && model.origin.every(Number.isFinite) && model.faceAt?.length === faces + 1 && model.normals?.length === 3 * faces && model.areas?.length === faces && model.sides?.length === 2 * edges && model.triFace?.length * 3 === model.tri?.length;
  const below = (list, limit) => list.every((value) => value < limit);
  if (!shape || !below(model.ends, nodes) || !below(model.tri, nodes) || !below(model.rings, nodes) || !below(model.triFace, faces) || !below(model.sides, faces) || model.faceAt.at(-1) !== model.ringAt.length - 1 || model.ringAt.at(-1) !== model.rings.length) throw new Error('brep');
  return model;
}
