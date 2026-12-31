import * as Cesium from 'cesium';
import { mercatorTileLattice } from '../data/lv95.js';
import { rampRgb } from '../data/colorRamps.js';
import { msg, t } from '../i18n/index.js';
import { classColor } from './lasColors.js';

/**
 * @file Splats (gisTools/splatModel.js) als Ergebnis-Layer: Lage auf dem Globus,
 * Farben und Stil, Draufsicht für die 2D-Karte und Export als PLY. Gezeichnet
 * wird auf dem Globus in splatScene.js. Es ist eine Darstellung, kein
 * Datenmodell: Der Layer liefert keine Werte an andere Werkzeuge.
 * @module gisTools/splatLayer
 */

/** Rand einer Scheibe in örtlichen Punktabständen: So überlappen sich die Nachbarn sicher. */
export const REACH = 1.9;
/** Knoten je Seite des Gitters Dateikoordinaten → Globus. */
const NODES = 16;
/** Licht aus Nordwesten (Ost, Nord, oben), wie eine Reliefschattierung. */
export const SUN = Object.freeze([-0.5, 0.5, 0.7071]);

export const SPLAT_COLORS = Object.freeze({ photo: msg('Photo (RGB)'), height: msg('Height'), class: msg('Class') });
export const SPLAT_STYLE = Object.freeze({ colors: 'photo', size: 1, soft: 1, relief: 0.35, front: 3 });
/** Grenzen der Regler [min, max]. */
const LIMITS = Object.freeze({ size: [0.1, 3], soft: [0, 1], relief: [0, 1], front: [0, 50] });

/** Regler prüfen und übernehmen; Unbekanntes und Ungültiges bleibt, wie es war. */
export function mergeSplatStyle(style, patch = {}) {
  const next = { ...SPLAT_STYLE, ...style };
  if (Object.hasOwn(SPLAT_COLORS, patch?.colors ?? '')) next.colors = patch.colors;
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const value = patch?.[key];
    if (value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value))) next[key] = Math.min(max, Math.max(min, Number(value)));
  }
  return next;
}

/** Rechteck aller Blöcke im Bezugssystem der Punkte [x0, y0, z0, x1, y1, z1]. */
export function modelBox({ boxes, origin }) {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < boxes.length; i += 1) {
    const axis = i % 6;
    box[axis] = axis < 3 ? Math.min(box[axis], boxes[i]) : Math.max(box[axis], boxes[i]);
  }
  return box.map((value, i) => value + origin[i % 3]);
}

/**
 * Die Lage auf dem Globus: ein örtliches System um die Mitte (nach dem
 * Kartengitter ausgerichtet) und darin ein Gitter, das Dateikoordinaten genau
 * abbildet (Projektion, Erdkrümmung und Geoid; dazwischen linear, der Fehler
 * bleibt bei 10 km Seitenlänge unter einem Zentimeter).
 * @param {{toWgs84: (x: number, y: number, z: number) => number[]}} frame data/cloudFrame.js
 */
export function placeModel(model, frame) {
  const box = modelBox(model);
  // Nie flach: Sonst wäre das Gitter entartet.
  for (let axis = 0; axis < 3; axis += 1) if (box[axis + 3] - box[axis] < 1) box[axis + 3] = box[axis] + 1;
  const world = (x, y, z) => {
    const [lon, lat, h] = frame.toWgs84(x, y, z);
    return Cesium.Cartesian3.fromDegrees(lon, lat, h);
  };
  const [cx, cy, cz] = [0, 1, 2].map((axis) => (box[axis] + box[axis + 3]) / 2);
  const centre = world(cx, cy, cz);
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(centre);
  const east = Cesium.Matrix4.multiplyByPoint(Cesium.Matrix4.inverseTransformation(enu, new Cesium.Matrix4()), world(cx + 100, cy, cz), new Cesium.Cartesian3());
  // Meridiankonvergenz: Gitternord ist nicht geografisch Nord.
  const matrix = Cesium.Matrix4.multiplyByMatrix3(enu, Cesium.Matrix3.fromRotationZ(Math.atan2(east.y, east.x)), new Cesium.Matrix4());
  const toLocal = Cesium.Matrix4.inverseTransformation(matrix, new Cesium.Matrix4());
  const nodes = new Float64Array(2 * (NODES + 1) ** 2 * 3);
  let at = 0;
  for (const z of [box[2], box[5]])
    for (let j = 0; j <= NODES; j += 1)
      for (let i = 0; i <= NODES; i += 1, at += 3) {
        const p = Cesium.Matrix4.multiplyByPoint(toLocal, world(box[0] + ((box[3] - box[0]) * i) / NODES, box[1] + ((box[4] - box[1]) * j) / NODES, z), new Cesium.Cartesian3());
        nodes.set([p.x, p.y, p.z], at);
      }
  return { matrix: Cesium.Matrix4.toArray(matrix), box, nodes };
}

