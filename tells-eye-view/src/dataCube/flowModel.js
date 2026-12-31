/**
 * @file Verschiebung einer Oberfläche zwischen zwei Aufnahmen durch
 * Bildkorrelation ("feature tracking", Kääb & Vollmer 2000): Um jeden Messpunkt
 * wird ein Fenster der ersten Aufnahme in der zweiten gesucht, mit der
 * normierten Kreuzkorrelation (unabhängig von Helligkeit und Kontrast). Zuerst
 * in gröberen Bildern, dann um die besten Stellen in voller Auflösung, zuletzt
 * mit einer Parabel auf Bruchteile eines Bildpunkts. Fehltreffer fallen mit dem
 * normierten Median-Test weg (Westerweel & Scarano 2005). Reine Rechnung, läuft
 * im Worker.
 * @module dataCube/flowModel
 */

/** 95-%-Grenze der Länge eines Vektors mit Streuung 1 je Achse (√χ²₂). */
export const Z95_VECTOR = 2.448;
/** Kantenlänge des Fensters in Bildpunkten: Ziel in voller Auflösung, Mindestmass in der groben Stufe. */
export const WINDOW_PIXELS = 48;
const COARSE_WINDOW = 24;
/** Suchweg in Bildpunkten der groben Stufe; darüber wird gröber gesucht. */
const COARSE_REACH = 32;
/** Mögliche Verschiebungen je Punkt. */
export const CANDIDATES = 8;
/** So viel eines Fensters darf fehlen. */
const MAX_HOLES = 0.1;

/** Mittel über ein Quadrat (Halbmass `half`) mit Summentabelle; NaN zählt nicht. */
function boxMean(values, width, height, half) {
  const sums = new Float64Array((width + 1) * (height + 1));
  const counts = new Uint32Array((width + 1) * (height + 1));
  for (let r = 0; r < height; r += 1) {
    let [s, n] = [0, 0];
    for (let c = 0; c < width; c += 1) {
      const v = values[r * width + c];
      if (v === v) {
        s += v;
        n += 1;
      }
      const o = (r + 1) * (width + 1) + c + 1;
      sums[o] = sums[o - width - 1] + s;
      counts[o] = counts[o - width - 1] + n;
    }
  }
  const out = new Float32Array(values.length);
  for (let r = 0; r < height; r += 1) {
    const [r0, r1] = [Math.max(0, r - half) * (width + 1), Math.min(height, r + half + 1) * (width + 1)];
    for (let c = 0; c < width; c += 1) {
      const [c0, c1] = [Math.max(0, c - half), Math.min(width, c + half + 1)];
      const n = counts[r1 + c1] - counts[r0 + c1] - counts[r1 + c0] + counts[r0 + c0];
      out[r * width + c] = n ? (sums[r1 + c1] - sums[r0 + c1] - sums[r1 + c0] + sums[r0 + c0]) / n : Number.NaN;
    }
  }
  return out;
}

/** Kleinere Stufe: Mittel über f × f; Lücken bleiben Lücken. */
function shrink({ values, width, height }, f) {
  if (f === 1) return { values, width, height };
  const [w, h] = [Math.floor(width / f), Math.floor(height / f)];
  const out = new Float32Array(w * h);
  for (let r = 0; r < h; r += 1)
    for (let c = 0; c < w; c += 1) {
      let s = 0;
      for (let j = 0; j < f; j += 1) for (let i = 0; i < f; i += 1) s += values[(r * f + j) * width + c * f + i];
      out[r * w + c] = s / (f * f);
    }
  return { values: out, width: w, height: h };
}

