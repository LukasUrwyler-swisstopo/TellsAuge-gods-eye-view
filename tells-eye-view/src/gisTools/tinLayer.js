import { formatNumber, t } from '../i18n/index.js';
import { mercatorTileLattice } from '../data/lv95.js';
import { gradient, heightAt } from './tinMesh.js';
import { createSampler, tinBox } from './tinEdit.js';
import { tinToLines } from './tin.js';
import { compileTinStyle, tinValues } from './tinStyle.js';
import { createTinPainter } from './tinPainter.js';

/**
 * @file Ein TIN als Ergebnis-Layer (gisTools/analysisLayer.js): Kacheln, Werte an
 * einer Stelle, Dreiecke als Polygone. Abgeleitetes (Klassen, Zeichner, Ausdehnung) liegt
 * im Eintrag unter `cache` und fällt weg, wenn sich das Netz ändert.
 * @module gisTools/tinLayer
 */

/** Dreiecke höchstens für Selektion und Attributtabelle bzw. als Polygone im Export. */
export const MAX_SELECT_FACES = 200_000;
const MAX_EXPORT_FACES = 1_000_000;
const RAD = Math.PI / 180;

const cacheOf = (entry) => (entry.cache ??= {});
/** Sortierte Werte des Netzes (für die Klassen). */
const valuesOf = (entry) => (cacheOf(entry).values ??= tinValues(entry.tin));
/** Klassen und Farben nach dem aktuellen Stil. */
export function tinLook(entry) {
  const cache = cacheOf(entry);
  if (cache.styled !== entry.symbology) {
    cache.styled = entry.symbology;
    cache.look = compileTinStyle(entry.symbology, valuesOf(entry));
    cache.painter = null;
  }
  return cache.look;
}

/** Ausdehnung im Bezugssystem des TIN (m), oder null. */
export const tinExtent = (entry) => (cacheOf(entry).box ??= tinBox(entry.tin));

/** Eine Kachel zeichnen. */
export function paintTinTile(entry, crs, canvas, x, y, level, size) {
  const look = tinLook(entry);
  const cache = cacheOf(entry);
  cache.painter ??= createTinPainter(entry.tin, look);
  const context = canvas.getContext('2d');
  if (!context) return;
  const n = 2 ** level;
  const toPixel = (east, north) => {
    const [lon, lat] = crs.inverse(east, north);
    const s = Math.sin(lat * RAD);
    return [(((lon + 180) / 360) * n - x) * size, ((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - y) * size];
  };
  cache.painter.paint(context, { size, lattice: mercatorTileLattice(x, y, level, size, 8, crs.forward), toPixel, labels: level >= 12 });
}

/** Höhe, Neigung (°), Exposition (° ab Norden, NaN: flach) und Tag an einer Stelle, oder null. */
export function tinAt(entry, mx, my) {
  const cache = cacheOf(entry);
  cache.sampler ??= createSampler(entry.tin);
  const { tin } = entry;
  const face = cache.sampler.faceAt(mx, my);
  if (face < 0) return null;
  const [gx, gy] = gradient(tin, face);
  const steep = Math.hypot(gx, gy);
  return {
    height: heightAt(tin, face, (mx - tin.ox) * tin.unit, (my - tin.oy) * tin.unit),
    slope: Math.atan(steep) / RAD,
    aspect: steep < 1e-6 ? Number.NaN : (Math.atan2(-gx, -gy) / RAD + 360) % 360,
    tag: tin.tag[face],
  };
}

export const tinFaces = (entry) => (cacheOf(entry).faces ??= entry.tin.inside.reduce((sum, v) => sum + v, 0));

/** Die Dreiecke als Polygone in WGS 84 mit der Höhe je Ecke. */
export function tinFeatures(entry, inverse) {
  if (tinFaces(entry) > MAX_EXPORT_FACES)
    throw new Error(t('{n} triangles are too many for polygons (at most {max}): export the height raster, or calculate with fewer points.', { n: formatNumber(tinFaces(entry)), max: formatNumber(MAX_EXPORT_FACES) }));
  return tinToLines(entry.tin).map((line, i) => ({
    id: `l${i + 1}`,
    name: `${formatNumber(line.level, { maximumFractionDigits: 2 })} m`,
    kind: 'polygon',
    color: 'primary',
    properties: { elevation: Math.round(line.level * 1000) / 1000, slope: Math.round(line.slope * 100) / 100, tag: line.tag, layer: 'tin' },
    geometry: { type: 'Polygon', coordinates: [line.coords.map(([e, n, z]) => [...inverse(e, n).slice(0, 2), z])] },
  }));
}
