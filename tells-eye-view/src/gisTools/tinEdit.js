import { EDGE, MARK, gradient, heightAt, openMesh, planArea, walk } from './tinMesh.js';

/**
 * @file Ein TIN bearbeiten, wie "Edit TIN" in ArcGIS Pro: Punkte, Bruchkanten
 * (hart/weich) und Polygone (Clip, Erase, Replace, Tag-Werte), dazu Knoten
 * löschen und ihre Höhe ändern. Ausserdem Kennzahlen, Höhen und Raster eines TIN.
 *
 * Lagen stehen in Metern im Bezugssystem des TIN. Hart und weich unterscheiden sich
 * im Netz nur durch den Kantentyp: Innerhalb der Dreiecke ist die Höhe linear, die
 * Form also dieselbe.
 * @module gisTools/tinEdit
 */

const CLEAR = 3;
/** Rand um das TIN (m), bis zu dem Linien und Polygone ausserhalb berücksichtigt werden. */
const PAD = 1;
/** Knoten so nah an einer Linie (m) gelten als auf ihr. */
const ON_LINE = 0.005;

// ── Lagebeziehungen ─────────────────────────────────────────────────────────
/** Ring auf eine Halbebene zuschneiden (links der Geraden a → b). */
export function clipHalf(ring, ax, ay, bx, by) {
  const out = [];
  const side = ([x, y]) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  for (let i = 0; i < ring.length; i += 1) {
    const [p, q] = [ring[i], ring[(i + 1) % ring.length]];
    const [sp, sq] = [side(p), side(q)];
    if (sp >= 0) out.push(p);
    if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
      const f = sp / (sp - sq);
      out.push(p.map((v, k) => v + f * (q[k] - v)));
    }
  }
  return out;
}
/** Ein Ring (beliebig) geschnitten mit einem konvexen Vieleck (gegen den Uhrzeigersinn). */
export function clipToConvex(ring, convex) {
  let out = ring;
  for (let i = 0; i < convex.length && out.length; i += 1) {
    const [a, b] = [convex[i], convex[(i + 1) % convex.length]];
    out = clipHalf(out, a[0], a[1], b[0], b[1]);
  }
  return out;
}

/** Teile eines Linienzugs in einem Rechteck (Liang & Barsky 1984). */
export function clipLine(points, [x0, y0, x1, y1]) {
  const parts = [];
  let open = null;
  for (let i = 1; i < points.length; i += 1) {
    const [p, q] = [points[i - 1], points[i]];
    let [from, to] = [0, 1];
    for (const [d, room] of [[p[0] - q[0], p[0] - x0], [q[0] - p[0], x1 - p[0]], [p[1] - q[1], p[1] - y0], [q[1] - p[1], y1 - p[1]]]) {
      if (d === 0 && room < 0) to = -1;
      else if (d < 0) from = Math.max(from, room / d);
      else if (d > 0) to = Math.min(to, room / d);
    }
    if (from >= to) {
      open = null;
      continue;
    }
    const at = (f) => (f === 0 ? p : f === 1 ? q : p.map((v, k) => v + f * (q[k] - v)));
    if (!open || from > 0) parts.push((open = [at(from)]));
    open.push(at(to));
    if (to < 1) open = null;
  }
  return parts;
}

/** Stützpunkte ergänzen, bis keine Teilstrecke länger als `step` ist. */
export function densify(points, step) {
  if (!(step > 0)) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length; i += 1) {
    const [p, q] = [points[i - 1], points[i]];
    const n = Math.min(100_000, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / step - 1e-9));
    for (let k = 1; k <= n; k += 1) out.push(k === n ? q : p.map((v, c) => v + (k / n) * (q[c] - v)));
  }
  return out;
}

/** Ob ein Punkt in den Ringen liegt (gerade-ungerade, Löcher eingeschlossen). */
function inRings(rings, px, py) {
  let inside = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const [[ax, ay], [bx, by]] = [ring[i], ring[j]];
      if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
    }
  return inside;
}

