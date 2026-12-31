/**
 * @file Vektor-Überlagerung und Puffer in der Ebene (Koordinaten in Metern,
 * z. B. LV95): Alle Ränder werden an ihren Schnittpunkten geteilt; für jedes
 * Stück ist bekannt, was links und rechts davon liegt. Behalten wird es, wenn
 * genau eine Seite zum Ergebnis gehört. Gemeinsame und sich berührende Ränder sind
 * so kein Sonderfall. Ein Puffer ist die Vereinigung von Rechtecken je
 * Strecke, Kreissektoren an den Knicken und Halbkreisen an den Enden.
 *
 * Polygone sind wie in GeoJSON ein Array von Polygonen aus Ringen (MultiPolygon).
 * @module features/vectorOps
 */

/** Punkte näher beisammen als das (m) sind derselbe Punkt. */
const SNAP = 1e-6;
const snap = (v) => Math.round(v / SNAP) * SNAP;

/** Knoten: Punkte im Abstand bis 50 × SNAP (0.05 mm) werden derselbe; der zuerst gesehene gilt. */
function createNodes() {
  const cells = new Map();
  const size = 50 * SNAP;
  return ([x, y]) => {
    const [c, r] = [Math.floor(x / size), Math.floor(y / size)];
    for (let i = c - 1; i <= c + 1; i += 1)
      for (let j = r - 1; j <= r + 1; j += 1) for (const node of cells.get(`${i},${j}`) ?? []) if (Math.hypot(node[0] - x, node[1] - y) <= size) return node;
    const node = Object.assign([x, y], { id: cells.size * 4 });
    const key = `${c},${r}`;
    const list = cells.get(key);
    if (list) {
      node.id = list[0].id + list.length;
      list.push(node);
    } else cells.set(key, [node]);
    return node;
  };
}

export function ringSize(ring) {
  let sum = 0;
  const [ox, oy] = ring[0];
  for (let i = 0; i < ring.length; i += 1) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    sum += (x0 - ox) * (y1 - oy) - (x1 - ox) * (y0 - oy);
  }
  return sum / 2;
}
/** Fläche eines MultiPolygons (m²). */
export const multiArea = (multi) => (multi ?? []).reduce((sum, rings) => sum + rings.reduce((part, ring, i) => part + (i ? -1 : 1) * Math.abs(ringSize(ring)), 0), 0);

/** Ringe ohne Schlusspunkt, gerundet, aussen gegen und innen im Uhrzeigersinn: Das Innere liegt immer links. */
function prepare(multi) {
  const out = [];
  for (const rings of multi ?? []) {
    const clean = [];
    rings.forEach((ring, k) => {
      const points = [];
      for (const [x, y] of ring) {
        const p = [snap(x), snap(y)];
        if (!points.length || points.at(-1)[0] !== p[0] || points.at(-1)[1] !== p[1]) points.push(p);
      }
      while (points.length > 1 && points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1]) points.pop();
      if (points.length < 3 || Math.abs(ringSize(points)) < SNAP * SNAP) return;
      if (ringSize(points) > 0 === (k > 0)) points.reverse();
      clean.push(points);
    });
    if (clean.length) out.push(createPolygon(clean));
  }
  return out;
}

/** Ein Polygon mit Rechteck und Zeilen-Verzeichnis seiner Kanten für schnelle Punkt-in-Polygon-Prüfungen. */
function createPolygon(rings) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const edges = [];
  for (const ring of rings)
    ring.forEach((a, i) => {
      box[0] = Math.min(box[0], a[0]);
      box[1] = Math.min(box[1], a[1]);
      box[2] = Math.max(box[2], a[0]);
      box[3] = Math.max(box[3], a[1]);
      edges.push([a, ring[(i + 1) % ring.length]]);
    });
  const rows = edges.length > 48 ? Math.min(4096, Math.ceil(edges.length / 8)) : 1;
  const high = (box[3] - box[1]) / rows || 1;
  const rowOf = (y) => Math.min(rows - 1, Math.max(0, Math.floor((y - box[1]) / high)));
  const lists = Array.from({ length: rows }, () => []);
  for (const edge of edges) for (let r = rowOf(Math.min(edge[0][1], edge[1][1])); r <= rowOf(Math.max(edge[0][1], edge[1][1])); r += 1) lists[r].push(edge);
  return {
    rings,
    box,
    edges,
    contains(x, y) {
      if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) return false;
      let inside = false;
      for (const [[ax, ay], [bx, by]] of lists[rowOf(y)]) if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
      return inside;
    },
  };
}

