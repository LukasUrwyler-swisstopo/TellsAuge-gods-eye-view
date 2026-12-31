/**
 * @file Rechenkern des Data Cube (x, y, z, t): Raster desselben Gebiets zu
 * mehreren Zeitpunkten auf einem gemeinsamen Gitter, z = Höhe oder Bildindex.
 * Reine Funktionen ohne Browser; gerechnet wird im Worker (cube.worker.js).
 *
 * Methoden: Trend je Zelle nach Theil (1950) und Sen (1968), Signifikanz nach
 * Mann (1945) und Kendall (1975), bis 10 Zeitpunkte exakt; viele Tests
 * zugleich nach Benjamini & Hochberg (1995), für Raster empfohlen von Wilks
 * (2016). Nachweisgrenze nach Brasington et al. (2003), Lane et al. (2003);
 * Lagekorrektur nach Nuth & Kääb (2011); Streuung als NMAD (Höhle & Höhle
 * 2009); Unsicherheit eines Gebietsmittels nach Rolstad et al. (2009).
 * @module dataCube/cubeModel
 */

const DAY = 86_400_000;
/** 95 % einer Normalverteilung liegen innerhalb ± Z95 Standardabweichungen. */
export const Z95 = 1.96;
/** Bis zu so vielen Zeitpunkten gilt die exakte Verteilung von Kendalls S. */
const EXACT_N = 10;

/** Zeitpunkt (ms, UTC) als Jahr mit Dezimalen. */
export function yearOf(ms) {
  const year = new Date(ms).getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  return year + (ms - start) / (Date.UTC(year + 1, 0, 1) - start);
}
export const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * Assets zu Zeitpunkten zusammenfassen: gleicher Tag oder gleiches Jahr ist
 * ein Zeitpunkt (Mosaik, das erste Asset mit Daten gilt).
 * @param {Array<{id: string, time: number, yearOnly?: boolean}>} items
 * @param {'date'|'year'} merge
 * @returns {Array<{time: number, year: number, label: string, items: object[]}>} nach der Zeit
 */
export function buildEpochs(items, merge = 'date') {
  const groups = new Map();
  for (const item of items) {
    const key = merge === 'year' || item.yearOnly ? isoDate(item.time).slice(0, 4) : isoDate(item.time);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups]
    .map(([label, list]) => {
      const time = list.reduce((sum, item) => sum + item.time, 0) / list.length;
      return { time, year: yearOf(time), label, items: list };
    })
    .sort((a, b) => a.time - b.time || a.label.localeCompare(b.label));
}

/** Grösster Abstand der Jahreszeit zwischen zwei Zeitpunkten in Tagen (0 … 183); Jahre ohne Datum zählen nicht. */
export function seasonSpread(epochs) {
  const days = epochs.filter((epoch) => !(epoch.items ?? []).some((item) => item.yearOnly)).map((epoch) => Math.round((epoch.time - Date.UTC(new Date(epoch.time).getUTCFullYear(), 0, 1)) / DAY));
  let most = 0;
  for (const a of days) for (const b of days) most = Math.max(most, Math.min(Math.abs(a - b), 365 - Math.abs(a - b)));
  return most;
}

// ── Trend und Signifikanz ───────────────────────────────────────────────────

const exactTables = new Map();
/** P(|S| ≥ s) für n unabhängige Werte ohne Bindungen (Kendall 1975), Index s. */
function exactTable(n) {
  let table = exactTables.get(n);
  if (table) return table;
  // Zahl der Permutationen mit k Fehlständen: Produkt der Polynome 1 + x + … + x^(i−1).
  let counts = [1];
  for (let i = 2; i <= n; i += 1) {
    const next = new Array(counts.length + i - 1).fill(0);
    counts.forEach((value, k) => {
      for (let j = 0; j < i; j += 1) next[k + j] += value;
    });
    counts = next;
  }
  const pairs = (n * (n - 1)) / 2;
  const total = counts.reduce((sum, value) => sum + value, 0);
  table = new Float64Array(pairs + 1);
  counts.forEach((value, k) => {
    const s = Math.abs(pairs - 2 * k);
    for (let j = 0; j <= s; j += 1) table[j] += value / total;
  });
  exactTables.set(n, table);
  return table;
}