// ── Lesen ───────────────────────────────────────────────────────────────────
/** Höhe des TIN an einer Stelle (m); NaN ausserhalb des Datengebiets. `face`: das Dreieck. */
export function createSampler(data) {
  let last = 0;
  const { ox, oy, unit, inside } = data;
  const faceAt = (mx, my) => {
    if (!inside.length) return -1;
    const t = walk(data, (mx - ox) * unit, (my - oy) * unit, last);
    last = t < 0 ? -1 - t : t;
    return t >= 0 && inside[t] ? t : -1;
  };
  return {
    faceAt,
    at(mx, my) {
      const t = faceAt(mx, my);
      return t < 0 ? Number.NaN : heightAt(data, t, (mx - ox) * unit, (my - oy) * unit);
    },
  };
}

/** Ausdehnung [xMin, yMin, xMax, yMax] der Dreiecke im Datengebiet (m), oder null. */
export function tinBox({ x, y, tri, inside, ox, oy, unit }) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tri.length; i += 1) {
    if (!inside[(i / 3) | 0]) continue;
    const v = tri[i];
    if (x[v] < box[0]) box[0] = x[v];
    if (y[v] < box[1]) box[1] = y[v];
    if (x[v] > box[2]) box[2] = x[v];
    if (y[v] > box[3]) box[3] = y[v];
  }
  return box[0] < box[2] ? [ox + box[0] / unit, oy + box[1] / unit, ox + box[2] / unit, oy + box[3] / unit] : null;
}

/** Knoten der Dreiecke im Datengebiet: je Knoten 1. */
export function usedNodes({ x, tri, inside }) {
  const used = new Uint8Array(x.length);
  for (let i = 0; i < tri.length; i += 1) if (inside[(i / 3) | 0]) used[tri[i]] = 1;
  return used;
}

/** Kennzahlen des Datengebiets. */
export function tinStats(data) {
  const { z, inside, edge, nbr } = data;
  const stats = { faces: 0, nodes: 0, area: 0, surface: 0, min: Infinity, max: -Infinity, hard: 0, soft: 0 };
  for (let t = 0; t < inside.length; t += 1) {
    if (!inside[t]) continue;
    const size = planArea(data, t);
    const [gx, gy] = gradient(data, t);
    stats.faces += 1;
    stats.area += size;
    stats.surface += size * Math.sqrt(1 + gx * gx + gy * gy);
    for (let k = 0; k < 3; k += 1) {
      const type = edge[t * 3 + k];
      // Jede innere Kante gehört zu zwei Dreiecken.
      const share = nbr[t * 3 + k] >= 0 && inside[nbr[t * 3 + k]] ? 0.5 : 1;
      if (type === EDGE.hard) stats.hard += share;
      else if (type === EDGE.soft) stats.soft += share;
    }
  }
  const used = usedNodes(data);
  for (let v = 0; v < used.length; v += 1) {
    if (!used[v]) continue;
    stats.nodes += 1;
    if (z[v] < stats.min) stats.min = z[v];
    if (z[v] > stats.max) stats.max = z[v];
  }
  return stats;
}

/** Das TIN als Höhenraster: Zellen, deren Mitte in einem Dreieck des Datengebiets liegt. */
export function rasterizeTin(data, grid) {
  const { x, y, tri, inside, ox, oy, unit } = data;
  const values = new Float32Array(grid.width * grid.height).fill(Number.NaN);
  const [gx, gy, cell] = [(grid.originX - ox) * unit, (grid.originY - oy) * unit, grid.res * unit];
  for (let t = 0; t < inside.length; t += 1) {
    if (!inside[t]) continue;
    const [a, b, c] = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]];
    const [ax, ay, bx, by, cx, cy] = [x[a], y[a], x[b], y[b], x[c], y[c]];
    const c0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - gx) / cell - 0.5));
    const c1 = Math.min(grid.width - 1, Math.floor((Math.max(ax, bx, cx) - gx) / cell - 0.5));
    const r0 = Math.max(0, Math.ceil((gy - Math.max(ay, by, cy)) / cell - 0.5));
    const r1 = Math.min(grid.height - 1, Math.floor((gy - Math.min(ay, by, cy)) / cell - 0.5));
    for (let row = r0; row <= r1; row += 1) {
      const py = gy - (row + 0.5) * cell;
      for (let col = c0; col <= c1; col += 1) {
        const px = gx + (col + 0.5) * cell;
        if ((bx - ax) * (py - ay) - (by - ay) * (px - ax) < 0 || (cx - bx) * (py - by) - (cy - by) * (px - bx) < 0 || (ax - cx) * (py - cy) - (ay - cy) * (px - cx) < 0) continue;
        values[row * grid.width + col] = heightAt(data, t, px, py);
      }
    }
  }
  return values;
}

