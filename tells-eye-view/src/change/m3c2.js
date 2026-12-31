import { eigen3 } from '../gisTools/splatModel.js';

/**
 * @file Abstand zweier Punktwolken nach M3C2: In jedem Kernpunkt wird die
 * Normale der Oberfläche bestimmt (Umkreis D / 2) und in einem Zylinder
 * (Durchmesser d) entlang der Normalen die mittlere Lage beider Punktwolken
 * verglichen. So stimmt der Abstand auch in Fels- und Uferwänden, wo ein
 * Höhenraster versagt. Die Nachweisgrenze (95 %) folgt aus der örtlichen
 * Streuung, der Punktzahl und dem Fehler der gegenseitigen Lage:
 *   LoD = 1.96 · (√(σ₁²/n₁ + σ₂²/n₂) + reg).
 *
 * Lague, D., Brodu, N. & Leroux, J. (2013): Accurate 3D comparison of complex
 * topography with terrestrial laser scanner: Application to the Rangitikei
 * canyon (N-Z). ISPRS J. Photogramm. Remote Sens. 82, 10–26.
 * https://doi.org/10.1016/j.isprsjprs.2013.04.009
 * Rein, läuft im Worker (gisTools/calc.worker.js).
 * @module change/m3c2
 */

/** Ab so vielen Punkten je Zylinder gilt ein Abstand als prüfbar. */
export const MIN_POINTS = 5;

/** Säulen über einem Gitter in x/y, darin nach der Höhe sortiert. */
export function columnIndex({ x, y, z }, size) {
  const n = x.length;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i += 1) {
    if (x[i] < x0) x0 = x[i];
    if (x[i] > x1) x1 = x[i];
    if (y[i] < y0) y0 = y[i];
    if (y[i] > y1) y1 = y[i];
  }
  // Höchstens 16 Mio. Säulen.
  const cell = Math.max(size, Math.sqrt(((x1 - x0 || 1) * (y1 - y0 || 1)) / 16e6));
  const cols = Math.floor((x1 - x0) / cell) + 1;
  const rows = Math.floor((y1 - y0) / cell) + 1;
  const starts = new Uint32Array(cols * rows + 1);
  const home = new Uint32Array(n);
  for (let i = 0; i < n; i += 1) {
    home[i] = Math.floor((y[i] - y0) / cell) * cols + Math.floor((x[i] - x0) / cell);
    starts[home[i] + 1] += 1;
  }
  for (let c = 0; c < cols * rows; c += 1) starts[c + 1] += starts[c];
  const at = starts.slice(0, -1);
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i += 1) order[at[home[i]]++] = i;
  for (let c = 0; c < cols * rows; c += 1) if (starts[c + 1] - starts[c] > 1) order.subarray(starts[c], starts[c + 1]).sort((a, b) => z[a] - z[b]);
  const heights = Float64Array.from(order, (i) => z[i]);
  return { x, y, z, order, heights, starts, x0, y0, cell, cols, rows };
}

/** Alle Punkte eines Quaders an `visit(index)`. */
function inBox({ order, heights, starts, x0, y0, cell, cols, rows }, ax, ay, az, bx, by, bz, visit, skip = null) {
  const c0 = Math.max(0, Math.floor((ax - x0) / cell));
  const c1 = Math.min(cols - 1, Math.floor((bx - x0) / cell));
  const r0 = Math.max(0, Math.floor((ay - y0) / cell));
  const r1 = Math.min(rows - 1, Math.floor((by - y0) / cell));
  for (let r = r0; r <= r1; r += 1)
    for (let c = c0; c <= c1; c += 1) {
      if (skip?.(x0 + (c + 0.5) * cell, y0 + (r + 0.5) * cell)) continue;
      const end = starts[r * cols + c + 1];
      let [lo, hi] = [starts[r * cols + c], end];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (heights[mid] < az) lo = mid + 1;
        else hi = mid;
      }
      for (let k = lo; k < end && heights[k] <= bz; k += 1) visit(order[k]);
    }
}

/** Kernpunkte: je Zelle eines Würfelgitters der Kantenlänge `spacing` der Punkt nächst der Mitte. */
export function corePoints({ x, y, z }, spacing) {
  if (!(spacing > 0)) return Uint32Array.from(x, (_, i) => i);
  const best = new Map();
  let [x0, y0, z0] = [Infinity, Infinity, Infinity];
  for (let i = 0; i < x.length; i += 1) {
    if (x[i] < x0) x0 = x[i];
    if (y[i] < y0) y0 = y[i];
    if (z[i] < z0) z0 = z[i];
  }
  for (let i = 0; i < x.length; i += 1) {
    const [u, v, w] = [(x[i] - x0) / spacing, (y[i] - y0) / spacing, (z[i] - z0) / spacing];
    const [a, b, c] = [Math.floor(u), Math.floor(v), Math.floor(w)];
    const key = (c * 200_000 + b) * 200_000 + a;
    const away = (u - a - 0.5) ** 2 + (v - b - 0.5) ** 2 + (w - c - 0.5) ** 2;
    const known = best.get(key);
    if (!known || away < known.away) best.set(key, { i, away });
  }
  return Uint32Array.from([...best.values()], ({ i }) => i).sort();
}

