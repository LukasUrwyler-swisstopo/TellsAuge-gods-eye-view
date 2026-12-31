/**
 * @file Kleine Rechnungen auf Rastern im Speicher ({originX, originY, width,
 * height, res, values}; Ursprung oben links, NaN = NoData).
 * @module change/gridMath
 */

/** Bilinear an einer Koordinate; NaN, sobald ein beteiligter Nachbar fehlt. */
export function sampleGrid({ originX, originY, width, height, res, values }, x, y) {
  const c = (x - originX) / res - 0.5;
  const r = (originY - y) / res - 0.5;
  let c0 = Math.floor(c);
  let r0 = Math.floor(r);
  const fx = c - c0;
  const fy = r - r0;
  // Genau auf der Zellmitte (auch auf dem Rand) braucht es keinen Nachbarn.
  const c1 = fx > 1e-9 ? c0 + 1 : c0;
  const r1 = fy > 1e-9 ? r0 + 1 : r0;
  if (c0 === -1 && fx > 1 - 1e-9) c0 = 0;
  if (r0 === -1 && fy > 1 - 1e-9) r0 = 0;
  if (c0 < 0 || r0 < 0 || c1 >= width || r1 >= height) return Number.NaN;
  const [a, b] = [values[r0 * width + c0], values[r0 * width + c1]];
  const [d, e] = [values[r1 * width + c0], values[r1 * width + c1]];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy;
}

/** Neigung (Grad) je Zelle nach Horn (1981); am Rand gilt der eigene Wert für fehlende Nachbarn. */
export function slopeGrid({ width, height, res, values }) {
  const out = new Float32Array(width * height).fill(Number.NaN);
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      const z = values[row * width + col];
      if (z !== z) continue;
      const at = (dc, dr) => {
        const [c, r] = [col + dc, row + dr];
        const v = c < 0 || r < 0 || c >= width || r >= height ? z : values[r * width + c];
        return v === v ? v : z;
      };
      const [a, b, c, d, f, g, h, i] = [at(-1, -1), at(0, -1), at(1, -1), at(-1, 0), at(1, 0), at(-1, 1), at(0, 1), at(1, 1)];
      out[row * width + col] = (Math.atan(Math.hypot(c + 2 * f + i - a - 2 * d - g, g + 2 * h + i - a - 2 * b - c) / (8 * res)) * 180) / Math.PI;
    }
  return out;
}

/**
 * Lücken glatt füllen: grob nach fein (Mittel der bekannten Zellen je Stufe),
 * dann je Stufe geglättet (Laplace). Bekannte Zellen bleiben unverändert.
 * @returns {number} gefüllte Zellen
 */
export function fillSmooth({ values, width, height }, rounds = 30) {
  const missing = [];
  for (let i = 0; i < values.length; i += 1) if (values[i] !== values[i]) missing.push(i);
  if (!missing.length || missing.length === values.length) return 0;
  if (width > 1 || height > 1) {
    const w = Math.ceil(width / 2);
    const h = Math.ceil(height / 2);
    const [sum, count] = [new Float64Array(w * h), new Uint32Array(w * h)];
    for (let r = 0; r < height; r += 1)
      for (let c = 0; c < width; c += 1) {
        const v = values[r * width + c];
        if (v !== v) continue;
        sum[(r >> 1) * w + (c >> 1)] += v;
        count[(r >> 1) * w + (c >> 1)] += 1;
      }
    const coarse = { width: w, height: h, values: Float32Array.from(sum, (v, i) => (count[i] ? v / count[i] : Number.NaN)) };
    fillSmooth(coarse, rounds);
    for (const i of missing) {
      const [c, r] = [Math.max(0, Math.min(w - 1, (i % width) / 2 - 0.25)), Math.max(0, Math.min(h - 1, Math.floor(i / width) / 2 - 0.25))];
      const [c0, r0] = [Math.floor(c), Math.floor(r)];
      const [c1, r1] = [Math.min(w - 1, c0 + 1), Math.min(h - 1, r0 + 1)];
      const [fx, fy] = [c - c0, r - r0];
      values[i] = (coarse.values[r0 * w + c0] * (1 - fx) + coarse.values[r0 * w + c1] * fx) * (1 - fy) + (coarse.values[r1 * w + c0] * (1 - fx) + coarse.values[r1 * w + c1] * fx) * fy;
    }
  }
  for (let round = 0; round < rounds; round += 1)
    for (const i of missing) {
      const col = i % width;
      let [sum, n] = [0, 0];
      if (col) [sum, n] = [sum + values[i - 1], n + 1];
      if (col < width - 1) [sum, n] = [sum + values[i + 1], n + 1];
      if (i >= width) [sum, n] = [sum + values[i - width], n + 1];
      if (i + width < values.length) [sum, n] = [sum + values[i + width], n + 1];
      if (n) values[i] = sum / n;
    }
  return missing.length;
}
