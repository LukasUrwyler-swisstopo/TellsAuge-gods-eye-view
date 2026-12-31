import { LAYER_COLOR } from '../data/layerColor.js';
import { rampRgb } from '../data/colorRamps.js';
import { textBytes } from '../export/exportFormats.js';
import { msg, t } from '../i18n/index.js';
import { FACE_KINDS, ringsOf } from './brepModel.js';
import { tileFrame } from './splatLayer.js';

/**
 * @file 3D-BRep (gisTools/brepModel.js) als Ergebnis-Layer: Stil, Farben,
 * Draufsicht für die 2D-Karte und Export als CityJSON (OGC Community Standard,
 * Körper aus Begrenzungsflächen), OBJ und Tabelle der Flächen mit ihren Nachbarn.
 * Gezeichnet wird auf dem Globus in brepScene.js.
 * @module gisTools/brepLayer
 */

export const BREP_COLORS = Object.freeze({ face: msg('Each face its own'), single: msg('One colour'), height: msg('Height'), slope: msg('Slope') });
export const BREP_STYLE = Object.freeze({ colors: 'face', color: '#b9c4d6', edges: true, edgeColor: LAYER_COLOR, width: 1.4, relief: 0.6, front: 3 });
const LIMITS = Object.freeze({ width: [0.5, 6], relief: [0, 1], front: [0, 50] });

/** Regler prüfen und übernehmen; Unbekanntes und Ungültiges bleibt, wie es war. */
export function mergeBrepStyle(style, patch = {}) {
  const next = { ...BREP_STYLE, ...style };
  if (Object.hasOwn(BREP_COLORS, patch?.colors ?? '')) next.colors = patch.colors;
  for (const key of ['color', 'edgeColor']) if (/^#[0-9a-f]{6}$/i.test(patch?.[key] ?? '')) next[key] = patch[key];
  if (typeof patch?.edges === 'boolean') next.edges = patch.edges;
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const value = patch?.[key];
    if (value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value))) next[key] = Math.min(max, Math.max(min, Number(value)));
  }
  return next;
}

export const facesOf = ({ model }) => model.kinds.length;

/** Neigung (0° = flach) und Exposition (ab Nord, im Uhrzeigersinn) einer Fläche. */
export function lieOf({ normals }, face) {
  const [x, y, z] = normals.subarray(face * 3, face * 3 + 3);
  const slope = (Math.acos(Math.min(1, Math.abs(z))) * 180) / Math.PI;
  return { slope, aspect: slope < 0.5 ? null : ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360 };
}

const rgbOf = (hex) => [1, 3, 5].map((c) => parseInt(hex.slice(c, c + 2), 16));
/** Gut unterscheidbare, ruhige Farben: Farbton im goldenen Winkel. */
function faceRgb(face) {
  const h = (face * 137.508) % 360;
  const [s, l] = [0.42, 0.6 + 0.12 * ((face % 3) - 1)];
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

/** RGBA je Ecke jedes Dreiecks; gerechnet nur nach einer Änderung. */
export function brepColorsOf(entry) {
  const { model, symbology, ramp, invert, range } = entry;
  const cache = (entry.cache ??= {});
  const key = JSON.stringify([symbology.colors, symbology.color, ramp, invert, range]);
  if (cache.key === key) return cache.colors;
  const colors = new Uint8Array(model.tri.length * 4).fill(255);
  const table = Array.from({ length: 256 }, (_, i) => rampRgb(ramp, i / 255, invert).map(Math.round));
  const single = rgbOf(symbology.color);
  const scale = 255 / Math.max(1e-9, range[1] - range[0]);
  for (let i = 0; i < model.tri.length; i += 1) {
    const face = model.triFace[Math.floor(i / 3)];
    let color = single;
    if (symbology.colors === 'face') color = model.kinds[face] === FACE_KINDS.surface ? faceRgb(face) : [150, 156, 165];
    else if (symbology.colors === 'height') color = table[Math.min(255, Math.max(0, Math.round((model.pos[model.tri[i] * 3 + 2] + model.origin[2] - range[0]) * scale)))];
    else if (symbology.colors === 'slope') color = table[Math.min(255, Math.round((lieOf(model, face).slope / 90) * 255))];
    colors.set(color, i * 4);
  }
  Object.assign(cache, { key, colors });
  return colors;
}

/** Draufsicht einer Kachel in ein Canvas (2D-Karte): die Flächen von oben, ohne Wände und Boden. */
export function paintBrepTile(entry, project, canvas, x, y, level, size = 256) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const { model, symbology } = entry;
  const { pos, tri, triFace, kinds } = model;
  const frame = tileFrame(project, x, y, level, size, model.origin, 0);
  const colors = brepColorsOf(entry);
  const outside = (...nodes) => {
    const [xs, ys] = [nodes.map((node) => pos[node * 3]), nodes.map((node) => pos[node * 3 + 1])];
    return Math.max(...xs) < frame.w || Math.min(...xs) > frame.e || Math.max(...ys) < frame.s || Math.min(...ys) > frame.n;
  };
  const at = (node) => frame.toPixel(pos[node * 3], pos[node * 3 + 1]);
  for (let i = 0; i < triFace.length; i += 1) {
    const corners = [tri[i * 3], tri[i * 3 + 1], tri[i * 3 + 2]];
    if (kinds[triFace[i]] !== FACE_KINDS.surface || outside(...corners)) continue;
    const rgb = [0, 1, 2].map((c) => Math.round((colors[i * 12 + c] + colors[i * 12 + 4 + c] + colors[i * 12 + 8 + c]) / 3));
    context.beginPath();
    corners.forEach((node, k) => context[k ? 'lineTo' : 'moveTo'](...at(node)));
    context.closePath();
    // Der feine Strich schliesst die Fugen zwischen den Dreiecken.
    context.fillStyle = context.strokeStyle = `rgb(${rgb.join()})`;
    context.lineWidth = 0.7;
    context.fill();
    context.stroke();
  }
  if (!symbology.edges) return;
  context.strokeStyle = symbology.edgeColor;
  context.lineWidth = symbology.width;
  context.beginPath();
  for (let e = 0; e < model.ends.length; e += 2) {
    const [a, b] = [model.ends[e], model.ends[e + 1]];
    if (outside(a, b)) continue;
    context.moveTo(...at(a));
    context.lineTo(...at(b));
  }
  context.stroke();
}

