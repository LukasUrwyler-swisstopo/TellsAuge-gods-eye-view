/**
 * @file "Very Important Points": aus einem Höhenraster oder einer (ausgedünnten)
 * Punktwolke die Punkte wählen, welche die Form des Geländes tragen.
 *
 * Für jeden Punkt schätzt eine lokale Regression (kleinste Quadrate) aus den
 * Nachbarn im Fenster, ohne den Punkt selbst, seine Höhe. Weicht die tatsächliche Höhe
 * um mindestens den Schwellenwert ab, ist er wichtig: Gipfel, Senken, Grate, Kanten.
 * In gleichmässig geneigten Hängen bleibt nichts übrig. Regression mit einer Ebene
 * (Grad 1) oder einer quadratischen Fläche (Grad 2).
 *
 * Nach Chen & Guevara (1987): Systematic selection of very important points (VIP)
 * from digital terrain model for constructing triangular irregular networks, AutoCarto 8.
 * @module gisTools/vip
 */

/** Anteil der Punkte, der mit dem automatischen Schwellenwert bleibt. */
export const AUTO_SHARE = 0.1;
/** Rang der Punkte, die immer bleiben (Ecken und Rand des Datengebiets). */
export const KEEP = Infinity;
/** Auf geraden Rändern bleibt jeder so vielte Punkt. */
const EDGE_STEP = 10;

/** Glieder der Regression an der Stelle (dx, dy) ab dem geschätzten Punkt. */
const termsOf = (degree) => (degree === 2 ? (x, y) => [1, x, y, x * x, x * y, y * y] : (x, y) => [1, x, y]);

/**
 * Gewichte der Nachbarn für die Schätzung an der Stelle (0, 0): Zeile 0 von
 * (AᵀA)⁻¹Aᵀ. null, wenn die Lage der Nachbarn die Fläche nicht bestimmt.
 * @param {number[][]} offsets [dx, dy] der Nachbarn, etwa in Fensterbreiten
 */
export function regressionWeights(offsets, degree) {
  const terms = termsOf(degree);
  const size = terms(0, 0).length;
  if (offsets.length < size) return null;
  const rows = offsets.map(([x, y]) => terms(x, y));
  // Normalgleichungen; rechte Seite ist der erste Einheitsvektor (Wert bei 0, 0).
  const m = Array.from({ length: size }, (_, i) => [...Array.from({ length: size }, (_, j) => rows.reduce((sum, row) => sum + row[i] * row[j], 0)), i ? 0 : 1]);
  for (let c = 0; c < size; c += 1) {
    let pivot = c;
    for (let r = c + 1; r < size; r += 1) if (Math.abs(m[r][c]) > Math.abs(m[pivot][c])) pivot = r;
    if (Math.abs(m[pivot][c]) < 1e-9 * offsets.length) return null;
    [m[c], m[pivot]] = [m[pivot], m[c]];
    for (let r = 0; r < size; r += 1) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= size; k += 1) m[r][k] -= f * m[c][k];
    }
  }
  const solution = m.map((row, i) => row[size] / row[i]);
  return rows.map((row) => row.reduce((sum, v, i) => sum + v * solution[i], 0));
}

/** Nachbarn im Fenster (Breite `window`, ungerade), ohne die Mitte. */
function windowOffsets(window) {
  const r = (window - 1) / 2;
  const list = [];
  for (let dy = -r; dy <= r; dy += 1) for (let dx = -r; dx <= r; dx += 1) if (dx || dy) list.push([dx, dy]);
  return list;
}

/**
 * Abweichung jeder Zelle eines Rasters von ihrer Schätzung; NaN ohne Höhe. Fehlen
 * Nachbarn (Rand, NoData), rechnet die Regression mit den vorhandenen; genügen sie
 * nicht für Grad 2, mit einer Ebene, sonst gilt die Zelle als wichtig.
 */
export function gridDeviations({ width, height, values }, { window = 3, degree = 1 } = {}) {
  const r = (window - 1) / 2;
  const offsets = windowOffsets(window);
  const full = Float64Array.from(regressionWeights(offsets.map(([x, y]) => [x / r, y / r]), degree) ?? regressionWeights(offsets, 1));
  const steps = Int32Array.from(offsets, ([dx, dy]) => dy * width + dx);
  const out = new Float32Array(values.length);
  const cache = new Map();
  for (let row = 0; row < height; row += 1) {
    const edgeRow = row < r || row >= height - r;
    for (let col = 0; col < width; col += 1) {
      const i = row * width + col;
      const z = values[i];
      if (z !== z) {
        out[i] = Number.NaN;
        continue;
      }
      let sum = Number.NaN;
      if (!edgeRow && col >= r && col < width - r) {
        sum = 0;
        // Bezogen auf die Mitte: volle Genauigkeit, NaN pflanzt sich fort.
        for (let k = 0; k < steps.length; k += 1) sum += full[k] * (values[i + steps[k]] - z);
      }
      if (sum !== sum) {
        let id = '';
        const near = [];
        for (const [dx, dy] of offsets) {
          const [c, w] = [col + dx, row + dy];
          const v = c < 0 || w < 0 || c >= width || w >= height ? Number.NaN : values[w * width + c];
          id += v === v ? '1' : '0';
          if (v === v) near.push([dx / r, dy / r, v - z]);
        }
        if (!cache.has(id)) cache.set(id, regressionWeights(near, degree) ?? regressionWeights(near, 1));
        const weights = cache.get(id);
        sum = weights ? weights.reduce((total, w, k) => total + w * near[k][2], 0) : KEEP;
      }
      out[i] = Math.abs(sum);
    }
  }
  return out;
}

