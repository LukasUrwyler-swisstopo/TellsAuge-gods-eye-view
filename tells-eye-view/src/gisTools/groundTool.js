import { t } from '../i18n/index.js';
import { areaText, num, percent } from '../dataCube/cubeText.js';
import { alignGrid } from '../export/exportDialog.js';
import { newResultGroup } from './analysisLayer.js';
import { cloudTitle } from './cloudModelTool.js';
import { advanced } from './environment.js';
import { createFormTool } from './formTool.js';
import { GROUND_DEFAULTS } from './groundFilter.js';
import { CLASS_FILTERS, frameText } from './pointCloudTools.js';
import { MAX_TOOL_CELLS, maskGrid } from './rasterSources.js';
import { createCollector } from './splatTool.js';

/**
 * @file Ribbon ▸ PointCloud ▸ Bodenfilter: Geländemodell ohne Wald und Gebäude
 * aus einer nicht klassierten Punktwolke (SMRF, groundFilter.js), auf Wunsch
 * mit den Objekthöhen darüber.
 * @module gisTools/groundTool
 */

const MAX_POINTS = 12_000_000;
/** Geländeform → grösste Neigung, die noch Gelände ist (PDAL/SMRF `slope`). */
const TERRAIN = { flat: 0.08, normal: GROUND_DEFAULTS.slope, steep: 0.35, alpine: 0.8 };