/** Obere Hälfte der Standardnormalverteilung (Abramowitz & Stegun 7.1.26). */
function upperTail(z) {
  const t = 1 / (1 + (0.3275911 * z) / Math.SQRT2);
  return (t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-(z * z) / 2)) / 2;
}

/**
 * Mann-Kendall-Test, zweiseitig. Bis 10 Werte ohne Bindungen exakt, sonst
 * Normalnäherung mit Stetigkeits- und Bindungskorrektur.
 * @param {ArrayLike<number>} values in zeitlicher Reihenfolge
 * @returns {number} p, NaN unter 3 Werten
 */
export function kendallP(values, n = values.length) {
  if (n < 3) return Number.NaN;
  let s = 0;
  let ties = false;
  for (let i = 0; i < n - 1; i += 1)
    for (let j = i + 1; j < n; j += 1) {
      const d = values[j] - values[i];
      if (d > 0) s += 1;
      else if (d < 0) s -= 1;
      else ties = true;
    }
  if (!ties && n <= EXACT_N) return Math.min(1, exactTable(n)[Math.abs(s)]);
  let tieTerm = 0;
  if (ties) {
    const groups = new Map();
    for (let i = 0; i < n; i += 1) groups.set(values[i], (groups.get(values[i]) || 0) + 1);
    for (const g of groups.values()) tieTerm += g * (g - 1) * (2 * g + 5);
  }
  const variance = (n * (n - 1) * (2 * n + 5) - tieTerm) / 18;
  if (!(variance > 0) || s === 0) return 1;
  return Math.min(1, 2 * upperTail((Math.abs(s) - 1) / Math.sqrt(variance)));
}

/** Kleinstes mögliches p bei n Zeitpunkten (4: 0.083, 5: 0.017). */
export const smallestP = (n) => (n < 3 ? 1 : kendallP(Float64Array.from({ length: n }, (_, i) => i)));

const medianOfSorted = (list, n) => (n % 2 ? list[(n - 1) / 2] : (list[n / 2 - 1] + list[n / 2]) / 2);

/** Theil-Sen-Steigung: Median aller paarweisen Steigungen; `work`: Puffer für n(n−1)/2 Werte. */
export function theilSen(years, values, n, work) {
  let m = 0;
  for (let i = 0; i < n - 1; i += 1)
    for (let j = i + 1; j < n; j += 1) {
      const dt = years[j] - years[i];
      if (dt > 0) work[m++] = (values[j] - values[i]) / dt;
    }
  if (!m) return Number.NaN;
  // Wenige Werte: Einfügesortieren im Puffer ist schneller als jedes sort().
  if (m <= 45) insertionSort(work, m);
  else work.subarray(0, m).sort();
  return medianOfSorted(work, m);
}
function insertionSort(list, n) {
  for (let i = 1; i < n; i += 1) {
    const value = list[i];
    let j = i - 1;
    while (j >= 0 && list[j] > value) {
      list[j + 1] = list[j];
      j -= 1;
    }
    list[j + 1] = value;
  }
}

/** Klassen von −log10(p) für die Schwelle über sehr viele Zellen. */
const P_BINS = 12_000;
const P_SCALE = 1000;
const pBin = (p) => Math.min(P_BINS - 1, Math.floor(-Math.log10(Math.max(p, 1e-12)) * P_SCALE));
/**
 * Schwelle nach Benjamini & Hochberg: p ≤ Schwelle gilt als signifikant.
 * @param {Uint32Array|number[]} bins Anzahl Tests je Klasse
 * @returns {number} 0 = nichts ist signifikant
 */
export function fdrThreshold(bins, total, alpha) {
  let above = 0;
  let threshold = 0;
  for (let i = P_BINS - 1; i >= 0; i -= 1) {
    if (!bins[i]) continue;
    above += bins[i];
    // Obergrenze der Klasse: lieber zu streng.
    const p = 10 ** (-i / P_SCALE);
    if (p <= (above / total) * alpha) threshold = p;
  }
  return threshold;
}

// ── Stabiles Gebiet: Versatz und Streuung ───────────────────────────────────

/** Median und NMAD (1.4826 · Median der Beträge); verändert `values` (sortiert). */
export function medianNmad(values) {
  const n = values.length;
  if (!n) return { n: 0, median: Number.NaN, nmad: Number.NaN };
  values.sort();
  const median = medianOfSorted(values, n);
  const spread = Float32Array.from(values, (value) => Math.abs(value - median)).sort();
  return { n, median, nmad: 1.4826 * medianOfSorted(spread, n) };
}