// ── Gebiete ─────────────────────────────────────────────────────────────────
/**
 * Ringe als Kanten einfügen und je Dreieck angeben, ob es darin liegt.
 * @param {object} mesh aus `openMesh`
 * @param {number[][][][]} polygons je Polygon seine Ringe [x, y, z?] in Metern; ohne z auf der Oberfläche
 * @returns {{within: Int32Array, failed: number}} `within`: Nummer des Polygons (ab 1), 0 ausserhalb
 */
function enclose(mesh, polygons, type, drape) {
  let failed = 0;
  const plain = [];
  for (const rings of polygons) {
    const own = [];
    for (const ring of rings) {
      const ids = ring.map((p) => mesh.insert(...mesh.toInt(p), drape ? Number.NaN : p[2]));
      own.push(ring.map((p) => mesh.toInt(p)));
      ids.forEach((v, i) => {
        const w = ids[(i + 1) % ids.length];
        if (v !== w && (v < 0 || w < 0 || !mesh.constrain(v, w, type | MARK, drape))) failed += 1;
      });
    }
    plain.push(own);
  }
  // Gebiete zwischen den Umrissen; über ihre Lage entscheidet je das grösste Dreieck.
  const { view, faces } = mesh;
  const within = new Int32Array(faces);
  const seen = new Uint8Array(faces);
  for (let start = 0; start < faces; start += 1) {
    if (seen[start] || !mesh.alive(start)) continue;
    const region = [start];
    seen[start] = 1;
    let [widest, size] = [start, 0];
    for (let i = 0; i < region.length; i += 1) {
      const t = region[i];
      const own = planArea(view, t);
      if (own > size) [widest, size] = [t, own];
      for (let k = 0; k < 3; k += 1) {
        const n = view.nbr[t * 3 + k];
        if (n < 0 || seen[n] || view.edge[t * 3 + k] & MARK) continue;
        seen[n] = 1;
        region.push(n);
      }
    }
    const mean = (axis) => (axis[view.tri[widest * 3]] + axis[view.tri[widest * 3 + 1]] + axis[view.tri[widest * 3 + 2]]) / 3;
    const [cx, cy] = [mean(view.x), mean(view.y)];
    const own = plain.findIndex((rings) => inRings(rings, cx, cy)) + 1;
    if (own) for (const t of region) within[t] = own;
  }
  for (let i = 0; i < 3 * faces; i += 1) view.edge[i] &= CLEAR;
  return { within, failed };
}

/** Alles ausserhalb eines Rings aus dem Datengebiet nehmen; die Oberfläche darin bleibt genau gleich. */
export function clipTin(data, rings, type = EDGE.hard) {
  const mesh = openMesh(data);
  const { within, failed } = enclose(mesh, [boxed(data, rings)], type, true);
  for (let t = 0; t < mesh.faces; t += 1) if (mesh.alive(t) && !within[t]) mesh.setLook(t, { inside: 0 });
  return { data: mesh.data(), failed };
}