/** Orte im örtlichen System des Globus (m), drei Werte je Punkt. */
export function localPositions({ pos, origin }, { box, nodes }) {
  const out = new Float32Array(pos.length);
  const row = (NODES + 1) * 3;
  const layer = row * (NODES + 1);
  const [sx, sy, sz] = [NODES / (box[3] - box[0]), NODES / (box[4] - box[1]), 1 / (box[5] - box[2])];
  const [ox, oy, oz] = [origin[0] - box[0], origin[1] - box[1], origin[2] - box[2]];
  for (let o = 0; o < out.length; o += 3) {
    const fx = (pos[o] + ox) * sx;
    const fy = (pos[o + 1] + oy) * sy;
    const w = (pos[o + 2] + oz) * sz;
    const i = Math.min(NODES - 1, Math.max(0, Math.floor(fx)));
    const j = Math.min(NODES - 1, Math.max(0, Math.floor(fy)));
    const u = fx - i;
    const v = fy - j;
    const a = j * row + i * 3;
    for (let c = 0; c < 3; c += 1) {
      const n = a + c;
      const low = (nodes[n] * (1 - u) + nodes[n + 3] * u) * (1 - v) + (nodes[n + row] * (1 - u) + nodes[n + row + 3] * u) * v;
      const m = n + layer;
      const high = (nodes[m] * (1 - u) + nodes[m + 3] * u) * (1 - v) + (nodes[m + row] * (1 - u) + nodes[m + row + 3] * u) * v;
      out[o + c] = low * (1 - w) + high * w;
    }
  }
  return out;
}

/** Höhenbereich für den Farbverlauf: 1. bis 99. Perzentil, damit Einzelpunkte ihn nicht strecken. */
export function heightRange({ pos, origin }) {
  const count = pos.length / 3;
  const step = Math.max(1, Math.floor(count / 100_000));
  const sample = new Float32Array(Math.ceil(count / step));
  for (let i = 0; i < sample.length; i += 1) sample[i] = pos[i * step * 3 + 2];
  sample.sort();
  const at = (share) => sample[Math.min(sample.length - 1, Math.floor(share * sample.length))] + origin[2];
  const [low, high] = [at(0.01), at(0.99)];
  return high > low ? [low, high] : [low - 0.5, low + 0.5];
}

/** RGBA je Splat nach dem Stil. */
export function splatColors({ model: splats, symbology, ramp, invert, range }) {
  const { count, pos, rgb, cls, origin } = splats;
  const out = new Uint8Array(count * 4);
  if (symbology.colors === 'photo' && rgb) {
    out.set(rgb);
    // Ohne Farbwert (Rand des Orthofotos): neutral grau.
    for (let o = 0; o < out.length; o += 4) if (!out[o + 3]) out.fill(150, o, o + 3);
    for (let o = 3; o < out.length; o += 4) out[o] = 255;
    return out;
  }
  const table = new Uint8Array(256 * 3);
  const byClass = symbology.colors === 'class';
  for (let i = 0; i < 256; i += 1) table.set(byClass ? [1, 3, 5].map((c) => parseInt(classColor(i).slice(c, c + 2), 16)) : rampRgb(ramp, i / 255, invert).map(Math.round), i * 3);
  const scale = 255 / Math.max(1e-9, range[1] - range[0]);
  for (let i = 0; i < count; i += 1) {
    const from = 3 * (byClass ? cls[i] : Math.min(255, Math.max(0, Math.round((pos[i * 3 + 2] + origin[2] - range[0]) * scale))));
    const o = i * 4;
    out[o] = table[from];
    out[o + 1] = table[from + 1];
    out[o + 2] = table[from + 2];
    out[o + 3] = 255;
  }
  return out;
}

