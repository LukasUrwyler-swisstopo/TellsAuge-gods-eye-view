import { toKml } from '../export/kml.js';
import { bboxOf, intersects } from '../features/geometry.js';
import { screenLine, tracePath } from '../features/overlay.js';

/**
 * @file Such-Perimeter der STAC-Suche: eine gezeichnete Fläche, intern als KML
 * geführt; als Zeichnung steht sie auch im Contents Pane (clipAreas.js). Zur Auswahl gehört, was den Perimeter
 * schneidet, überlappt, ganz darin liegt oder ihn umschliesst.
 * @module gisTools/stacPerimeter
 */

const round = (value) => Math.round(value * 1e7) / 1e7;
const boxPolygon = ([w, s, e, n]) => ({ type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });

/**
 * @param {Array<[number, number]>} points Stützpunkte [Länge, Breite] in WGS 84 (EPSG:4326)
 * @returns {null|{geometry: object, bbox: number[], ring: number[][], kml: string}}
 */
export function createPerimeter(points, { name = 'STAC' } = {}) {
  const ring = (points || []).filter((point) => point?.slice(0, 2).every(Number.isFinite)).map(([lon, lat]) => [round(lon), round(lat)]);
  const distinct = new Set(ring.map(String)).size;
  if (distinct < 3) return null;
  const geometry = { type: 'Polygon', coordinates: [[...ring, [...ring[0]]]] };
  const bbox = bboxOf(geometry);
  if (!(bbox[2] > bbox[0] && bbox[3] > bbox[1])) return null;
  return { geometry, bbox, ring, kml: toKml([{ name, kind: 'area', color: 'primary', geometry }], { name }) };
}

/** Ob eines der Rechtecke [W, S, O, N] den Perimeter berührt. */
export const boxTouches = (perimeter, box) => intersects(boxPolygon(box), perimeter.geometry);

/** Ob ein STAC-Item (roh) den Perimeter berührt: nach seinem Umriss, sonst nach der Bounding Box. */
export function itemTouches(perimeter, item) {
  if (bboxOf(item?.geometry)) return intersects(item.geometry, perimeter.geometry);
  const box = item?.bbox?.length >= 6 ? [item.bbox[0], item.bbox[1], item.bbox[3], item.bbox[4]] : item?.bbox;
  return box?.length >= 4 && box.every(Number.isFinite) ? boxTouches(perimeter, box) : false;
}

/** Farbe der Perimeter, beim Zeichnen und danach. */
export const PERIMETER_COLOR = '#e6007e';

/**
 * Umriss des Perimeters: kräftiges Magenta (kommt weder auf der Landeskarte
 * noch im Luftbild vor) mit weissem Saum und dunklem Rand, damit er auf jeder
 * Hintergrundkarte zu sehen ist.
 */
const OUTLINE = [
  ['rgba(0, 0, 0, 0.55)', 8.5],
  ['#ffffff', 7],
  [PERIMETER_COLOR, 3.5],
];

/** Den Umriss über Globus und 2D-Karte zeigen (features/overlay.js). */
export function createPerimeterPainter({ refresh }) {
  let ring = null;
  return {
    active: () => Boolean(ring),
    show(next) {
      ring = next?.ring ?? null;
      refresh();
    },
    paint(context, surface) {
      context.beginPath();
      tracePath(context, screenLine(surface, ring, { closed: true, pieces: 8 }));
      context.lineJoin = 'round';
      for (const [color, width] of OUTLINE) {
        context.strokeStyle = color;
        context.lineWidth = width;
        context.stroke();
      }
    },
  };
}