/** Summentabellen für Mittel und Streuung jedes Fensters; Lücken gelten als 0 (= örtliches Mittel). */
function tables({ values, width, height }) {
  const size = (width + 1) * (height + 1);
  const [sum, square, holes] = [new Float64Array(size), new Float64Array(size), new Uint32Array(size)];
  const plain = new Float32Array(values.length);
  for (let r = 0; r < height; r += 1) {
    let [s, q, n] = [0, 0, 0];
    for (let c = 0; c < width; c += 1) {
      const v = values[r * width + c];
      if (v === v) {
        plain[r * width + c] = v;
        s += v;
        q += v * v;
      } else n += 1;
      const o = (r + 1) * (width + 1) + c + 1;
      sum[o] = sum[o - width - 1] + s;
      square[o] = square[o - width - 1] + q;
      holes[o] = holes[o - width - 1] + n;
    }
  }
  const over = (table, c, r, k) => table[(r + k) * (width + 1) + c + k] - table[r * (width + 1) + c + k] - table[(r + k) * (width + 1) + c] + table[r * (width + 1) + c];
  return { values: plain, width, height, sum: (c, r, k) => over(sum, c, r, k), square: (c, r, k) => over(square, c, r, k), holes: (c, r, k) => over(holes, c, r, k) };
}

/**
 * Eine Aufnahme für die Suche vorbereiten: örtliches Mittel abziehen (Licht,
 * beim DSM die Hangneigung) und die grobe Stufe bilden.
 * @param {{values: Float32Array, width: number, height: number}} image NaN = keine Daten
 * @param {{window: number, coarse: number}} set aus `searchPlan`
 */
export function prepareImage(image, { window, coarse }) {
  const mean = boxMean(image.values, image.width, image.height, window >> 1);
  const flat = { ...image, values: image.values.map((value, i) => value - mean[i]) };
  return { fine: tables(flat), coarse: coarse > 1 ? tables(shrink(flat, coarse)) : null };
}

/** Fenster und Stufe für einen Suchweg von `reach` Bildpunkten. */
export function searchPlan(window, reach) {
  let coarse = 1;
  while (reach / coarse > COARSE_REACH && coarse < 8) coarse *= 2;
  return { window: Math.max(8, Math.round(window / 2) * 2), reach: Math.max(1, Math.ceil(reach)), coarse };
}

/** Normierte Kreuzkorrelation der Lagen eines Fensters (Ecke c0, r0) um (dc, dr) ± reach, jede `step`-te. */
function correlate(a, b, c0, r0, k, dc, dr, reach, step = 1) {
  const side = 2 * reach + 1;
  const out = new Float32Array(side * side).fill(-2);
  if (c0 < 0 || r0 < 0 || c0 + k > a.width || r0 + k > a.height || a.holes(c0, r0, k) > MAX_HOLES * k * k) return null;
  const n = k * k;
  const meanA = a.sum(c0, r0, k) / n;
  const varA = a.square(c0, r0, k) - n * meanA * meanA;
  if (!(varA > 1e-9 * n)) return null;
  const patch = new Float32Array(n);
  for (let j = 0; j < k; j += 1) for (let i = 0; i < k; i += 1) patch[j * k + i] = a.values[(r0 + j) * a.width + c0 + i] - meanA;
  const { values, width } = b;
  for (let y = -reach; y <= reach; y += step) {
    const r = r0 + dr + y;
    if (r < 0 || r + k > b.height) continue;
    for (let x = -reach; x <= reach; x += step) {
      const c = c0 + dc + x;
      if (c < 0 || c + k > width || b.holes(c, r, k) > MAX_HOLES * n) continue;
      const sumB = b.sum(c, r, k);
      const varB = b.square(c, r, k) - (sumB * sumB) / n;
      if (!(varB > 1e-9 * n)) continue;
      let s = 0;
      for (let j = 0, p = 0; j < k; j += 1) {
        const line = (r + j) * width + c;
        for (let i = 0; i < k; i += 1, p += 1) s += patch[p] * values[line + i];
      }
      out[(y + reach) * side + x + reach] = s / Math.sqrt(varA * varB);
    }
  }
  return out;
}

/** Scheitel der Parabel durch drei Werte, als Bruchteil (−0.5 … 0.5). */
function vertex(l, m, r) {
  const bend = l - 2 * m + r;
  return l <= -2 || r <= -2 || !(bend < 0) ? 0 : Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / bend));
}

