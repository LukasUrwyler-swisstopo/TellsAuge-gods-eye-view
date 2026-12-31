/**
 * @file 3D-Kantenmodell (Drahtmodell) aus einem TIN: jede Kante einmal, mit ihrem
 * Knick, also dem Winkel zwischen den beiden angrenzenden Dreiecken. Die
 * Kanten liegen nach dem Knick geordnet, die schärfsten zuerst: "nur Kanten ab
 * 20°" sind so immer die ersten n (wireScene.js), ohne neu zu rechnen.
 * Rein, läuft im Worker (tinSession.js).
 * @module gisTools/wireModel
 */

/** Knick einer Kante am Rand des Netzes: Sie hat nur ein Dreieck und gehört immer zum Modell. */
export const BORDER = 255;

/**
 * @param {import('./tinMesh.js').TinData} tin
 * @returns {{origin: number[], pos: Float32Array, ends: Uint32Array, bend: Uint8Array, boxes: Float32Array}}
 *   `pos` Abstände der Knoten vom Ursprung (m), `ends` zwei Knoten je Kante, `bend` Grad
 */
export function edgesOfTin({ ox, oy, unit, x, y, z, tri, nbr, inside }) {
  const faces = inside.length;
  // Flächennormalen (nach oben, Länge 1).
  const normals = new Float32Array(faces * 3);
  for (let f = 0; f < faces; f += 1) {
    if (!inside[f]) continue;
    const [a, b, c] = [tri[f * 3], tri[f * 3 + 1], tri[f * 3 + 2]];
    const [ux, uy, uz] = [(x[b] - x[a]) / unit, (y[b] - y[a]) / unit, z[b] - z[a]];
    const [vx, vy, vz] = [(x[c] - x[a]) / unit, (y[c] - y[a]) / unit, z[c] - z[a]];
    const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(nx, ny, nz) || 1;
    normals.set([nx / length, ny / length, nz / length], f * 3);
  }
  const list = [];
  const counts = new Uint32Array(256);
  for (let f = 0; f < faces; f += 1) {
    if (!inside[f]) continue;
    for (let k = 0; k < 3; k += 1) {
      const g = nbr[f * 3 + k];
      const other = g >= 0 && inside[g] === 1;
      // Innere Kanten kommen zweimal vor: Es zählt das Dreieck mit der kleineren Nummer.
      if (other && g < f) continue;
      let bend = BORDER;
      if (other) {
        const dot = normals[f * 3] * normals[g * 3] + normals[f * 3 + 1] * normals[g * 3 + 1] + normals[f * 3 + 2] * normals[g * 3 + 2];
        bend = Math.round((Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI);
      }
      list.push(tri[f * 3 + k], tri[f * 3 + (k === 2 ? 0 : k + 1)], bend);
      counts[bend] += 1;
    }
  }
  const total = list.length / 3;
  // Schärfste zuerst (Zählsortieren).
  const at = new Uint32Array(256);
  for (let value = 254; value >= 0; value -= 1) at[value] = at[value + 1] + counts[value + 1];
  const used = new Int32Array(x.length).fill(-1);
  const ends = new Uint32Array(total * 2);
  const bend = new Uint8Array(total);
  const nodes = [];
  for (let e = 0; e < list.length; e += 3) {
    const slot = at[list[e + 2]]++;
    bend[slot] = list[e + 2];
    for (let side = 0; side < 2; side += 1) {
      const node = list[e + side];
      if (used[node] < 0) used[node] = nodes.push(node) - 1;
      ends[slot * 2 + side] = used[node];
    }
  }
  let [x0, y0, z0, x1, y1, z1] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const node of nodes) {
    x0 = Math.min(x0, x[node]);
    x1 = Math.max(x1, x[node]);
    y0 = Math.min(y0, y[node]);
    y1 = Math.max(y1, y[node]);
    z0 = Math.min(z0, z[node]);
    z1 = Math.max(z1, z[node]);
  }
  const origin = nodes.length ? [Math.round(ox + (x0 + x1) / 2 / unit), Math.round(oy + (y0 + y1) / 2 / unit), Math.round((z0 + z1) / 2)] : [ox, oy, 0];
  const pos = new Float32Array(nodes.length * 3);
  nodes.forEach((node, i) => pos.set([ox + x[node] / unit - origin[0], oy + y[node] / unit - origin[1], z[node] - origin[2]], i * 3));
  const boxes = new Float32Array([ox + x0 / unit - origin[0], oy + y0 / unit - origin[1], z0 - origin[2], ox + x1 / unit - origin[0], oy + y1 / unit - origin[1], z1 - origin[2]]);
  return { origin, pos, ends, bend, boxes };
}

/** Zahl der Kanten mit einem Knick von mindestens `least` Grad (dazu der Rand). */
export function sharpEdges({ bend }, least) {
  let [low, high] = [0, bend.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    if (bend[mid] >= least) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Prüft ein Drahtmodell aus einer Projektdatei. */
export function checkWire(model) {
  const [nodes, edges] = [(model?.pos?.length ?? 0) / 3, model?.bend?.length ?? 0];
  const good = Number.isInteger(nodes) && nodes > 1 && edges > 0 && model.ends?.length === 2 * edges && model.boxes?.length === 6 && model.origin?.length === 3 && model.origin.every(Number.isFinite);
  if (!good || model.ends.some((node) => node >= nodes) || model.bend.some((value, i) => i && value > model.bend[i - 1])) throw new Error('wire');
  return model;
}