/**
 * Punkte am Rand des Datengebiets, die immer bleiben: Ecken seines Umrisses und auf
 * geraden Stücken jeder zehnte. Sonst reichte das TIN nicht bis zum Rand.
 * @param {(col: number, row: number) => boolean} has ob dort eine Höhe steht
 */
export function onOutline(has, col, row) {
  const [n, s, w, e] = [has(col, row - 1), has(col, row + 1), has(col - 1, row), has(col + 1, row)];
  if (n && s && w && e) return false;
  if (n !== s && w && e) {
    const beyond = n ? row + 1 : row - 1;
    if (!has(col - 1, beyond) && !has(col + 1, beyond)) return col % EDGE_STEP === 0;
  }
  if (w !== e && n && s) {
    const beyond = w ? col + 1 : col - 1;
    if (!has(beyond, row - 1) && !has(beyond, row + 1)) return row % EDGE_STEP === 0;
  }
  return true;
}

/** Der Wert, den höchstens `count` der Werte erreichen oder übertreffen (NaN zählt nicht). */
export function rankLimit(values, count, length = values.length) {
  // Histogramm über die Exponenten (Potenzen von 2 in 64 Schritten): genügt für einen Schwellenwert.
  const bins = new Uint32Array(64 * 80);
  const binOf = (v) => (v <= 2 ** -40 ? 0 : v >= 2 ** 39 ? bins.length - 1 : Math.floor((Math.log2(v) + 40) * 64));
  for (let i = 0; i < length; i += 1) if (values[i] === values[i]) bins[binOf(values[i])] += 1;
  let seen = 0;
  for (let b = bins.length - 1; b >= 0; b -= 1) {
    seen += bins[b];
    if (seen > count) return b === bins.length - 1 ? KEEP : 2 ** ((b + 1) / 64 - 40);
  }
  return 0;
}

/**
 * Sammelt gewählte Punkte über alle Blöcke und behält höchstens `limit`: die mit der
 * grössten Abweichung. `cut` ist der dadurch erhöhte Schwellenwert (0: keiner).
 */
export function createSelection(limit) {
  const room = Math.ceil(limit * 1.5) + 1024;
  let capacity = Math.min(room, 1 << 16);
  let columns = Array.from({ length: 4 }, () => new Float64Array(capacity));
  let count = 0;
  let cut = 0;
  function prune() {
    if (count <= limit) return;
    const [xs, ys, zs, rank] = columns;
    const next = rankLimit(rank, limit, count);
    cut = Math.max(cut, Number.isFinite(next) ? next : cut);
    let at = 0;
    for (let i = 0; i < count && at < limit; i += 1) {
      if (rank[i] < next) continue;
      [xs[at], ys[at], zs[at], rank[at]] = [xs[i], ys[i], zs[i], rank[i]];
      at += 1;
    }
    count = at;
  }
  return {
    get cut() {
      return cut;
    },
    add(px, py, pz, rank) {
      if (rank < cut) return;
      if (count === capacity) {
        if (capacity === room) prune();
        else {
          capacity = Math.min(room, capacity * 2);
          columns = columns.map((column) => {
            const next = new Float64Array(capacity);
            next.set(column);
            return next;
          });
        }
      }
      columns[0][count] = px;
      columns[1][count] = py;
      columns[2][count] = pz;
      columns[3][count] = rank;
      count += 1;
    },
    finish() {
      prune();
      const [x, y, z] = columns.map((column) => column.slice(0, count));
      return { x, y, z, cut };
    },
  };
}

/**
 * Wichtige Punkte einer Punktwolke mit höchstens einem Punkt je Zelle (`createThinner`):
 * die Regression rechnet mit den wahren Lagen der Punkte in den Nachbarzellen.
 * @param {{x: Float64Array, y: Float64Array, z: Float64Array}} points
 * @param {{bbox: number[], spacing: number, window?: number, degree?: number, threshold?: number|null}} options
 *   `threshold` null: automatisch (`AUTO_SHARE`); über `maxPoints` steigt der Schwellenwert
 * @returns {{index: Uint32Array, threshold: number, capped: boolean}} Nummern der gewählten Punkte
 */