/** Örtliche Maxima einer Korrelationskarte (Kantenlänge side), beste zuerst: [Wert, Spalte, Zeile]. */
function peaksOf(map, side, most) {
  const out = [];
  for (let y = 0; y < side; y += 1)
    for (let x = 0; x < side; x += 1) {
      const v = map[y * side + x];
      if (v <= 0) continue;
      let top = true;
      for (let j = Math.max(0, y - 1); top && j <= Math.min(side - 1, y + 1); j += 1) for (let i = Math.max(0, x - 1); i <= Math.min(side - 1, x + 1); i += 1) if (map[j * side + i] > v) top = false;
      if (top) out.push([v, x, y]);
    }
  return out.sort((p, q) => q[0] - p[0]).slice(0, most);
}

/**
 * Mögliche Verschiebungen eines Punkts von A nach B in Bildpunkten (x nach
 * rechts, y nach unten), beste zuerst. Auf gestreiftem oder geschmolzenem Eis
 * ist das höchste Maximum oft nicht das wahre; `chooseField` entscheidet mit
 * den Nachbarn.
 * @returns {Array<{dx: number, dy: number, corr: number}>} leer: kein Muster oder keine Daten
 */
export function matchPoint(a, b, col, row, { window, reach, coarse }) {
  const [c0, r0] = [Math.round(col) - (window >> 1), Math.round(row) - (window >> 1)];
  const out = [];
  const add = (map, around, at, sx, sy) => {
    const side = 2 * around + 1;
    const [x, y] = [at % side, Math.floor(at / side)];
    // Am Rand des Suchfelds: das wahre Maximum liegt ausserhalb.
    if (x === 0 || y === 0 || x === side - 1 || y === side - 1) return;
    const [dx, dy] = [sx + x - around + vertex(map[at - 1], map[at], map[at + 1]), sy + y - around + vertex(map[at - side], map[at], map[at + side])];
    if (Math.hypot(dx, dy) <= reach && !out.some((one) => Math.hypot(one.dx - dx, one.dy - dy) < 2)) out.push({ dx, dy, corr: map[at] });
  };
  if (coarse === 1) {
    const map = correlate(a.fine, b.fine, c0, r0, window, 0, 0, reach);
    if (map) for (const [, x, y] of peaksOf(map, 2 * reach + 1, CANDIDATES)) add(map, reach, y * (2 * reach + 1) + x, 0, 0);
    return out;
  }
  // Mindestens COARSE_WINDOW Bildpunkte, sonst ist das Muster in der groben Stufe nicht eindeutig.
  const k = Math.max(COARSE_WINDOW, Math.round(window / coarse / 2) * 2);
  const far = Math.ceil(reach / coarse);
  const rough = correlate(a.coarse, b.coarse, Math.round(col / coarse) - (k >> 1), Math.round(row / coarse) - (k >> 1), k, 0, 0, far);
  if (!rough) return out;
  const around = coarse;
  for (const [, x, y] of peaksOf(rough, 2 * far + 1, CANDIDATES)) {
    let [sx, sy] = [(x - far) * coarse, (y - far) * coarse];
    // Zuerst jede zweite Lage, dann um die beste alle.
    for (const [reachHere, step] of [[around, 2], [2, 1]]) {
      const map = correlate(a.fine, b.fine, c0, r0, window, sx, sy, reachHere, step);
      if (!map) return out;
      let at = 0;
      for (let i = 1; i < map.length; i += 1) if (map[i] > map[at]) at = i;
      if (!(map[at] > 0)) break;
      if (step === 1) add(map, reachHere, at, sx, sy);
      const side = 2 * reachHere + 1;
      sx += (at % side) - reachHere;
      sy += Math.floor(at / side) - reachHere;
    }
  }
  return out.sort((p, q) => q.corr - p.corr);
}

/**
 * Viele Punkte messen.
 * @param {Float32Array} points Spalte, Zeile, … in Bildpunkten
 * @returns {{dx: Float32Array, dy: Float32Array, corr: Float32Array}} je Punkt CANDIDATES Plätze, NaN = leer
 */
