import { LAYER_COLOR } from '../data/layerColor.js';
import { rampRgb } from '../data/colorRamps.js';
import { formatNumber, msg, t } from '../i18n/index.js';
import { tileFrame } from './splatLayer.js';
import { BORDER, sharpEdges } from './wireModel.js';

/**
 * @file 3D-Kantenmodell (gisTools/wireModel.js) als Ergebnis-Layer: Stil und Farben,
 * Draufsicht für die 2D-Karte und die Kanten als 3D-Linien für den Export.
 * Gezeichnet wird auf dem Globus in wireScene.js.
 * @module gisTools/wireLayer
 */

/** Kanten höchstens im Export (jede wird ein Feature). */
const MAX_EXPORT_EDGES = 500_000;

export const WIRE_COLORS = Object.freeze({ single: msg('One colour'), height: msg('Height'), bend: msg('Bend angle') });
export const WIRE_STYLE = Object.freeze({ colors: 'single', color: LAYER_COLOR, width: 1.2, bend: 0, hidden: 0.35, front: 3 });
const LIMITS = Object.freeze({ width: [0.5, 6], bend: [0, 90], hidden: [0, 1], front: [0, 50] });

/** Regler prüfen und übernehmen; Unbekanntes und Ungültiges bleibt, wie es war. */
export function mergeWireStyle(style, patch = {}) {
  const next = { ...WIRE_STYLE, ...style };
  if (Object.hasOwn(WIRE_COLORS, patch?.colors ?? '')) next.colors = patch.colors;
  if (/^#[0-9a-f]{6}$/i.test(patch?.color ?? '')) next.color = patch.color;
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const value = patch?.[key];
    if (value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value))) next[key] = Math.min(max, Math.max(min, Number(value)));
  }
  return next;
}

/** So viele Kanten zeigt der Stil. */
export const shownEdges = ({ model, symbology }) => sharpEdges(model, symbology.bend);

/** RGBA je Kantenende (acht Werte je Kante); gerechnet nur nach einer Änderung. */
export function wireColorsOf(entry) {
  const { model, symbology, ramp, invert, range } = entry;
  const cache = (entry.cache ??= {});
  const key = JSON.stringify([symbology.colors, symbology.color, ramp, invert, range]);
  if (cache.key === key) return cache.colors;
  const { pos, ends, bend, origin } = model;
  const colors = new Uint8Array(ends.length * 4).fill(255);
  const single = [1, 3, 5].map((c) => parseInt(symbology.color.slice(c, c + 2), 16));
  const table = Array.from({ length: 256 }, (_, i) => rampRgb(ramp, i / 255, invert).map(Math.round));
  const scale = 255 / Math.max(1e-9, range[1] - range[0]);
  for (let i = 0; i < ends.length; i += 1) {
    let color = single;
    if (symbology.colors === 'height') color = table[Math.min(255, Math.max(0, Math.round((pos[ends[i] * 3 + 2] + origin[2] - range[0]) * scale)))];
    // Ab 90° ist jede Kante scharf; der Rand des Netzes bleibt einfarbig.
    else if (symbology.colors === 'bend' && bend[i >> 1] !== BORDER) color = table[Math.min(255, Math.round((bend[i >> 1] / 90) * 255))];
    colors[i * 4] = color[0];
    colors[i * 4 + 1] = color[1];
    colors[i * 4 + 2] = color[2];
  }
  Object.assign(cache, { key, colors });
  return colors;
}

/** Draufsicht einer Kachel in ein Canvas (2D-Karte). */
export function paintWireTile(entry, project, canvas, x, y, level, size = 256) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const { model, symbology } = entry;
  const { pos, ends } = model;
  const frame = tileFrame(project, x, y, level, size, model.origin, 0);
  const colors = wireColorsOf(entry);
  const count = shownEdges(entry);
  // Kanten derselben Farbe in einem Zug.
  const paths = new Map();
  let [length, seen] = [0, 0];
  for (let e = 0; e < count; e += 1) {
    const [a, b] = [ends[e * 2] * 3, ends[e * 2 + 1] * 3];
    if (Math.max(pos[a], pos[b]) < frame.w || Math.min(pos[a], pos[b]) > frame.e || Math.max(pos[a + 1], pos[b + 1]) < frame.s || Math.min(pos[a + 1], pos[b + 1]) > frame.n) continue;
    const [ua, va] = frame.toPixel(pos[a], pos[a + 1]);
    const [ub, vb] = frame.toPixel(pos[b], pos[b + 1]);
    const pixels = Math.hypot(ub - ua, vb - va);
    length += pixels;
    seen += 1;
    // Was kleiner als ein halber Bildpunkt ist, sieht man nicht.
    if (pixels < 0.5) continue;
    const o = e * 8;
    const key = (colors[o] << 16) | (colors[o + 1] << 8) | colors[o + 2];
    let path = paths.get(key);
    if (!path) paths.set(key, (path = new Path2D()));
    path.moveTo(ua, va);
    path.lineTo(ub, vb);
  }
  if (!seen) return;
  // Dicht an dicht (Übersicht) feiner, sonst deckte das Netz alles zu.
  context.globalAlpha = Math.min(1, Math.max(0.15, length / seen / 8));
  context.lineWidth = symbology.width;
  for (const [key, path] of paths) {
    context.strokeStyle = `#${key.toString(16).padStart(6, '0')}`;
    context.stroke(path);
  }
}

/** Die gezeigten Kanten als Linien in WGS 84 mit der Höhe je Ende. */
export function wireFeatures(entry, inverse) {
  const count = shownEdges(entry);
  if (count > MAX_EXPORT_EDGES)
    throw new Error(t('{n} edges are too many for the export (at most {max}): raise the bend angle under Symbology, or calculate with a larger point spacing.', { n: formatNumber(count), max: formatNumber(MAX_EXPORT_EDGES) }));
  const { pos, ends, bend, origin } = entry.model;
  const point = (node) => {
    const [x, y, z] = [0, 1, 2].map((c) => pos[node * 3 + c] + origin[c]);
    return [...inverse(x, y).slice(0, 2), Math.round(z * 1000) / 1000];
  };
  return Array.from({ length: count }, (_, i) => ({
    id: `l${i + 1}`,
    name: `${t('Edge')} ${i + 1}`,
    kind: 'line',
    color: 'primary',
    properties: { bend: bend[i] === BORDER ? null : bend[i], border: bend[i] === BORDER ? 1 : 0, layer: 'wireframe' },
    geometry: { type: 'LineString', coordinates: [point(ends[i * 2]), point(ends[i * 2 + 1])] },
  }));
}
