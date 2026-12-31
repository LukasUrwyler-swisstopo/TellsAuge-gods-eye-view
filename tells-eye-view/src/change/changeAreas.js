import { simplifyLine } from '../gisTools/simplify.js';

/**
 * @file Änderungsflächen aus einer Höhendifferenz: zusammenhängende Zellen mit
 * Abtrag oder Auftrag über der Nachweisgrenze werden Polygone mit Fläche und
 * Volumen (Wheaton et al. 2010, Earth Surf. Process. Landforms 35, 136–156:
 * räumlich zusammenhängende Änderung statt einzelner Zellen).
 * @module change/changeAreas
 */

/** Zusammenhängende Bereiche gleicher Klasse (Nachbarn über Kanten). `classes`: 0 = keine. */
export function labelRegions(classes, width, height) {
  const labels = new Int32Array(classes.length);
  const regions = [];
  const stack = new Int32Array(classes.length);
  for (let start = 0; start < classes.length; start += 1) {
    const kind = classes[start];
    if (!kind || labels[start]) continue;
    const id = regions.length + 1;
    let [top, cells] = [0, 0];
    const box = [width, height, 0, 0];
    stack[top++] = start;
    labels[start] = id;
    while (top) {
      const i = stack[--top];
      const col = i % width;
      const row = (i - col) / width;
      cells += 1;
      if (col < box[0]) box[0] = col;
      if (row < box[1]) box[1] = row;
      if (col > box[2]) box[2] = col;
      if (row > box[3]) box[3] = row;
      if (col && !labels[i - 1] && classes[i - 1] === kind) labels[(stack[top++] = i - 1)] = id;
      if (col < width - 1 && !labels[i + 1] && classes[i + 1] === kind) labels[(stack[top++] = i + 1)] = id;
      if (row && !labels[i - width] && classes[i - width] === kind) labels[(stack[top++] = i - width)] = id;
      if (row < height - 1 && !labels[i + width] && classes[i + width] === kind) labels[(stack[top++] = i + width)] = id;
    }
    regions.push({ id, kind, cells, box });
  }
  return { labels, regions };
}

/**
 * Ringe eines Bereichs entlang der Zellkanten, in Zellen; der erste ist aussen,
 * die übrigen sind Löcher (auch solche, die den Rand nur an einer Ecke berühren).
 */
export function traceRegion(labels, width, height, { id, box: [c0, r0, c1, r1] }) {
  const is = (col, row) => col >= 0 && row >= 0 && col < width && row < height && labels[row * width + col] === id;
  const stride = c1 - c0 + 2;
  const key = (col, row) => (row - r0) * stride + col - c0;
  /** Startecke → Richtungen der Kanten (0 Ost, 1 Süd, 2 West, 3 Nord), das Innere liegt rechts. */
  const edges = new Map();
  const put = (col, row, dir) => {
    const k = key(col, row);
    edges.set(k, (edges.get(k) ?? 0) | (1 << dir));
  };
  for (let row = r0; row <= r1; row += 1)
    for (let col = c0; col <= c1; col += 1) {
      if (!is(col, row)) continue;
      if (!is(col, row - 1)) put(col, row, 0);
      if (!is(col + 1, row)) put(col + 1, row, 1);
      if (!is(col, row + 1)) put(col + 1, row + 1, 2);
      if (!is(col - 1, row)) put(col, row + 1, 3);
    }
  const [dx, dy] = [[1, 0, -1, 0], [0, 1, 0, -1]];
  const rings = [];
  for (const start of edges.keys())
    while (edges.get(start)) {
      let k = start;
      let dir = [0, 1, 2, 3].find((d) => edges.get(k) & (1 << d));
      const ring = [];
      do {
        edges.set(k, edges.get(k) & ~(1 << dir));
        const [col, row] = [(k % stride) + c0, Math.floor(k / stride) + r0];
        ring.push([col, row, dir]);
        k = key(col + dx[dir], row + dy[dir]);
        const left = edges.get(k) ?? 0;
        // Zuerst links abbiegen: So wird ein Loch, das den Rand an einer Ecke berührt, ein eigener Ring (gültig nach OGC).
        const next = [(dir + 3) % 4, dir, (dir + 1) % 4].find((d) => left & (1 << d));
        if (next === undefined) break;
        dir = next;
      } while (k !== start || edges.get(k) & (1 << dir));
      // Nur Ecken behalten.
      rings.push(ring.filter((point, i) => point[2] !== ring[(i + ring.length - 1) % ring.length][2]).map(([col, row]) => [col, row]));
    }
  const size = (ring) => ring.reduce((sum, [x, y], i) => sum + x * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * y, 0) / 2;
  return rings.map((ring) => ({ ring, size: size(ring) })).sort((a, b) => b.size - a.size).map(({ ring }) => ring);
}