/** Verzeichnis von Rechtecken in einem Gitter: `near(box, visit)`. */
function boxIndex(boxes) {
  let [x0, y0, x1, y1, w, h] = [Infinity, Infinity, -Infinity, -Infinity, 0, 0];
  for (const b of boxes) {
    x0 = Math.min(x0, b[0]);
    y0 = Math.min(y0, b[1]);
    x1 = Math.max(x1, b[2]);
    y1 = Math.max(y1, b[3]);
    w += b[2] - b[0];
    h += b[3] - b[1];
  }
  const side = Math.max(1, Math.ceil(Math.sqrt(boxes.length)));
  const cx = Math.max((x1 - x0) / side, (w / boxes.length) * 1.5, SNAP * 10);
  const cy = Math.max((y1 - y0) / side, (h / boxes.length) * 1.5, SNAP * 10);
  const cells = new Map();
  const spanOf = (b) => [Math.floor((b[0] - x0) / cx), Math.floor((b[1] - y0) / cy), Math.floor((b[2] - x0) / cx), Math.floor((b[3] - y0) / cy)];
  boxes.forEach((b, i) => {
    const [c0, r0, c1, r1] = spanOf(b);
    for (let r = r0; r <= r1; r += 1)
      for (let c = c0; c <= c1; c += 1) {
        const k = r * 65_536 + c;
        const list = cells.get(k);
        if (list) list.push(i);
        else cells.set(k, [i]);
      }
  });
  const seen = new Uint32Array(boxes.length);
  let round = 0;
  return (b, visit) => {
    round += 1;
    const [c0, r0, c1, r1] = spanOf(b);
    for (let r = Math.max(0, r0); r <= Math.min(65_535, r1); r += 1)
      for (let c = Math.max(0, c0); c <= Math.min(65_535, c1); c += 1)
        for (const i of cells.get(r * 65_536 + c) ?? []) {
          if (seen[i] === round) continue;
          seen[i] = round;
          const o = boxes[i];
          if (o[0] <= b[2] && o[2] >= b[0] && o[1] <= b[3] && o[3] >= b[1]) visit(i);
        }
  };
}

/** Teilungsstellen zweier Strecken eintragen (Schnitt, Berührung, gemeinsamer Verlauf). */
function cross(p, q) {
  const [[ax, ay], [bx, by]] = [p.a, p.b];
  const [[cx, cy], [dx, dy]] = [q.a, q.b];
  const [ux, uy, vx, vy] = [bx - ax, by - ay, dx - cx, dy - cy];
  const [lu, lv] = [Math.hypot(ux, uy), Math.hypot(vx, vy)];
  /** Endpunkt auf der anderen Strecke. */
  const on = (s, length, x, y, ox, oy, ex, ey) => {
    const f = ((x - ox) * ex + (y - oy) * ey) / (length * length);
    if (f * length <= SNAP || (1 - f) * length <= SNAP) return;
    if (Math.abs((x - ox) * ey - (y - oy) * ex) / length <= SNAP) s.cuts.push([f, x, y]);
  };
  on(p, lu, cx, cy, ax, ay, ux, uy);
  on(p, lu, dx, dy, ax, ay, ux, uy);
  on(q, lv, ax, ay, cx, cy, vx, vy);
  on(q, lv, bx, by, cx, cy, vx, vy);
  const det = ux * vy - uy * vx;
  if (Math.abs(det) < 1e-12 * lu * lv) return;
  const f = ((cx - ax) * vy - (cy - ay) * vx) / det;
  const g = ((cx - ax) * uy - (cy - ay) * ux) / det;
  if (f * lu <= SNAP || (1 - f) * lu <= SNAP || g * lv <= SNAP || (1 - g) * lv <= SNAP) return;
  if (f <= 0 || f >= 1 || g <= 0 || g >= 1) return;
  const [x, y] = [snap(ax + f * ux), snap(ay + f * uy)];
  p.cuts.push([f, x, y]);
  q.cuts.push([g, x, y]);
}

