/**
 * @file Rechenkern des Werkzeugs "3D-Splatting": aus den Punkten einer Punktwolke
 * wird je Punkt eine kleine, flache Scheibe (Splat) mit Ausdehnung und
 * Ausrichtung. Es entsteht kein Netz; die Scheiben überlappen sich nur.
 *
 * Je Punkt zählen seine k nächsten Nachbarn (k-d-Baum):
 * - Ausrichtung: Hauptachsen ihrer Kovarianz (PCA); die Achse mit der
 *   kleinsten Streuung ist die Normale (Hoppe et al. 1992), nach oben gerichtet.
 * - Ausdehnung: der örtliche Punktabstand, r_k · √(π / k); entlang einer Kante
 *   länger als quer dazu (elliptische Splats, Zwicker et al. 2001).
 * - Dicke: die Streuung längs der Normalen, höchstens ein Drittel der Grösse
 *   (Blattwerk ist räumlich, Fels und Dach sind flach).
 *
 * Die Splats liegen danach in räumlichen Blöcken und darin in zufälliger
 * Folge: Die ersten n eines Blocks sind immer eine gleichmässige Auswahl
 * (Detailstufe ohne eigene Daten, splatScene.js). Rein, läuft im Worker.
 * @module gisTools/splatModel
 */

const LEAF = 12;
/** Splats je Block (Sichtbarkeit und Detailstufe gelten je Block). */
const CHUNK = 32_768;
const MAX_K = 32;
/** Grösser als so viele mittlere Abstände wird kein Splat (Rand von Lücken). */
const MAX_SIZE = 4;

const fail = (code) => Object.assign(new Error(code), { code });

