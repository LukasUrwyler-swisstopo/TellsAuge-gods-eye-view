/**
 * @file Zuschnitt eines Rasters an einem Perimeter und auf einen gültigen
 * Wertebereich. Ohne weitere Abhängigkeiten, damit auch Worker ihn nutzen.
 * @module gisTools/ringMask
 */

/** Werte ausserhalb des gültigen Bereichs bzw. des Perimeters werden NoData. */
export function maskGrid(grid, { valid = null, maskRing = null }) {
  const { values, width, height, originX, originY, res } = grid;
  if (valid) for (let i = 0; i < values.length; i += 1) if (values[i] < valid[0] || values[i] > valid[1]) values[i] = Number.NaN;
  if (maskRing)
    for (let row = 0; row < height; row += 1) {
      const inside = rowMask(maskRing, originY - (row + 0.5) * res);
      for (let col = 0; col < width; col += 1) if (!inside(originX + (col + 0.5) * res)) values[row * width + col] = Number.NaN;
    }
  return grid;
}

/** Ob x auf der Zeile y im Ring liegt (Schnittpunkte einmal je Zeile). */
export function rowMask(ring, y) {
  const cuts = [];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y) cuts.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
  }
  cuts.sort((a, b) => a - b);
  return (x) => {
    let n = 0;
    while (n < cuts.length && cuts[n] <= x) n += 1;
    return n % 2 === 1;
  };
}
