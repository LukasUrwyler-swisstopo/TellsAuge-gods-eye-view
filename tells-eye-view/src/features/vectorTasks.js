import { bboxOf, kindOf } from './geometry.js';
import { buffer, clipLine, containsTest, geometryOf, multiArea, multiOf, overlay, unionAll } from './vectorOps.js';

/**
 * @file Puffer, Zuschneiden, Verschneiden und Auflösen ganzer Layer, wie sie
 * der Worker ausführt (gisTools/calcTasks.js). Eingang: Listen von Geometrien in
 * Metern; Ausgang: `{geometry, a, b}` mit den Nummern der beteiligten Features,
 * aus denen das Werkzeug die Attribute übernimmt.
 * @module features/vectorTasks
 */

/** Reste unter 1 mm² entstehen nur durch Rundung. */
const TINY = 1e-6;
const real = (multi) => multi.filter((rings) => multiArea([rings]) > TINY);
const touches = (a, b) => a && b && a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
const boxed = (list) => list.map((geometry) => ({ geometry, multi: multiOf(geometry), box: bboxOf(geometry) }));

/** Eine Geometrie innen (`keep`) oder aussen an `mask` zuschneiden; Punkte und Linien bleiben, was sie sind. */
function cut(geometry, mask, contains, keep) {
  const kind = kindOf(geometry);
  if (kind === 'polygon') return geometryOf(real(overlay(multiOf(geometry), mask, keep ? 'intersection' : 'difference')));
  if (kind === 'line') {
    const lines = (geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates).flatMap((line) => clipLine(line, mask, keep));
    return !lines.length ? null : lines.length === 1 ? { type: 'LineString', coordinates: lines[0] } : { type: 'MultiLineString', coordinates: lines };
  }
  const points = (geometry.type === 'Point' ? [geometry.coordinates] : geometry.coordinates).filter((point) => contains(point) === keep);
  return !points.length ? null : points.length === 1 ? { type: 'Point', coordinates: points[0] } : { type: 'MultiPoint', coordinates: points };
}

function clipAll({ features, mask, keep = true }, onProgress) {
  const shapes = boxed(mask);
  const out = [];
  features.forEach((geometry, a) => {
    const box = bboxOf(geometry);
    const near = shapes.filter((shape) => touches(shape.box, box)).map((shape) => shape.multi);
    if (!near.length) {
      if (!keep) out.push({ geometry, a });
    } else {
      const whole = near.length > 1 ? unionAll(near) : near[0];
      const result = cut(geometry, whole, containsTest(whole), keep);
      if (result) out.push({ geometry: result, a });
    }
    if (a % 20 === 0) onProgress(a / features.length);
  });
  return out;
}

export const VECTOR_TASKS = Object.freeze({
  /** `distance`: eine Zahl je Feature; `dissolve`: alle Puffer zu einer Fläche vereinigen. */
  buffer({ features, distance, dissolve = false, segments = 16 }, onProgress) {
    const parts = features.map((geometry, a) => {
      const multi = distance[a] === 0 && kindOf(geometry) === 'polygon' ? multiOf(geometry) : distance[a] === 0 || !Number.isFinite(distance[a]) ? [] : buffer(geometry, distance[a], { segments });
      onProgress((0.9 * (a + 1)) / features.length);
      return { multi: real(multi), a };
    }).filter(({ multi }) => multi.length);
    if (!dissolve) return parts.map(({ multi, a }) => ({ geometry: geometryOf(multi), a }));
    const all = real(unionAll(parts.map(({ multi }) => multi)));
    return all.map((rings) => ({ geometry: geometryOf([rings]), a: null }));
  },
  clip: clipAll,
  /** Polygone zweier Layer: 'intersection' (Schnittflächen), 'union' (alle Teile) oder 'xor' (nur in einem). */
  overlay({ first, second, operation }, onProgress) {
    const [as, bs] = [boxed(first), boxed(second)];
    const out = [];
    if (operation !== 'xor')
      as.forEach((one, a) => {
        bs.forEach((two, b) => {
          if (!touches(one.box, two.box)) return;
          const geometry = geometryOf(real(overlay(one.multi, two.multi, 'intersection')));
          if (geometry) out.push({ geometry, a, b });
        });
        onProgress((0.5 * (a + 1)) / as.length);
      });
    if (operation === 'intersection') return out;
    for (const { geometry, a } of clipAll({ features: first, mask: second, keep: false }, (value) => onProgress(0.5 + 0.25 * value))) out.push({ geometry, a, b: null });
    for (const { geometry, a: b } of clipAll({ features: second, mask: first, keep: false }, (value) => onProgress(0.75 + 0.25 * value))) out.push({ geometry, a: null, b });
    return out;
  },
  /** `groups`: Listen von Feature-Nummern; je Gruppe eine Fläche, `split`: je zusammenhängendem Teil ein Feature. */
  dissolve({ features, groups, split = false }, onProgress) {
    return groups.flatMap((members, group) => {
      const multi = real(unionAll(members.map((i) => multiOf(features[i]))));
      onProgress((group + 1) / groups.length);
      if (!multi.length) return [];
      return split ? multi.map((rings) => ({ geometry: geometryOf([rings]), group })) : [{ geometry: geometryOf(multi), group }];
    });
  },
});