/** Gültige Differenzen b − a. */
export function differences(a, b) {
  const out = new Float32Array(a.length);
  let n = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = b[i] - a[i];
    if (d === d) out[n++] = d;
  }
  return out.slice(0, n);
}

/**
 * Ein Schritt der Lagekorrektur nach Nuth & Kääb (2011), linear geschrieben:
 * Liegt `moved` um (dx, dy, dz) neben `ref`, gilt moved − ref ≈ dz − dx·∂z/∂x −
 * dy·∂z/∂y. Kleinste Quadrate ohne Ausreisser (3 NMAD).
 * @returns {{dx, dy, dz, n}|null} null: zu flach oder zu einseitig geneigt
 */
export function shiftStep(ref, moved, width, height, res) {
  const { median, nmad } = medianNmad(differences(ref, moved));
  if (!(nmad >= 0)) return null;
  const limit = Math.max(3 * nmad, 1e-6);
  let [n, sx, sy, sxx, sxy, syy, sd, sxd, syd] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let row = 1; row < height - 1; row += 1)
    for (let col = 1; col < width - 1; col += 1) {
      const i = row * width + col;
      const d = moved[i] - ref[i];
      if (!(Math.abs(d - median) <= limit)) continue;
      const gx = (ref[i + 1] - ref[i - 1]) / (2 * res);
      const gy = (ref[i - width] - ref[i + width]) / (2 * res);
      // Kanten und Felswände (über 60°) sind keine glatte Fläche.
      if (!(gx * gx + gy * gy < 3)) continue;
      n += 1;
      sx += gx;
      sy += gy;
      sxx += gx * gx;
      sxy += gx * gy;
      syy += gy * gy;
      sd += d;
      sxd += gx * d;
      syd += gy * d;
    }
  if (n < 100) return null;
  const [mx, my, md] = [sx / n, sy / n, sd / n];
  const [cxx, cxy, cyy] = [sxx / n - mx * mx, sxy / n - mx * my, syy / n - my * my];
  const [cxd, cyd] = [sxd / n - mx * md, syd / n - my * md];
  const det = cxx * cyy - cxy * cxy;
  // Kleinster Eigenwert: die Neigung muss in jeder Richtung wechseln.
  const least = (cxx + cyy) / 2 - Math.sqrt(((cxx - cyy) / 2) ** 2 + cxy * cxy);
  if (!(least > 0.0025) || !(det > 0)) return null;
  const dx = -(cxd * cyy - cyd * cxy) / det;
  const dy = -(cyd * cxx - cxd * cxy) / det;
  return { dx, dy, dz: md + dx * mx + dy * my, n };
}

/**
 * Unsicherheit (95 %) des Mittels einer Differenz über ein Gebiet. Zufällige
 * Fehler gleichen sich nur über die Korrelationslänge hinaus aus (Rolstad et
 * al. 2009: σ² · A_cor / 5A); dazu die Unsicherheit der Höhenkorrektur aus dem
 * stabilen Gebiet, wenn es eines gibt.
 */
export function meanUncertainty(sigma, area, correlation, stableArea = 0) {
  const patch = Math.PI * correlation * correlation;
  const share = (a) => (a > 0 ? Math.min(1, patch / (5 * a)) : 1);
  return Z95 * sigma * Math.sqrt(share(area) + (stableArea > 0 ? share(stableArea) : 0));
}

// ── Statistik je Zelle, Zeitpunkt und Zeitraum ──────────────────────────────

/** Ergebnisse je Zelle, die sich als Layer ablegen lassen. */
export const CELL_RESULTS = Object.freeze(['change', 'sigChange', 'rate', 'trend', 'sigTrend', 'p', 'std', 'range', 'when', 'mean', 'median', 'count']);

const emptyPair = () => ({ n: 0, sum: 0, sq: 0, up: 0, down: 0, sigN: 0, sigUp: 0, sigDown: 0, min: Infinity, max: -Infinity });

