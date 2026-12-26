import { formatNumber } from '../i18n/index.js';
import { inSwissPerimeter, wgs84ToLv95 } from '../data/lv95.js';
import { kindOf, labelPoint, partsOf } from './geometry.js';
import { screenLine, tracePath } from './overlay.js';
import { DEFAULT_STYLE, fieldText, labelFont, labelOffset } from './style.js';

/**
 * @file Beschriftung und Selektion auf dem Overlay (overlay.js), für Globus
 * und 2D-Karte gleich.
 * @module features/painters
 */

export const SELECTION_COLOR = '#00ffff';
/** Höchstens so viele Beschriftungen je Bild. */
const MAX_LABELS = 800;
/** Ab so vielen Stützpunkten zeigt die Selektion eines Features nur seinen Rahmen. */
const MAX_OUTLINE_POINTS = 20_000;

const anchors = new WeakMap();
const anchorOf = (geometry) => {
  if (!anchors.has(geometry)) anchors.set(geometry, labelPoint(geometry));
  return anchors.get(geometry);
};

/** Text der Beschriftung eines Features ('' = keine). */
export function labelText(feature, style) {
  if (!style.label) return '';
  if (style.labelField !== '@coordinates') return fieldText(feature, style.labelField);
  const [lon, lat] = anchorOf(feature.geometry) || [];
  if (!Number.isFinite(lon)) return '';
  const [east, north] = wgs84ToLv95(lon, lat);
  return inSwissPerimeter(east, north)
    ? `${formatNumber(Math.round(east))} / ${formatNumber(Math.round(north))}`
    : `${formatNumber(lat, { maximumFractionDigits: 5 })}°, ${formatNumber(lon, { maximumFractionDigits: 5 })}°`;
}

export function createLabelPainter(hub) {
  let list = null;
  hub.subscribe(({ what }) => {
    if (what !== 'selection') list = null;
  });
  const entries = () => {
    if (list) return list;
    list = [];
    for (const { layer, items } of hub.drawn()) {
      if (!layer.style.label && !items.some(({ style }) => style.label)) continue;
      for (const { feature, style } of items) {
        const text = labelText(feature, style);
        const anchor = text && anchorOf(feature.geometry);
        if (anchor) list.push({ text, anchor, style, kind: kindOf(feature.geometry) });
      }
    }
    // Der oberste Layer zuerst: er gewinnt, wo sich Beschriftungen überdecken.
    return list.reverse();
  };
  return {
    active: () => entries().length > 0,
    paint(context, surface, { width, height }) {
      const taken = [];
      let count = 0;
      context.textBaseline = 'middle';
      context.lineJoin = 'round';
      for (const { text, anchor, style, kind } of entries()) {
        if (count >= MAX_LABELS) break;
        const at = surface.toScreen(anchor);
        if (!at || at.x < -80 || at.y < -30 || at.x > width + 80 || at.y > height + 30) continue;
        const { dx, dy, align } = labelOffset(style, kind);
        context.font = labelFont(style);
        const w = context.measureText(text).width;
        const x = at.x + dx;
        const y = at.y + dy;
        const left = align === 'center' ? x - w / 2 : x;
        const box = [left - 2, y - style.labelSize * 0.6, left + w + 2, y + style.labelSize * 0.6];
        if (!style.labelOverlap && taken.some((b) => box[0] < b[2] && b[0] < box[2] && box[1] < b[3] && b[1] < box[3])) continue;
        taken.push(box);
        count += 1;
        context.textAlign = align;
        context.globalAlpha = style.opacity;
        if (style.labelHalo) {
          context.lineWidth = style.labelHaloWidth * 2;
          context.strokeStyle = style.labelHaloColor;
          context.strokeText(text, x, y);
        }
        context.fillStyle = style.labelColor;
        context.fillText(text, x, y);
      }
    },
  };
}

export function createSelectionPainter(hub, { hidden = () => null } = {}) {
  return {
    active: () => hub.selectionCount() > 0,
    paint(context, surface) {
      context.lineJoin = 'round';
      let left = MAX_OUTLINE_POINTS;
      for (const [layerId, ids] of hub.selection()) {
        const layer = hub.get(layerId);
        if (!layer) continue;
        const wanted = new Set(ids);
        for (const feature of hub.featuresOf(layerId)) {
          if (!wanted.has(feature.id) || left <= 0) continue;
          // Das gerade bearbeitete Feature zeigt der Editor.
          if (hidden() === `${layerId}|${feature.id}`) continue;
          const { points, lines, polygons } = partsOf(feature.geometry);
          const coords = [...lines, ...polygons.flat()];
          const total = coords.reduce((sum, line) => sum + line.length, 0);
          left -= total + points.length;
          const pieces = total < 200 ? 6 : 1;
          context.beginPath();
          for (const line of coords) tracePath(context, screenLine(surface, line, { pieces }));
          context.lineWidth = 5;
          context.strokeStyle = 'rgba(0, 0, 0, 0.45)';
          context.stroke();
          context.lineWidth = 2.5;
          context.strokeStyle = SELECTION_COLOR;
          context.stroke();
          const radius = ((feature.style?.pointSize ?? layer.style.pointSize ?? DEFAULT_STYLE.pointSize) / 2) + 4;
          for (const point of points) {
            const at = surface.toScreen(point);
            if (!at) continue;
            context.beginPath();
            context.arc(at.x, at.y, radius, 0, Math.PI * 2);
            context.stroke();
          }
        }
      }
    },
  };
}