/** Reproduzierbare Zufallszahlen (mulberry32). */
function randomOf(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let v = Math.imul(a ^ (a >>> 15), 1 | a);
    v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v;
    return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Ausgeglichener k-d-Baum über `xyz`: ordnet `order` so um, dass jeder Knoten
 * ein zusammenhängender Bereich ist (Trennung in der Mitte).
 * @returns {{axes: Uint8Array, planes: Float32Array}} Trennachse und -ebene je Knoten (Kinder von i: 2i + 1, 2i + 2)
 */
function buildTree(xyz, order) {
  const n = order.length;
  const depth = Math.max(0, Math.ceil(Math.log2(Math.max(1, n / LEAF))));
  const axes = new Uint8Array(2 ** (depth + 1));
  const planes = new Float32Array(axes.length);
  const stack = [0, 0, n];
  while (stack.length) {
    const hi = stack.pop();
    const lo = stack.pop();
    const node = stack.pop();
    if (hi - lo <= LEAF) continue;
    let [x0, y0, z0, x1, y1, z1] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = lo; i < hi; i += 1) {
      const o = order[i] * 3;
      const [x, y, z] = [xyz[o], xyz[o + 1], xyz[o + 2]];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    const axis = x1 - x0 >= y1 - y0 ? (x1 - x0 >= z1 - z0 ? 0 : 2) : y1 - y0 >= z1 - z0 ? 1 : 2;
    axes[node] = axis;
    const mid = (lo + hi) >> 1;
    // Quickselect (Hoare): die mittlere Koordinate kommt an ihren Platz.
    let [left, right] = [lo, hi - 1];
    while (left < right) {
      const pivot = xyz[order[(left + right) >> 1] * 3 + axis];
      let [i, j] = [left, right];
      while (i <= j) {
        while (xyz[order[i] * 3 + axis] < pivot) i += 1;
        while (xyz[order[j] * 3 + axis] > pivot) j -= 1;
        if (i <= j) {
          const swap = order[i];
          order[i] = order[j];
          order[j] = swap;
          i += 1;
          j -= 1;
        }
      }
      if (mid <= j) right = j;
      else if (mid >= i) left = i;
      else break;
    }
    // Jetzt merken: Die Unterbäume ordnen ihren Bereich noch um.
    planes[node] = xyz[order[mid] * 3 + axis];
    stack.push(2 * node + 1, lo, mid, 2 * node + 2, mid, hi);
  }
  return { axes, planes };
}

/**
 * Suche der k nächsten Nachbarn (mit dem Punkt selbst) in `xyz`, das schon in
 * der Reihenfolge des Baums liegt. `find(i)` füllt `ids` und `dist` (Quadrate, aufsteigend).
 */
function createSearch(xyz, { axes, planes }, k) {
  const n = xyz.length / 3;
  const ids = new Uint32Array(k);
  const dist = new Float64Array(k);
  let found = 0;
  let [px, py, pz] = [0, 0, 0];
  function visit(node, lo, hi) {
    if (hi - lo <= LEAF) {
      for (let i = lo, o = lo * 3; i < hi; i += 1, o += 3) {
        const dx = xyz[o] - px;
        const dy = xyz[o + 1] - py;
        const dz = xyz[o + 2] - pz;
        const d = dx * dx + dy * dy + dz * dz;
        if (found === k && d >= dist[k - 1]) continue;
        let at = found < k ? found++ : k - 1;
        for (; at > 0 && dist[at - 1] > d; at -= 1) {
          dist[at] = dist[at - 1];
          ids[at] = ids[at - 1];
        }
        dist[at] = d;
        ids[at] = i;
      }
      return;
    }
    const mid = (lo + hi) >> 1;
    const axis = axes[node];
    const gap = (axis === 0 ? px : axis === 1 ? py : pz) - planes[node];
    if (gap < 0) {
      visit(2 * node + 1, lo, mid);
      if (found < k || gap * gap < dist[k - 1]) visit(2 * node + 2, mid, hi);
    } else {
      visit(2 * node + 2, mid, hi);
      if (found < k || gap * gap <= dist[k - 1]) visit(2 * node + 1, lo, mid);
    }
  }
  return {
    ids,
    dist,
    find(i) {
      found = 0;
      px = xyz[i * 3];
      py = xyz[i * 3 + 1];
      pz = xyz[i * 3 + 2];
      visit(0, 0, n);
      return found;
    },
  };
}

/**
 * Eigenwerte (absteigend) und Eigenvektoren einer symmetrischen 3×3-Matrix
 * [xx, xy, xz, yy, yz, zz] nach Jacobi.
 * @param {Float64Array} v Eigenvektoren, je drei Werte, in der Folge der Werte `l`
 */
export function eigen3([xx, xy, xz, yy, yz, zz], l = new Float64Array(3), v = new Float64Array(9)) {
  let [a, b, c, d, e, f] = [xx, yy, zz, xy, xz, yz];
  let [m0, m1, m2, m3, m4, m5, m6, m7, m8] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const tiny = 1e-14 * (Math.abs(a) + Math.abs(b) + Math.abs(c)) + 1e-300;
  for (let sweep = 0; sweep < 12; sweep += 1) {
    if (Math.abs(d) + Math.abs(e) + Math.abs(f) <= tiny) break;
    if (Math.abs(d) > tiny) {
      const theta = (b - a) / (2 * d);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const cs = 1 / Math.sqrt(t * t + 1);
      const sn = t * cs;
      a -= t * d;
      b += t * d;
      d = 0;
      [e, f] = [cs * e - sn * f, sn * e + cs * f];
      [m0, m1, m2, m3, m4, m5] = [cs * m0 - sn * m3, cs * m1 - sn * m4, cs * m2 - sn * m5, sn * m0 + cs * m3, sn * m1 + cs * m4, sn * m2 + cs * m5];
    }
    if (Math.abs(e) > tiny) {
      const theta = (c - a) / (2 * e);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const cs = 1 / Math.sqrt(t * t + 1);
      const sn = t * cs;
      a -= t * e;
      c += t * e;
      e = 0;
      [d, f] = [cs * d - sn * f, sn * d + cs * f];
      [m0, m1, m2, m6, m7, m8] = [cs * m0 - sn * m6, cs * m1 - sn * m7, cs * m2 - sn * m8, sn * m0 + cs * m6, sn * m1 + cs * m7, sn * m2 + cs * m8];
    }
    if (Math.abs(f) > tiny) {
      const theta = (c - b) / (2 * f);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const cs = 1 / Math.sqrt(t * t + 1);
      const sn = t * cs;
      b -= t * f;
      c += t * f;
      f = 0;
      [d, e] = [cs * d - sn * e, sn * d + cs * e];
      [m3, m4, m5, m6, m7, m8] = [cs * m3 - sn * m6, cs * m4 - sn * m7, cs * m5 - sn * m8, sn * m3 + cs * m6, sn * m4 + cs * m7, sn * m5 + cs * m8];
    }
  }
  const put = (at, value, x, y, z) => {
    l[at] = Math.max(0, value);
    v[at * 3] = x;
    v[at * 3 + 1] = y;
    v[at * 3 + 2] = z;
  };
  const first = a >= b && a >= c ? 0 : b >= c ? 1 : 2;
  const last = c <= a && c <= b && first !== 2 ? 2 : b <= a && first !== 1 ? 1 : first === 0 ? 1 : 0;
  const values = [a, b, c];
  const vectors = [[m0, m1, m2], [m3, m4, m5], [m6, m7, m8]];
  put(0, values[first], ...vectors[first]);
  put(1, values[3 - first - last], ...vectors[3 - first - last]);
  put(2, values[last], ...vectors[last]);
  return { l, v };
}

/** Quaternion [x, y, z, w] der Drehung mit den Spalten t (längs), n × t, n (Normale). */
export function quaternionOf(tx, ty, tz, nx, ny, nz) {
  const [bx, by, bz] = [ny * tz - nz * ty, nz * tx - nx * tz, nx * ty - ny * tx];
  const trace = tx + by + nz;
  let q;
  if (trace > 0) {
    const s = 2 * Math.sqrt(trace + 1);
    q = [(bz - ny) / s, (nx - tz) / s, (ty - bx) / s, s / 4];
  } else if (tx > by && tx > nz) {
    const s = 2 * Math.sqrt(1 + tx - by - nz);
    q = [s / 4, (bx + ty) / s, (nx + tz) / s, (bz - ny) / s];
  } else if (by > nz) {
    const s = 2 * Math.sqrt(1 + by - tx - nz);
    q = [(bx + ty) / s, s / 4, (ny + bz) / s, (nx - tz) / s];
  } else {
    const s = 2 * Math.sqrt(1 + nz - tx - by);
    q = [(nx + tz) / s, (ny + bz) / s, s / 4, (ty - bx) / s];
  }
  const length = Math.hypot(...q) || 1;
  return q.map((value) => value / length);
}

/**
 * Splats aus Punkten.
 * @param {{x: Float64Array, y: Float64Array, z: Float64Array, rgb?: Uint8Array|null, cls?: Uint8Array|null}} points
 *   in einem System in Metern; `rgb` drei Werte je Punkt
 * @param {{neighbours?: number, outliers?: number, onProgress?: (share: number) => void}} [options]
 *   `outliers`: Punkte, deren mittlerer Nachbarabstand um mehr als so viele
 *   Standardabweichungen über dem Mittel liegt, fallen weg (0 = keine;
 *   Rusu et al. 2008, wie PDAL filters.outlier)
 * @returns {object} siehe unten; alle Reihen in derselben Folge
 */
export function buildSplats({ x, y, z, rgb = null, cls = null }, { neighbours = 12, outliers = 0, onProgress = () => {} } = {}) {
  const total = x.length;
  const k = Math.min(MAX_K, Math.max(4, Math.round(neighbours)), total);
  if (total < 4) throw fail('no-points');
  // Um die Mitte, damit einfache Genauigkeit reicht.
  const middle = (values) => {
    let [low, high] = [Infinity, -Infinity];
    for (const value of values) {
      if (value < low) low = value;
      if (value > high) high = value;
    }
    return Math.round((low + high) / 2);
  };
  const [ox, oy, oz] = [middle(x), middle(y), middle(z)];
  const raw = new Float32Array(total * 3);
  for (let i = 0; i < total; i += 1) {
    raw[i * 3] = x[i] - ox;
    raw[i * 3 + 1] = y[i] - oy;
    raw[i * 3 + 2] = z[i] - oz;
  }
  const order = Uint32Array.from({ length: total }, (_, i) => i);
  const tree = buildTree(raw, order);
  const xyz = new Float32Array(total * 3);
  for (let i = 0; i < total; i += 1) for (let c = 0; c < 3; c += 1) xyz[i * 3 + c] = raw[order[i] * 3 + c];
  onProgress(0.1);

  const search = createSearch(xyz, tree, k);
  const { ids, dist } = search;
  const quat = new Int16Array(total * 4);
  /** Länge, Breite, Dicke (m) und Ebenheit (0 … 1). */
  const size = new Float32Array(total * 4);
  const reach = new Float32Array(total);
  const l = new Float64Array(3);
  const v = new Float64Array(9);
  const cov = new Float64Array(6);
  let [sum, sum2] = [0, 0];
  for (let i = 0; i < total; i += 1) {
    const found = search.find(i);
    let [mx, my, mz, far] = [0, 0, 0, 0];
    for (let j = 0; j < found; j += 1) {
      const o = ids[j] * 3;
      mx += xyz[o];
      my += xyz[o + 1];
      mz += xyz[o + 2];
      far += Math.sqrt(dist[j]);
    }
    mx /= found;
    my /= found;
    mz /= found;
    cov.fill(0);
    for (let j = 0; j < found; j += 1) {
      const o = ids[j] * 3;
      const [dx, dy, dz] = [xyz[o] - mx, xyz[o + 1] - my, xyz[o + 2] - mz];
      cov[0] += dx * dx;
      cov[1] += dx * dy;
      cov[2] += dx * dz;
      cov[3] += dy * dy;
      cov[4] += dy * dz;
      cov[5] += dz * dz;
    }
    for (let c = 0; c < 6; c += 1) cov[c] /= found;
    eigen3(cov, l, v);
    const up = v[8] < 0 ? -1 : 1;
    const q = quaternionOf(v[0], v[1], v[2], v[6] * up, v[7] * up, v[8] * up);
    for (let c = 0; c < 4; c += 1) quat[i * 4 + c] = Math.round(q[c] * 32767);
    const spacing = Math.max(0.005, Math.sqrt((dist[found - 1] * Math.PI) / found));
    const stretch = Math.min(1.5, Math.max(1, (l[0] / Math.max(1e-9, l[1])) ** 0.25));
    size[i * 4] = spacing * stretch;
    size[i * 4 + 1] = spacing / stretch;
    size[i * 4 + 2] = Math.min(spacing / 3, Math.max(spacing * 0.03, Math.sqrt(l[2])));
    size[i * 4 + 3] = l[1] > 0 ? Math.max(0, 1 - 3 * Math.sqrt(l[2] / l[1])) : 0;
    reach[i] = far / Math.max(1, found - 1);
    sum += reach[i];
    sum2 += reach[i] * reach[i];
    if (i % 20_000 === 0) onProgress(0.1 + (0.8 * i) / total);
  }

  // Ausreisser: einzelne Punkte hoch über oder unter der Fläche.
  const mean = sum / total;
  const limit = outliers > 0 ? mean + outliers * Math.sqrt(Math.max(0, sum2 / total - mean * mean)) : Infinity;
  const spacings = Float32Array.from(reach, (_, i) => Math.sqrt(size[i * 4] * size[i * 4 + 1])).sort();
  const spacing = spacings[total >> 1];
  const biggest = MAX_SIZE * spacing;

  // Blöcke: die Knoten des Baums, die in einen Block passen; darin zufällig.
  const ranges = [];
  const stack = [[0, total]];
  while (stack.length) {
    const [lo, hi] = stack.pop();
    if (hi - lo <= CHUNK) ranges.push([lo, hi]);
    else stack.push([(lo + hi) >> 1, hi], [lo, (lo + hi) >> 1]);
  }
  const random = randomOf(7);
  const place = new Uint32Array(total);
  const starts = [0];
  let count = 0;
  for (const [lo, hi] of ranges) {
    const first = count;
    for (let i = lo; i < hi; i += 1) if (reach[i] <= limit) place[count++] = i;
    for (let i = count - 1; i > first; i -= 1) {
      const j = first + Math.floor(random() * (i - first + 1));
      const swap = place[i];
      place[i] = place[j];
      place[j] = swap;
    }
    if (count > first) starts.push(count);
  }
  const pos = new Float32Array(count * 3);
  const turn = new Int16Array(count * 4);
  const extent = new Uint16Array(count * 4);
  const colors = rgb ? new Uint8Array(count * 4) : null;
  const classes = new Uint8Array(count);
  const boxes = new Float32Array((starts.length - 1) * 6);
  const sizeUnit = (biggest * 1.5) / 65535;
  for (let b = 0; b + 1 < starts.length; b += 1) {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = starts[b]; i < starts[b + 1]; i += 1) {
      const from = place[i];
      for (let c = 0; c < 3; c += 1) {
        const value = xyz[from * 3 + c];
        pos[i * 3 + c] = value;
        if (value < box[c]) box[c] = value;
        if (value > box[c + 3]) box[c + 3] = value;
      }
      const shrink = Math.min(1, biggest / Math.sqrt(size[from * 4] * size[from * 4 + 1]));
      for (let c = 0; c < 4; c += 1) turn[i * 4 + c] = quat[from * 4 + c];
      for (let c = 0; c < 3; c += 1) extent[i * 4 + c] = Math.max(1, Math.min(65535, Math.round((size[from * 4 + c] * shrink) / sizeUnit)));
      extent[i * 4 + 3] = Math.round(size[from * 4 + 3] * 65535);
      const source = order[from];
      classes[i] = cls ? cls[source] : 0;
      if (colors) {
        for (let c = 0; c < 3; c += 1) colors[i * 4 + c] = rgb[source * 3 + c];
        colors[i * 4 + 3] = 255;
      }
    }
    boxes.set(box, b * 6);
  }
  onProgress(1);
  return {
    count,
    /** Ursprung im System der Punkte; `pos` sind Abstände davon (m). */
    origin: [ox, oy, oz],
    pos,
    /** Drehung (Quaternion × 32767) und Länge, Breite, Dicke (× `sizeUnit` m), Ebenheit (/ 65535). */
    turn,
    size: extent,
    sizeUnit,
    rgb: colors,
    cls: classes,
    /** Blöcke: Anfang je Block (dazu das Ende) und Rechteck [x0, y0, z0, x1, y1, z1]. */
    starts: Uint32Array.from(starts),
    boxes,
    /** Mittlerer Abstand der Punkte (Median, m) und weggelassene Ausreisser. */
    spacing,
    dropped: total - count,
  };
}

/** Prüft Splats aus einer Projektdatei; wirft bei ungleich langen Reihen. */
export function checkSplats(splats) {
  const n = splats?.count;
  const blocks = (splats?.starts?.length ?? 0) - 1;
  const good =
    n > 0 &&
    splats.pos?.length === 3 * n &&
    splats.turn?.length === 4 * n &&
    splats.size?.length === 4 * n &&
    splats.cls?.length === n &&
    (!splats.rgb || splats.rgb.length === 4 * n) &&
    splats.origin?.length === 3 &&
    splats.origin.every(Number.isFinite) &&
    splats.sizeUnit > 0 &&
    splats.spacing > 0 &&
    blocks > 0 &&
    splats.boxes?.length === 6 * blocks &&
    splats.starts[0] === 0 &&
    splats.starts[blocks] === n &&
    splats.starts.every((value, i) => !i || value > splats.starts[i - 1]);
  if (!good) throw new Error('splats');
  return splats;
}
