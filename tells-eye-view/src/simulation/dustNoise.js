import { randomOf } from './slideMotion.js';

/**
 * @file Räumliches Wirbelmuster für die Staubwolke des Bergsturzes
 * (slideScene.js): ein Würfel, der sich in alle Richtungen nahtlos wiederholt.
 * Rot: Quellköpfe (Zellrauschen nach Worley 1996, umgekehrt), Grün, Blau und
 * Alpha: drei unabhängige weiche Rauschen für Schwaden und Verwirbelung.
 * @module simulation/dustNoise
 */

/** Weiches Rauschen mit `cells` Zellen je Seite, wird zu `out` addiert. */
function addSoft(out, side, cells, weight, random) {
  const grid = Float32Array.from({ length: cells ** 3 }, random);
  // Stützstelle, nächste und Übergang je Achse: für alle drei gleich.
  const steps = Array.from({ length: side }, (_, i) => {
    const at = ((i + 0.5) / side) * cells;
    const low = Math.floor(at);
    const f = at - low;
    return [low, (low + 1) % cells, f * f * (3 - 2 * f)];
  });
  const line = new Float32Array(cells);
  let o = 0;
  for (const [z0, z1, w] of steps)
    for (const [y0, y1, v] of steps) {
      // Zuerst quer mitteln, dann entlang der Zeile: ein Bruchteil der Rechnungen.
      for (let x = 0; x < cells; x += 1) line[x] = (grid[(z0 * cells + y0) * cells + x] * (1 - v) + grid[(z0 * cells + y1) * cells + x] * v) * (1 - w) + (grid[(z1 * cells + y0) * cells + x] * (1 - v) + grid[(z1 * cells + y1) * cells + x] * v) * w;
      for (let x = 0; x < side; x += 1) {
        const step = steps[x];
        out[o] += weight * (line[step[0]] * (1 - step[2]) + line[step[1]] * step[2]);
        o += 1;
      }
    }
}

/** Zellrauschen: 1 in der Mitte einer Zelle, gegen den Rand abnehmend. */
function addCells(out, side, cells, weight, random) {
  const points = Float32Array.from({ length: cells ** 3 * 3 }, random);
  const wrap = (i) => (i + cells) % cells;
  const size = cells / side;
  // Je Zelle die 27 Nachbarpunkte einmal sammeln, dann alle Bildpunkte darin.
  const near = new Float32Array(81);
  for (let cz = 0; cz < cells; cz += 1)
    for (let cy = 0; cy < cells; cy += 1)
      for (let cx = 0; cx < cells; cx += 1) {
        let n = 0;
        for (let dz = -1; dz <= 1; dz += 1)
          for (let dy = -1; dy <= 1; dy += 1)
            for (let dx = -1; dx <= 1; dx += 1) {
              const p = ((wrap(cz + dz) * cells + wrap(cy + dy)) * cells + wrap(cx + dx)) * 3;
              near[n] = cx + dx + points[p];
              near[n + 1] = cy + dy + points[p + 1];
              near[n + 2] = cz + dz + points[p + 2];
              n += 3;
            }
        const range = (c) => [Math.ceil(c / size - 0.5), Math.min(side, Math.ceil((c + 1) / size - 0.5))];
        const [[x0, x1], [y0, y1], [z0, z1]] = [range(cx), range(cy), range(cz)];
        for (let z = z0; z < z1; z += 1)
          for (let y = y0; y < y1; y += 1)
            for (let x = x0; x < x1; x += 1) {
              let least = 1;
              for (let i = 0; i < 81; i += 3) {
                const dx = near[i] - (x + 0.5) * size;
                const dy = near[i + 1] - (y + 0.5) * size;
                const dz = near[i + 2] - (z + 0.5) * size;
                const d = dx * dx + dy * dy + dz * dz;
                if (d < least) least = d;
              }
              out[(z * side + y) * side + x] += weight * (1 - least);
            }
      }
}

let kept = null;

/** Das Muster als RGBA-Bytes, `side`³ Bildpunkte; jeder Kanal nutzt 0 … 255 aus. */
export function dustNoise(side = 64) {
  if (kept?.side === side) return kept.data;
  const data = new Uint8Array(side ** 3 * 4);
  for (let channel = 0; channel < 4; channel += 1) {
    const random = randomOf(23 + channel);
    const values = new Float32Array(side ** 3);
    if (channel === 0) for (const [cells, weight] of [[4, 0.58], [9, 0.28], [18, 0.14]]) addCells(values, side, cells, weight, random);
    else for (const [cells, weight] of [[4, 0.5], [8, 0.27], [16, 0.15], [32, 0.08]]) addSoft(values, side, cells, weight, random);
    let [low, high] = [Infinity, -Infinity];
    for (const value of values) {
      if (value < low) low = value;
      if (value > high) high = value;
    }
    for (let i = 0; i < values.length; i += 1) data[i * 4 + channel] = Math.round((255 * (values[i] - low)) / (high - low));
  }
  kept = { side, data };
  return data;
}