/** Stücke zwischen den Teilungsstellen; gleiche Stücke zusammengelegt. `owners`: Polygon und Richtung, abwechselnd. */
function split(segments, nodeOf) {
  const pieces = new Map();
  for (const { a, b, owners, cuts } of segments) {
    cuts.sort((p, q) => p[0] - q[0]);
    let from = nodeOf(a);
    for (const end of [...cuts.map(([, x, y]) => [x, y]), b]) {
      const to = nodeOf(end);
      const [ka, kb] = [from.id, to.id];
      if (ka === kb) continue;
      const forward = ka < kb;
      const key = forward ? ka * 2 ** 26 + kb : kb * 2 ** 26 + ka;
      let piece = pieces.get(key);
      if (!piece) pieces.set(key, (piece = { a: forward ? from : to, b: forward ? to : from, ka: forward ? ka : kb, kb: forward ? kb : ka, owners: [], cuts: [], fresh: false }));
      if (cuts.length) piece.fresh = true;
      for (let k = 0; k < owners.length; k += 2) piece.owners.push(owners[k], forward ? owners[k + 1] : -owners[k + 1]);
      from = to;
    }
  }
  return pieces;
}

const OPERATIONS = Object.freeze({
  union: (a, b) => a || b,
  intersection: (a, b) => a && b,
  difference: (a, b) => a && !b,
  xor: (a, b) => a !== b,
});

/**
 * @param {number[][][][]} first MultiPolygon; seine Teile dürfen sich überlappen
 * @param {number[][][][]} second
 * @param {'union'|'intersection'|'difference'|'xor'} operation
 * @returns {number[][][][]} MultiPolygon mit geschlossenen Ringen, leer ohne Fläche
 */
