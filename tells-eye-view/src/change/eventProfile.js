import { sampleGrid } from './gridMath.js';

/**
 * @file Profile für das Ereignisdossier: die Längsachse einer Höhenänderung und
 * Höhen entlang einer Linie. Reine Funktionen auf Rastern {originX, originY,
 * width, height, res, values}.
 * @module change/eventProfile
 */

/**
 * Die Längsachse der Änderung: Hauptachse (Hauptkomponente) der Zellen über
 * `lod`, auf beiden Seiten um 10 % verlängert, von der höheren Seite her.
 * Null, wenn sich zu wenig geändert hat.
 * @returns {number[][]|null} zwei Punkte
 */
export function changeAxis(dh, lod) {
  const { width, height, res, originX, originY, values } = dh;
  let [n, mx, my] = [0, 0, 0];
  const each = (visit) => {
    for (let row = 0; row < height; row += 1)
      for (let col = 0; col < width; col += 1) {
        const v = values[row * width + col];
        if (Math.abs(v) > lod) visit(originX + (col + 0.5) * res, originY - (row + 0.5) * res);
      }
  };
  each((x, y) => {
    n += 1;
    mx += x - originX;
    my += y - originY;
  });
  if (n < 10) return null;
  mx = originX + mx / n;
  my = originY + my / n;
  let [xx, xy, yy] = [0, 0, 0];
  each((x, y) => {
    xx += (x - mx) ** 2;
    xy += (x - mx) * (y - my);
    yy += (y - my) ** 2;
  });
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  const [ux, uy] = [Math.cos(angle), Math.sin(angle)];
  // Verteilung entlang der Achse; einzelne Zellen am Rand sollen sie nicht dehnen.
  const bins = new Uint32Array(2001);
  const reach = Math.hypot(width, height) * res;
  each((x, y) => (bins[1000 + Math.round((((x - mx) * ux + (y - my) * uy) / reach) * 1000)] += 1));
  const quantile = (share) => {
    let sum = 0;
    for (let i = 0; i < bins.length; i += 1) if ((sum += bins[i]) >= share * n) return ((i - 1000) / 1000) * reach;
    return 0;
  };
  const [from, to] = [quantile(0.005), quantile(0.995)];
  const pad = 0.1 * (to - from);
  if (to - from < 3 * res) return null;
  return [from - pad, to + pad].map((s) => [mx + s * ux, my + s * uy]);
}

/**
 * Höhen mehrerer Raster entlang einer Linie, beginnend am höheren Ende.
 * @param {number[][]} path
 * @param {object[]} grids das ältere, dann das neuere
 */
export function lineProfile(path, grids, { count = 400 } = {}) {
  const parts = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i][0], p[1] - path[i][1]));
  const length = parts.reduce((sum, v) => sum + v, 0);
  if (!(length > 0)) return null;
  const at = (s) => {
    let [i, rest] = [0, s];
    while (i < parts.length - 1 && rest > parts[i]) rest -= parts[i++];
    const share = parts[i] ? Math.min(1, rest / parts[i]) : 0;
    return [0, 1].map((k) => path[i][k] + share * (path[i + 1][k] - path[i][k]));
  };
  const steps = Array.from({ length: count + 1 }, (_, i) => (i / count) * length);
  const heights = grids.map((grid) => steps.map((s) => sampleGrid(grid, ...at(s))));
  const known = heights[0].filter(Number.isFinite);
  if (known.length < 2) return null;
  if (known[0] < known.at(-1)) heights.forEach((list) => list.reverse());
  return {
    length,
    heights,
    points: (k) => steps.map((x, i) => ({ x, y: heights[k][i] })),
    /** Höhenänderung, der Versatz des stabilen Geländes abgezogen. */
    change: (offset = 0) => steps.map((x, i) => ({ x, y: heights[1][i] - heights[0][i] - offset })),
  };
}