export function vipPoints({ x, y, z }, { bbox: [west, south, east, north], spacing, window = 3, degree = 1, threshold = null, maxPoints = Infinity }) {
  const width = Math.max(1, Math.ceil((east - west) / spacing));
  const height = Math.max(1, Math.ceil((north - south) / spacing));
  const slot = new Int32Array(width * height).fill(-1);
  const colOf = (i) => Math.min(width - 1, Math.floor((x[i] - west) / spacing));
  const rowOf = (i) => Math.min(height - 1, Math.floor((y[i] - south) / spacing));
  for (let i = 0; i < x.length; i += 1) slot[rowOf(i) * width + colOf(i)] = i;
  const r = (window - 1) / 2;
  const reach = r * spacing;
  const deviation = new Float32Array(x.length);
  const wanted = degree === 2 ? 6 : 3;
  // Symmetrische Normalgleichungen mit rechter Seite, je Punkt neu gefüllt.
  const m = new Float64Array(6 * 7);
  const row6 = new Float64Array(6);
  const estimate = (i, size) => {
    m.fill(0);
    let n = 0;
    const [col, row] = [colOf(i), rowOf(i)];
    for (let c = Math.max(0, col - r); c <= Math.min(width - 1, col + r); c += 1)
      for (let w = Math.max(0, row - r); w <= Math.min(height - 1, row + r); w += 1) {
        const j = slot[w * width + c];
        if (j < 0 || j === i) continue;
        const [dx, dy, dz] = [(x[j] - x[i]) / reach, (y[j] - y[i]) / reach, z[j] - z[i]];
        row6[0] = 1;
        row6[1] = dx;
        row6[2] = dy;
        row6[3] = dx * dx;
        row6[4] = dx * dy;
        row6[5] = dy * dy;
        for (let a = 0; a < size; a += 1) {
          for (let b = 0; b < size; b += 1) m[a * 7 + b] += row6[a] * row6[b];
          m[a * 7 + 6] += row6[a] * dz;
        }
        n += 1;
      }
    if (n <= size) return Number.NaN;
    for (let c = 0; c < size; c += 1) {
      // Positiv definit: ohne Zeilentausch stabil.
      if (m[c * 7 + c] < 1e-6 * n) return Number.NaN;
      for (let a = c + 1; a < size; a += 1) {
        const f = m[a * 7 + c] / m[c * 7 + c];
        for (let b = c; b < size; b += 1) m[a * 7 + b] -= f * m[c * 7 + b];
        m[a * 7 + 6] -= f * m[c * 7 + 6];
      }
    }
    for (let c = size - 1; c >= 0; c -= 1) {
      for (let b = c + 1; b < size; b += 1) m[c * 7 + 6] -= m[c * 7 + b] * m[b * 7 + 6];
      m[c * 7 + 6] /= m[c * 7 + c];
    }
    return Math.abs(m[6]);
  };
  for (let i = 0; i < x.length; i += 1) {
    let d = estimate(i, wanted);
    if (d !== d && wanted === 6) d = estimate(i, 3);
    // Zu wenige Nachbarn: vereinzelte Punkte und Ränder bleiben.
    deviation[i] = d === d ? d : KEEP;
  }
  const limit = threshold ?? rankLimit(deviation, Math.max(3, Math.round(AUTO_SHARE * x.length)));
  // Rand der Punktwolke, gemessen in Zellen, die mehrere Punkte erwarten lassen.
  const coarse = 3;
  const [cw, ch] = [Math.ceil(width / coarse), Math.ceil(height / coarse)];
  const taken = new Uint8Array(cw * ch);
  for (let i = 0; i < x.length; i += 1) taken[Math.floor(rowOf(i) / coarse) * cw + Math.floor(colOf(i) / coarse)] = 1;
  const has = (c, w) => c >= 0 && w >= 0 && c < cw && w < ch && taken[w * cw + c] === 1;
  const rimSeen = new Uint8Array(cw * ch);
  const index = [];
  for (let i = 0; i < x.length; i += 1) {
    if (deviation[i] >= limit) {
      index.push(i);
      continue;
    }
    const [c, w] = [Math.floor(colOf(i) / coarse), Math.floor(rowOf(i) / coarse)];
    if (rimSeen[w * cw + c] || (has(c - 1, w) && has(c + 1, w) && has(c, w - 1) && has(c, w + 1))) continue;
    // Je Randzelle genügt ein weiterer Punkt.
    rimSeen[w * cw + c] = 1;
    deviation[i] = KEEP;
    index.push(i);
  }
  if (index.length <= maxPoints) return { index: Uint32Array.from(index), threshold: limit, capped: false };
  // Zu viele: jene mit der grössten Abweichung; der Rand bleibt.
  const raised = rankLimit(Float32Array.from(index, (i) => deviation[i]), maxPoints);
  return { index: Uint32Array.from(index.filter((i) => deviation[i] >= raised).slice(0, maxPoints)), threshold: Number.isFinite(raised) ? raised : limit, capped: true };
}
