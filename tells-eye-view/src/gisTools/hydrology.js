/**
 * @file Fliesswege und Einzugsgebiete aus einem Höhenraster:
 * 1. Senken füllen (Barnes, R., Lehman, C. & Mulla, D. 2014: Priority-flood,
 *    Computers & Geosciences 62, 117–127), dabei gleich die Fliessrichtung:
 *    Jede Zelle entwässert in die Richtung, aus der die Flutung sie erreicht,
 *    ausserhalb von Senken in den steilsten der acht Nachbarn (D8, O'Callaghan & Mark 1984).
 * 2. Einzugsgebiet je Zelle durch Aufsummieren von oben nach unten.
 * 3. Bäche ab einer Mindestfläche, mit Ordnung nach Strahler (1957).
 * Rein, läuft im Worker (calc.worker.js).
 * @module gisTools/hydrology
 */

/** Nachbarn im Uhrzeigersinn ab Ost: Spalte, Zeile, Abstand. */
const DC = [1, 1, 0, -1, -1, -1, 0, 1];
const DR = [0, 1, 1, 1, 0, -1, -1, -1];
const LENGTH = DC.map((c, i) => Math.hypot(c, DR[i]));
/** Kein Abfluss: Rand des Rasters. */
const OUT = 255;
const NONE = 254;

/** Warteschlange nach Höhe (binärer Heap); gleiche Höhen in der Folge des Eintreffens. */
function createHeap(capacity) {
  let heights = new Float64Array(capacity);
  let serials = new Float64Array(capacity);
  let cells = new Int32Array(capacity);
  let [size, serial] = [0, 0];
  const less = (a, b) => heights[a] < heights[b] || (heights[a] === heights[b] && serials[a] < serials[b]);
  const swap = (a, b) => {
    for (const list of [heights, serials, cells]) {
      const v = list[a];
      list[a] = list[b];
      list[b] = v;
    }
  };
  return {
    get size() {
      return size;
    },
    push(cell, height) {
      if (size === heights.length) {
        const grow = (list) => {
          const next = new list.constructor(size * 2);
          next.set(list);
          return next;
        };
        [heights, serials, cells] = [grow(heights), grow(serials), grow(cells)];
      }
      heights[size] = height;
      serials[size] = serial++;
      cells[size] = cell;
      let i = size++;
      while (i) {
        const up = (i - 1) >> 1;
        if (!less(i, up)) break;
        swap(i, up);
        i = up;
      }
    },
    pop() {
      const cell = cells[0];
      size -= 1;
      swap(0, size);
      let i = 0;
      for (;;) {
        const left = 2 * i + 1;
        if (left >= size) break;
        const small = left + 1 < size && less(left + 1, left) ? left + 1 : left;
        if (!less(small, i)) break;
        swap(i, small);
        i = small;
      }
      return cell;
    },
  };
}

/**
 * Gefülltes Gelände, Fliessrichtung und Zahl der entwässernden Zellen.
 * @param {{values: Float32Array, width: number, height: number}} grid
 * @returns {{filled: Float32Array, direction: Uint8Array, cells: Float64Array, order: Int32Array, sinks: number, deepest: number}}
 *   `cells`: Zellen, die hier durchfliessen, mit sich selbst; `order`: von unten nach oben
 */
export function flow({ values, width, height }, { onProgress = () => {} } = {}) {
  const n = values.length;
  const filled = new Float32Array(n).fill(Number.NaN);
  const direction = new Uint8Array(n).fill(NONE);
  const done = new Uint8Array(n);
  const order = new Int32Array(n);
  const heap = createHeap(4 * (width + height) + 1024);
  const inside = (c, r) => c >= 0 && r >= 0 && c < width && r < height && values[r * width + c] === values[r * width + c];
  let total = 0;
  for (let r = 0; r < height; r += 1)
    for (let c = 0; c < width; c += 1) {
      const i = r * width + c;
      if (values[i] !== values[i]) continue;
      total += 1;
      let edge = false;
      for (let d = 0; d < 8 && !edge; d += 1) edge = !inside(c + DC[d], r + DR[d]);
      if (!edge) continue;
      done[i] = 1;
      filled[i] = values[i];
      direction[i] = OUT;
      heap.push(i, values[i]);
    }
  let [at, sinks, deepest] = [0, 0, 0];
  while (heap.size) {
    const i = heap.pop();
    order[at++] = i;
    if (at % 200_000 === 0) onProgress((0.8 * at) / total);
    const c = i % width;
    const r = (i - c) / width;
    for (let d = 0; d < 8; d += 1) {
      const [nc, nr] = [c + DC[d], r + DR[d]];
      if (nc < 0 || nr < 0 || nc >= width || nr >= height) continue;
      const j = nr * width + nc;
      if (done[j] || values[j] !== values[j]) continue;
      done[j] = 1;
      filled[j] = Math.max(values[j], filled[i]);
      if (filled[j] > values[j]) {
        sinks += 1;
        deepest = Math.max(deepest, filled[j] - values[j]);
      }
      // Zurück in die Zelle, aus der die Flutung kam: So entsteht nie ein Kreis.
      direction[j] = (d + 4) % 8;
      heap.push(j, filled[j]);
    }
  }
  // Ausserhalb von Senken und Ebenen: der steilste Nachbar.
  for (let k = 0; k < at; k += 1) {
    const i = order[k];
    if (direction[i] === OUT) continue;
    const c = i % width;
    const r = (i - c) / width;
    let [steepest, best] = [0, -1];
    for (let d = 0; d < 8; d += 1) {
      const [nc, nr] = [c + DC[d], r + DR[d]];
      if (nc < 0 || nr < 0 || nc >= width || nr >= height) continue;
      const fall = (filled[i] - filled[nr * width + nc]) / LENGTH[d];
      if (fall > steepest) [steepest, best] = [fall, d];
    }
    if (best >= 0) direction[i] = best;
  }
  const cells = new Float64Array(n);
  // Von oben nach unten: Jeder Abfluss liegt in der Folge vor seiner Quelle (gleich hoch nur in Ebenen).
  for (let k = at - 1; k >= 0; k -= 1) {
    const i = order[k];
    cells[i] += 1;
    const d = direction[i];
    if (d < 8) cells[i + DR[d] * width + DC[d]] += cells[i];
  }
  onProgress(1);
  return { filled, direction, cells, order: order.subarray(0, at), sinks, deepest };
}