const KIND_NAMES = Object.freeze([msg('Surface'), msg('Side wall'), msg('Base')]);
const round = (value, digits = 3) => Number(value.toFixed(digits));

/** CityJSON 2.0: ein Körper (Solid) oder, ohne geschlossene Hülle, Flächen (MultiSurface). */
export function brepCityJson({ model, name }, epsg) {
  const { pos, origin, boxes } = model;
  const surfaces = Array.from({ length: model.kinds.length }, (_, face) => ringsOf(model, face));
  return JSON.stringify({
    type: 'CityJSON',
    version: '2.0',
    transform: { scale: [0.001, 0.001, 0.001], translate: origin },
    metadata: { title: name, referenceSystem: `https://www.opengis.net/def/crs/EPSG/0/${epsg}`, geographicalExtent: Array.from(boxes, (value, i) => round(value + origin[i % 3])) },
    CityObjects: {
      brep: {
        type: 'OtherConstruction',
        attributes: { name, faces: model.kinds.length, area: round(model.areas.reduce((sum, value) => sum + value, 0)), ...(model.stats.volume === null ? {} : { volume: round(model.stats.volume) }) },
        geometry: [{ type: model.stats.closed ? 'Solid' : 'MultiSurface', lod: '2', boundaries: model.stats.closed ? [surfaces] : surfaces }],
      },
    },
    vertices: Array.from({ length: pos.length / 3 }, (_, i) => [0, 1, 2].map((k) => Math.round(pos[i * 3 + k] * 1000))),
  });
}

/** OBJ (Dreiecke, eine Gruppe je Fläche), Koordinaten als Abstände vom Ursprung. */
export function brepObj({ model, name }, epsg) {
  const lines = [`# ${name.replace(/\s+/g, ' ')}`, `# EPSG:${epsg}, origin ${model.origin.join(' ')}`];
  for (let i = 0; i < model.pos.length; i += 3) lines.push(`v ${round(model.pos[i])} ${round(model.pos[i + 1])} ${round(model.pos[i + 2])}`);
  let face = -1;
  model.triFace.forEach((own, i) => {
    if (own !== face) lines.push(`g face_${(face = own) + 1}`);
    lines.push(`f ${model.tri[i * 3] + 1} ${model.tri[i * 3 + 1] + 1} ${model.tri[i * 3 + 2] + 1}`);
  });
  return `${lines.join('\n')}\n`;
}

/** Tabelle der Flächen: Inhalt, Neigung, Exposition und die Nachbarflächen (Topologie). */
export function brepTable({ model }) {
  const next = Array.from({ length: model.kinds.length }, () => new Set());
  for (let e = 0; e < model.sides.length; e += 2) {
    const [a, b] = [model.sides[e], model.sides[e + 1]];
    if (b >= 0 && a !== b) {
      next[a].add(b + 1);
      next[b].add(a + 1);
    }
  }
  const rows = next.map((faces, face) => {
    const { slope, aspect } = lieOf(model, face);
    return [face + 1, t(KIND_NAMES[model.kinds[face]]), round(model.areas[face], 2), round(slope, 1), aspect === null ? '' : round(aspect, 1), ringsOf(model, face).reduce((sum, ring) => sum + ring.length, 0), [...faces].sort((a, b) => a - b).join(' ')];
  });
  return [[t('Face'), t('Kind'), `${t('Area')} m²`, `${t('Slope')} °`, `${t('Aspect')} °`, t('Corners'), t('Neighbouring faces')], ...rows].map((row) => row.join(';')).join('\r\n');
}

/** Dateien des Exports (ohne Metadaten). */
export const brepFiles = (entry, epsg, name) => [
  { name: `${name}.city.json`, bytes: textBytes(brepCityJson(entry, epsg)), type: 'application/json' },
  { name: `${name}.obj`, bytes: textBytes(brepObj(entry, epsg)), type: 'model/obj' },
  { name: `${name}_faces.csv`, bytes: textBytes(`\uFEFF${brepTable(entry)}`), type: 'text/csv' },
];
