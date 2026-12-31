import { t } from '../i18n/index.js';
import { rampRgb } from '../data/colorRamps.js';
import { createFormTool } from '../gisTools/formTool.js';
import { advanced } from '../gisTools/environment.js';
import { cloudTitle } from '../gisTools/cloudModelTool.js';
import { CLASS_FILTERS, frameText } from '../gisTools/pointCloudTools.js';
import { SPLAT_STYLE, heightRange, placeModel } from '../gisTools/splatLayer.js';
import { createCollector } from '../gisTools/splatTool.js';
import { SOURCES, changeOverlay, gridRing, toolReport } from '../gisTools/toolReport.js';
import { dateText, num, percent, signed, timeOf } from './changeInput.js';

/**
 * @file Ribbon ▸ Change ▸ M3C2: zwei Punktwolken direkt vergleichen, ohne
 * Raster dazwischen (m3c2.js). Ergebnis: farbige Scheiben in 3D, Bericht und
 * eine CSV-Datei mit Abstand und Nachweisgrenze je Kernpunkt.
 * @module change/m3c2Tool
 */

const MAX_POINTS = 6_000_000;
const MAX_CORES = 1_000_000;
/** Rot = tiefer, blau = höher, in 101 Stufen. */
const COLORS = () => Uint8Array.from(Array.from({ length: 101 }, (_, i) => rampRgb('rdbu', i / 100)).flat());

/** Alle Kernpunkte als CSV (Semikolon). */
export function m3c2Csv(result) {
  const lines = ['x;y;z;nx;ny;nz;distance_m;lod95_m;significant;n_before;n_after'];
  for (let i = 0; i < result.count; i += 1) {
    const lod = result.lod[i];
    lines.push([result.x[i].toFixed(3), result.y[i].toFixed(3), result.z[i].toFixed(3), result.nx[i].toFixed(4), result.ny[i].toFixed(4), result.nz[i].toFixed(4), result.distance[i].toFixed(4), lod === lod ? lod.toFixed(4) : '', Math.abs(result.distance[i]) > lod ? 1 : 0, result.n1[i], result.n2[i]].join(';'));
  }
  return `${lines.join('\r\n')}\r\n`;
}

const quantile = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];