export function matchPoints(a, b, points, plan) {
  const n = points.length / 2;
  const [dx, dy, corr] = [0, 1, 2].map(() => new Float32Array(n * CANDIDATES).fill(Number.NaN));
  for (let i = 0; i < n; i += 1)
    matchPoint(a, b, points[2 * i], points[2 * i + 1], plan).forEach((found, c) => {
      const o = i * CANDIDATES + c;
      [dx[o], dy[o], corr[o]] = [found.dx, found.dy, found.corr];
    });
  return { dx, dy, corr };
}

/** So viele Nachbarn (von 24) müssen dieselbe Bewegung zeigen. */
const SUPPORT = 5;
const ROUNDS = 8;

/**
 * Je Punkt die Verschiebung wählen, die zu den Nachbarn passt (Relaxation nach
 * Rosenfeld et al. 1976): Jeder Kandidat hat ein Gewicht, das mit jeder Runde
 * wächst, wenn die 24 Nachbarn ähnliche Kandidaten haben. Übrig bleibt, was
 * mindestens `needed` Nachbarn bestätigen; zufällige Treffer streuen über das
 * ganze Suchfeld und finden keine.
 * @param {{dx, dy, corr}} found je Zelle CANDIDATES Plätze
 * @param {{width: number, height: number, least: number, loose: number}} options
 *   `least`: kleinste Korrelation, `loose`: erlaubte Abweichung in Bildpunkten (dazu 15 % der Bewegung),
 *   `stride`: Abstand der Nachbarn in Zellen, damit sich ihre Suchfenster nicht überdecken – sonst bestätigen
 *   sich zufällige Treffer gegenseitig (geprüft mit gedrehten und gespiegelten Bildern)
 * @returns {{dx: Float32Array, dy: Float32Array, corr: Float32Array}} je Zelle ein Wert, NaN = nichts gefunden
 */
export function chooseField({ dx, dy, corr }, { width, height, least, loose, stride = 1, needed = SUPPORT }) {
  const K = CANDIDATES;
  const n = width * height;
  let weight = Float32Array.from(corr, (value) => (value >= least ? value : 0));
  const near = [];
  for (let j = -2; j <= 2; j += 1) for (let i = -2; i <= 2; i += 1) if (i || j) near.push([i * stride, j * stride]);
  const like = (p, q) => {
    const limit = loose + 0.15 * Math.hypot(dx[p], dy[p]);
    const d = ((dx[p] - dx[q]) ** 2 + (dy[p] - dy[q]) ** 2) / (limit * limit);
    return d < 1 ? 1 - d : 0;
  };
  const around = (cell, run) => {
    const [c, r] = [cell % width, Math.floor(cell / width)];
    for (const [i, j] of near) if (c + i >= 0 && c + i < width && r + j >= 0 && r + j < height) run((r + j) * width + c + i);
  };
  for (let round = 0; round < ROUNDS; round += 1) {
    const next = new Float32Array(weight.length);
    for (let cell = 0; cell < n; cell += 1) {
      let sum = 0;
      for (let p = cell * K; p < (cell + 1) * K; p += 1) {
        if (!weight[p]) continue;
        let support = 0;
        around(cell, (other) => {
          let best = 0;
          for (let q = other * K; q < (other + 1) * K; q += 1) if (weight[q]) best = Math.max(best, weight[q] * like(p, q));
          support += best;
        });
        next[p] = weight[p] * (0.1 + support);
        sum += next[p];
      }
      if (sum) for (let p = cell * K; p < (cell + 1) * K; p += 1) next[p] /= sum;
    }
    weight = next;
  }
  const pick = new Int32Array(n).fill(-1);
  for (let cell = 0; cell < n; cell += 1) for (let p = cell * K; p < (cell + 1) * K; p += 1) if (weight[p] && (pick[cell] < 0 || weight[p] > weight[pick[cell]])) pick[cell] = p;
  // Verwerfen, was zu wenige Nachbarn bestätigen; zweimal, damit Reste kleiner Gruppen auch verschwinden.
  for (let pass = 0; pass < 2; pass += 1) {
    const drop = [];
    for (let cell = 0; cell < n; cell += 1) {
      if (pick[cell] < 0) continue;
      let count = 0;
      around(cell, (other) => (count += pick[other] >= 0 && like(pick[cell], pick[other]) > 0));
      if (count < needed) drop.push(cell);
    }
    for (const cell of drop) pick[cell] = -1;
  }
  const take = (list) => Float32Array.from(pick, (p) => (p < 0 ? Number.NaN : list[p]));
  return { dx: take(dx), dy: take(dy), corr: take(corr) };
}