export const createGroundTool = (ctx) =>
  createFormTool(ctx, {
    id: 'pc-ground',
    icon: 'forest',
    startLabel: () => t('New ground filter'),
    note: () => t('Removes trees, buildings and vehicles from a point cloud and makes a terrain model (DTM) of the rest (SMRF, Pingel et al. 2013). For point clouds without classes, e.g. of special flights. If the ground is already class 2, "Rasterize point cloud" with "Ground" is more exact.'),
    values: () => ({ area: 'view', classes: 'no-noise', terrain: 'normal', cell: '1', window: GROUND_DEFAULTS.window, threshold: GROUND_DEFAULTS.threshold, objects: true }),
    clouds: [{ id: 'cloud', label: t('Point cloud') }],
    maxPoints: MAX_POINTS,
    placeholder: () => t('Terrain model (DTM)'),
    reading: () => t('Reading the point cloud …'),
    fields: (form) => [
      form.area('area', { base: [{ value: 'view', label: t('Map view') }, { value: 'full', label: t('Whole point cloud') }] }),
      { id: 'classes', type: 'select', label: t('Classes'), value: form.v.classes, options: Object.entries(CLASS_FILTERS).slice(0, 2).map(([value, entry]) => ({ value, label: t(entry.label) })) },
      {
        id: 'terrain',
        type: 'select',
        label: t('Terrain'),
        title: t('Decides what is too steep for terrain. Too flat: ridges and embankments are cut off. Too steep: houses and trees remain.'),
        value: form.v.terrain,
        options: [{ value: 'flat', label: t('Flat (plain, settlement)') }, { value: 'normal', label: t('Hilly (standard)') }, { value: 'steep', label: t('Steep (mountain slope)') }, { value: 'alpine', label: t('Alpine (rock faces)') }],
      },
      { id: 'cell', type: 'select', label: t('Cell size'), value: form.v.cell, options: ['0.25', '0.5', '1', '2', '5'].map((value) => ({ value, label: `${value} m` })) },
      { id: 'objects', type: 'check', label: t('Also add the height of trees and buildings (nDSM)'), title: t('Highest point per cell minus terrain: tree height, building height.'), value: form.v.objects },
      advanced({ id: 'window', type: 'number', label: t('Largest object (m)'), title: t('Width of the largest building or closed group of trees that is removed. Larger = also removes big halls, but flattens small hills.'), value: form.v.window, min: 2, max: 200, step: 2 }, GROUND_DEFAULTS.window),
      advanced({ id: 'threshold', type: 'number', label: t('Distance to the terrain (m)'), title: t('Points up to this height above the estimated terrain count as ground.'), value: form.v.threshold, min: 0.05, max: 5, step: 0.05 }, GROUND_DEFAULTS.threshold),
    ],
    async run(job) {
      const cloud = job.source('cloud');
      const { frame } = cloud;
      const area = await job.cloudArea(cloud);
      const res = Number(job.v.cell);
      const out = alignGrid(area.bbox, res);
      if (out.width * out.height > MAX_TOOL_CELLS / 2) throw new Error(t('The area is too large for this cell size: zoom in or choose a larger cell size.'));
      const [x0, y0, x1, y1] = area.bbox;
      const pad = Number(job.v.window);
      const box = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
      const collector = createCollector({ test: job.test(job.v.classes) });
      const got = await job.readCloud(cloud, box, { onPoints: collector.add, to: 0.45 });
      const { points } = collector.finish(job.most());
      if (points.x.length < 100) throw Object.assign(new Error('points'), { code: 'no-points' });
      const total = points.x.length;
      // Gefiltert wird mit 1 m (wie PDAL), bei dünnen Punkten gröber.
      const density = total / ((x1 - x0 + 2 * pad) * (y1 - y0 + 2 * pad));
      let step = Math.max(1, Math.ceil(1 / Math.sqrt(Math.max(density, 1e-6))));
      while (((x1 - x0 + 2 * pad) * (y1 - y0 + 2 * pad)) / step ** 2 > 16_000_000) step += 1;
      const { x, y, z } = points;
      const result = await job.work('ground', { points: { x, y, z }, frame: alignGrid(box, step), out: { ...out }, options: { slope: TERRAIN[job.v.terrain], window: pad, threshold: Number(job.v.threshold) }, objects: job.v.objects, reach: Math.max(3, 3 * res) }, 0.45, 1, t('Separating ground and objects …'));
      const { epsg } = frame;
      const dtm = maskGrid({ ...result.dtm, epsg }, { maskRing: area.ring });
      const title = job.v.name.trim() || `${t('DTM')} · ${cloudTitle(cloud)}`;
      const group = job.v.objects ? newResultGroup(title) : null;
      const method = `SMRF (Pingel et al. 2013) · ${t('slope')} ${TERRAIN[job.v.terrain]} · ${t('window')} ${pad} m · ${t('threshold')} ${job.v.threshold} m`;
      const about = { source: `${t('Point cloud')} ${cloud.label}`, dataDate: cloud.dataDate ?? null, origin: cloud.about, method, opacity: job.opacity, group };
      if (result.objects) {
        const heights = maskGrid({ ...result.objects, epsg }, { maskRing: area.ring });
        const sample = heights.values.filter((v) => v === v).sort();
        job.ctx.addAnalysisResult({ ...about, kind: 'grid', name: `${t('Object heights')} · ${title}`, grid: heights, ramp: 'viridis', range: [0, Math.max(2, sample[Math.floor(0.98 * (sample.length - 1))] ?? 2)], unit: 'm', info: `nDSM · ${num(res, 2)} m` });
      }
      job.ctx.addAnalysisResult({ ...about, kind: 'grid', name: title, grid: dtm, ramp: 'terrain', unit: 'm', info: `DTM · ${num(res, 2)} m` });
      const cells = dtm.values.reduce((n, v) => n + (v === v ? 1 : 0), 0);
      const share = result.count / total;
      return {
        rows: [
          { label: t('Point cloud'), value: cloud.label },
          { label: t('Points read'), value: `${num(total)}${got.thinned ? ` (${t('thinned')})` : ''}` },
          { label: t('Ground points'), value: `${num(result.count)} (${percent(share)})` },
          { label: t('Area with terrain'), value: areaText(cells * res * res) },
          { label: t('Cells filled between ground points'), value: percent(1 - Math.min(1, result.measured / Math.max(1, cells)), 0) },
          { label: t('Reference system'), value: frameText(frame) },
        ],
        kind: got.thinned || share < 0.1 ? 'warn' : 'ok',
        text: `${t('"Analysis-{name}" is listed under Temporary layers. Check it with a hillshade: remaining houses mean "flatter" or a larger object, cut ridges mean "steeper".', { name: title })}${got.thinned ? ` ${t('The point clouds were thinned, because the area is large. A smaller polygon uses all points.')}` : ''}`,
      };
    },
  });
