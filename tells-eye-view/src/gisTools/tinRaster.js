import { delaunay } from './delaunay.js';
import { rasterizeTin } from './tinEdit.js';
import { AUTO_SHARE, KEEP, createSelection, gridDeviations, onOutline, rankLimit } from './vip.js';

/**
 * @file Knoten für ein TIN aus einem Höhenraster wählen:
 * - `all`: jede Zelle mit einer Höhe;
 * - `vip`: Zellen, die um mindestens den Schwellenwert von einer lokalen Regression
 *   ihrer Nachbarn abweichen (vip.js). In langen, sanften Krümmungen fehlen dann Punkte;
 *   mit einer Z-Toleranz kommen dort welche dazu;
 * - `tolerance`: wie "Raster To TIN" in ArcGIS Zellen ergänzen, bis das TIN nirgends
 *   mehr als die Z-Toleranz vom Raster abweicht (gieriges Einfügen, Garland & Heckbert 1995).
 *
 * Das Raster kommt blockweise. Bis `FULL_CELLS` wird es ganz gehalten, darüber
 * entscheidet VIP je Block; es zählen dann die Punkte mit der grössten Abweichung.
 * @module gisTools/tinRaster
 */

/** Bis zu so vielen Zellen bleibt das ganze Raster im Speicher (4 Byte je Zelle). */
export const FULL_CELLS = 64_000_000;
/** Höchstens so viele Runden beim gierigen Einfügen. */
const ROUNDS = 80;

const fail = (code) => Object.assign(new Error(code), { code });

/**
 * @param {object} options
 * @param {{originX, originY, width, height, res}} options.whole Gitter des ganzen Gebiets
 * @param {'all'|'vip'|'tolerance'} options.select
 * @param {number} options.maxPoints
 * @param {number} [options.window] Fenster der Regression (Zellen, ungerade)
 * @param {number} [options.degree] 1 Ebene, 2 quadratisch
 * @param {number|null} [options.threshold] Schwellenwert (m); null: automatisch
 * @param {number|null} [options.tolerance] Z-Toleranz (m); null: ein Hundertstel des Höhenbereichs, bei `vip` keine
 * @param {number|null} [options.spike] Ausreisser: Abweichung vom Median der Nachbarzellen (m); sie bekommen diesen Median
 */