/** Rechteck um alle Knoten, mit Rand. */
function hullBox({ x, y, ox, oy, unit }) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < x.length; i += 1) {
    if (x[i] < x0) x0 = x[i];
    if (x[i] > x1) x1 = x[i];
    if (y[i] < y0) y0 = y[i];
    if (y[i] > y1) y1 = y[i];
  }
  return [ox + x0 / unit - PAD, oy + y0 / unit - PAD, ox + x1 / unit + PAD, oy + y1 / unit + PAD];
}
/** Ringe auf ein Rechteck beschränken, sonst auf die Umgebung des TIN (ein Polygon darf viel grösser sein). */
function boxed(data, rings, [x0, y0, x1, y1] = hullBox(data)) {
  return rings.map((ring) => clipToConvex(ring, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]])).filter((ring) => ring.length > 2);
}

/**
 * Polygone in Durchgänge aufteilen, in denen sich ihre Rechtecke nicht berühren: So genügt
 * je Durchgang ein Gang durchs Netz, und bei Überlappungen gilt das spätere Polygon.
 */
function inRounds(jobs) {
  const placed = [];
  const rounds = [];
  for (const job of jobs) {
    const [xs, ys] = [0, 1].map((k) => job.rings[0].map((p) => p[k]));
    const least = (list) => list.reduce((a, b) => Math.min(a, b));
    const most = (list) => list.reduce((a, b) => Math.max(a, b));
    const box = [least(xs) - 0.01, least(ys) - 0.01, most(xs) + 0.01, most(ys) + 0.01];
    let round = 0;
    for (const other of placed) if (box[0] <= other.box[2] && other.box[0] <= box[2] && box[1] <= other.box[3] && other.box[1] <= box[3]) round = Math.max(round, other.round + 1);
    placed.push({ box, round });
    (rounds[round] ??= []).push(job);
  }
  return rounds;
}

// ── Bearbeiten ──────────────────────────────────────────────────────────────
/** Arten der Bearbeitung und die Geometrie, die sie brauchen. */
export const TIN_OPERATIONS = Object.freeze({
  'mass-points': 'point',
  'node-height': 'point',
  'delete-nodes': 'point',
  line: 'line',
  outline: 'polygon',
  replace: 'polygon',
  erase: 'polygon',
  clip: 'polygon',
  tag: 'polygon',
  'delete-inside': 'polygon',
});

/**
 * Eine Bearbeitung ausführen.
 * @param {import('./tinMesh.js').TinData} data bleibt unverändert
 * @param {object} op
 * @param {keyof typeof TIN_OPERATIONS} op.kind
 * @param {Array} op.shapes Punkte [x, y, z?], Linien [[x, y, z?] …] oder Polygone [Ring, Loch …]
 * @param {{mode: 'given'|'surface'|'constant'|'offset'|'lowest', value?: number}} op.height
 *   `given`: Höhe der Geometrie; `surface`: das TIN selbst; `offset`: TIN + Wert;
 *   `lowest`: tiefste Höhe am Umriss (nur `replace`)
 * @param {boolean} [op.soft] weiche statt harte Kanten
 * @param {number} [op.step] grösster Abstand der Stützpunkte entlang von Linien und Umrissen (m)
 * @param {boolean} [op.extend] das Datengebiet über den bisherigen Rand erweitern
 * @param {number[]} [op.bounds] [xMin, yMin, xMax, yMax]: so weit reicht `replace` mit `extend` höchstens
 * @param {number} [op.heal] `replace` mit `extend`: auch Dreiecke zwischen der Fläche und dem
 *   Datengebiet aufnehmen, deren Kanten höchstens so lang sind (m), z.B. am Ufer
 * @param {number} [op.tag]
 * @returns {{data: object, report: {done: number, outside: number, noHeight: number, kept: number, failed: number, heights: number[]}}}
 */