/** Die Farben eines Eintrags, gerechnet nur nach einer Änderung (`cache` wie beim TIN). */
export function colorsOf(entry) {
  const cache = (entry.cache ??= {});
  const key = JSON.stringify([entry.symbology.colors, entry.ramp, entry.invert, entry.range]);
  if (cache.key !== key) Object.assign(cache, { key, colors: splatColors(entry) });
  return cache.colors;
}

/** Schattierung einer Scheibe (1 = waagrecht); dieselbe Formel im Shader (splatScene.js). */
const light = (nx, ny, nz, relief) => 1 + relief * (Math.min(1.35, Math.max(0.25, (nx * SUN[0] + ny * SUN[1] + nz * SUN[2]) / SUN[2])) - 1);

/** Anteil der Splats eines Blocks, der bei `pixel` Metern je Bildpunkt genügt. */
export const detailShare = (spacing, pixel) => Math.min(1, Math.max(0.01, (spacing / (0.9 * pixel)) ** 2));

/**
 * Eine Kachel der 2D-Karte im System der Daten: Rechteck (Abstände von
 * `origin`, um `pad` erweitert) und Abbildung auf Bildpunkte. Affin genügt:
 * Innerhalb einer Kachel ist die Verzerrung weit unter einem Bildpunkt.
 * @param {(lon: number, lat: number) => number[]} project Grad → System der Daten
 */
export function tileFrame(project, x, y, level, size, [ox, oy], pad) {
  const { nodes: n, step, eastAt, northAt } = mercatorTileLattice(x, y, level, size, 32, project);
  const last = n - 1;
  const span = last * step;
  const [e0, n0] = [eastAt[0] - ox, northAt[0] - oy];
  const [ax, ay] = [(eastAt[last] - eastAt[0]) / span, (northAt[last] - northAt[0]) / span];
  const [bx, by] = [(eastAt[last * n] - eastAt[0]) / span, (northAt[last * n] - northAt[0]) / span];
  const det = ax * by - bx * ay;
  const corners = [[0, 0], [size, 0], [0, size], [size, size]].map(([u, v]) => [e0 + u * ax + v * bx, n0 + u * ay + v * by]);
  return {
    /** Meter je Bildpunkt. */
    pixel: Math.sqrt(Math.abs(det)),
    w: Math.min(...corners.map((c) => c[0])) - pad,
    e: Math.max(...corners.map((c) => c[0])) + pad,
    s: Math.min(...corners.map((c) => c[1])) - pad,
    n: Math.max(...corners.map((c) => c[1])) + pad,
    toPixel: (east, north) => [((east - e0) * by - (north - n0) * bx) / det, ((north - n0) * ax - (east - e0) * ay) / det],
  };
}

/**
 * Draufsicht einer Kachel (2D-Karte): je Bildpunkt die höchste Scheibe.
 * @returns {Uint8ClampedArray|null} RGBA, oder null ohne Splats
 */
