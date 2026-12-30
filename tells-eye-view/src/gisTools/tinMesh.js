import { MAX_COORD, inCircle } from './delaunay.js';

/**
 * @file Ein TIN als veränderbares Dreiecksnetz mit Topologie: Punkte und
 * Bruchkanten einfügen, Knoten löschen, Gebiete zuschneiden.
 *
 * Wie in ArcGIS hat jedes Dreieck einen Zustand (im Datengebiet oder nicht) und
 * einen Tag-Wert, jede Kante einen Typ (normal, weich, hart). Das Netz füllt immer
 * die ganze konvexe Hülle: Lücken und alles ausserhalb des Perimeters sind Dreiecke mit
 * `inside` 0. So führt der Weg von Dreieck zu Dreieck (`locate`) überall hin.
 *
 * - Punkte: Teilen und Kanten tauschen, bis das Umkreiskriterium wieder gilt
 *   (Lawson 1977). Bruchkanten: die gekreuzten Dreiecke entfernen und beide Seiten
 *   neu vernetzen (Anglada 1997, Constrained Delaunay).
 * - Ohne eigene Höhe ("auf der Oberfläche"): an jeder gekreuzten Kante entsteht ein
 *   Knoten, nichts wird getauscht. Die Oberfläche bleibt dabei unverändert.
 *
 * Lagekoordinaten sind ganze Zahlen (1/`unit` m ab `ox`, `oy`), alle Seitentests
 * sind exakt (delaunay.js).
 * @module gisTools/tinMesh
 */

/** Kantentypen. */
export const EDGE = Object.freeze({ none: 0, soft: 1, hard: 2 });

/** Zusatzbit am Kantentyp: Umriss des Gebiets, das gerade bearbeitet wird (tinEdit.js). */
export const MARK = 4;

const next3 = (k) => (k === 2 ? 0 : k + 1);
const prev3 = (k) => (k === 0 ? 2 : k - 1);

/**
 * @typedef {object} TinData
 * @property {number} ox Nullpunkt der ganzzahligen Koordinaten (m)
 * @property {number} oy
 * @property {number} unit Schritte je Meter
 * @property {Float64Array} x
 * @property {Float64Array} y
 * @property {Float64Array} z Höhen (m)
 * @property {Uint32Array} tri je drei Knoten gegen den Uhrzeigersinn
 * @property {Int32Array} nbr Dreieck jenseits der Kante k → k+1, −1 am Rand
 * @property {Uint8Array} inside je Dreieck: 1 im Datengebiet
 * @property {Uint8Array} edge je Kante ihr Typ (`EDGE`)
 * @property {Int32Array} tag je Dreieck
 */

/** Ein neues Netz aus sortierten Knoten und ihrer Delaunay-Triangulation. */
export const meshData = ({ ox, oy, unit }, nodes, { triangles, neighbors }) => ({
  ox,
  oy,
  unit,
  x: nodes.x,
  y: nodes.y,
  z: nodes.z,
  tri: triangles,
  nbr: neighbors,
  inside: new Uint8Array(triangles.length / 3).fill(1),
  edge: new Uint8Array(triangles.length),
  tag: new Int32Array(triangles.length / 3),
});

/**
 * Das Dreieck an einer Stelle suchen (Koordinaten des Netzes, auch gebrochen):
 * von Dreieck zu Dreieck, die Kante wechselnd gewählt, damit der Weg auch in Netzen
 * ohne Umkreiskriterium nicht im Kreis läuft (Devillers et al. 2002).
 * @returns {number} Nummer des Dreiecks; −1 − t, wenn die Stelle jenseits von t ausserhalb der Hülle liegt
 */
export function walk({ x, y, tri, nbr }, px, py, start = 0) {
  let t = start;
  const limit = nbr.length + 16;
  for (let step = 0; step < limit; step += 1) {
    let moved = false;
    for (let i = 0; i < 3; i += 1) {
      const k = (i + step) % 3;
      const a = tri[t * 3 + k];
      const b = tri[t * 3 + next3(k)];
      if ((x[b] - x[a]) * (py - y[a]) - (y[b] - y[a]) * (px - x[a]) >= 0) continue;
      const n = nbr[t * 3 + k];
      if (n < 0) return -1 - t;
      t = n;
      moved = true;
      break;
    }
    if (!moved) return t;
  }
  return -1 - t;
}