export function applyEdit(data, { kind, shapes, height = { mode: 'given' }, soft = false, step = 0, extend = false, bounds = null, heal = 0, tag = 0 }) {
  // Ein Umriss als Bruchkante: jeder Ring eine geschlossene Linie.
  if (kind === 'outline') return applyEdit(data, { kind: 'line', shapes: shapes.flatMap((rings) => rings.map((ring) => [...ring, ring[0]])), height, soft, step, extend });
  const mesh = openMesh(data);
  const surface = createSampler(data);
  const report = { done: 0, outside: 0, noHeight: 0, kept: 0, failed: 0, heights: [] };
  const type = soft ? EDGE.soft : EDGE.hard;
  const { value = Number.NaN } = height;
  const drape = height.mode === 'surface';
  /** Höhe eines Punkts nach der Regel; NaN: keine. */
  const levelOf = ([x, y, z]) => (height.mode === 'constant' ? value : height.mode === 'offset' ? surface.at(x, y) + value : drape ? surface.at(x, y) : (z ?? Number.NaN));
  const reachable = (p) => mesh.inRange(...mesh.toInt(p));
  const look = { inside: extend ? 1 : 0, tag: 0 };
  /** Dreiecke um einen Knoten ins Datengebiet nehmen. */
  const adopt = (v) => {
    for (const [t] of mesh.star(v).ring) mesh.setLook(t, { inside: 1 });
  };
  const box = hullBox(data);
  const spacing = () => {
    const stats = tinStats(data);
    return stats.nodes ? Math.sqrt(stats.area / stats.nodes) : 1;
  };

  if (kind === 'mass-points') {
    for (const point of shapes) {
      const inside = surface.at(point[0], point[1]);
      if (!reachable(point) || (inside !== inside && !extend)) report.outside += 1;
      else {
        const z = levelOf(point);
        if (z !== z) {
          report.noHeight += 1;
          continue;
        }
        const v = mesh.insert(...mesh.toInt(point), z, look);
        if (inside !== inside) adopt(v);
        report.done += 1;
      }
    }
  } else if (kind === 'node-height' || kind === 'delete-nodes') {
    for (const point of shapes) {
      if (surface.faceAt(point[0], point[1]) < 0) {
        report.outside += 1;
        continue;
      }
      const v = nearestNode(mesh, mesh.toInt(point));
      if (kind === 'delete-nodes') {
        if (mesh.remove(v)) report.done += 1;
        else report.kept += 1;
        continue;
      }
      // Der Zuschlag gilt für die Höhe des Knotens selbst.
      const z = height.mode === 'offset' ? mesh.view.z[v] + value : levelOf(point);
      if (z === z) {
        mesh.setHeight(v, z);
        report.done += 1;
      } else report.noHeight += 1;
    }
  } else if (kind === 'line') {
    // Relativ zur Oberfläche: dazwischen soll die Linie ihr auch folgen.
    const gap = step > 0 ? step : height.mode === 'offset' ? spacing() : 0;
    for (const line of shapes) {
      const parts = extend ? (line.every(reachable) ? [line] : []) : clipLine(line, box);
      if (!parts.length) {
        report.outside += 1;
        continue;
      }
      let good = true;
      let touched = extend;
      for (const part of parts) {
        const points = densify(part, gap);
        const levels = points.map(levelOf);
        const onTin = points.map((p) => surface.faceAt(p[0], p[1]) >= 0);
        touched ||= onTin.some(Boolean) || crossesTin(surface, points);
        // Ausserhalb des Datengebiets genügt die nächste bekannte Höhe: dort gibt es keine Dreiecke.
        if (height.mode === 'offset' && !extend) fillLevels(levels);
        if (!drape && levels.some((z) => z !== z)) {
          report.noHeight += 1;
          good = false;
          continue;
        }
        const ids = points.map((p, i) => mesh.insert(...mesh.toInt(p), drape ? Number.NaN : levels[i], look));
        for (let i = 1; i < ids.length; i += 1) {
          if (ids[i] === ids[i - 1]) continue;
          if (!mesh.constrain(ids[i - 1], ids[i], type, drape)) report.failed += 1;
          else if (!drape) level(mesh, ids[i - 1], ids[i]);
        }
        if (extend) for (const v of new Set(ids)) adopt(v);
      }
      if (!touched) report.outside += 1;
      else if (good) report.done += 1;
    }
  } else if (kind === 'delete-inside') {
    const polygons = shapes.map((rings) => rings.map((ring) => ring.map(mesh.toInt)));
    const used = usedNodes(data);
    for (let v = 0; v < used.length; v += 1) {
      if (!used[v] || !polygons.some((rings) => inRings(rings, data.x[v], data.y[v]))) continue;
      if (mesh.remove(v)) report.done += 1;
      else report.kept += 1;
    }
  } else {
    const flat = kind === 'replace';
    const jobs = [];
    for (const rings of shapes) {
      const own = extend && flat ? (bounds ? boxed(data, rings, bounds) : rings.every((ring) => ring.every(reachable)) ? rings : []) : boxed(data, rings);
      const outline = own[0] ? densify([...own[0], own[0][0]], spacing()) : [];
      const levels = outline.map(([x, y]) => surface.at(x, y)).filter((z) => z === z);
      if (!own.length || (!levels.length && !(extend && flat) && !encloses(data, own))) {
        report.outside += 1;
        continue;
      }
      if (!flat) {
        jobs.push({ rings: own, level: Number.NaN });
        continue;
      }
      const given = own.flat().map((p) => p[2]).filter(Number.isFinite);
      const low = levels.length ? levels.reduce((a, b) => Math.min(a, b)) : Number.NaN;
      const level = height.mode === 'lowest' ? low : height.mode === 'offset' ? low + value : height.mode === 'constant' ? value : given.reduce((a, b) => a + b, 0) / given.length;
      if (level !== level) report.noHeight += 1;
      else jobs.push({ rings: own, level });
    }
    /** Umriss mit Zwischenpunkten; in Lücken so dicht, dass kurze Dreiecke zum Ufer entstehen. */
    const rim = (ring) => {
      const base = densify([...ring, ring[0]], step);
      if (!(heal > 0)) return base.slice(0, -1);
      return base.slice(1).flatMap((q, i) => densify([base[i], q], heal / 2).slice(0, -1).filter(([x, y], k) => !k || surface.faceAt(x, y) < 0));
    };
    // Ebene Flächen haben je ihre Höhe, alles andere geht in einem Zug.
    const groups = flat ? inRounds(jobs) : jobs.length ? [jobs] : [];
    if (flat) report.heights.push(...jobs.map(({ level }) => level));
    for (const group of groups) {
      const polygons = group.map(({ rings, level }) => rings.map((ring) => rim(ring).map(([x, y]) => [x, y, level])));
      const { within, failed } = enclose(mesh, polygons, type, !flat);
      report.failed += failed;
      report.done += group.length;
      const shore = extend && flat && heal > 0 ? new Uint8Array(mesh.nodes) : null;
      for (let t = 0; t < mesh.faces; t += 1) {
        if (!mesh.alive(t)) continue;
        if (kind === 'clip') {
          if (!within[t]) mesh.setLook(t, { inside: 0 });
        } else if (within[t]) {
          if (kind === 'erase') mesh.setLook(t, { inside: 0 });
          else if (kind === 'tag') mesh.setLook(t, { tag });
          else {
            if (extend) mesh.setLook(t, { inside: 1 });
            for (let k = 0; k < 3; k += 1) {
              const v = mesh.view.tri[t * 3 + k];
              mesh.setHeight(v, group[within[t] - 1].level);
              if (shore) shore[v] = 1;
            }
          }
        }
      }
      if (shore) bridge(mesh, shore, heal);
    }
  }
  return { data: mesh.data(), report };
}