export function overlay(first, second, operation) {
  const inside = OPERATIONS[operation];
  // Um die Mitte rechnen: volle Genauigkeit auch bei LV95-Koordinaten.
  const [ox, oy] = (first?.[0] ?? second?.[0])?.[0]?.[0] ?? [0, 0];
  const [mx, my] = [Math.round(ox), Math.round(oy)];
  const near = (multi) => (multi ?? []).map((rings) => rings.map((ring) => ring.map(([x, y]) => [x - mx, y - my])));
  const sets = [prepare(near(first)), prepare(near(second))];
  const polygons = sets.flatMap((set, k) => set.map((polygon) => ({ polygon, set: k })));
  if (!polygons.length) return [];
  let segments = polygons.flatMap(({ polygon }, owner) => polygon.edges.map(([a, b]) => ({ a, b, owners: [owner, 1], cuts: [] })));
  let pieces = null;
  const nodeOf = createNodes();
  // Runden der Schnittpunkte verschiebt die Stücke um Bruchteile eines Millimeters; entstehen
  // dabei neue Schnitte, wird nochmals geteilt (meist genügt eine Runde).
  for (let round = 0; round < 5; round += 1) {
    const boxes = segments.map(({ a, b }) => [Math.min(a[0], b[0]) - SNAP, Math.min(a[1], b[1]) - SNAP, Math.max(a[0], b[0]) + SNAP, Math.max(a[1], b[1]) + SNAP]);
    const nearby = boxIndex(boxes);
    // Nach der ersten Runde kann sich nur noch schneiden, was schon geteilt wurde.
    segments.forEach((segment, i) => nearby(boxes[i], (j) => j > i && (!round || segment.fresh || segments[j].fresh) && cross(segment, segments[j])));
    if (round && !segments.some(({ cuts }) => cuts.length)) break;
    pieces = split(segments, nodeOf);
    segments = [...pieces.values()];
  }

  const around = boxIndex(polygons.map(({ polygon }) => polygon.box));
  const starts = new Map();
  for (const piece of pieces.values()) {
    const [x, y] = [(piece.a[0] + piece.b[0]) / 2, (piece.a[1] + piece.b[1]) / 2];
    const [left, right] = [[false, false], [false, false]];
    const sides = new Map();
    for (let k = 0; k < piece.owners.length; k += 2) sides.set(piece.owners[k], (sides.get(piece.owners[k]) ?? 0) | (piece.owners[k + 1] > 0 ? 1 : 2));
    for (const [owner, side] of sides) {
      const { polygon, set } = polygons[owner];
      if (side < 3) {
        (side === 1 ? left : right)[set] = true;
        continue;
      }
      // Hin und zurück: ein Schlitz mitten im Polygon, oder ein beim Runden zusammengefallener Splitter ohne Fläche.
      const f = (20 * SNAP) / Math.hypot(piece.b[0] - piece.a[0], piece.b[1] - piece.a[1]);
      const [ex, ey] = [(piece.a[1] - piece.b[1]) * f, (piece.b[0] - piece.a[0]) * f];
      if (polygon.contains(x + ex, y + ey) && polygon.contains(x - ex, y - ey)) left[set] = right[set] = true;
    }
    around([x, y, x, y], (i) => {
      const { polygon, set } = polygons[i];
      if (left[set] && right[set]) return;
      if (!sides.has(i) && polygon.contains(x, y)) left[set] = right[set] = true;
    });
    const [l, r] = [inside(...left), inside(...right)];
    if (l === r) continue;
    const edge = l ? { from: piece.ka, to: piece.kb, a: piece.a, b: piece.b } : { from: piece.kb, to: piece.ka, a: piece.b, b: piece.a };
    if (!starts.has(edge.from)) starts.set(edge.from, []);
    starts.get(edge.from).push(edge);
  }

  // Ringe verfolgen, an Knoten immer im selben Winkel des Inneren weiter; wo ein
  // Ring einen Punkt zweimal trifft, trennt sich eine Schleife ab (Loch oder Teil).
  const rings = [];
  /** Nächstes Stück ab dem Ende von `edge`: im Uhrzeigersinn das erste nach dem Rückweg. */
  const nextOf = (edge) => {
    const list = starts.get(edge.to);
    if (!list?.length) return null;
    if (list.length === 1) return list.pop();
    const back = Math.atan2(edge.a[1] - edge.b[1], edge.a[0] - edge.b[0]);
    let [best, least] = [0, Infinity];
    list.forEach(({ a, b }, i) => {
      const turn = (back - Math.atan2(b[1] - a[1], b[0] - a[0]) + 4 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
      if (turn < least) [best, least] = [i, turn];
    });
    return list.splice(best, 1)[0];
  };
  for (const list of starts.values())
    while (list.length) {
      const path = [];
      const at = new Map();
      let edge = list.pop();
      while (edge) {
        at.set(edge.from, path.length);
        path.push(edge);
        const last = edge;
        if (at.has(last.to)) {
          const loop = path.splice(at.get(last.to));
          for (const part of loop) at.delete(part.from);
          if (loop.length > 2) rings.push(loop.map(({ a }) => a));
          if (!path.length) break;
        }
        edge = nextOf(last);
      }
      // Ein offener Rand hiesse, dass Fläche fehlt: lieber melden als ein falsches Ergebnis liefern.
      if (path.length) throw Object.assign(new Error('topology'), { code: 'topology' });
    }
  return assemble(rings, mx, my);
}

/** Ringe zu Polygonen: Löcher in das kleinste Polygon, das sie umschliesst; gerade Zwischenpunkte fallen weg. */
function assemble(rings, mx, my) {
  const least = 1e-6;
  const outer = [];
  const holes = [];
  for (const ring of rings) {
    const size = ringSize(ring);
    if (Math.abs(size) < least) continue;
    (size > 0 ? outer : holes).push({ ring, size: Math.abs(size) });
  }
  outer.sort((a, b) => a.size - b.size);
  const shapes = outer.map(({ ring, size }) => ({ size, rings: [ring], test: createPolygon([ring]) }));
  for (const { ring } of holes) {
    const [a, b] = ring;
    const home = shapes.find(({ test }) => test.contains((a[0] + b[0]) / 2, (a[1] + b[1]) / 2));
    home?.rings.push(ring);
  }
  const straight = (ring) => {
    const kept = ring.filter((p, i) => {
      const [a, b] = [ring[(i + ring.length - 1) % ring.length], ring[(i + 1) % ring.length]];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) > 1e-6 * length || (p[0] - a[0]) * (b[0] - p[0]) + (p[1] - a[1]) * (b[1] - p[1]) < 0;
    });
    const list = (kept.length > 2 ? kept : ring).map(([x, y]) => [x + mx, y + my]);
    return [...list, [...list[0]]];
  };
  return shapes.reverse().map(({ rings: list }) => list.map(straight));
}