/**
 * Sammelt den Würfel blockweise.
 * @param {object} set
 * @param {number} set.width Gitter der Rechnung
 * @param {number} set.height
 * @param {number[]} set.years Zeitpunkte, aufsteigend
 * @param {number[]} set.lods Nachweisgrenze je Zeitraum i → i+1
 * @param {number} set.lod Nachweisgrenze erster → letzter Zeitpunkt
 * @param {string[]} set.want aus `CELL_RESULTS`
 * @param {boolean} set.common nur Zellen mit Daten zu jedem Zeitpunkt
 * @param {number|null} [set.threshold] Fläche mit z ≥ Schwelle je Zeitpunkt
 * @param {number} [set.band] Breite der Höhenstufen (0 = keine)
 * @param {number} [set.alpha] Signifikanzniveau
 */
export function createCubeStats({ width, height, years, lods, lod, want, common, threshold = null, band = 0, alpha = 0.05 }) {
  const n = years.length;
  const wanted = new Set(want);
  const trends = wanted.has('trend') || wanted.has('sigTrend') || wanted.has('p');
  const keep = new Set(want.filter((id) => id !== 'sigTrend'));
  if (wanted.has('sigTrend')) for (const id of ['trend', 'p']) keep.add(id);
  const layers = Object.fromEntries([...keep].map((id) => [id, new Float32Array(width * height).fill(Number.NaN)]));
  const epochs = years.map(() => ({ n: 0, sum: 0, sq: 0, min: Infinity, max: -Infinity, above: 0 }));
  const pairs = years.slice(1).map(emptyPair);
  const total = emptyPair();
  const bands = new Map();
  const bins = new Uint32Array(P_BINS);
  let [tests, any, all] = [0, 0, 0];
  const v = new Float64Array(n);
  const y = new Float64Array(n);
  const slopes = new Float64Array((n * (n - 1)) / 2);
  const sorted = new Float64Array(n);
  const span = years[n - 1] - years[0];

  function pair(entry, d, limit) {
    entry.n += 1;
    entry.sum += d;
    entry.sq += d * d;
    if (d > 0) entry.up += d;
    else entry.down += d;
    if (d < entry.min) entry.min = d;
    if (d > entry.max) entry.max = d;
    if (Math.abs(d) <= limit) return;
    entry.sigN += 1;
    if (d > 0) entry.sigUp += d;
    else entry.sigDown += d;
  }

  /** Ein Block: `stack` je Zeitpunkt w × h Werte (NaN = keine Daten), oben links bei (col, row). */
  function add({ col, row, width: w, height: h, stack }) {
    for (let r = 0; r < h; r += 1)
      for (let c = 0; c < w; c += 1) {
        const i = r * w + c;
        let m = 0;
        for (let k = 0; k < n; k += 1) {
          const value = stack[k][i];
          if (value !== value) continue;
          v[m] = value;
          y[m] = years[k];
          m += 1;
        }
        if (!m) continue;
        any += 1;
        if (m === n) all += 1;
        else if (common) continue;
        for (let k = 0; k < n; k += 1) {
          const value = stack[k][i];
          if (value !== value) continue;
          const e = epochs[k];
          e.n += 1;
          e.sum += value;
          e.sq += value * value;
          if (value < e.min) e.min = value;
          if (value > e.max) e.max = value;
          if (threshold !== null && value >= threshold) e.above += 1;
          if (k + 1 < n) {
            const d = stack[k + 1][i] - value;
            if (d === d) pair(pairs[k], d, lods[k]);
          }
        }
        const first = stack[0][i];
        const change = stack[n - 1][i] - first;
        if (change === change) {
          pair(total, change, lod);
          if (band > 0) {
            const key = Math.floor(first / band) * band;
            const entry = bands.get(key) ?? { n: 0, sum: 0 };
            entry.n += 1;
            entry.sum += change;
            bands.set(key, entry);
          }
        }
        const at = (row + r) * width + col + c;
        if (layers.change) layers.change[at] = change;
        if (layers.sigChange && Math.abs(change) > lod) layers.sigChange[at] = change;
        if (layers.rate) layers.rate[at] = change / span;
        if (layers.count) layers.count[at] = m;
        if (layers.mean || layers.std) {
          let sum = 0;
          for (let k = 0; k < m; k += 1) sum += v[k];
          const mean = sum / m;
          if (layers.mean) layers.mean[at] = mean;
          if (layers.std && m > 1) {
            let sq = 0;
            for (let k = 0; k < m; k += 1) sq += (v[k] - mean) ** 2;
            layers.std[at] = Math.sqrt(sq / (m - 1));
          }
        }
        if (layers.median || (layers.range && m > 1)) {
          for (let k = 0; k < m; k += 1) sorted[k] = v[k];
          insertionSort(sorted, m);
          if (layers.median) layers.median[at] = medianOfSorted(sorted, m);
          if (layers.range && m > 1) layers.range[at] = sorted[m - 1] - sorted[0];
        }
        if (layers.when) {
          // Zeitraum mit der grössten Änderung über der Nachweisgrenze: seine Mitte.
          let most = 0;
          for (let k = 0; k + 1 < n; k += 1) {
            const d = Math.abs(stack[k + 1][i] - stack[k][i]);
            if (d > most && d > lods[k]) {
              most = d;
              layers.when[at] = (years[k] + years[k + 1]) / 2;
            }
          }
        }
        if (trends && m >= 3) {
          if (layers.trend) layers.trend[at] = theilSen(y, v, m, slopes);
          if (layers.p) {
            const p = kendallP(v, m);
            layers.p[at] = p;
            bins[pBin(p)] += 1;
            tests += 1;
          }
        }
      }
  }

  function finish() {
    const limit = tests ? fdrThreshold(bins, tests, alpha) : 0;
    let significant = 0;
    if (wanted.has('sigTrend')) {
      layers.sigTrend = new Float32Array(width * height).fill(Number.NaN);
      for (let i = 0; i < layers.p.length; i += 1)
        if (layers.p[i] <= limit) {
          layers.sigTrend[i] = layers.trend[i];
          significant += 1;
        }
    }
    for (const id of Object.keys(layers)) if (!wanted.has(id)) delete layers[id];
    return {
      layers,
      epochs,
      pairs,
      total,
      bands: [...bands].map(([from, entry]) => ({ from, to: from + band, n: entry.n, mean: entry.sum / entry.n })).sort((a, b) => a.from - b.from),
      cells: { any, all, whole: width * height },
      trend: tests ? { tests, limit, significant } : null,
    };
  }
  return { add, finish };
}