/** Ein geschlossener Ring (ohne Doppelpunkt am Ende) nach Douglas-Peucker; zwei feste Punkte halten die Form. */
export function simplifyRing(ring, tolerance) {
  if (!(tolerance > 0) || ring.length < 5) return ring;
  let far = 0;
  for (let i = 1; i < ring.length; i += 1) if (Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]) > Math.hypot(ring[far][0] - ring[0][0], ring[far][1] - ring[0][1])) far = i;
  const first = simplifyLine(ring.slice(0, far + 1), tolerance);
  const second = simplifyLine([...ring.slice(far), ring[0]], tolerance);
  const out = [...first, ...second.slice(1, -1)];
  return out.length >= 4 ? out : ring;
}

/**
 * Die Klasse einer Zelle nach ihrer Umgebung: Mehrheit im Fenster 3 × 3. Nimmt einzelne Zellen weg, schliesst Löcher.
 */
export function majority(classes, width, height) {
  const out = new Int8Array(classes.length);
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      const i = row * width + col;
      let [up, down, all] = [0, 0, 0];
      for (let r = Math.max(0, row - 1); r <= Math.min(height - 1, row + 1); r += 1)
        for (let c = Math.max(0, col - 1); c <= Math.min(width - 1, col + 1); c += 1) {
          const v = classes[r * width + c];
          all += 1;
          if (v > 0) up += 1;
          else if (v < 0) down += 1;
        }
      out[i] = up * 2 > all ? 1 : down * 2 > all ? -1 : 0;
    }
  return out;
}

/**
 * @param {object} grid Höhendifferenz (m)
 * @param {{threshold: number, minArea?: number, holes?: number, smooth?: boolean, tolerance?: number, kinds?: 'both'|'loss'|'gain', most?: number}} options
 *   `threshold`: Beträge darunter zählen nicht; `minArea`: kleinere Flächen (m²) fallen weg;
 *   `holes`: Lücken bis zu dieser Fläche (m²) werden gefüllt; `tolerance`: Umriss vereinfachen (Zellen)
 * @returns {{areas: object[], dropped: number, cut: number, labels: Int32Array}} grösste zuerst
 */
export function changeAreas(grid, { threshold, minArea = 0, holes = 0, smooth = true, tolerance = 0.75, kinds = 'both', most = 2000 }) {
  const { values, width, height, res, originX, originY } = grid;
  const cell = res * res;
  let classes = new Int8Array(values.length);
  for (let i = 0; i < values.length; i += 1) classes[i] = values[i] >= threshold && kinds !== 'loss' ? 1 : values[i] <= -threshold && kinds !== 'gain' ? -1 : 0;
  if (smooth) classes = majority(classes, width, height);
  if (holes > 0) fillHoles(classes, width, height, holes / cell, values);
  const { labels, regions } = labelRegions(classes, width, height);
  const kept = regions.filter(({ cells }) => cells * cell >= Math.max(minArea, cell)).sort((a, b) => b.cells - a.cells);
  const areas = kept.slice(0, most).map((region) => {
    const [c0, r0, c1, r1] = region.box;
    let [sum, count, x, y, extreme] = [0, 0, 0, 0, 0];
    for (let row = r0; row <= r1; row += 1)
      for (let col = c0; col <= c1; col += 1) {
        const i = row * width + col;
        if (labels[i] !== region.id) continue;
        x += col + 0.5;
        y += row + 0.5;
        const v = values[i];
        if (v !== v) continue;
        sum += v;
        count += 1;
        if (Math.abs(v) > Math.abs(extreme)) extreme = v;
      }
    const rings = traceRegion(labels, width, height, region).map((ring) => simplifyRing(ring, tolerance).map(([col, row]) => [originX + col * res, originY - row * res]));
    return {
      id: region.id,
      kind: region.kind > 0 ? 'gain' : 'loss',
      area: region.cells * cell,
      // Zellen ohne Wert (gefüllte Lücken) zählen mit dem Mittel der übrigen.
      mean: sum / count,
      volume: (sum / count) * region.cells * cell,
      extreme,
      centre: [originX + (x / region.cells) * res, originY - (y / region.cells) * res],
      box: region.box,
      cells: region.cells,
      rings: rings.filter((ring) => ring.length >= 3),
    };
  });
  return { areas, dropped: regions.length - kept.length, cut: Math.max(0, kept.length - most), labels };
}

/** Kleine Lücken in Änderungsflächen füllen: Bereiche ohne Klasse, die ganz von einer Klasse umgeben sind. */
function fillHoles(classes, width, height, cells) {
  const empty = Int8Array.from(classes, (v) => (v ? 0 : 1));
  const { labels, regions } = labelRegions(empty, width, height);
  for (const region of regions) {
    const [c0, r0, c1, r1] = region.box;
    if (region.cells > cells || !c0 || !r0 || c1 === width - 1 || r1 === height - 1) continue;
    let kind = 0;
    let mixed = false;
    const list = [];
    for (let row = r0; row <= r1; row += 1)
      for (let col = c0; col <= c1; col += 1) {
        const i = row * width + col;
        if (labels[i] !== region.id) continue;
        list.push(i);
        for (const n of [i - 1, i + 1, i - width, i + width]) {
          if (!classes[n]) continue;
          if (kind && classes[n] !== kind) mixed = true;
          kind = classes[n];
        }
      }
    if (!mixed && kind) for (const i of list) classes[i] = kind;
  }
}