/**
 * @param {{x: Float64Array, y: Float64Array, z: Float64Array}} first Bezug (älter)
 * @param {object} second Vergleich (neuer)
 * @param {{normal: number, projection: number, depth: number, spacing: number, registration?: number, vertical?: boolean, onProgress?: Function}} options
 *   `normal`: Durchmesser D für die Normale (m), `projection`: Durchmesser d des Zylinders,
 *   `depth`: grösster Abstand je Richtung, `spacing`: Abstand der Kernpunkte, `vertical`: alle Normalen senkrecht,
 *   `inside(x, y)`: Kernpunkte nur hier
 * @returns {{count, x, y, z, nx, ny, nz, distance: Float32Array, lod: Float32Array, n1: Uint16Array, n2: Uint16Array}}
 *   `distance` > 0: die Oberfläche liegt in der neueren Aufnahme weiter aussen (Auftrag); NaN: kein Gegenüber
 */
export function m3c2(first, second, { normal, projection, depth, spacing, registration = 0, vertical = false, inside = null, onProgress = () => {} }) {
  const every = corePoints(first, spacing);
  const cores = inside ? every.filter((i) => inside(first.x[i], first.y[i])) : every;
  const count = cores.length;
  const a = columnIndex(first, Math.max(projection / 2, spacing / 2, 0.05));
  const b = columnIndex(second, Math.max(projection / 2, spacing / 2, 0.05));
  const out = { count, x: new Float64Array(count), y: new Float64Array(count), z: new Float64Array(count), nx: new Float32Array(count), ny: new Float32Array(count), nz: new Float32Array(count), distance: new Float32Array(count).fill(Number.NaN), lod: new Float32Array(count).fill(Number.NaN), n1: new Uint16Array(count), n2: new Uint16Array(count) };
  const [R, r] = [normal / 2, projection / 2];
  const l = new Float64Array(3);
  const v = new Float64Array(9);
  for (let k = 0; k < count; k += 1) {
    if (k % 2048 === 0) onProgress(k / count);
    const i = cores[k];
    const [x, y, z] = [first.x[i], first.y[i], first.z[i]];
    let [nx, ny, nz] = [0, 0, 1];
    if (!vertical) {
      let [n, sx, sy, sz, xx, xy, xz, yy, yz, zz] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      inBox(a, x - R, y - R, z - R, x + R, y + R, z + R, (j) => {
        const [dx, dy, dz] = [first.x[j] - x, first.y[j] - y, first.z[j] - z];
        if (dx * dx + dy * dy + dz * dz > R * R) return;
        n += 1;
        sx += dx;
        sy += dy;
        sz += dz;
        xx += dx * dx;
        xy += dx * dy;
        xz += dx * dz;
        yy += dy * dy;
        yz += dy * dz;
        zz += dz * dz;
      });
      if (n >= 4) {
        eigen3([xx / n - (sx / n) ** 2, xy / n - (sx * sy) / n / n, xz / n - (sx * sz) / n / n, yy / n - (sy / n) ** 2, yz / n - (sy * sz) / n / n, zz / n - (sz / n) ** 2], l, v);
        [nx, ny, nz] = [v[6], v[7], v[8]];
        // Nach oben gerichtet; an senkrechten Wänden entscheidet die Seite mit weniger Punkten dahinter nicht: Das Vorzeichen gilt dann nur örtlich.
        if (nz < 0) [nx, ny, nz] = [-nx, -ny, -nz];
      }
    }
    out.x[k] = x;
    out.y[k] = y;
    out.z[k] = z;
    out.nx[k] = nx;
    out.ny[k] = ny;
    out.nz[k] = nz;
    const measure = (cloud, index) => {
      let [n, sum, squares] = [0, 0, 0];
      const [ex, ey, ez] = [Math.abs(nx) * depth + r * Math.sqrt(1 - nx * nx), Math.abs(ny) * depth + r * Math.sqrt(1 - ny * ny), Math.abs(nz) * depth + r * Math.sqrt(1 - nz * nz)];
      const flat = Math.hypot(nx, ny);
      const reach = r + index.cell * 0.7072;
      // Säulen, deren Mitte zu weit neben der Achse liegt, gar nicht erst öffnen.
      const skip = flat < 1e-6 ? null : (cx, cy) => Math.abs((cx - x) * ny - (cy - y) * nx) / flat > reach;
      inBox(index, x - ex, y - ey, z - ez, x + ex, y + ey, z + ez, (j) => {
        const [dx, dy, dz] = [cloud.x[j] - x, cloud.y[j] - y, cloud.z[j] - z];
        const t = dx * nx + dy * ny + dz * nz;
        if (Math.abs(t) > depth || dx * dx + dy * dy + dz * dz - t * t > r * r) return;
        n += 1;
        sum += t;
        squares += t * t;
      }, skip);
      const mean = sum / n;
      return { n, mean, variance: n > 1 ? Math.max(0, (squares - n * mean * mean) / (n - 1)) : 0 };
    };
    const one = measure(first, a);
    const two = measure(second, b);
    out.n1[k] = Math.min(65535, one.n);
    out.n2[k] = Math.min(65535, two.n);
    if (!one.n || !two.n) continue;
    out.distance[k] = two.mean - one.mean;
    if (one.n >= MIN_POINTS && two.n >= MIN_POINTS) out.lod[k] = 1.96 * (Math.sqrt(one.variance / one.n + two.variance / two.n) + registration);
  }
  onProgress(1);
  return out;
}