/** Viele Polygone vereinigen: erst benachbarte, dann die Teile, damit nie alles mit allem geschnitten wird. */
export function unionAll(multis) {
  const parts = multis.filter((multi) => multi?.length);
  const join = (from, to) => {
    if (to - from <= 12) return overlay(parts.slice(from, to).flat(), [], 'union');
    const middle = (from + to) >> 1;
    return overlay([...join(from, middle), ...join(middle, to)], [], 'union');
  };
  return parts.length ? join(0, parts.length) : [];
}

const eachPath = ({ type, coordinates }) =>
  ({
    Point: () => [[coordinates]],
    MultiPoint: () => coordinates.map((p) => [p]),
    LineString: () => [coordinates],
    MultiLineString: () => coordinates,
    Polygon: () => coordinates,
    MultiPolygon: () => coordinates.flat(),
  })[type]?.() ?? [];
/** Polygone einer Geometrie als MultiPolygon, sonst leer. */
export const multiOf = (geometry) => (geometry?.type === 'Polygon' ? [geometry.coordinates] : geometry?.type === 'MultiPolygon' ? geometry.coordinates : []);
/** MultiPolygon → GeoJSON-Geometrie, oder null. */
export const geometryOf = (multi) => (!multi?.length ? null : multi.length === 1 ? { type: 'Polygon', coordinates: multi[0] } : { type: 'MultiPolygon', coordinates: multi });

/** Punkte ausdünnen, die weniger als `tolerance` von der Linie abweichen (der Reihe nach, ohne Rekursion). */
function thin(path, tolerance) {
  if (path.length < 3) return path;
  const out = [path[0]];
  let anchor = 0;
  for (let i = 2; i < path.length; i += 1) {
    const [a, b] = [path[anchor], path[i]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let far = length === 0;
    for (let k = anchor + 1; k < i && !far; k += 1) {
      const p = path[k];
      const f = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (length * length)));
      far = Math.hypot(p[0] - a[0] - f * (b[0] - a[0]), p[1] - a[1] - f * (b[1] - a[1])) > tolerance;
    }
    if (far || i - anchor > 500) {
      anchor = i - 1;
      out.push(path[anchor]);
    }
  }
  out.push(path.at(-1));
  return out;
}

/**
 * Puffer um eine Geometrie. Negativ: Polygone werden kleiner.
 * @param {{type: string, coordinates: any}} geometry in Metern
 * @param {number} distance m
 * @param {{segments?: number}} [options] `segments`: Ecken je Viertelkreis (16: Abweichung unter 0.13 % des Abstands)
 * @returns {number[][][][]} MultiPolygon, leer wenn nichts bleibt
 */