/**
 * Knoten ganz nahe an der Kante a – b bekommen deren Höhe. Sonst stünde neben einer Linie,
 * die aus dem Raster selbst stammt, das alte Gelände: Bruchteile eines Millimeters daneben.
 */
function level(mesh, a, b) {
  const { x, y, z, tri, unit } = mesh.view;
  const [dx, dy] = [x[b] - x[a], y[b] - y[a]];
  const length = Math.hypot(dx, dy);
  const seen = new Set([a, b]);
  const open = [a, b];
  while (open.length) {
    for (const [t] of mesh.star(open.pop()).ring)
      for (let k = 0; k < 3; k += 1) {
        const v = tri[t * 3 + k];
        if (seen.has(v)) continue;
        const along = ((x[v] - x[a]) * dx + (y[v] - y[a]) * dy) / length;
        const off = Math.abs((x[v] - x[a]) * dy - (y[v] - y[a]) * dx) / length;
        if (along <= 0 || along >= length || off > ON_LINE * unit) continue;
        seen.add(v);
        open.push(v);
        mesh.setHeight(v, z[a] + (along / length) * (z[b] - z[a]));
      }
  }
}

/** Kurze Dreiecke zwischen den Knoten `shore` und ihrer Umgebung ins Datengebiet nehmen. */
function bridge({ view, faces, alive, setLook }, shore, limit) {
  const { x, y, tri, nbr, inside, unit } = view;
  // Nur zu Knoten mit Daten, nicht zu Resten in einem Loch.
  const known = new Uint8Array(shore.length);
  for (let t = 0; t < faces; t += 1) if (alive(t) && inside[t]) for (let k = 0; k < 3; k += 1) known[tri[t * 3 + k]] = 1;
  const isShort = (t) => {
    const [a, b, c] = tri.subarray(t * 3, t * 3 + 3);
    return known[a] && known[b] && known[c] && Math.max(Math.hypot(x[a] - x[b], y[a] - y[b]), Math.hypot(x[b] - x[c], y[b] - y[c]), Math.hypot(x[c] - x[a], y[c] - y[a])) <= limit * unit;
  };
  const taken = [];
  const take = (t) => {
    setLook(t, { inside: 1 });
    taken.push(t);
  };
  for (let t = 0; t < faces; t += 1) if (alive(t) && !inside[t] && [0, 1, 2].some((k) => shore[tri[t * 3 + k]]) && isShort(t)) take(t);
  // Ecken des Ufers: ganz umschlossen, ohne die Wasserfläche zu berühren.
  for (let i = 0; i < taken.length; i += 1)
    for (let k = 0; k < 3; k += 1) {
      const n = nbr[taken[i] * 3 + k];
      if (n >= 0 && !inside[n] && isShort(n) && [0, 1, 2].every((j) => nbr[n * 3 + j] >= 0 && inside[nbr[n * 3 + j]])) take(n);
    }
}