export function medianOf(values) {
  const list = Float64Array.from(values).filter((value) => value === value).sort();
  const m = list.length >> 1;
  return !list.length ? Number.NaN : list.length % 2 ? list[m] : (list[m - 1] + list[m]) / 2;
}
/** Median und NMAD. */
export function centre(values) {
  const median = medianOf(values);
  return { median, nmad: 1.4826 * medianOf(Array.from(values, (value) => Math.abs(value - median))), n: values.reduce((n, value) => n + (value === value), 0) };
}

/**
 * Streuung der Vektoren gegen den Median ihrer Nachbarn im Abstand `stride`
 * (NMAD, Mittel beider Achsen): Genauigkeit der Zuordnung auf der bewegten
 * Fläche selbst. Echte Unterschiede der Geschwindigkeit zählen mit, der Wert
 * ist also eher zu gross als zu klein. NaN bei weniger als 20 Vektoren.
 */
export function fieldScatter(u, v, width, height, stride) {
  const [du, dv] = [[], []];
  for (let r = 0; r < height; r += 1)
    for (let c = 0; c < width; c += 1) {
      const o = r * width + c;
      if (u[o] !== u[o]) continue;
      const near = [];
      for (const [i, j] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) {
        const [x, y] = [c + i * stride, r + j * stride];
        if (x >= 0 && y >= 0 && x < width && y < height && u[y * width + x] === u[y * width + x]) near.push(y * width + x);
      }
      if (near.length < 3) continue;
      du.push(u[o] - medianOf(near.map((i) => u[i])));
      dv.push(v[o] - medianOf(near.map((i) => v[i])));
    }
  return du.length < 20 ? Number.NaN : Math.hypot(centre(du).nmad, centre(dv).nmad) / Math.SQRT2;
}

/**
 * Normierter Median-Test (Westerweel & Scarano 2005): Ein Vektor fällt weg,
 * wenn er von den bis zu 8 Nachbarn deutlich stärker abweicht als diese
 * untereinander, oder wenn er keine zwei gemessenen Nachbarn hat.
 * @param {number} noise erwartetes Rauschen in der Einheit von u und v
 * @returns {number} Zahl der verworfenen Vektoren (u und v werden NaN)
 */
export function rejectOutliers(u, v, width, height, noise) {
  const drop = [];
  for (let r = 0; r < height; r += 1)
    for (let c = 0; c < width; c += 1) {
      const o = r * width + c;
      if (u[o] !== u[o]) continue;
      const near = [];
      for (let j = Math.max(0, r - 1); j <= Math.min(height - 1, r + 1); j += 1) for (let i = Math.max(0, c - 1); i <= Math.min(width - 1, c + 1); i += 1) if ((i !== c || j !== r) && u[j * width + i] === u[j * width + i]) near.push(j * width + i);
      if (near.length < 2) {
        drop.push(o);
        continue;
      }
      const residual = (list) => {
        const own = near.map((i) => list[i]);
        const median = medianOf(own);
        return Math.abs(list[o] - median) / (medianOf(own.map((value) => Math.abs(value - median))) + noise);
      };
      if (Math.hypot(residual(u), residual(v)) > 2.5) drop.push(o);
    }
  for (const o of drop) u[o] = v[o] = Number.NaN;
  return drop.length;
}