/** Mittel über k × k Zellen (NaN zählt nicht); Ränder mit weniger Zellen. */
export function coarsen(values, width, height, k) {
  if (k === 1) return values;
  const [w, h] = [Math.ceil(width / k), Math.ceil(height / k)];
  const out = new Float32Array(w * h).fill(Number.NaN);
  for (let r = 0; r < h; r += 1)
    for (let c = 0; c < w; c += 1) {
      let [sum, n] = [0, 0];
      for (let y = r * k; y < Math.min(height, (r + 1) * k); y += 1)
        for (let x = c * k; x < Math.min(width, (c + 1) * k); x += 1) {
          const value = values[y * width + x];
          if (value !== value) continue;
          sum += value;
          n += 1;
        }
      if (n) out[r * w + c] = sum / n;
    }
  return out;
}

// ── Bildindizes ─────────────────────────────────────────────────────────────

/** Indizes je Bildpunkt aus RGB bzw. NIR, R, G (`nir`); dimensionslos. */
export const IMAGE_INDICES = Object.freeze({
  // Helligkeit 0 … 1: Schnee und helles Eis gegen Fels und Schutt.
  brightness: { nir: false, range: [0, 1], of: (r, g, b) => (r + g + b) / 765 },
  // Anteil Grün: Vegetation (Woebbecke et al. 1995, Gillespie et al. 1987).
  green: { nir: false, range: [0.25, 0.5], of: (r, g, b) => (r + g + b > 0 ? g / (r + g + b) : Number.NaN) },
  // Blau zu Rot: Eis und Wasser sind blau, Schutt und Fels rötlich.
  blueRed: { nir: false, range: [0.6, 1.6], of: (r, g, b) => (r > 0 ? b / r : Number.NaN) },
  ndvi: { nir: true, range: [-0.5, 0.8], of: (nir, red) => (nir + red > 0 ? (nir - red) / (nir + red) : Number.NaN) },
  ndwi: { nir: true, range: [-0.8, 0.5], of: (nir, _red, green) => (nir + green > 0 ? (green - nir) / (green + nir) : Number.NaN) },
});

/** Index eines RGBA-Bilds als Raster (Alpha 0 = keine Daten). */
export function indexValues(rgba, id) {
  const { of } = IMAGE_INDICES[id];
  const out = new Float32Array(rgba.length / 4);
  for (let i = 0; i < out.length; i += 1) out[i] = rgba[i * 4 + 3] ? of(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]) : Number.NaN;
  return out;
}