export const createM3c2Tool = (ctx) =>
  createFormTool(ctx, {
    id: 'm3c2',
    icon: 'compare_arrows',
    startLabel: () => t('New point cloud comparison'),
    note: () => t('Compares two point clouds directly, perpendicular to the surface (M3C2, Lague et al. 2013). Unlike a DSM difference this is also right on rock faces, river banks and overhangs. Every point gets its own level of detection; grey means: no proven change.'),
    values: () => ({ area: 'view', classes: 'no-noise', spacing: '1', projection: 2, normal: 5, depth: 20, registration: 0.1, vertical: false }),
    clouds: [
      { id: 'cloud', label: t('Older point cloud (before)'), start: (list) => list.find((entry) => timeOf(entry) < timeOf(list[0])) ?? list[1] ?? list[0], hint: (entry) => (entry ? `${t('Recorded')}: ${dateText({ dataDate: entry.dataDate })}` : '') },
      { id: 'cloudB', label: t('Newer point cloud (after)'), start: (list) => list[0], hint: (entry) => (entry ? `${t('Recorded')}: ${dateText({ dataDate: entry.dataDate })}` : '') },
    ],
    maxPoints: MAX_POINTS,
    placeholder: () => t('M3C2 distance'),
    reading: () => t('Reading the point cloud …'),
    fields: (form) => [
      form.area('area', { base: [{ value: 'view', label: t('Map view') }] }),
      { id: 'classes', type: 'select', label: t('Classes'), value: form.v.classes, options: Object.entries(CLASS_FILTERS).map(([value, entry]) => ({ value, label: t(entry.label) })), hint: form.v.classes === 'no-noise' ? t('Trees change as well: "Ground" shows only the terrain, if the point cloud is classified.') : '' },
      { id: 'spacing', type: 'select', label: t('Distance between the measuring points'), title: t('At points this far apart the distance is measured. Smaller = more detail and longer calculation.'), value: form.v.spacing, options: ['0.25', '0.5', '1', '2', '5'].map((value) => ({ value, label: `${value} m` })) },
      { id: 'depth', type: 'number', label: t('Greatest distance searched (m)'), title: t('Larger than the largest expected change. A very large value makes the calculation slower and can hit the opposite side of a gorge.'), value: form.v.depth, min: 0.5, max: 500, step: 5 },
      { id: 'registration', type: 'number', label: t('Error of the relative position (m)'), title: t('How well the two point clouds fit each other on unchanged ground. It is part of every level of detection. Special flights: about 0.1 m.'), value: form.v.registration, min: 0, max: 10, step: 0.05 },
      advanced({ id: 'projection', type: 'number', label: t('Diameter of the measuring cylinder (m)'), title: t('Points inside this cylinder are averaged. It should contain at least 5 points of both clouds, better 20.'), value: form.v.projection, min: 0.1, max: 50, step: 0.5 }, 2),
      advanced({ id: 'normal', type: 'number', label: t('Diameter for the direction of the surface (m)'), title: t('From the points in this sphere the direction perpendicular to the surface is calculated. About 20 to 25 times the roughness of the surface.'), value: form.v.normal, min: 0.2, max: 100, step: 1 }, 5),
      advanced({ id: 'vertical', type: 'check', label: t('Measure vertically instead of perpendicular to the surface'), value: form.v.vertical }, false),
    ],
    missing: (form) => (form.v.cloud && form.v.cloud === form.v.cloudB ? t('Choose two different point clouds.') : null),
    buttons: (form) => (form.rows ? [{ id: 'csv', label: t('Points as CSV'), icon: 'download' }] : []),
    actions: {
      csv({ state }) {
        const { result } = state;
        if (!result?.points) return;
        ctx.requestExport({ kind: 'files', title: result.name, baseName: result.name.replace(/[^\p{L}\p{N}.-]+/gu, '_'), bbox: null, files: async (name) => [{ name: `${name}.csv`, bytes: new TextEncoder().encode(m3c2Csv(result.points)), type: 'text/csv' }] });
      },
    },
    async run(job) {
      const [before, after] = [job.source('cloud'), job.source('cloudB')];
      if (before.frame.epsg !== after.frame.epsg) throw new Error(t('The two point clouds have different coordinate systems: EPSG:{a} and EPSG:{b}.', { a: before.frame.epsg, b: after.frame.epsg }));
      const area = await job.cloudArea(before);
      const spacing = Number(job.v.spacing);
      const { projection, normal, depth, registration, vertical } = job.v;
      const [x0, y0, x1, y1] = area.bbox;
      if (((x1 - x0) * (y1 - y0)) / spacing ** 2 > 4 * MAX_CORES) throw Object.assign(new Error('area'), { code: 'too-many-nodes' });
      const pad = Math.max(normal, projection, vertical ? 0 : Math.min(depth, 50));
      const box = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
      const test = job.test(job.v.classes);
      const read = async (cloud, from) => {
        const collector = createCollector({ test });
        const got = await job.readCloud(cloud, box, { onPoints: collector.add, from, to: from + 0.25 });
        const { points } = collector.finish(job.most());
        if (points.x.length < 100) throw Object.assign(new Error('points'), { code: 'no-points' });
        return { points, thinned: got.thinned, spacing: got.spacing };
      };
      const first = await read(before, 0);
      const second = await read(after, 0.25);
      const plain = ({ points: { x, y, z } }) => ({ x, y, z });
      const [n1, n2] = [first.points.x.length, second.points.x.length];
      const result = await job.work('m3c2', { first: plain(first), second: plain(second), ring: area.ring, options: { spacing, projection, normal, depth, registration, vertical }, colors: COLORS() }, 0.5, 1, t('Measuring the distances …'));
      const { frame } = before;
      const name = job.v.name.trim() || `M3C2 · ${cloudTitle(after)} − ${cloudTitle(before)}`;
      const id = job.ctx.addAnalysisResult({
        kind: 'splat',
        name,
        model: result.model,
        place: placeModel(result.model, frame),
        epsg: frame.epsg,
        ramp: 'height',
        range: heightRange(result.model),
        symbology: { ...SPLAT_STYLE, colors: 'photo', relief: 0.2 },
        opacity: job.opacity,
        info: `M3C2 · ±${num(result.span, 1)} m`,
        source: `${after.label} − ${before.label}`,
        origin: [after.about, before.about].filter(Boolean),
        method: `M3C2 (Lague et al. 2013) · D ${num(normal, 1)} m · d ${num(projection, 1)} m · reg ${num(registration, 2)} m`,
      });
      if (!id) throw new Error(t('The result layer is not available.'));
      const clear = [];
      let tested = 0;
      for (let i = 0; i < result.count; i += 1) {
        if (result.lod[i] !== result.lod[i]) continue;
        tested += 1;
        if (Math.abs(result.distance[i]) > result.lod[i]) clear.push(result.distance[i]);
      }
      const sorted = Float32Array.from(result.distance).sort();
      const lods = result.lod.filter((v) => v === v).sort();
      const [loss, gain] = [clear.filter((v) => v < 0), clear.filter((v) => v > 0)];
      const mean = (list) => (list.length ? list.reduce((sum, v) => sum + v, 0) / list.length : Number.NaN);
      const figures = [
        {
          title: t('Distance (after − before)'),
          rows: [
            { label: t('Median'), value: `${signed(quantile(sorted, 0.5))} m`, strong: true },
            { label: t('5th to 95th percentile'), value: `${signed(quantile(sorted, 0.05))} / ${signed(quantile(sorted, 0.95))} m` },
            { label: t('Greatest decrease / increase'), value: `${signed(sorted[0])} / ${signed(sorted.at(-1))} m` },
          ],
        },
        {
          title: t('Proven change (above the level of detection)'),
          rows: [
            { label: t('Share of the points'), value: percent(clear.length / Math.max(1, tested)), strong: true },
            { label: t('Surface receded'), value: `${num(loss.length)} ${t('points')} · ${t('mean')} ${signed(mean(loss))} m` },
            { label: t('Surface advanced'), value: `${num(gain.length)} ${t('points')} · ${t('mean')} ${signed(mean(gain))} m` },
            { label: t('Median level of detection (95 %)'), value: lods.length ? `${num(quantile(lods, 0.5), 2)} m` : '–' },
          ],
        },
        { title: t('Measuring points'), rows: [{ label: t('with a counterpart'), value: num(result.count) }, { label: t('without a counterpart'), value: num(result.lonely) }, { label: t('too few points for a test'), value: num(result.count - tested) }] },
      ];
      const thinned = first.thinned || second.thinned;
      const classes = 40;
      const edge = result.span;
      const counts = new Array(classes).fill(0);
      for (const v of result.distance) if (Math.abs(v) <= edge) counts[Math.min(classes - 1, Math.floor(((v + edge) / (2 * edge)) * classes))] += 1;
      const map = { ...result.map, epsg: frame.epsg };
      return {
        name,
        points: result,
        rows: [...figures[0].rows, ...figures[1].rows],
        kind: thinned || result.lonely > result.count ? 'warn' : 'ok',
        text: `${t('"Analysis-{name}" stands in 3D on the globe: red = receded, blue = advanced, grey = not proven.', { name })}${thinned ? ` ${t('The point clouds were thinned, because the area is large. A smaller polygon uses all points.')}` : ''}`,
        report: toolReport({
          title: name,
          summary: [
            t('{share} of the measuring points show a proven change.', { share: percent(clear.length / Math.max(1, tested)) }),
            t('The median distance is {median} m; 90 % of the values lie between {low} and {high} m.', { median: signed(quantile(sorted, 0.5)), low: signed(quantile(sorted, 0.05)), high: signed(quantile(sorted, 0.95)) }),
          ],
          base: [
            { label: t('Before'), value: `${before.label} · ${num(n1)} ${t('points')}` },
            { label: t('After'), value: `${after.label} · ${num(n2)} ${t('points')}` },
            { label: t('Reference system'), value: frameText(frame) },
            { label: t('Measuring points'), value: `${num(spacing, 2)} m · D ${num(normal, 1)} m · d ${num(projection, 1)} m` },
            { label: t('Error of the relative position (m)'), value: num(registration, 2) },
          ],
          method: [
            t('At every measuring point of the older cloud the direction perpendicular to the surface is calculated (principal components of the points within D). Along it, in a cylinder of diameter d, the mean position of both clouds is compared.'),
            t('Level of detection (95 %) = 1.96 × (√(σ₁²/n₁ + σ₂²/n₂) + error of the relative position); it needs at least 5 points of each cloud.'),
            t('Limits: distances are not a volume. Vegetation has no clear surface; there the level of detection is large. On vertical walls the sign depends on the side the normal points to (upwards).'),
          ],
          sources: [SOURCES.lague],
          figures,
          charts: [{ title: t('Distribution of the distances'), note: t('Number of measuring points per class of {width} m.', { width: num((2 * edge) / classes, 2) }), chart: { lines: [{ points: counts.map((y, k) => ({ x: -edge + ((k + 0.5) * 2 * edge) / classes, y })), color: [31, 111, 181] }], x: { label: t('Distance (m)') }, y: { label: t('Points'), zero: true } } }],
          pictures: [{ diff: changeOverlay(map, lods.length ? quantile(lods, 0.5) : 0.1), text: t('Distance in the map (mean per cell)') }],
          polygon: frame.epsg === 2056 ? (area.ring ?? gridRing(map)) : null,
          areaName: area.name ?? '',
        }),
      };
    },
  });