/** Fehlende Höhen vom nächsten Stützpunkt der Linie. */
function fillLevels(levels) {
  for (const order of [levels.keys(), [...levels.keys()].reverse()]) {
    let known = Number.NaN;
    for (const i of order) {
      if (levels[i] === levels[i]) known = levels[i];
      else levels[i] = known;
    }
  }
}
/** Ob ein Linienzug das Datengebiet zwischen seinen Stützpunkten berührt. */
function crossesTin(surface, points) {
  return points.some((p, i) => i > 0 && Array.from({ length: 50 }, (_, k) => (k + 1) / 51).some((f) => surface.faceAt(points[i - 1][0] + f * (p[0] - points[i - 1][0]), points[i - 1][1] + f * (p[1] - points[i - 1][1])) >= 0));
}
/** Ob ein Polygon Dreiecke umschliesst, obwohl sein Umriss keine berührt. */
function encloses({ x, y, ox, oy, unit, tri, inside }, rings) {
  return inside.some((on, t) => on && inRings(rings, ox + x[tri[t * 3]] / unit, oy + y[tri[t * 3]] / unit));
}

/** Der nächste Knoten: vom Dreieck an der Stelle aus zu immer näheren Nachbarn. */
function nearestNode(mesh, [px, py]) {
  const { view } = mesh;
  const t = mesh.locate(px, py);
  const face = t < 0 ? -1 - t : t;
  const far = (v) => Math.hypot(view.x[v] - px, view.y[v] - py);
  let best = [0, 1, 2].map((k) => view.tri[face * 3 + k]).reduce((a, b) => (far(b) < far(a) ? b : a));
  for (;;) {
    const around = mesh.star(best).ring.flatMap(([f]) => [0, 1, 2].map((k) => view.tri[f * 3 + k]));
    const next = around.reduce((a, b) => (far(b) < far(a) ? b : a), best);
    if (next === best) return best;
    best = next;
  }
}