export function createRasterSource({ whole, select, maxPoints, window = 3, degree = 1, threshold = null, tolerance = null, spike = null }) {
  const cells = whole.width * whole.height;
  const full = cells <= FULL_CELLS ? new Float32Array(cells).fill(Number.NaN) : null;
  if (!full && (select === 'tolerance' || tolerance > 0)) throw fail('tolerance-too-large');
  const selection = createSelection(maxPoints);
  // Wo es Höhen gibt; in sehr grossen Gebieten zusammengefasst.
  const factor = Math.ceil(Math.sqrt(cells / FULL_CELLS));
  const cover = { originX: whole.originX, originY: whole.originY, width: Math.ceil(whole.width / factor), height: Math.ceil(whole.height / factor), res: whole.res * factor };
  cover.mask = new Uint8Array(cover.width * cover.height);
  const range = [Infinity, -Infinity];
  let count = 0;
  let removed = 0;

  /** Gewählte Zellen eines Rasters im Ausschnitt [c0, r0, c1, r1). */
  function collect(grid, [c0, r0, c1, r1], limit) {
    const { width, height, values, originX, originY, res } = grid;
    const deviation = gridDeviations(grid, { window, degree });
    const has = (c, r) => c >= 0 && r >= 0 && c < width && r < height && values[r * width + c] === values[r * width + c];
    const least = limit(deviation);
    for (let row = r0; row < r1; row += 1)
      for (let col = c0; col < c1; col += 1) {
        const i = row * width + col;
        const d = deviation[i];
        if (d !== d) continue;
        const rank = onOutline(has, col, row) ? KEEP : d;
        if (rank >= least) selection.add(originX + (col + 0.5) * res, originY - (row + 0.5) * res, values[i], rank);
      }
    return least;
  }

  return {
    /** @param {object} grid Block; `core`: sein Ausschnitt ohne Überlappung */
    add(block, [c0, r0, c1, r1]) {
      const clean = spike > 0 ? despike(block, spike, [c0, r0, c1, r1]) : null;
      const grid = clean ? { ...block, values: clean.values } : block;
      removed += clean?.removed ?? 0;
      const col = Math.round((grid.originX - whole.originX) / whole.res);
      const row = Math.round((whole.originY - grid.originY) / whole.res);
      for (let r = r0; r < r1; r += 1)
        for (let c = c0; c < c1; c += 1) {
          const v = grid.values[r * grid.width + c];
          if (v !== v) continue;
          count += 1;
          if (v < range[0]) range[0] = v;
          if (v > range[1]) range[1] = v;
          if (full) full[(row + r) * whole.width + col + c] = v;
          cover.mask[Math.floor((row + r) / factor) * cover.width + Math.floor((col + c) / factor)] = 1;
        }
      if (select === 'all') {
        if (count > maxPoints) throw fail('too-many-cells');
        for (let r = r0; r < r1; r += 1)
          for (let c = c0; c < c1; c += 1) {
            const v = grid.values[r * grid.width + c];
            if (v === v) selection.add(grid.originX + (c + 0.5) * grid.res, grid.originY - (r + 0.5) * grid.res, v, KEEP);
          }
      } else if (!full) collect(grid, [c0, r0, c1, r1], () => threshold ?? 0);
    },
    /** @returns {{points: object, cover: object, facts: object}} */
    finish(onProgress = () => {}) {
      if (count < 3) throw fail('no-data');
      if (select === 'all') return { points: selection.finish(), cover, facts: { cells: count, range, removed } };
      if (select === 'tolerance') {
        const wanted = tolerance ?? Math.max(0.01, (range[1] - range[0]) / 100);
        const { points, error } = greedyPoints({ ...whole, values: full }, { tolerance: wanted, maxPoints, onProgress });
        return { points, cover, facts: { cells: count, tolerance: wanted, error, range, removed } };
      }
      let used = threshold ?? 0;
      if (full) used = collect({ ...whole, values: full }, [0, 0, whole.width, whole.height], (deviation) => threshold ?? rankLimit(deviation, Math.max(3, Math.round(AUTO_SHARE * count))));
      const { cut, ...points } = selection.finish();
      const facts = { cells: count, threshold: Math.max(used, cut), capped: cut > used, range, removed, important: points.x.length };
      if (!(tolerance > 0)) return { points, cover, facts };
      const more = greedyPoints({ ...whole, values: full }, { tolerance, maxPoints, onProgress, seeds: points });
      return { points: more.points, cover, facts: { ...facts, tolerance, error: more.error } };
    },
    /** Das Gitter für `compare`; null, wenn das Raster nicht ganz im Speicher ist. */
    check: full && whole,
    /** Abweichung des TIN bzw. der Werte im Gitter `check` vom Raster an den Zellmitten, oder null. */
    compare({ tin = null, values = tin && full && rasterizeTin(tin, whole) }, factorZ = 1) {
      if (!full || !values) return null;
      let [n, square, most] = [0, 0, 0];
      for (let i = 0; i < full.length; i += 1) {
        const d = Math.abs(values[i] / factorZ - full[i]);
        if (d !== d) continue;
        n += 1;
        square += d * d;
        if (d > most) most = d;
      }
      return n ? { rmse: Math.sqrt(square / n), max: most, cells: n } : null;
    },
  };
}

/**
 * Ausreisser eines Rasters: Zellen, die um mehr als `limit` vom Median ihrer acht
 * Nachbarn abweichen (mindestens drei), bekommen diesen Median.
 * @returns {{values: Float32Array, removed: number}} `removed`: ihre Zahl im Ausschnitt [c0, r0, c1, r1)
 */
export function despike({ width, height, values }, limit, [c0, r0, c1, r1]) {
  const out = values.slice();
  const near = [];
  let removed = 0;
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      const i = row * width + col;
      const z = values[i];
      if (z !== z) continue;
      near.length = 0;
      let close = 0;
      for (let r = Math.max(0, row - 1); r <= Math.min(height - 1, row + 1); r += 1)
        for (let c = Math.max(0, col - 1); c <= Math.min(width - 1, col + 1); c += 1) {
          const v = values[r * width + c];
          if (v !== v || (r === row && c === col)) continue;
          near.push(v);
          if (Math.abs(v - z) <= limit) close += 1;
        }
      // Ist die Mehrheit nah, ist es auch der Median: das Sortieren entfällt.
      if (near.length < 3 || close * 2 > near.length) continue;
      near.sort((a, b) => a - b);
      const m = near.length >> 1;
      const median = near.length % 2 ? near[m] : (near[m - 1] + near[m]) / 2;
      if (Math.abs(z - median) <= limit) continue;
      out[i] = median;
      if (row >= r0 && row < r1 && col >= c0 && col < c1) removed += 1;
    }
  return { values: out, removed };
}