/** Höhe der Dreiecksebene t an der Stelle (x, y). */
export function heightAt({ x, y, z, tri }, t, px, py) {
  const [a, b, c] = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]];
  const det = (x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a]);
  const u = ((px - x[a]) * (y[c] - y[a]) - (py - y[a]) * (x[c] - x[a])) / det;
  const v = ((x[b] - x[a]) * (py - y[a]) - (y[b] - y[a]) * (px - x[a])) / det;
  return z[a] + u * (z[b] - z[a]) + v * (z[c] - z[a]);
}

/** Gradient (dz/dx, dz/dy) eines Dreiecks, beide in m je m. */
export function gradient({ x, y, z, tri, unit }, t) {
  const [a, b, c] = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]];
  const det = (x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a]);
  return [
    (((z[b] - z[a]) * (y[c] - y[a]) - (z[c] - z[a]) * (y[b] - y[a])) / det) * unit,
    (((z[c] - z[a]) * (x[b] - x[a]) - (z[b] - z[a]) * (x[c] - x[a])) / det) * unit,
  ];
}

/** Grundrissfläche eines Dreiecks (m²). */
export function planArea({ x, y, tri, unit }, t) {
  const [a, b, c] = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]];
  return ((x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a])) / (2 * unit * unit);
}

const resized = (array, size) => {
  const next = new array.constructor(size);
  next.set(array);
  return next;
};

/**
 * Ein Netz zum Ändern öffnen; die Daten selbst bleiben unberührt (Rückgängig).
 * @param {TinData} data
 */
