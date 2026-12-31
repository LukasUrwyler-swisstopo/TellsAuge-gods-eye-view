import { t } from '../i18n/index.js';
import { workCrsFor } from '../data/crsRegistry.js';
import { areaText, num } from '../dataCube/cubeText.js';
import { advanced } from '../gisTools/environment.js';
import { createFormTool } from '../gisTools/formTool.js';
import { bboxOf, kindOf, mapCoords } from './geometry.js';
import { multiArea, multiOf } from './vectorOps.js';

/**
 * @file Ribbon ▸ Vector: Puffer, Zuschneiden, Verschneiden und Auflösen von
 * Vektor-Layern (Rechnung: vectorTasks.js). Gerechnet wird in LV95, ausserhalb
 * der Schweiz in UTM; das Ergebnis ist immer ein neuer Layer mit den Attributen
 * der Eingänge. Sind in einem Layer Features ausgewählt, zählen nur diese.
 * @module features/vectorTools
 */

/** Gemeinsames Rechensystem aller Layer. */
function workOf(lists) {
  const boxes = lists.flat().map((feature) => bboxOf(feature.geometry)).filter(Boolean);
  if (!boxes.length) throw new Error(t('The chosen layer has no features.'));
  return workCrsFor(boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]));
}
const plane = (list, crs) => list.map(({ geometry }) => mapCoords(geometry, ([lon, lat]) => crs.forward(lon, lat).slice(0, 2)));
const world = (geometry, crs) => mapCoords(geometry, ([x, y]) => crs.inverse(x, y).slice(0, 2));
const polygons = (list) => list.filter((feature) => kindOf(feature.geometry) === 'polygon');
/** Attribute zweier Features; gleiche Namen des zweiten bekommen "_2". */
function merged(first, second) {
  const out = { ...first };
  for (const [key, value] of Object.entries(second ?? {})) {
    let name = key;
    for (let n = 2; name in out; n += 1) name = `${key}_${n}`;
    out[name] = value;
  }
  return out;
}
const onlyKind = (list) => {
  const kinds = new Set(list.map((feature) => kindOf(feature.geometry)));
  return kinds.size === 1 ? [...kinds][0] : null;
};
const nameOf = (ctx, id) => ctx.hub.nameOf(ctx.hub.get(id));

/** Ergebnis ablegen und beschreiben. */
function deliver(job, crs, name, features, extra = []) {
  if (!features.length) return { rows: extra, kind: 'warn', text: t('No result: the features do not meet.') };
  job.ctx.addFeatureLayer({ name, geometry: onlyKind(features), features: features.map((feature) => ({ ...feature, geometry: world(feature.geometry, crs) })) });
  const area = features.reduce((sum, { geometry }) => sum + (kindOf(geometry) === 'polygon' ? multiArea(multiOf(geometry)) : 0), 0);
  return {
    rows: [{ label: t('Features'), value: num(features.length) }, ...(area ? [{ label: t('Total area'), value: areaText(area) }] : []), ...extra, { label: t('Calculated in'), value: `${crs.name ?? ''} EPSG:${crs.epsg}`.trim() }],
    text: t('"{name}" is a new layer in the Contents Pane.', { name }),
  };
}
const nameLabel = () => t('Output name (new layer)');
const base = { usesLayers: true, nameLabel, reading: () => t('Calculating …') };

