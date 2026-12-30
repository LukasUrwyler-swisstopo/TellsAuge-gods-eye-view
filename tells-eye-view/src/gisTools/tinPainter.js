import { formatNumber } from '../i18n/index.js';
import { gradient, heightAt, walk } from './tinMesh.js';
import { aspectClass, classIndex } from './tinStyle.js';

/**
 * @file Ein TIN in eine Web-Mercator-Kachel zeichnen (gisTools/analysisLayer.js).
 *
 * Oberfläche und Höhenlinien werden an den Bildpunkten abgetastet, von Dreieck zu
 * Dreieck: der Aufwand hängt nicht von der Grösse des Netzes ab. Kanten und Knoten kommen
 * aus den Dreiecken der Kachel; in der Übersicht, wo sie dichter als die Bildpunkte
 * lägen, bleiben nur Bruchkanten und der Rand.
 * @module gisTools/tinPainter
 */

/** Mehr Dreiecke je Kachel ergäben eine Farbfläche statt eines Netzes. */
const MAX_TILE_FACES = 16_000;
/** Abtastung der Höhenlinien (Bildpunkte). */
const CELL = 2;
/** Abstand zweier Beschriftungen in einer Kachel (Bildpunkte). */
const LABEL_GAP = 90;

const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Licht aus Nordwesten, 45° hoch (wie `hillshade` in analysisLayer.js). */
const shadeOf = (gx, gy) => 0.45 + 0.55 * Math.max(0, (0.5 * gx - 0.5 * gy + Math.SQRT1_2) / Math.sqrt(1 + gx * gx + gy * gy));