export function buffer(geometry, distance, { segments = 16 } = {}) {
  const reach = Math.abs(distance);
  const body = multiOf(geometry);
  if (!(reach > SNAP)) return distance < 0 || !body.length ? body : overlay(body, [], 'union');
  if (distance < 0 && !body.length) return [];
  const step = Math.PI / 2 / segments;
  /**
   * Bogen um `p` von Winkel `from` gegen den Uhrzeigersinn über `turn`, beidseits um
   * `extra` länger: So überlappen sich die Teile immer, und es entstehen keine haarfeinen Splitter.
   */
  const extra = step / 2;
  const arc = ([x, y], start, angle, more = extra) => {
    const [from, turn] = [start - more, angle + 2 * more];
    const n = Math.max(1, Math.ceil(turn / step - 1e-9));
    return Array.from({ length: n + 1 }, (_, i) => [x + reach * Math.cos(from + (turn * i) / n), y + reach * Math.sin(from + (turn * i) / n)]);
  };
  const parts = [];
  for (const raw of eachPath(geometry)) {
    const path = thin(raw.map(([x, y]) => [x, y]), reach * 0.001).filter((p, i, all) => !i || Math.hypot(p[0] - all[i - 1][0], p[1] - all[i - 1][1]) > SNAP);
    if (path.length < 2) {
      parts.push([[arc(path[0], 0, 2 * Math.PI, 0).slice(0, -1)]]);
      continue;
    }
    const closed = path.length > 3 && Math.hypot(path[0][0] - path.at(-1)[0], path[0][1] - path.at(-1)[1]) <= SNAP;
    const headings = path.slice(1).map((p, i) => Math.atan2(p[1] - path[i][1], p[0] - path[i][0]));
    headings.forEach((heading, i) => {
      const [p, q] = [path[i], path[i + 1]];
      const [nx, ny] = [-Math.sin(heading) * reach, Math.cos(heading) * reach];
      const box = [[[p[0] + nx, p[1] + ny], [p[0] - nx, p[1] - ny], [q[0] - nx, q[1] - ny], [q[0] + nx, q[1] + ny]]];
      const own = [box];
      // Aussen am Knick ein Kreissektor, an freien Enden ein Halbkreis.
      const before = i ? headings[i - 1] : closed ? headings.at(-1) : null;
      if (before === null) own.push([[[p[0], p[1]], ...arc(p, heading + Math.PI / 2, Math.PI)]]);
      else {
        const bend = Math.atan2(Math.sin(heading - before), Math.cos(heading - before));
        if (Math.abs(bend) > 1e-9) own.push([[[p[0], p[1]], ...(bend > 0 ? arc(p, before - Math.PI / 2, bend) : arc(p, heading + Math.PI / 2, -bend))]]);
      }
      if (i === headings.length - 1 && !closed) own.push([[[q[0], q[1]], ...arc(q, heading - Math.PI / 2, Math.PI)]]);
      parts.push(own);
    });
  }
  const band = unionAll(parts);
  if (!body.length) return band;
  return overlay(body, band, distance > 0 ? 'union' : 'difference');
}

/**
 * Die Teile einer Linie innerhalb (`keep` true) oder ausserhalb von Polygonen.
 * @param {number[][]} line
 * @returns {number[][][]}
 */
export function clipLine(line, multi, keep = true) {
  const shapes = prepare(multi);
  const contains = (x, y) => shapes.some((shape) => shape.contains(x, y));
  const out = [];
  let run = null;
  const add = (a, b, inside) => {
    if (inside !== keep) {
      run = null;
      return;
    }
    if (run) run.push(b);
    else out.push((run = [a, b]));
  };
  for (let i = 0; i + 1 < line.length; i += 1) {
    const segment = { a: line[i], b: line[i + 1], cuts: [] };
    if (Math.hypot(segment.b[0] - segment.a[0], segment.b[1] - segment.a[1]) <= SNAP) continue;
    const box = [Math.min(segment.a[0], segment.b[0]), Math.min(segment.a[1], segment.b[1]), Math.max(segment.a[0], segment.b[0]), Math.max(segment.a[1], segment.b[1])];
    for (const shape of shapes) {
      if (shape.box[0] > box[2] || shape.box[2] < box[0] || shape.box[1] > box[3] || shape.box[3] < box[1]) continue;
      for (const [a, b] of shape.edges) cross(segment, { a, b, cuts: [] });
    }
    segment.cuts.sort((p, q) => p[0] - q[0]);
    let from = segment.a;
    for (const to of [...segment.cuts.map(([, x, y]) => [x, y]), segment.b]) {
      if (Math.hypot(to[0] - from[0], to[1] - from[1]) <= SNAP) continue;
      add(from, to, contains((from[0] + to[0]) / 2, (from[1] + to[1]) / 2));
      from = to;
    }
  }
  return out;
}

/** Liegt der Punkt in einem der Polygone? */
export function inMulti([x, y], multi) {
  return prepare(multi).some((shape) => shape.contains(x, y));
}

/** Wie `inMulti` für viele Punkte: die Polygone werden nur einmal vorbereitet. */
export function containsTest(multi) {
  const shapes = prepare(multi);
  return ([x, y]) => shapes.some((shape) => shape.contains(x, y));
}