export const createBufferTool = (ctx) =>
  createFormTool(ctx, {
    ...base,
    id: 'buffer',
    icon: 'radio_button_unchecked',
    startLabel: () => t('New buffer'),
    note: () => t('Draws an area at a fixed distance around points, lines or polygons, e.g. 50 m around a stream. A negative distance makes polygons smaller.'),
    values: () => ({ inputLayer: '', distance: 50, field: '', dissolve: false, segments: '16' }),
    placeholder: () => t('Buffer'),
    fields: (form) => {
      const input = form.layer('inputLayer', { label: t('Input layer') });
      const numbers = form.v.inputLayer ? ctx.hub.fieldDefs(form.v.inputLayer).filter((def) => ['short', 'long', 'bigint', 'float', 'double', 'numeric'].includes(def.type)) : [];
      return [
        input,
        { id: 'distance', type: 'number', label: t('Distance (m)'), title: t('Measured on the ground, in LV95 or UTM. Negative: inwards, only for polygons.'), value: form.v.distance, min: -100_000, max: 100_000, step: 10 },
        { id: 'dissolve', type: 'check', label: t('Dissolve overlapping buffers into one area'), title: t('On: one area without inner borders and without attributes. Off: one buffer per feature with its attributes.'), value: form.v.dissolve },
        ...(numbers.length ? [advanced({ id: 'field', type: 'select', label: t('Distance from a field'), title: t('Each feature gets the distance (m) from this field instead of the value above.'), value: form.v.field, options: [{ value: '', label: t('No, same distance for all') }, ...numbers.map(({ name }) => ({ value: name, label: name }))] }, '')] : []),
        advanced({ id: 'segments', type: 'select', label: t('Corners per quarter circle'), title: t('More corners = rounder. 16: the deviation stays below 0.13 % of the distance.'), value: form.v.segments, options: ['4', '8', '16', '32'].map((value) => ({ value, label: value })) }, '16'),
      ];
    },
    missing: (form) => (!form.v.inputLayer ? t('Next: choose or draw a vector layer.') : !form.v.field && !Number(form.v.distance) ? t('Next: type a distance other than 0.') : null),
    async run(job) {
      const list = job.features('inputLayer');
      const crs = workOf([list]);
      const field = job.v.field;
      const distance = list.map((feature) => (field ? Number(feature.properties?.[field]) : Number(job.v.distance)));
      const result = await job.work('buffer', { features: plane(list, crs), distance, dissolve: job.v.dissolve, segments: Number(job.v.segments) });
      const wide = field ? t('from field {field}', { field }) : `${num(job.v.distance, 1)} m`;
      const name = job.v.name.trim() || `${t('Buffer')} ${wide} · ${nameOf(ctx, job.v.inputLayer)}`;
      const lost = job.v.dissolve ? 0 : list.length - result.length;
      const out = deliver(job, crs, name, result.map(({ geometry, a }, i) => (a === null ? { name: `${t('Buffer')} ${i + 1}`, geometry, properties: {} } : { name: list[a].name, geometry, properties: { ...list[a].properties } })), [{ label: t('Distance', { context: 'buffer' }), value: wide }]);
      return lost && result.length ? { ...out, kind: 'warn', text: `${out.text} ${t('{n} features have no buffer (distance 0, missing or larger than the polygon).', { n: lost })}` } : out;
    },
  });

export const createClipTool = (ctx) =>
  createFormTool(ctx, {
    ...base,
    id: 'clip',
    icon: 'crop',
    startLabel: () => t('New clip'),
    note: () => t('Cuts a layer with the polygons of another layer: either only what lies inside remains, or only what lies outside. Works for points, lines and polygons; the attributes stay.'),
    values: () => ({ layerA: '', layerB: '', keep: 'inside' }),
    placeholder: () => t('Clip'),
    fields: (form) => [
      form.layer('layerA', { label: t('Layer to cut') }),
      form.layer('layerB', { label: t('Cut with (polygons)'), kinds: ['polygon'], others: [form.v.layerA] }),
      { id: 'keep', type: 'segmented', label: t('Keep'), value: form.v.keep, options: [{ value: 'inside', label: t('Inside') }, { value: 'outside', label: t('Outside') }] },
    ],
    missing: (form) => (form.v.layerA && form.v.layerB ? null : t('Next: choose two layers; the second one must contain polygons.')),
    async run(job) {
      const [list, mask] = [job.features('layerA'), polygons(job.features('layerB'))];
      const crs = workOf([list, mask]);
      const inside = job.v.keep === 'inside';
      const result = await job.work('clip', { features: plane(list, crs), mask: plane(mask, crs), keep: inside });
      const name = job.v.name.trim() || `${nameOf(ctx, job.v.layerA)} · ${inside ? t('inside {name}', { name: nameOf(ctx, job.v.layerB) }) : t('outside {name}', { name: nameOf(ctx, job.v.layerB) })}`;
      return deliver(job, crs, name, result.map(({ geometry, a }) => ({ name: list[a].name, geometry, properties: { ...list[a].properties } })), [{ label: t('Removed completely'), value: num(list.length - result.length) }]);
    },
  });