export function splatTile(entry, project, x, y, level, size = 256) {
  const { model: splats, symbology } = entry;
  const { pixel, w, e, s, n, toPixel } = tileFrame(project, x, y, level, size, splats.origin, splats.sizeUnit * 65535 * symbology.size);
  const { pos, turn, size: extent, starts, boxes, sizeUnit } = splats;
  const share = detailShare(splats.spacing, pixel);
  const grow = (symbology.size * sizeUnit) / Math.sqrt(share) / pixel;
  const colors = colorsOf(entry);
  const top = new Float32Array(size * size).fill(-Infinity);
  const from = new Int32Array(size * size).fill(-1);
  let any = false;
  for (let b = 0; b + 1 < starts.length; b += 1) {
    const o = b * 6;
    if (boxes[o] > e || boxes[o + 3] < w || boxes[o + 1] > n || boxes[o + 4] < s) continue;
    const end = starts[b] + Math.ceil((starts[b + 1] - starts[b]) * share);
    for (let i = starts[b]; i < end; i += 1) {
      const [u, v] = toPixel(pos[i * 3], pos[i * 3 + 1]);
      const r = Math.max(0.71, 0.5 * (extent[i * 4] + extent[i * 4 + 1]) * grow);
      if (u < -r || v < -r || u > size + r || v > size + r) continue;
      const z = pos[i * 3 + 2];
      for (let row = Math.max(0, Math.ceil(v - r - 0.5)); row <= Math.min(size - 1, v + r - 0.5); row += 1)
        for (let col = Math.max(0, Math.ceil(u - r - 0.5)); col <= Math.min(size - 1, u + r - 0.5); col += 1) {
          const d = ((col + 0.5 - u) ** 2 + (row + 0.5 - v) ** 2) / (r * r);
          // Wie auf dem Globus: zum Rand hin sinkt die Scheibe, die nähere Mitte gewinnt.
          const height = z - 0.5 * d * r * pixel;
          const k = row * size + col;
          if (d > 1 || height <= top[k]) continue;
          top[k] = height;
          from[k] = i;
          any = true;
        }
    }
  }
  if (!any) return null;
  const rgba = new Uint8ClampedArray(size * size * 4);
  for (let k = 0; k < from.length; k += 1) {
    const i = from[k];
    if (i < 0) continue;
    const [qx, qy, qz, qw] = [turn[i * 4] / 32767, turn[i * 4 + 1] / 32767, turn[i * 4 + 2] / 32767, turn[i * 4 + 3] / 32767];
    const shade = light(2 * (qx * qz + qw * qy), 2 * (qy * qz - qw * qx), 1 - 2 * (qx * qx + qy * qy), (symbology.relief * extent[i * 4 + 3]) / 65535);
    for (let c = 0; c < 3; c += 1) rgba[k * 4 + c] = colors[i * 4 + c] * shade;
    rgba[k * 4 + 3] = 255;
  }
  return rgba;
}

/**
 * Die Splats als PLY im Format des 3D Gaussian Splatting (Kerbl et al. 2023),
 * wie es SuperSplat und andere Betrachter lesen: Abstände (m) vom Ursprung
 * `offset` (x Ost, y Nord, z oben), Grössen als Logarithmus, Farbe als
 * Kugelflächenfunktion der Ordnung 0.
 */
export function splatPly(entry, epsg) {
  const { count, pos, turn, size, sizeUnit, origin } = entry.model;
  const colors = colorsOf(entry);
  const names = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
  const head = new TextEncoder().encode(['ply', 'format binary_little_endian 1.0', "comment Tell's Auge", `comment epsg ${epsg}`, `comment offset ${origin.join(' ')}`, `element vertex ${count}`, ...names.map((name) => `property float ${name}`), 'end_header', ''].join('\n'));
  const bytes = new Uint8Array(head.length + count * names.length * 4);
  bytes.set(head);
  const values = new Float32Array(count * names.length);
  // Der Rand der Scheibe (REACH) entspricht dem Abfall exp(−3): Standardabweichung = Radius / √6.
  const sigma = (sizeUnit * REACH * entry.symbology.size) / Math.sqrt(6);
  const opacity = Math.log(0.97 / 0.03);
  for (let i = 0, o = 0; i < count; i += 1) {
    for (let c = 0; c < 3; c += 1) values[o++] = pos[i * 3 + c];
    for (let c = 0; c < 3; c += 1) values[o++] = (colors[i * 4 + c] / 255 - 0.5) / 0.28209479177387814;
    values[o++] = opacity;
    for (let c = 0; c < 3; c += 1) values[o++] = Math.log(size[i * 4 + c] * sigma);
    values[o++] = turn[i * 4 + 3] / 32767;
    for (let c = 0; c < 3; c += 1) values[o++] = turn[i * 4 + c] / 32767;
  }
  // PLY ist hier Little Endian, wie jeder heutige Rechner.
  bytes.set(new Uint8Array(values.buffer), head.length);
  return bytes;
}

/** Quelle der Farben als Text (Kennzahlen, Metadaten). */
export const colorSourceText = (source) =>
  ({
    rgb: () => t('RGB of the point cloud'),
    ortho: () => t('Orthophoto of the same flight'),
    swissimage: () => t('SWISSIMAGE (current)'),
    height: () => t('Height'),
    class: () => t('Class'),
  })[source]?.() ?? '';