/** Zelle, in die `i` entwässert, oder −1. */
export const downstream = (direction, width, i) => (direction[i] < 8 ? i + DR[direction[i]] * width + DC[direction[i]] : -1);

/**
 * Bäche: Abschnitte zwischen Quelle, Zusammenfluss und Rand, mit Strahler-Ordnung.
 * @param {number} least Zellen, ab denen es ein Bach ist
 * @returns {{path: Int32Array, order: number, cells: number}[]} `path`: Zellen in Fliessrichtung, mit der ersten des nächsten Abschnitts
 */
export function streams({ direction, cells, order }, width, least) {
  const rank = new Uint8Array(direction.length);
  const inflows = new Uint8Array(direction.length);
  const same = new Uint8Array(direction.length);
  for (let k = order.length - 1; k >= 0; k -= 1) {
    const i = order[k];
    if (cells[i] < least) continue;
    if (!rank[i]) rank[i] = 1;
    // Zwei Zuflüsse gleicher Ordnung ergeben die nächsthöhere.
    else if (same[i] > 1) rank[i] += 1;
    const j = downstream(direction, width, i);
    if (j < 0) continue;
    inflows[j] += 1;
    if (rank[i] > rank[j]) [rank[j], same[j]] = [rank[i], 1];
    else if (rank[i] === rank[j]) same[j] += 1;
  }
  const out = [];
  for (let k = order.length - 1; k >= 0; k -= 1) {
    const start = order[k];
    if (cells[start] < least || inflows[start] === 1) continue;
    const path = [start];
    let i = start;
    for (;;) {
      const j = downstream(direction, width, i);
      if (j < 0) break;
      path.push(j);
      i = j;
      if (inflows[j] > 1) break;
    }
    if (path.length > 1) out.push({ path: Int32Array.from(path), order: rank[start], cells: cells[path.at(-2)] });
  }
  return out;
}

/** Den Auslass auf die Zelle mit dem grössten Einzugsgebiet im Umkreis (Zellen) legen. */
export function snapOutlet({ cells }, width, height, col, row, radius) {
  let [best, most] = [-1, 0];
  const reach = Math.ceil(radius);
  for (let r = Math.max(0, row - reach); r <= Math.min(height - 1, row + reach); r += 1)
    for (let c = Math.max(0, col - reach); c <= Math.min(width - 1, col + reach); c += 1)
      if (Math.hypot(c - col, r - row) <= radius && cells[r * width + c] > most) [best, most] = [r * width + c, cells[r * width + c]];
  return best;
}

/** Alle Zellen, die durch `outlet` entwässern (1 = im Einzugsgebiet). `atEdge`: Es reicht bis an den Rand der Daten, ist also zu klein. */
export function catchment({ direction, order }, width, outlet) {
  const inside = new Uint8Array(direction.length);
  inside[outlet] = 1;
  let [count, atEdge] = [1, false];
  for (const i of order) {
    if (inside[i]) continue;
    const j = downstream(direction, width, i);
    if (j < 0 || !inside[j]) continue;
    inside[i] = 1;
    count += 1;
  }
  const height = direction.length / width;
  for (let i = 0; i < inside.length && !atEdge; i += 1) {
    if (!inside[i] || i === outlet) continue;
    const c = i % width;
    const r = (i - c) / width;
    for (let d = 0; d < 8; d += 1) {
      const [nc, nr] = [c + DC[d], r + DR[d]];
      if (nc < 0 || nr < 0 || nc >= width || nr >= height || direction[nr * width + nc] === NONE) atEdge = true;
    }
  }
  return { inside, count, atEdge };
}