const OPERATIONS = () => [
  { value: 'intersection', label: t('Intersect'), title: t('Only where both layers overlap, with the attributes of both') },
  { value: 'union', label: t('Union'), title: t('Everything, cut along all borders; where they overlap with the attributes of both') },
  { value: 'xor', label: t('Not in both'), title: t('Only what belongs to exactly one of the two layers') },
];
export const createOverlayTool = (ctx) =>
  createFormTool(ctx, {
    ...base,
    id: 'overlay',
    icon: 'join_full',
    startLabel: () => t('New overlay'),
    note: () => t('Lays two polygon layers on top of each other and cuts them along their borders, e.g. forest with hazard zones. The pieces carry the attributes of both layers and their area.'),
    values: () => ({ layerA: '', layerB: '', operation: 'intersection' }),
    placeholder: () => t('Overlay'),
    fields: (form) => [
      form.layer('layerA', { label: t('First polygon layer'), kinds: ['polygon'] }),
      form.layer('layerB', { label: t('Second polygon layer'), kinds: ['polygon'], others: [form.v.layerA] }),
      { id: 'operation', type: 'segmented', label: t('Result', { context: 'overlay' }), value: form.v.operation, options: OPERATIONS() },
    ],
    missing: (form) => (form.v.layerA && form.v.layerB ? null : t('Next: choose two polygon layers.')),
    async run(job) {
      const [first, second] = [polygons(job.features('layerA')), polygons(job.features('layerB'))];
      const crs = workOf([first, second]);
      const result = await job.work('overlay', { first: plane(first, crs), second: plane(second, crs), operation: job.v.operation });
      const label = OPERATIONS().find(({ value }) => value === job.v.operation).label;
      const field = `${t('Area')}_m2`;
      const name = job.v.name.trim() || `${label} · ${nameOf(ctx, job.v.layerA)} · ${nameOf(ctx, job.v.layerB)}`;
      return deliver(
        job,
        crs,
        name,
        result.map(({ geometry, a, b }) => {
          const [one, two] = [a === null ? null : first[a], b === null || b === undefined ? null : second[b]];
          return { name: [one?.name, two?.name].filter(Boolean).join(' × '), geometry, properties: { ...merged(one?.properties, two?.properties), [field]: Number(multiArea(multiOf(geometry)).toFixed(2)) } };
        }),
      );
    },
  });

export const createDissolveTool = (ctx) =>
  createFormTool(ctx, {
    ...base,
    id: 'dissolve',
    icon: 'texture',
    startLabel: () => t('New dissolve'),
    note: () => t('Joins touching and overlapping polygons into one, either all of them or those with the same value in a field, e.g. all parcels of the same municipality.'),
    values: () => ({ inputLayer: '', field: '', split: false }),
    placeholder: () => t('Dissolve'),
    fields: (form) => {
      const input = form.layer('inputLayer', { label: t('Polygon layer'), kinds: ['polygon'] });
      return [
        input,
        { id: 'field', type: 'select', label: t('Join by field'), title: t('Polygons with the same value become one. Without a field all of them are joined.'), value: form.v.field, options: [{ value: '', label: t('All polygons') }, ...(form.v.inputLayer ? ctx.hub.fieldsOf(form.v.inputLayer).map((name) => ({ value: name, label: name })) : [])] },
        { id: 'split', type: 'check', label: t('Separate parts become features of their own'), value: form.v.split },
      ];
    },
    missing: (form) => (form.v.inputLayer ? null : t('Next: choose or draw a vector layer.')),
    async run(job) {
      const list = polygons(job.features('inputLayer'));
      const crs = workOf([list]);
      const { field } = job.v;
      const groups = new Map();
      list.forEach((feature, i) => {
        const key = field ? String(feature.properties?.[field] ?? '') : '';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(i);
      });
      const keys = [...groups.keys()];
      const result = await job.work('dissolve', { features: plane(list, crs), groups: [...groups.values()], split: job.v.split });
      const count = t('Number');
      const name = job.v.name.trim() || `${t('Dissolved')} · ${nameOf(ctx, job.v.inputLayer)}`;
      return deliver(job, crs, name, result.map(({ geometry, group }) => {
        const members = groups.get(keys[group]);
        return { name: keys[group] || name, geometry, properties: { ...(field ? { [field]: list[members[0]].properties?.[field] ?? null } : {}), [count]: members.length } };
      }), [{ label: t('Input'), value: num(list.length) }]);
    },
  });