export function openMesh(data) {
  const { ox, oy, unit } = data;
  let [x, y, z] = [data.x.slice(), data.y.slice(), data.z.slice()];
  let [tri, nbr, inside, edge, tag] = [data.tri.slice(), data.nbr.slice(), data.inside.slice(), data.edge.slice(), data.tag.slice()];
  let nodes = x.length;
  let faces = inside.length;
  /** Nummern gelöschter Dreiecke; ihr erster Knoten ist dann `DEAD`. */
  const free = [];
  const DEAD = 0xffffffff;
  const gone = new Set();
  let last = 0;

  const view = { ox, oy, unit };
  const refresh = () => Object.assign(view, { x, y, z, tri, nbr, inside, edge, tag });
  refresh();

  const ccw = (a, b, px, py) => (x[b] - x[a]) * (py - y[a]) - (y[b] - y[a]) * (px - x[a]);
  const orient = (a, b, c) => ccw(a, b, x[c], y[c]);
  const circle = (a, b, c, d) => inCircle(x[a], y[a], x[b], y[b], x[c], y[c], x[d], y[d]);

  function addNode(px, py, pz) {
    if (nodes === x.length) {
      const room = Math.ceil(nodes * 1.5) + 64;
      [x, y, z] = [resized(x, room), resized(y, room), resized(z, room)];
      refresh();
    }
    x[nodes] = px;
    y[nodes] = py;
    z[nodes] = pz;
    nodes += 1;
    return nodes - 1;
  }
  function addFace() {
    if (free.length) return free.pop();
    if (faces === inside.length) {
      const room = Math.ceil(faces * 1.5) + 64;
      [tri, nbr, inside, edge, tag] = [resized(tri, 3 * room), resized(nbr, 3 * room), resized(inside, room), resized(edge, 3 * room), resized(tag, room)];
      refresh();
    }
    faces += 1;
    return faces - 1;
  }
  function dropFace(t) {
    tri[t * 3] = DEAD;
    free.push(t);
  }
  const alive = (t) => tri[t * 3] !== DEAD;
  const setFace = (t, a, b, c, like) => {
    tri[t * 3] = a;
    tri[t * 3 + 1] = b;
    tri[t * 3 + 2] = c;
    inside[t] = like.inside;
    tag[t] = like.tag;
    last = t;
  };
  const lookOf = (t) => ({ inside: inside[t], tag: tag[t] });
  /** Die Nachbarschaft über eine Kante setzen, in beiden Richtungen; `back` Kante im Nachbarn. */
  const setSide = (t, k, n, type, back = -1) => {
    nbr[t * 3 + k] = n;
    edge[t * 3 + k] = type;
    if (n >= 0) {
      nbr[n * 3 + back] = t;
      edge[n * 3 + back] = type;
    }
  };
  /** Kante im Nachbarn n, hinter der t liegt. */
  const backOf = (n, t) => (nbr[n * 3] === t ? 0 : nbr[n * 3 + 1] === t ? 1 : 2);
  const sideOf = (t, k) => {
    const n = nbr[t * 3 + k];
    return { n, type: edge[t * 3 + k], back: n < 0 ? -1 : backOf(n, t) };
  };
  const cornerOf = (t, v) => (tri[t * 3] === v ? 0 : tri[t * 3 + 1] === v ? 1 : 2);
  /** Kante, die kein Tausch verändern darf: Bruchkante, Rand des Datengebiets oder eines Tag-Gebiets. */
  const fixed = (t, k) => {
    const n = nbr[t * 3 + k];
    return n < 0 || edge[t * 3 + k] > 0 || inside[n] !== inside[t] || tag[n] !== tag[t];
  };

  function locate(px, py) {
    if (!alive(last)) last = tri.findIndex((v, i) => i % 3 === 0 && v !== DEAD) / 3;
    const t = walk(view, px, py, last);
    last = t < 0 ? -1 - t : t;
    return t;
  }

  /** Kante k von t tauschen (nur strikt konvexe Vierecke); true: getauscht. */
  function flip(t, k) {
    const n = nbr[t * 3 + k];
    const j = backOf(n, t);
    const [a, b, c, d] = [tri[t * 3 + k], tri[t * 3 + next3(k)], tri[t * 3 + prev3(k)], tri[n * 3 + prev3(j)]];
    if (orient(a, d, c) <= 0 || orient(d, b, c) <= 0) return false;
    const [ad, db, bc, ca] = [sideOf(n, next3(j)), sideOf(n, prev3(j)), sideOf(t, next3(k)), sideOf(t, prev3(k))];
    const look = lookOf(t);
    setFace(t, a, d, c, look);
    setFace(n, d, b, c, look);
    setSide(t, 0, ad.n, ad.type, ad.back);
    setSide(t, 1, n, 0, 2);
    setSide(t, 2, ca.n, ca.type, ca.back);
    setSide(n, 0, db.n, db.type, db.back);
    setSide(n, 1, bc.n, bc.type, bc.back);
    return true;
  }

  /** Kanten dieser Dreiecke tauschen, bis das Umkreiskriterium gilt (Lawson). */
  function relax(list) {
    const stack = [...list];
    while (stack.length) {
      const t = stack.pop();
      if (!alive(t)) continue;
      for (let k = 0; k < 3; k += 1) {
        if (fixed(t, k)) continue;
        const n = nbr[t * 3 + k];
        const d = tri[n * 3 + prev3(backOf(n, t))];
        if (!circle(tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2], d) || !flip(t, k)) continue;
        stack.push(t, n);
        break;
      }
    }
  }

  /** Ein Dreieck an einem Punkt darin in drei teilen. */
  function splitFace(t, v) {
    const [a, b, c] = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]];
    const sides = [0, 1, 2].map((k) => sideOf(t, k));
    const look = lookOf(t);
    const [t1, t2] = [addFace(), addFace()];
    setFace(t, a, b, v, look);
    setFace(t1, b, c, v, look);
    setFace(t2, c, a, v, look);
    [t, t1, t2].forEach((face, k) => setSide(face, 0, sides[k].n, sides[k].type, sides[k].back));
    setSide(t, 1, t1, 0, 2);
    setSide(t1, 1, t2, 0, 2);
    setSide(t2, 1, t, 0, 2);
    return [t, t1, t2];
  }
  /** Eine Kante an einem Punkt darauf teilen; beide Hälften behalten ihren Typ. */
  function splitEdge(t, k, v) {
    const [a, b, c] = [tri[t * 3 + k], tri[t * 3 + next3(k)], tri[t * 3 + prev3(k)]];
    const { n, type } = sideOf(t, k);
    const [bc, ca] = [sideOf(t, next3(k)), sideOf(t, prev3(k))];
    const look = lookOf(t);
    const right = addFace();
    let d;
    let far;
    if (n >= 0) {
      const j = backOf(n, t);
      d = tri[n * 3 + prev3(j)];
      far = { ad: sideOf(n, next3(j)), db: sideOf(n, prev3(j)), look: lookOf(n), extra: addFace() };
    }
    setFace(t, a, v, c, look);
    setFace(right, v, b, c, look);
    setSide(t, 1, right, 0, 2);
    setSide(t, 2, ca.n, ca.type, ca.back);
    setSide(right, 1, bc.n, bc.type, bc.back);
    if (!far) {
      setSide(t, 0, -1, type);
      setSide(right, 0, -1, type);
      return [t, right];
    }
    setFace(n, v, a, d, far.look);
    setFace(far.extra, b, v, d, far.look);
    setSide(n, 0, t, type, 0);
    setSide(far.extra, 0, right, type, 0);
    setSide(n, 1, far.ad.n, far.ad.type, far.ad.back);
    setSide(far.extra, 2, far.db.n, far.db.type, far.db.back);
    setSide(n, 2, far.extra, 0, 1);
    return [t, right, n, far.extra];
  }

  /** Die Hülle um einen Punkt ausserhalb erweitern; `t` liegt an einer sichtbaren Kante. */
  function extend(t, v, look) {
    let k = 0;
    while (nbr[t * 3 + k] >= 0 || orient(tri[t * 3 + k], tri[t * 3 + next3(k)], v) >= 0) k += 1;
    const visible = (f, i) => orient(tri[f * 3 + i], tri[f * 3 + next3(i)], v) < 0;
    /** Nächste bzw. vorige Kante der Hülle. */
    const after = (f, i) => {
      let [g, j] = [f, next3(i)];
      while (nbr[g * 3 + j] >= 0) {
        const n = nbr[g * 3 + j];
        j = next3(backOf(n, g));
        g = n;
      }
      return [g, j];
    };
    const before = (f, i) => {
      let [g, j] = [f, prev3(i)];
      while (nbr[g * 3 + j] >= 0) {
        const n = nbr[g * 3 + j];
        j = prev3(backOf(n, g));
        g = n;
      }
      return [g, j];
    };
    const chain = [[t, k]];
    for (let at = after(t, k); visible(...at); at = after(...at)) chain.push(at);
    for (let at = before(t, k); visible(...at); at = before(...at)) chain.unshift(at);
    let previous = -1;
    const made = [];
    for (const [f, i] of chain) {
      const type = edge[f * 3 + i];
      const [a, b] = [tri[f * 3 + i], tri[f * 3 + next3(i)]];
      const face = addFace();
      setFace(face, b, a, v, look);
      setSide(face, 0, f, type, i);
      setSide(face, 1, -1, 0);
      setSide(face, 2, -1, 0);
      if (previous >= 0) setSide(face, 1, previous, 0, 2);
      previous = face;
      made.push(face);
    }
    return made;
  }

  const inRange = (px, py) => Math.abs(px) < MAX_COORD && Math.abs(py) < MAX_COORD;

  /** Lage zu einem Dreieck: auf Knoten, auf Kante oder darin. */
  function placeIn(t, px, py) {
    const on = [];
    for (let k = 0; k < 3; k += 1) {
      const v = tri[t * 3 + k];
      if (x[v] === px && y[v] === py) return { node: v };
      if (ccw(v, tri[t * 3 + next3(k)], px, py) === 0) on.push(k);
    }
    return on.length ? { side: on[0] } : {};
  }

  /**
   * Einen Knoten einfügen. Ohne Höhe (NaN) liegt er auf der Oberfläche und nichts wird
   * getauscht. An der Stelle eines Knotens bekommt dieser die Höhe.
   * @returns {number} Knotennummer; −1: ausserhalb des Rechenbereichs
   */
  function insert(px, py, pz = Number.NaN, look = { inside: 0, tag: 0 }) {
    if (!inRange(px, py)) return -1;
    const own = pz === pz;
    let t = locate(px, py);
    if (t < 0) {
      t = -1 - t;
      const v = addNode(px, py, own ? pz : nearHeight(t, px, py));
      const made = extend(t, v, look);
      if (own) relax(made);
      return v;
    }
    const { node, side } = placeIn(t, px, py);
    if (node !== undefined) {
      if (own) z[node] = pz;
      return node;
    }
    const v = addNode(px, py, own ? pz : heightAt(view, t, px, py));
    const made = side === undefined ? splitFace(t, v) : splitEdge(t, side, v);
    if (own) relax(made);
    return v;
  }
  /** Ausserhalb der Hülle: die Höhe des nächsten Knotens des Randdreiecks. */
  function nearHeight(t, px, py) {
    const corners = [0, 1, 2].map((k) => tri[t * 3 + k]);
    return z[corners.reduce((best, v) => (Math.hypot(x[v] - px, y[v] - py) < Math.hypot(x[best] - px, y[best] - py) ? v : best))];
  }

  /** Alle Dreiecke um einen Knoten, gegen den Uhrzeigersinn: [Dreieck, Ecke des Knotens]. */
  function star(v) {
    const start = locate(x[v], y[v]);
    let t = start < 0 ? -1 - start : start;
    if (tri[t * 3 + cornerOf(t, v)] !== v) return { ring: [], closed: false };
    let k = cornerOf(t, v);
    // Zuerst im Uhrzeigersinn bis zum Rand oder einmal herum.
    const first = t;
    for (;;) {
      const n = nbr[t * 3 + k];
      if (n < 0) break;
      k = next3(backOf(n, t));
      t = n;
      if (t === first) break;
    }
    const closed = nbr[t * 3 + k] >= 0;
    const ring = [];
    const begin = t;
    for (;;) {
      ring.push([t, k]);
      const n = nbr[t * 3 + prev3(k)];
      if (n < 0) break;
      k = backOf(n, t);
      t = n;
      if (t === begin) break;
    }
    return { ring, closed };
  }

  const setType = (t, k, type) => {
    // Hart gewinnt gegen weich; die Marke bleibt.
    const before = edge[t * 3 + k];
    const next = Math.max(type & 3, before & 3) | ((type | before) & MARK);
    const n = nbr[t * 3 + k];
    setSide(t, k, n, next, n < 0 ? -1 : backOf(n, t));
  };

  /** Schnitt der Strecke a → b mit der Kante u → v: gerundete Lage und Anteile beider. */
  function crossing(a, b, u, v) {
    const s1 = orient(a, b, u);
    const s2 = orient(a, b, v);
    const f = s1 / (s1 - s2);
    const px = Math.round(x[u] + f * (x[v] - x[u]));
    const py = Math.round(y[u] + f * (y[v] - y[u]));
    const length = Math.hypot(x[b] - x[a], y[b] - y[a]);
    return { px, py, onLine: z[a] + (Math.hypot(px - x[a], py - y[a]) / length) * (z[b] - z[a]) };
  }

  /**
   * Eine Kante a → b erzwingen. `drape`: Knoten an jeder gekreuzten Kante, die
   * Oberfläche bleibt; sonst Constrained Delaunay mit den Höhen von a und b.
   * @param {number} type Kantentyp, wenn nötig mit `MARK`
   * @returns {boolean} ob die Kante ganz im Netz ist
   */
  function constrain(a, b, type, drape = false) {
    const visited = new Set();
    const [x0, y0, z0] = [x[a], y[a], z[a]];
    const length = Math.hypot(x[b] - x0, y[b] - y0);
    // Auch ein Knoten, der schon auf der Strecke lag, bekommt deren Höhe.
    const reach = (w) => {
      if (!drape && w !== b) z[w] = z0 + (Math.hypot(x[w] - x0, y[w] - y0) / length) * (z[b] - z0);
      a = w;
    };
    while (a !== b) {
      if (visited.has(a)) return false;
      visited.add(a);
      let hit = null;
      for (const [t, k] of star(a).ring) {
        const [u, v] = [tri[t * 3 + next3(k)], tri[t * 3 + prev3(k)]];
        const [su, sv] = [orient(a, b, u), orient(a, b, v)];
        const ahead = (w) => (x[w] - x[a]) * (x[b] - x[a]) + (y[w] - y[a]) * (y[b] - y[a]) > 0;
        if (su === 0 && ahead(u)) hit = { t, k, node: u };
        else if (sv === 0 && ahead(v)) hit = { t, k: prev3(k), node: v };
        else if (su < 0 && sv > 0) hit = { t, k: next3(k), node: -1 };
        if (hit) break;
      }
      if (!hit) return false;
      if (hit.node >= 0) {
        setType(hit.t, hit.k, type);
        reach(hit.node);
      } else if (drape || fixed(hit.t, hit.k)) {
        const node = cut(a, b, hit, drape);
        if (!link(a, node, type)) return false;
        reach(node);
      } else {
        const node = tunnel(a, b, hit, type);
        if (node < 0) return false;
        reach(node);
      }
    }
    return true;
  }
  /** Die schon vorhandene Kante a – w kennzeichnen. */
  function link(a, w, type) {
    for (const [t, k] of star(a).ring) {
      const side = tri[t * 3 + next3(k)] === w ? k : tri[t * 3 + prev3(k)] === w ? prev3(k) : -1;
      if (side < 0) continue;
      setType(t, side, type);
      return true;
    }
    return false;
  }

  /** Die gekreuzte Kante am (gerundeten) Schnittpunkt teilen; `drape`: Höhe des Dreiecks, in dem er liegt. @returns {number} der Knoten dort */
  function cut(a, b, { t, k }, drape) {
    const [u, v] = [tri[t * 3 + k], tri[t * 3 + next3(k)]];
    const { px, py, onLine } = crossing(a, b, u, v);
    const n = nbr[t * 3 + k];
    const c = tri[t * 3 + prev3(k)];
    const d = tri[n * 3 + prev3(backOf(n, t))];
    const fits = ccw(c, u, px, py) > 0 && ccw(v, c, px, py) > 0 && ccw(u, d, px, py) > 0 && ccw(d, v, px, py) > 0;
    // Splitter dünner als ein Schritt: über den näheren Endpunkt der Kante.
    if (!fits) return Math.hypot(x[u] - px, y[u] - py) <= Math.hypot(x[v] - px, y[v] - py) ? u : v;
    const w = addNode(px, py, drape ? heightAt(view, ccw(u, v, px, py) >= 0 ? t : n, px, py) : onLine);
    splitEdge(t, k, w);
    return w;
  }

  /**
   * Die gekreuzten Dreiecke bis zum nächsten Knoten der Strecke entfernen und neu
   * vernetzen; eine feste Kante unterwegs wird zuerst geteilt.
   * @returns {number} der erreichte Knoten, −1: nicht möglich
   */
  function tunnel(a, b, start, type) {
    const cavity = [start.t];
    // Die gekreuzte Kante führt immer von rechts nach links der Strecke.
    const [left, right] = [[tri[start.t * 3 + next3(start.k)]], [tri[start.t * 3 + start.k]]];
    let { t, k } = start;
    for (;;) {
      if (fixed(t, k)) {
        const node = cut(a, b, { t, k }, false);
        return constrain(a, node, type) ? node : -1;
      }
      const n = nbr[t * 3 + k];
      const j = backOf(n, t);
      const apex = tri[n * 3 + prev3(j)];
      cavity.push(n);
      const side = orient(a, b, apex);
      if (side === 0) {
        retile(cavity, [a, ...left, apex], [a, ...right, apex], type);
        return apex;
      }
      if (side > 0) {
        left.push(apex);
        k = next3(j);
      } else {
        right.push(apex);
        k = prev3(j);
      }
      t = n;
    }
  }

  const key = (u, v) => u * 67_108_864 + v;

  /** Kanten rings um eine Aushöhlung: gerichtete Kante → Nachbar und Typ. */
  function rimOf(cavity) {
    const own = new Set(cavity);
    const rim = new Map();
    for (const t of cavity)
      for (let k = 0; k < 3; k += 1) {
        const { n, type, back } = sideOf(t, k);
        // Beide Seiten in der Aushöhlung (ein Ast, der hineinragt): nur der Typ zählt.
        rim.set(key(tri[t * 3 + k], tri[t * 3 + next3(k)]), own.has(n) ? { n: -1, type, back: -1 } : { n, type, back });
      }
    return rim;
  }
  /** Neue Dreiecke in die Aushöhlung setzen und mit dem Rand verbinden. */
  function fill(cavity, list, look, types = new Map()) {
    const rim = rimOf(cavity);
    for (const t of cavity) dropFace(t);
    const made = new Map();
    const faceIds = list.map(([a, b, c]) => {
      const t = addFace();
      setFace(t, a, b, c, look);
      [[a, b], [b, c], [c, a]].forEach(([u, v], k) => made.set(key(u, v), [t, k]));
      return t;
    });
    for (const [t, k, u, v] of faceIds.flatMap((face) => [0, 1, 2].map((i) => [face, i, tri[face * 3 + i], tri[face * 3 + next3(i)]]))) {
      const partner = made.get(key(v, u));
      const outer = rim.get(key(u, v)) ?? rim.get(key(v, u));
      const type = types.get(key(u, v)) ?? types.get(key(v, u)) ?? outer?.type ?? 0;
      if (partner) {
        nbr[t * 3 + k] = partner[0];
        edge[t * 3 + k] = type;
      } else setSide(t, k, outer.n, type, outer.back);
    }
    return faceIds;
  }
  /** Beide Seiten der neuen Kante als Pseudo-Polygone vernetzen (Anglada 1997). */
  function retile(cavity, left, right, type) {
    const list = [];
    /** Dreiecke links der Grundlinie P[0] → P[letzter]; die Punkte dazwischen liegen links davon. */
    const divide = (chain) => {
      const stack = [chain];
      while (stack.length) {
        const part = stack.pop();
        if (part.length < 3) continue;
        const [p, q] = [part[0], part.at(-1)];
        let best = 1;
        for (let i = 2; i < part.length - 1; i += 1) if (circle(p, q, part[best], part[i])) best = i;
        list.push([p, q, part[best]]);
        stack.push(part.slice(0, best + 1), part.slice(best));
      }
    };
    divide(left);
    divide(right.toReversed());
    const [a, b] = [left[0], left.at(-1)];
    fill(cavity, list, lookOf(cavity[0]), new Map([[key(a, b), type]]));
  }

  /**
   * Einen Knoten löschen und die Lücke neu vernetzen. Knoten auf der Hülle bleiben.
   * @returns {boolean} gelöscht
   */
  function remove(v) {
    const { ring, closed } = star(v);
    if (!closed || ring.length < 3) return false;
    // Zustand der grösseren Seite, falls der Knoten am Rand des Datengebiets liegt.
    const areas = new Map();
    for (const [t] of ring) {
      const id = `${inside[t]}|${tag[t]}`;
      const entry = areas.get(id) ?? { look: lookOf(t), size: 0 };
      entry.size += planArea(view, t);
      areas.set(id, entry);
    }
    const { look } = [...areas.values()].reduce((best, entry) => (entry.size > best.size ? entry : best));
    // Vieleck gegen den Uhrzeigersinn, dann Ohr um Ohr abschneiden.
    let outline = ring.map(([t, k]) => tri[t * 3 + next3(k)]);
    const list = [];
    while (outline.length > 3) {
      const n = outline.length;
      let ear = -1;
      for (let i = 0; i < n && ear < 0; i += 1) {
        const [p, q, r] = [outline[(i + n - 1) % n], outline[i], outline[(i + 1) % n]];
        if (orient(p, q, r) <= 0) continue;
        const free3 = outline.every((w) => w === p || w === q || w === r || orient(p, q, w) < 0 || orient(q, r, w) < 0 || orient(r, p, w) < 0);
        if (free3) ear = i;
      }
      if (ear < 0) return false;
      list.push([outline[(ear + n - 1) % n], outline[ear], outline[(ear + 1) % n]]);
      outline = outline.filter((_, i) => i !== ear);
    }
    if (orient(...outline) <= 0) return false;
    list.push(outline);
    const made = fill(ring.map(([t]) => t), list, look);
    gone.add(v);
    relax(made);
    return true;
  }

  return {
    view,
    get nodes() {
      return nodes;
    },
    get faces() {
      return faces;
    },
    alive,
    locate,
    star,
    insert,
    constrain,
    remove,
    /** Ganzzahlige Lage aus Metern. */
    toInt: ([mx, my]) => [Math.round((mx - ox) * unit), Math.round((my - oy) * unit)],
    inRange,
    setHeight: (v, value) => {
      z[v] = value;
    },
    /** Zustand bzw. Tag eines Dreiecks setzen. */
    setLook(t, look) {
      if (look.inside !== undefined) inside[t] = look.inside;
      if (look.tag !== undefined) tag[t] = look.tag;
    },
    /** Kompakte Daten ohne gelöschte Dreiecke und Knoten. @returns {TinData} */
    data() {
      const used = nodes - gone.size;
      const nodeId = new Uint32Array(nodes);
      const [nx, ny, nz] = [new Float64Array(used), new Float64Array(used), new Float64Array(used)];
      for (let v = 0, at = 0; v < nodes; v += 1) {
        if (gone.has(v)) continue;
        nodeId[v] = at;
        nx[at] = x[v];
        ny[at] = y[v];
        nz[at] = z[v];
        at += 1;
      }
      const count = faces - free.length;
      const faceId = new Int32Array(faces);
      for (let t = 0, at = 0; t < faces; t += 1) if (alive(t)) faceId[t] = at++;
      const out = { ox, oy, unit, x: nx, y: ny, z: nz, tri: new Uint32Array(3 * count), nbr: new Int32Array(3 * count), inside: new Uint8Array(count), edge: new Uint8Array(3 * count), tag: new Int32Array(count) };
      for (let t = 0; t < faces; t += 1) {
        if (!alive(t)) continue;
        const at = faceId[t];
        out.inside[at] = inside[t];
        out.tag[at] = tag[t];
        for (let k = 0; k < 3; k += 1) {
          const n = nbr[t * 3 + k];
          out.tri[at * 3 + k] = nodeId[tri[t * 3 + k]];
          out.nbr[at * 3 + k] = n < 0 ? -1 : faceId[n];
          out.edge[at * 3 + k] = edge[t * 3 + k];
        }
      }
      return out;
    },
  };
}

/** Fehler im Aufbau eines Netzes (für Tests): Drehsinn, Nachbarschaft, Kantentypen. */
export function meshFaults(data) {
  const { tri, nbr, edge } = data;
  const faults = [];
  for (let t = 0; t < tri.length / 3; t += 1) {
    if (!(planArea(data, t) > 0)) faults.push(`t${t}: orientation`);
    for (let k = 0; k < 3; k += 1) {
      const n = nbr[t * 3 + k];
      if (n < 0) continue;
      const j = [0, 1, 2].find((i) => nbr[n * 3 + i] === t && tri[n * 3 + i] === tri[t * 3 + next3(k)] && tri[n * 3 + next3(i)] === tri[t * 3 + k]);
      if (j === undefined) faults.push(`t${t}.${k}: neighbour ${n}`);
      else if (edge[n * 3 + j] !== edge[t * 3 + k]) faults.push(`t${t}.${k}: edge type`);
    }
  }
  return faults;
}