/**
 * Zellen wählen, bis jede höchstens `tolerance` neben dem TIN liegt oder `maxPoints`
 * erreicht ist: je Runde in jedem Dreieck die Zelle mit der grössten Abweichung.
 * `seeds`: schon gewählte Zellen (Lagen in m); sonst Rand und ein weites Gitter.
 * @returns {{points: {x, y, z}, error: number}} `error`: verbleibende grösste Abweichung (m)
 */
export function greedyPoints({ width, height, values, originX, originY, res }, { tolerance, maxPoints, seeds = null, onProgress = () => {} }) {
  const has = (c, r) => c >= 0 && r >= 0 && c < width && r < height && values[r * width + c] === values[r * width + c];
  // Schlüssel in der Reihenfolge der Triangulation: nach x, dann y (nach Norden).
  const keyOf = (col, row) => col * height + (height - 1 - row);
  let keys = seeds ? Array.from(seeds.x, (x, i) => keyOf(Math.floor((x - originX) / res), Math.floor((originY - seeds.y[i]) / res))) : [];
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 200)));
  for (let row = 0; row < height && !seeds; row += 1)
    for (let col = 0; col < width; col += 1) if (has(col, row) && ((row % step === 0 && col % step === 0) || onOutline(has, col, row))) keys.push(keyOf(col, row));
  if (keys.length > maxPoints) keys = keys.filter((_, i) => i % Math.ceil(keys.length / maxPoints) === 0);
  let error = 0;
  for (let round = 0; ; round += 1) {
    const sorted = Float64Array.from(keys).sort();
    const x = sorted.map((k) => Math.floor(k / height));
    const y = sorted.map((k) => k % height);
    const z = sorted.map((k, i) => values[(height - 1 - y[i]) * width + x[i]]);
    const done = () => ({ points: { x: x.map((v) => originX + (v + 0.5) * res), y: y.map((v) => originY - (height - 1 - v + 0.5) * res), z }, error });
    const { triangles } = delaunay(x, y);
    const found = [];
    error = 0;
    for (let i = 0; i < triangles.length; i += 3) {
      const [a, b, c] = [triangles[i], triangles[i + 1], triangles[i + 2]];
      const [ax, ay, bx, by, cx, cy] = [x[a], y[a], x[b], y[b], x[c], y[c]];
      const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const gx = ((z[b] - z[a]) * (cy - ay) - (z[c] - z[a]) * (by - ay)) / det;
      const gy = ((z[c] - z[a]) * (bx - ax) - (z[b] - z[a]) * (cx - ax)) / det;
      let [worst, at] = [0, -1];
      const [y0, y1] = [Math.min(ay, by, cy), Math.max(ay, by, cy)];
      for (let py = y0; py <= y1; py += 1) {
        // Bereich der Zeile zwischen den drei Seiten.
        let [from, to] = [Math.min(ax, bx, cx), Math.max(ax, bx, cx)];
        for (let e = 0; e < 3; e += 1) {
          const [px, qy, rx, ry] = e === 0 ? [ax, ay, bx, by] : e === 1 ? [bx, by, cx, cy] : [cx, cy, ax, ay];
          const dy = ry - qy;
          if (dy === 0) continue;
          const cross = px + ((rx - px) * (py - qy)) / dy;
          // Links der Kante liegt das Dreieck.
          if (dy > 0) to = Math.min(to, Math.floor(cross + 1e-9));
          else from = Math.max(from, Math.ceil(cross - 1e-9));
        }
        const line = (height - 1 - py) * width;
        const base = z[a] + gy * (py - ay) - gx * ax;
        for (let px = from; px <= to; px += 1) {
          const d = Math.abs(values[line + px] - base - gx * px);
          if (d > worst) [worst, at] = [d, px * height + py];
        }
      }
      if (worst > error) error = worst;
      if (worst > tolerance) found.push([worst, at]);
    }
    onProgress(1 - 0.85 ** (round + 1));
    if (!found.length || round === ROUNDS || keys.length >= maxPoints) return done();
    if (keys.length + found.length > maxPoints) {
      found.sort((p, q) => q[0] - p[0]);
      found.length = maxPoints - keys.length;
    }
    // Eine Zelle auf einer gemeinsamen Kante kann in beiden Dreiecken die schlechteste sein.
    keys = [...new Set([...keys, ...found.map(([, at]) => at)])];
  }
}