export function createTinPainter(tin, look) {
  const { x, y, z, tri, nbr, inside, edge, tag, ox, oy, unit } = tin;
  /** Zuletzt gesehenes Dreieck: Nachbarkacheln beginnen dort. */
  let last = 0;
  const stamp = new Uint32Array(inside.length);
  let round = 0;
  /** Bruchkanten und Rand des Datengebiets: [Dreieck, Kante, Art]. */
  const special = [];
  for (let i = 0; i < tri.length; i += 1) {
    const f = (i / 3) | 0;
    if (!inside[f]) continue;
    const n = nbr[i];
    const rim = n < 0 || !inside[n];
    if (rim || (edge[i] && f < n)) special.push([i, rim ? 'rim' : edge[i] === 2 ? 'hard' : 'soft']);
  }

  /** Farbe eines Dreiecks, oder null, wenn sie von der Höhe abhängt. */
  function faceColor(f, gx, gy) {
    const { by, rgb, uppers, classes, plain } = look.surface;
    if (by === 'elevation') return null;
    if (by === 'slope') return rgb[classIndex(uppers, (Math.atan(Math.hypot(gx, gy)) * 180) / Math.PI)] ?? plain;
    if (by === 'aspect') return rgb[aspectClass(gx, gy)];
    if (by === 'tag') return rgb[classes.findIndex((entry) => entry.tag === tag[f])] ?? plain;
    return plain;
  }

  /** @param {{size: number, step: number, nodes: number, eastAt: Float64Array, northAt: Float64Array}} lattice */
  function positions({ step, nodes, eastAt, northAt }) {
    return (px, py) => {
      const [u, v] = [(px - 0.5) / step, (py - 0.5) / step];
      const c = Math.min(nodes - 2, Math.max(0, Math.floor(u)));
      const r = Math.min(nodes - 2, Math.max(0, Math.floor(v)));
      const [fx, fy] = [u - c, v - r];
      const i = r * nodes + c;
      const at = (list) => (list[i] * (1 - fx) + list[i + 1] * fx) * (1 - fy) + (list[i + nodes] * (1 - fx) + list[i + nodes + 1] * fx) * fy;
      return [(at(eastAt) - ox) * unit, (at(northAt) - oy) * unit];
    };
  }
  const faceAt = (px, py) => {
    const f = walk(tin, px, py, last);
    last = f < 0 ? -1 - f : f;
    return f >= 0 && inside[f] ? f : -1;
  };

  /** Farben der Oberfläche als RGBA; null: nichts in der Kachel. `veil`: nur diese Farbe, durchscheinend. */
  function surface(size, at, veil = null) {
    const { rgb, uppers } = look.surface;
    const shade = look.surface.shade && !veil;
    const rgba = new Uint8ClampedArray(size * size * 4);
    let painted = false;
    let [face, gx, gy, light, color] = [-1, 0, 0, 1, null];
    for (let py = 0; py < size; py += 1)
      for (let px = 0; px < size; px += 1) {
        const [mx, my] = at(px + 0.5, py + 0.5);
        const f = faceAt(mx, my);
        if (f < 0) continue;
        if (f !== face) {
          face = f;
          [gx, gy] = gradient(tin, f);
          light = shade ? shadeOf(gx, gy) : 1;
          color = veil ?? faceColor(f, gx, gy);
        }
        const [r, g, b] = color ?? rgb[classIndex(uppers, heightAt(tin, f, mx, my))];
        const o = (py * size + px) * 4;
        rgba[o] = r * light;
        rgba[o + 1] = g * light;
        rgba[o + 2] = b * light;
        rgba[o + 3] = veil ? 90 : 255;
        painted = true;
      }
    return painted ? rgba : null;
  }

  /** Höhenlinien der Kachel: Strecken je Stufe (Marching Squares auf den Bildpunkten). */
  function contours(size, at) {
    const { step, every } = look.contours;
    const n = size / CELL + 1;
    const heights = new Float64Array(n * n).fill(Number.NaN);
    for (let r = 0; r < n; r += 1)
      for (let c = 0; c < n; c += 1) {
        const [mx, my] = at(c * CELL, r * CELL);
        const f = faceAt(mx, my);
        if (f >= 0) heights[r * n + c] = heightAt(tin, f, mx, my);
      }
    const levels = new Map();
    const isIndex = (k) => every > 0 && k % every === 0;
    for (let r = 0; r < n - 1; r += 1)
      for (let c = 0; c < n - 1; c += 1) {
        const corner = [heights[r * n + c], heights[r * n + c + 1], heights[(r + 1) * n + c + 1], heights[(r + 1) * n + c]];
        const [low, high] = [Math.min(...corner), Math.max(...corner)];
        if (low !== low) continue;
        const [k0, k1] = [Math.floor(low / step) + 1, Math.floor(high / step)];
        // Dichter als die Abtastung: nur noch Zähllinien, dann nichts.
        if (k1 - k0 > 1 && (!every || k1 - k0 > 2 * every)) continue;
        for (let k = k0; k <= k1; k += 1) {
          if (k1 - k0 > 1 && !isIndex(k)) continue;
          const level = k * step;
          const ends = [];
          for (let e = 0; e < 4; e += 1) {
            const [a, b] = [corner[e], corner[(e + 1) % 4]];
            if (a >= level === b >= level) continue;
            const f = (level - a) / (b - a);
            ends.push(e === 0 ? [c + f, r] : e === 1 ? [c + 1, r + f] : e === 2 ? [c + 1 - f, r + 1] : [c, r + 1 - f]);
          }
          if (ends.length === 4 && (low + high) / 2 >= level === corner[0] >= level) ends.push(ends.shift());
          if (!levels.has(k)) levels.set(k, []);
          for (let e = 0; e + 1 < ends.length; e += 2) levels.get(k).push(ends[e][0] * CELL, ends[e][1] * CELL, ends[e + 1][0] * CELL, ends[e + 1][1] * CELL);
        }
      }
    return [...levels].map(([k, lines]) => ({ level: k * step, index: isIndex(k), lines }));
  }

  function drawContours(context, size, at, { labels }) {
    const { color, indexColor, width, uppers, classes } = look.contours;
    const list = contours(size, at);
    context.lineCap = 'round';
    for (const { level, index, lines } of list) {
      context.beginPath();
      for (let i = 0; i < lines.length; i += 4) {
        context.moveTo(lines[i], lines[i + 1]);
        context.lineTo(lines[i + 2], lines[i + 3]);
      }
      context.strokeStyle = classes ? classes[classIndex(uppers, level)].color : index ? indexColor : color;
      context.lineWidth = index ? width * 2 : width;
      context.stroke();
    }
    if (!labels || !look.contours.labels) return;
    const taken = [];
    context.font = '600 11px "Segoe UI", sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.lineJoin = 'round';
    for (const { level, index, lines } of list) {
      if (!index) continue;
      // Nicht am Rand der Kachel: dort würde die Schrift abgeschnitten.
      for (let i = 0; i < lines.length; i += 4) {
        const [px, py] = [lines[i], lines[i + 1]];
        if (px < 30 || py < 10 || px > size - 30 || py > size - 10 || taken.some(([tx, ty]) => Math.hypot(tx - px, ty - py) < LABEL_GAP)) continue;
        taken.push([px, py]);
        const text = formatNumber(Number(level.toPrecision(8)));
        context.lineWidth = 3;
        context.strokeStyle = 'rgba(20, 20, 20, 0.85)';
        context.strokeText(text, px, py);
        context.fillStyle = '#fff';
        context.fillText(text, px, py);
        break;
      }
    }
  }

  /** Dreiecke, die das Rechteck berühren; null: zu viele. */
  function facesIn([x0, y0, x1, y1], seeds) {
    round += 1;
    const list = [];
    const touch = (f) => {
      if (stamp[f] === round) return;
      stamp[f] = round;
      const [a, b, c] = [tri[f * 3], tri[f * 3 + 1], tri[f * 3 + 2]];
      if (Math.max(x[a], x[b], x[c]) < x0 || Math.min(x[a], x[b], x[c]) > x1 || Math.max(y[a], y[b], y[c]) < y0 || Math.min(y[a], y[b], y[c]) > y1) return;
      list.push(f);
    };
    for (const f of seeds) touch(f);
    for (let i = 0; i < list.length; i += 1) {
      if (list.length > MAX_TILE_FACES) return null;
      for (let k = 0; k < 3; k += 1) if (nbr[list[i] * 3 + k] >= 0) touch(nbr[list[i] * 3 + k]);
    }
    return list;
  }

  /** Ausdehnung der Kachel mit Rand für Punkte und Linien, und ihre Dreiecke. */
  function facesOf(size, at) {
    const reach = Math.max(look.points.size, 2 * look.edges.width) + 2;
    const corners = [[-reach, -reach], [size + reach, -reach], [size + reach, size + reach], [-reach, size + reach]].map(([px, py]) => at(px, py));
    const box = [Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1]))];
    const seeds = new Set();
    for (let r = 0; r <= 8; r += 1)
      for (let c = 0; c <= 8; c += 1) {
        const f = walk(tin, ...at((c * size) / 8, (r * size) / 8), last);
        last = f < 0 ? -1 - f : f;
        // Ausserhalb der Hülle beginnt die Suche am Rand: das TIN kann kleiner als die Maschen sein.
        seeds.add(last);
      }
    return { box, faces: facesIn(box, seeds) };
  }
  const visibleFaces = (size, at) => facesOf(size, at).faces !== null;

  /**
   * @param {CanvasRenderingContext2D} context
   * @param {object} tile `size`, `lattice` (data/lv95.js mercatorTileLattice), `labels`,
   *   `toPixel(e, n)`: Lage in der Kachel aus Metern
   */
  function paint(context, { size, lattice, toPixel, labels = true }) {
    const at = positions(lattice);
    // Übersicht ohne Oberfläche: ein zu dichtes Netz erscheint als Tönung.
    const veil = !look.surface.on && look.edges.on && !visibleFaces(size, at);
    if (look.surface.on || veil) {
      const rgba = surface(size, at, veil ? hexRgb(look.edges.color) : null);
      if (rgba) {
        const image = context.createImageData(size, size);
        image.data.set(rgba);
        context.putImageData(image, 0, 0);
      }
    }
    if (look.edges.on || look.points.on) {
      const { box, faces } = facesOf(size, at);
      const known = new Map();
      const pixel = (v) => {
        let p = known.get(v);
        if (!p) known.set(v, (p = toPixel(ox + x[v] / unit, oy + y[v] / unit)));
        return p;
      };
      if (look.edges.on) drawEdges(context, faces, box, pixel, size);
      if (look.contours.on) drawContours(context, size, at, { labels });
      if (look.points.on && faces) drawPoints(context, faces, pixel);
    } else if (look.contours.on) drawContours(context, size, at, { labels });
  }

  function drawEdges(context, faces, [x0, y0, x1, y1], pixel, size) {
    const { by, color, width } = look.edges;
    const stroke = (list, style, line) => {
      if (!list.length) return;
      context.beginPath();
      for (const i of list) {
        const [a, b] = [pixel(tri[i]), pixel(tri[i % 3 === 2 ? i - 2 : i + 1])];
        context.moveTo(a[0], a[1]);
        context.lineTo(b[0], b[1]);
      }
      context.strokeStyle = style;
      context.lineWidth = line;
      context.stroke();
    };
    context.lineCap = 'round';
    if (faces) {
      const plain = [];
      for (const f of faces) if (inside[f]) for (let k = 0; k < 3; k += 1) if (nbr[f * 3 + k] < f) plain.push(f * 3 + k);
      // Dicht an dicht feiner gezeichnet, sonst deckte das Netz die Oberfläche zu.
      context.globalAlpha = Math.min(1, Math.max(0.15, (size / Math.sqrt(faces.length || 1)) / 14));
      stroke(plain, color, width);
      context.globalAlpha = 1;
    }
    const near = { rim: [], soft: [], hard: [] };
    for (const [i, type] of special) {
      const [a, b] = [tri[i], tri[i % 3 === 2 ? i - 2 : i + 1]];
      if (Math.max(x[a], x[b]) < x0 || Math.min(x[a], x[b]) > x1 || Math.max(y[a], y[b]) < y0 || Math.min(y[a], y[b]) > y1) continue;
      near[type].push(i);
    }
    for (const type of ['rim', 'soft', 'hard']) stroke(near[type], by === 'type' ? look.edges[type] : color, by === 'type' ? width * 2 : width);
  }

  function drawPoints(context, faces, pixel) {
    const { color, size, classes, uppers } = look.points;
    // Unter etwa drei Bildpunkten Abstand flössen die Punkte ineinander.
    const seen = new Set();
    const groups = new Map();
    for (const f of faces) {
      if (!inside[f]) continue;
      for (let k = 0; k < 3; k += 1) {
        const v = tri[f * 3 + k];
        if (seen.has(v)) continue;
        seen.add(v);
        const fill = classes ? classes[classIndex(uppers, z[v])].color : color;
        if (!groups.has(fill)) groups.set(fill, []);
        groups.get(fill).push(pixel(v));
      }
    }
    for (const [fill, list] of groups) {
      context.beginPath();
      for (const [px, py] of list) {
        context.moveTo(px + size / 2, py);
        context.arc(px, py, size / 2, 0, 2 * Math.PI);
      }
      context.fillStyle = fill;
      context.fill();
    }
  }

  return { paint, contours: (size, lattice) => contours(size, positions(lattice)) };
}
