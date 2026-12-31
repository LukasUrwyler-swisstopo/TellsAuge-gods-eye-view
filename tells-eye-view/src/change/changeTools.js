import { t } from '../i18n/index.js';
import { volumeText } from '../dataCube/cubeText.js';
import { cellField, createFormTool } from '../gisTools/formTool.js';
import { advanced, numberOrNull } from '../gisTools/environment.js';
import { sourceAbout } from '../gisTools/rasterSources.js';
import { SOURCES, changeOverlay, gridRing, toolReport } from '../gisTools/toolReport.js';
import { zoneOptions } from '../gisTools/clipAreas.js';
import { crsSync } from '../data/crsRegistry.js';
import { ICE_DENSITY, ICE_DENSITY_ERROR, massBalance } from './massBalance.js';
import { Z95, covariance } from './uncertainty.js';
import { addDifference, alignField, areaText, changeRasters, dateText, errorRows, inputField, loadDifference, num, orderWarning, pairBase, pairRasters, percent, shiftText, signed, stableFields, stableJob, stableMissing, timeOf, variogramChart, yearsBetween } from './changeInput.js';

/**
 * @file Ribbon ▸ Change: Co-Registrierung, Volumen mit Unsicherheit,
 * Änderungsflächen und Gletscher-Massenbilanz. Alle nehmen zwei Höhenmodelle
 * (die letzten drei auch ein DSM-DIFF, ausser der Massenbilanz) und benutzen
 * stabiles Gelände, um Versatz und Genauigkeit zu messen statt anzunehmen.
 * @module change/changeTools
 */

const listed = (name) => t('"{name}" is listed under Temporary layers.', { name });
const coarseNote = (coarser, res) => (coarser ? ` ${t('Calculated with {res} m cells, because the area is large. A smaller polygon gives finer cells.', { res: num(res, 1) })}` : '');
/** Der Polygonring für den Bericht, nur in LV95. */
const swissRing = (area, grid) => ((area.work?.epsg ?? grid.epsg) === 2056 ? (area.ring ?? gridRing(grid)) : null);
const zone = (form, label, hint) => form.area('area', { label, ...zoneOptions(Boolean((form.ctx.annotations?.list?.() || []).some((mark) => mark?.manual === true && mark.type === 'area'))), hint });

// ── Co-Registrierung ────────────────────────────────────────────────────────
/** Mittleres Verhältnis dh / tan(Neigung) je 10° Exposition und die angepasste Kosinuskurve. */
export function aspectChart({ samples, dx, dy }) {
  const bins = Array.from({ length: 36 }, () => []);
  samples.aspect.forEach((angle, i) => bins[Math.min(35, Math.floor(angle / 10))].push(samples.ratio[i]));
  const points = bins.map((list, k) => ({ x: k * 10 + 5, y: list.length >= 5 ? Float32Array.from(list).sort()[list.length >> 1] : Number.NaN }));
  const known = points.filter(({ y }) => y === y);
  const centre = known.length ? known.reduce((sum, { x, y }) => sum + y - expected(x), 0) / known.length : 0;
  // Verschiebung (−dx, −dy) des Modells: dh/tan = −(sx·sin + sy·cos) … in der Richtung der Exposition.
  function expected(angle) {
    const rad = (angle * Math.PI) / 180;
    return -dx * Math.sin(rad) - dy * Math.cos(rad);
  }
  return {
    title: t('Height difference by direction of the slope, before the correction'),
    note: t('Points: median of the difference divided by the slope. Line: what a shift of {shift} m produces. A clear wave means that the models were shifted.', { shift: num(Math.hypot(dx, dy), 2) }),
    chart: {
      lines: [
        { points, color: [31, 111, 181], dots: true, width: 0 },
        { points: Array.from({ length: 73 }, (_, k) => ({ x: k * 5, y: expected(k * 5) + centre })), color: [214, 110, 20] },
      ],
      x: { label: t('Direction of the slope (0° north, 90° east)') },
      y: { label: 'dh / tan α (m)', zero: true },
    },
  };
}

export const createCoregisterTool = (ctx) =>
  createFormTool(ctx, {
    id: 'coregister',
    // Meist ein Zwischenschritt: Bericht nur auf Wunsch.
    quietReport: true,
    icon: 'recenter',
    startLabel: () => t('New co-registration'),
    note: () => t('Moves one height model so that it fits another exactly. On stable terrain it finds the shift in east, north and height (Nuth & Kääb 2011) and removes it. Do this before a DSM difference: a shift of one metre already looks like metres of change on steep slopes.'),
    values: () => ({ mode: 'full', stable: 'auto', stableArea: '', resolution: 'auto', diff: true }),
    rasters: () => [
      { ...pairRasters()[0], label: t('Reference (stays)'), title: t('The model whose position is trusted, usually the newer or more accurate one. It is not changed.') },
      { ...pairRasters()[1], label: t('To align (is moved)'), title: t('This model is moved onto the reference. The original stays unchanged; the result is a new layer.') },
    ],
    placeholder: () => t('Aligned height model'),
    env: ['extent', 'epsg', 'validMin', 'validMax'],
    fields: (form) => [
      form.clip(t('Overlap of both models')),
      ...stableFields(form, ['auto', 'polygon', 'except'], { hint: form.v.stable === 'auto' ? t('Enough if most of the area is unchanged. With large change (glacier, landslide) leave it out with a polygon.') : '' }),
      {
        id: 'mode',
        type: 'select',
        label: t('Correction'),
        title: t('Position and height is the rule. Height only: for flat terrain, where a horizontal shift cannot be found. With tilt: also removes a slight slope between the two models.'),
        value: form.v.mode,
        options: [{ value: 'full', label: t('Position and height') }, { value: 'tilt', label: t('Position, height and tilt') }, { value: 'height', label: t('Height only') }],
      },
      { id: 'diffLayer', type: 'check', label: t('Also add the DSM-DIFF as a layer'), title: t('Difference after the correction: reference minus aligned model.'), value: form.v.diffLayer ?? true },
      cellField(form.v, { hint: t('The aligned model gets this cell size.') }),
    ],
    missing: stableMissing,
    async run(job) {
      const of = ['aId', 'bId'];
      const area = await job.area({ of });
      const { res, native, coarser } = await job.resolution(area, of, 24_000_000);
      const [reference, dem] = await job.grids(area, of, res, 0, 0.45);
      const { epsg } = reference;
      const { found, aligned, dh } = await job.work('coregister', { reference, dem, stable: stableJob(job, area.work), align: job.v.mode }, 0.45, 1, t('Looking for the shift on stable terrain …'));
      const [newer, base] = of.map((key) => job.source(key));
      const name = job.v.name.trim() || `${t('aligned')} · ${base.name ?? base.label.replace(/^DSM · /, '')}`;
      const method = `${t('Co-registration')} (Nuth & Kääb 2011) · ${t('Reference')} ${newer.label} · ${shiftText(found)}`;
      job.ctx.addAnalysisResult({ kind: 'grid', name, grid: { ...aligned, epsg }, ramp: 'terrain', unit: 'm', info: `${t('aligned')} · ${shiftText(found)}`, source: base.label, dataDate: base.dataDate ?? sourceAbout(base).dataDate, origin: sourceAbout(base), method, opacity: job.opacity });
      const diff = { ...dh, epsg, values: dh.values.map((v) => -v) };
      if (job.v.diffLayer !== false) addDifference(job.ctx, { dh: diff, newer, base }, `DSM-DIFF · ${name}`, job.opacity);
      const { before, after } = found;
      const better = 1 - after.nmad / before.nmad;
      const distance = Math.hypot(found.dx, found.dy);
      const rows = [
        { label: t('Shift found'), value: shiftText(found), hint: t('The model was moved by these values.') },
        { label: t('Horizontal distance'), value: `${num(distance, 2)} m` },
        { label: t('Median of the difference before → after'), value: `${signed(before.median)} → ${signed(after.median)} m` },
        { label: t('Spread (NMAD) before → after'), value: `${num(before.nmad, 2)} → ${num(after.nmad, 2)} m` },
      ];
      const ring = swissRing(area, reference);
      return {
        rows,
        kind: found.converged && !coarser ? 'ok' : 'warn',
        text: `${found.converged ? listed(name) : t('"{name}" was added, but the calculation did not settle completely. Check the stable terrain.', { name })}${coarseNote(coarser, res)}`,
        report: toolReport({
          title: `${t('Co-registration')} · ${name}`,
          summary: [
            t('{model} was moved by {shift} to fit {reference}.', { model: base.label, shift: shiftText(found), reference: newer.label }),
            t('On stable terrain the spread of the differences changed from {before} m to {after} m ({share}).', { before: num(before.nmad, 2), after: num(after.nmad, 2), share: `${better >= 0 ? '−' : '+'}${percent(Math.abs(better), 0)}` }),
            distance < 0.1 * res && Math.abs(found.dz) < after.nmad / 5 ? t('The two models already fitted well.') : '',
          ],
          base: [
            { label: t('Reference'), value: `${newer.label} (${dateText(newer)})` },
            { label: t('To align'), value: `${base.label} (${dateText(base)})` },
            { label: t('Cell size'), value: `${num(res, 2)} m${coarser ? ` (${t('input {res} m; coarser, because the area is large', { res: num(native, 2) })})` : ''}` },
            { label: t('Stable terrain'), value: job.v.stable === 'auto' ? t('Automatic (outliers are ignored)') : t('chosen by polygon') },
          ],
          method: [
            t('If a model is shifted, the height difference on slopes follows a cosine of the slope direction. From the cells of the stable terrain the shift is estimated robustly (Tukey weights), the original model is moved (bilinear) and the calculation is repeated until nothing changes any more ({n} rounds).', { n: found.rounds }),
            job.v.mode === 'tilt' ? t('A tilt plane was fitted together with the shift.') : '',
            job.v.mode === 'height' ? t('Only the median height difference was removed.') : '',
            t('Limits: a stretch or rotation of a model, or distortions of single images, are not removed.'),
          ],
          sources: [SOURCES.nuth, SOURCES.hoehle],
          figures: [
            { title: t('Correction'), rows: [{ label: t('East'), value: `${signed(found.dx, 3)} m`, strong: true }, { label: t('North'), value: `${signed(found.dy, 3)} m`, strong: true }, { label: t('Height'), value: `${signed(found.dz, 3)} m`, strong: true }, ...(found.plane ? [{ label: t('Tilt across the area (east / north)'), value: `${signed(found.plane[1])} / ${signed(found.plane[2])} m` }] : [])] },
            { title: t('Differences on stable terrain'), rows: [{ label: t('Median before / after'), value: `${signed(before.median)} / ${signed(after.median)} m` }, { label: t('NMAD before / after'), value: `${num(before.nmad, 3)} / ${num(after.nmad, 3)} m` }, { label: t('Places used'), value: num(after.count) }] },
          ],
          charts: job.v.mode === 'height' ? [] : [aspectChart(found)],
          pictures: [{ diff: changeOverlay(diff, Z95 * after.nmad), text: t('Height difference after the correction (reference − aligned)') }],
          polygon: ring,
          areaName: area.name ?? '',
        }),
      };
    },
  });

// ── Volumen mit Unsicherheit ────────────────────────────────────────────────
export const createVolumeErrorTool = (ctx) =>
  createFormTool(ctx, {
    id: 'volume-error',
    icon: 'balance',
    startLabel: () => t('New volume with uncertainty'),
    note: () => t('Volume change inside a polygon, with an honest range (± m³). The accuracy is measured on the unchanged terrain around it, including the fact that neighbouring errors are alike (Rolstad 2009, Hugonnet 2022). Without this range a volume cannot be judged.'),
    values: () => ({ input: 'pair', align: 'none', area: '', stable: 'outside', stableArea: '', resolution: 'auto', lod: '', bias: true, diffLayer: false }),
    rasters: changeRasters,
    env: ['epsg', 'validMin', 'validMax'],
    fields: (form) => [
      inputField(form.v),
      zone(form, t('Polygon with the change'), t('Tight around the glacier, landslide or gravel bar: everything outside serves as stable terrain.')),
      ...stableFields(form, ['outside', 'polygon'], { hint: t('Forest, fields and snow change as well: if they surround the area, choose a polygon with rock, roads or meadows.') }),
      ...(form.v.input === 'pair' ? [{ ...alignField(form.v), warning: orderWarning(form) }] : []),
      { id: 'bias', type: 'check', label: t('Subtract the height offset of the stable terrain'), title: t('If the stable terrain lies 0.2 m higher on average, this offset is subtracted everywhere. Its own uncertainty is part of the ± range.'), value: form.v.bias },
      { id: 'diffLayer', type: 'check', label: t('Also add the DSM-DIFF as a layer'), value: form.v.diffLayer },
      advanced({ id: 'lod', type: 'text', lazy: true, label: t('Threshold for gain and loss (m)'), title: t('Cells with smaller changes do not count as gain or loss. The net volume always counts all cells.'), value: form.v.lod, placeholder: t('automatic (1.96 × NMAD)') }, ''),
      cellField(form.v),
    ],
    missing: (form) => (form.polygon('area') ? stableMissing(form) : t('Next: choose or draw the polygon.')),
    async run(job) {
      const input = await loadDifference(job, { around: 1, stable: (area) => stableJob(job, area.work, area.ring) });
      const { area } = input;
      const lod = numberOrNull(job.v.lod);
      const result = await job.work('volume', { dh: input.dh, ring: area.ring, stable: stableJob(job, area.work, area.ring), bias: job.v.bias, lod: lod > 0 ? lod : 'auto' }, 0.6, 1, t('Measuring the accuracy on stable terrain …'));
      const { total, gain, loss, error } = result;
      const epsg = area.work.epsg;
      const dh = { ...result.dh, epsg };
      const ci = (part) => Z95 * part.sigma;
      const proven = Math.abs(total.volume) > ci(total);
      const name = area.name;
      if (job.v.diffLayer) addDifference(job.ctx, { ...input, dh }, `DSM-DIFF · ${name}`);
      const years = yearsBetween(input.newer, input.base);
      const figures = [
        {
          title: t('Volume (± 95 % range)'),
          rows: [
            { label: t('Net volume (all cells)'), value: volumeText(total.volume, ci(total)), strong: true },
            { label: t('Gain above the threshold'), value: volumeText(gain.volume, ci(gain)) },
            { label: t('Loss above the threshold'), value: volumeText(loss.volume, ci(loss)) },
            { label: t('Mean height change'), value: `${signed(total.mean)} ± ${num(Z95 * total.meanSigma, 2)} m`, strong: true },
            ...(years ? [{ label: t('Per year'), value: `${volumeText(total.volume / years, ci(total) / years)}/${t('year')}` }] : []),
          ],
        },
        { title: t('Area'), rows: [{ label: t('Polygon'), value: areaText(result.polygonArea) }, { label: t('with data'), value: `${areaText(total.area)} (${percent(total.area / result.polygonArea)})` }, { label: t('Gain / loss'), value: `${areaText(gain.area)} / ${areaText(loss.area)}` }, { label: t('Greatest decrease / increase of a cell'), value: `${signed(result.min)} / ${signed(result.max)} m` }] },
        { title: t('Accuracy'), rows: [...errorRows(error, result.stableArea), { label: t('Uncertainty of the offset (1 σ)'), value: `${num(result.offset, 3)} m` }] },
      ];
      const gap = total.area < 0.95 * result.polygonArea;
      return {
        rows: [...figures[0].rows, { label: t('Accuracy per cell (1 σ)'), value: `${num(error.sigma, 2)} m` }],
        kind: gap || input.coarser ? 'warn' : 'ok',
        text: `${proven ? t('The volume change is proven: it is larger than its uncertainty.') : t('The volume change lies within its uncertainty: no change is proven.')}${gap ? ` ${t('{share} of the polygon has no data; the volume applies only to the rest.', { share: percent(1 - total.area / result.polygonArea) })}` : ''}${coarseNote(input.coarser, input.res)}`,
        report: toolReport({
          title: `${t('Volume with uncertainty')} · ${name}`,
          summary: [
            t('Between the two surveys the volume in "{name}" changed by {volume} (95 % range).', { name, volume: volumeText(total.volume, ci(total)) }),
            t('The mean height change is {change} m on {area}.', { change: `${signed(total.mean)} ± ${num(Z95 * total.meanSigma, 2)}`, area: areaText(total.area) }),
            proven ? t('The change is larger than its uncertainty and therefore proven.') : t('The change is smaller than its uncertainty: no change is proven.'),
            gap ? t('{share} of the polygon has no data; the volume applies only to the rest.', { share: percent(1 - total.area / result.polygonArea) }) : '',
          ],
          base: [...pairBase({ ...input, dh }), { label: t('Stable terrain'), value: `${job.v.stable === 'outside' ? t('Everything outside the polygon') : t('chosen by polygon')} · ${areaText(result.stableArea)}` }, { label: t('Height offset subtracted'), value: job.v.bias ? `${signed(error.bias)} m` : t('no') }],
          method: [
            t('Volume = sum of the height differences × cell area. On stable terrain the difference should be zero; its median is the offset, its spread (NMAD) the error of a single cell. Outliers above 5 × NMAD are left out there.'),
            t('Neighbouring errors are alike. How far this reaches is shown by the variogram (robust after Dowd, two spherical models); the error of the mean of the area follows from the integral of this covariance over the real shape of the area. The uncertainty of the offset is added.'),
            t('All ranges are 95 % (1.96 σ).'),
            t('Limits: the stable terrain must have similar slope and cover as the evaluated area. Steep or snow-covered areas are less accurate than shown. Systematic distortions inside the area are not recognised.'),
          ],
          sources: [SOURCES.rolstad, SOURCES.hugonnet, SOURCES.hoehle, input.found ? SOURCES.nuth : ''],
          figures,
          charts: [variogramChart(error, covariance)],
          pictures: [{ diff: changeOverlay(dh, result.lod), text: t('Height change in the polygon') }],
          polygon: epsg === 2056 ? area.ring : null,
          areaName: name,
        }),
      };
    },
  });

// ── Änderungsflächen ────────────────────────────────────────────────────────
const KIND_COLORS = { loss: '#c0392b', gain: '#1f6fb5' };
const round = (value, digits) => Number(value.toFixed(digits));

export const createChangeAreasTool = (ctx) =>
  createFormTool(ctx, {
    id: 'change-areas',
    icon: 'conversion_path',
    startLabel: () => t('New change areas'),
    note: () => t('Finds the places that really changed and draws them as polygons: red for loss, blue for gain, each with area, volume and ± range in the attribute table. Small and uncertain changes are left out.'),
    values: () => ({ input: 'pair', align: 'none', stable: 'auto', stableArea: '', threshold: '', minArea: 100, kinds: 'both', holes: 25, smooth: true, tolerance: '1', resolution: 'auto', diffLayer: false }),
    rasters: changeRasters,
    placeholder: () => t('Change areas'),
    env: ['extent', 'epsg', 'validMin', 'validMax'],
    fields: (form) => [
      inputField(form.v),
      form.clip(form.v.input === 'pair' ? t('Overlap of both models') : t('Whole input raster')),
      ...(form.v.input === 'pair' ? [{ ...alignField(form.v), warning: orderWarning(form) }] : []),
      { id: 'threshold', type: 'text', lazy: true, label: t('Smallest height change (m)'), title: t('Changes below this value count as noise. Automatic: 1.96 × the spread (NMAD) on stable terrain, so that 95 % of the noise is left out.'), value: form.v.threshold, placeholder: t('automatic (1.96 × NMAD)') },
      ...(form.v.threshold.trim() ? [] : stableFields(form, ['auto', 'polygon', 'except'])),
      { id: 'minArea', type: 'number', label: t('Smallest area (m²)'), title: t('Smaller patches are left out: single trees, cars, noise.'), value: form.v.minArea, min: 0, max: 1e7, step: 50 },
      { id: 'kinds', type: 'segmented', label: t('Look for'), title: t('Loss: the surface became lower. Gain: it became higher.'), value: form.v.kinds, options: [{ value: 'both', label: t('Both') }, { value: 'loss', label: t('Loss', { context: 'change' }) }, { value: 'gain', label: t('Gain', { context: 'change' }) }] },
      { id: 'diffLayer', type: 'check', label: t('Also add the DSM-DIFF as a layer'), value: form.v.diffLayer },
      advanced({ id: 'smooth', type: 'check', label: t('Remove single cells (majority of the neighbours)'), value: form.v.smooth }, true),
      advanced({ id: 'holes', type: 'number', label: t('Fill holes up to (m²)'), title: t('Small gaps inside a change area belong to it.'), value: form.v.holes, min: 0, max: 1e6, step: 5 }, 25),
      advanced({ id: 'tolerance', type: 'select', label: t('Simplify the outline'), title: t('Without simplification the outline follows the stairs of the cells exactly.'), value: form.v.tolerance, options: [{ value: '0', label: t('No (cell edges)') }, { value: '1', label: t('A little (about one cell)') }, { value: '2', label: t('Strongly (about two cells)') }] }, '1'),
      cellField(form.v),
    ],
    missing: (form) => (form.v.threshold.trim() ? null : stableMissing(form)),
    async run(job) {
      const input = await loadDifference(job, { stable: (area) => stableJob(job, area.work) });
      const { area, res } = input;
      const threshold = numberOrNull(job.v.threshold);
      if (job.v.threshold.trim() && !(threshold > 0)) throw new Error(t('Smallest height change: enter a number greater than 0, e.g. 0.5.'));
      const epsg = area.work.epsg;
      const result = await job.work('areas', { dh: input.dh, stable: stableJob(job, area.work), threshold: threshold > 0 ? threshold : null, bias: job.v.align === 'none', minArea: Number(job.v.minArea), holes: Number(job.v.holes), smooth: job.v.smooth, tolerance: 0.75 * Number(job.v.tolerance), kinds: job.v.kinds }, 0.6, 1, t('Outlining the areas …'));
      const dh = { ...result.dh, epsg };
      const crs = area.work ?? crsSync(epsg);
      const wgs = ([x, y]) => crs.inverse(x, y);
      const kindText = { loss: t('Loss', { context: 'change' }), gain: t('Gain', { context: 'change' }) };
      const type = t('Type');
      const names = { rank: t('Rank'), area: `${t('Area')}_m2`, volume: `${t('Volume')}_m3`, error: `${t('Volume')}_±95_m3`, mean: `${t('Mean')}_dh_m`, extreme: `${t('Extreme')}_dh_m` };
      const features = result.areas.map((entry, i) => ({
        name: `${kindText[entry.kind]} ${i + 1}`,
        geometry: { type: 'Polygon', coordinates: entry.rings.map((ring) => [...ring, ring[0]].map(wgs)) },
        style: { fillColor: KIND_COLORS[entry.kind], strokeColor: KIND_COLORS[entry.kind] },
        properties: { [names.rank]: i + 1, [type]: kindText[entry.kind], [names.area]: round(entry.area, 1), [names.volume]: round(entry.volume, 1), ...(entry.sigma === null ? {} : { [names.error]: round(Z95 * entry.sigma, 1) }), [names.mean]: round(entry.mean, 2), [names.extreme]: round(entry.extreme, 2) },
      }));
      const title = job.v.name.trim() || `${t('Change areas')} · ${area.name ?? (input.newer ? `${dateText(input.base)} – ${dateText(input.newer)}` : input.label)}`;
      const sum = (kind, key) => result.areas.filter((entry) => entry.kind === kind).reduce((total, entry) => total + entry[key], 0);
      const count = (kind) => result.areas.filter((entry) => entry.kind === kind).length;
      const rows = [
        { label: t('Areas with loss'), value: `${num(count('loss'))} · ${areaText(sum('loss', 'area'))} · ${volumeText(sum('loss', 'volume'))}` },
        { label: t('Areas with gain'), value: `${num(count('gain'))} · ${areaText(sum('gain', 'area'))} · ${volumeText(sum('gain', 'volume'))}` },
        { label: t('Smallest height change'), value: `${num(result.threshold, 2)} m${threshold > 0 ? '' : ` (${t('measured')})`}` },
        { label: t('Left out as too small'), value: num(result.dropped) },
      ];
      if (job.v.diffLayer) addDifference(job.ctx, { ...input, dh }, `DSM-DIFF · ${title}`);
      if (!features.length) return { rows, kind: 'warn', text: t('No change above {threshold} m on at least {area} found.', { threshold: num(result.threshold, 2), area: areaText(Number(job.v.minArea)) }) };
      job.ctx.addFeatureLayer({
        name: title,
        geometry: 'polygon',
        features,
        style: { fillOpacity: 0.3, strokeWidth: 2 },
        fields: Object.keys(features[0].properties).map((name) => ({ name, type: name === type ? 'text' : name === names.rank ? 'long' : 'double', ...(name === type ? { length: 20 } : {}) })),
      });
      const largest = result.areas.slice(0, 20);
      return {
        rows,
        kind: result.cut || input.coarser ? 'warn' : 'ok',
        text: `${t('"{name}" is in the Contents Pane: {n} polygons with area and volume in the attribute table.', { name: title, n: num(features.length) })}${result.cut ? ` ${t('Only the {n} largest are shown.', { n: num(features.length) })}` : ''}${coarseNote(input.coarser, res)}`,
        report: toolReport({
          title,
          summary: [
            t('{n} areas changed by at least {threshold} m on {min} or more.', { n: num(features.length), threshold: num(result.threshold, 2), min: areaText(Number(job.v.minArea)) }),
            count('loss') ? t('Loss: {volume} on {area}.', { volume: volumeText(sum('loss', 'volume')), area: areaText(sum('loss', 'area')) }) : '',
            count('gain') ? t('Gain: {volume} on {area}.', { volume: volumeText(sum('gain', 'volume')), area: areaText(sum('gain', 'area')) }) : '',
          ],
          base: [...pairBase({ ...input, dh }), { label: t('Smallest height change'), value: `${num(result.threshold, 2)} m` }, { label: t('Smallest area'), value: areaText(Number(job.v.minArea)) }],
          method: [
            t('Cells whose height changed by at least the threshold are connected (across edges) to areas; the volume of an area is the sum of its height differences × cell area.'),
            result.error ? t('The threshold is 1.96 × the spread (NMAD) on stable terrain. The ± range of a volume contains the spatial correlation of the errors (Rolstad et al. 2009), calculated for a circle of the same size.') : t('The threshold was typed in; without stable terrain there is no ± range.'),
            job.v.smooth ? t('Single cells were removed beforehand (majority of the 3 × 3 neighbours).') : '',
            t('Limits: a surface model also shows vegetation, snow, vehicles and buildings. Check the areas in the aerial image.'),
          ],
          sources: [SOURCES.wheaton, result.error ? SOURCES.rolstad : '', input.found ? SOURCES.nuth : ''],
          figures: [{ title: t('Result'), rows }, ...(result.error ? [{ title: t('Accuracy'), rows: errorRows(result.error) }] : [])],
          tables: [
            {
              title: t('The largest areas'),
              head: ['Nr.', t('Type'), t('Area'), t('Volume (± 95 %)'), t('Mean dh'), t('Extreme')],
              rows: largest.map((entry, i) => [String(i + 1), kindText[entry.kind], areaText(entry.area), volumeText(entry.volume, entry.sigma === null ? null : Z95 * entry.sigma), `${signed(entry.mean)} m`, `${signed(entry.extreme)} m`]),
            },
          ],
          pictures: [{ diff: changeOverlay(dh, result.threshold), text: t('Height change and level of detection') }],
          polygon: swissRing(area, dh),
          areaName: area.name ?? '',
        }),
      };
    },
  });

// ── Gletscher-Massenbilanz ──────────────────────────────────────────────────
const BAND_STEPS = [20, 50, 100, 200];
const dayOfYear = (time) => (time - Date.UTC(new Date(time).getUTCFullYear(), 0, 0)) / 86_400_000;

export const createMassBalanceTool = (ctx) =>
  createFormTool(ctx, {
    id: 'mass-balance',
    icon: 'ac_unit',
    startLabel: () => t('New glacier mass balance'),
    note: () => t('Geodetic mass balance of a glacier: height change per elevation band × area, gaps filled per band, converted to water equivalent with 850 ± 60 kg/m³ (Huss 2013). The outline should be that of the older date and contain the whole glacier.'),
    values: () => ({ align: 'full', area: '', stable: 'outside', stableArea: '', step: '50', density: ICE_DENSITY, densityError: ICE_DENSITY_ERROR, years: '', outliers: true, bias: true, resolution: 'auto', diffLayer: false }),
    rasters: pairRasters,
    env: ['epsg', 'validMin', 'validMax'],
    fields: (form) => {
      const years = yearsBetween(form.source('aId'), form.source('bId'));
      return [
        zone(form, t('Outline of the glacier'), t('The whole glacier at the older date; the terrain around it shows the accuracy.')),
        ...stableFields(form, ['outside', 'polygon']),
        { ...alignField(form.v), warning: orderWarning(form) },
        { id: 'step', type: 'select', label: t('Height of a band'), title: t('The glacier is divided into bands of this height. Gaps get the mean of their band.'), value: form.v.step, options: BAND_STEPS.map((step) => ({ value: String(step), label: `${step} m` })) },
        { id: 'years', type: 'text', lazy: true, label: t('Years between the surveys'), title: t('For the balance per year. Automatic: from the dates of the two models.'), value: form.v.years, placeholder: years ? `${num(years, 2)} (${t('from the dates')})` : t('unknown: please enter') },
        { id: 'diffLayer', type: 'check', label: t('Also add the DSM-DIFF as a layer'), value: form.v.diffLayer },
        advanced({ id: 'density', type: 'number', label: t('Density for the conversion (kg/m³)'), title: t('850 kg/m³ applies to whole glaciers over at least 5 years. Pure ice: 900.'), value: form.v.density, min: 100, max: 1000, step: 10 }, ICE_DENSITY),
        advanced({ id: 'densityError', type: 'number', label: t('Uncertainty of the density (kg/m³)'), value: form.v.densityError, min: 0, max: 300, step: 10 }, ICE_DENSITY_ERROR),
        advanced({ id: 'outliers', type: 'check', label: t('Leave out outliers per band (above 5 × NMAD)'), value: form.v.outliers }, true),
        advanced({ id: 'bias', type: 'check', label: t('Subtract the height offset of the stable terrain'), value: form.v.bias }, true),
        cellField(form.v),
      ];
    },
    missing: (form) => (form.polygon('area') ? stableMissing(form) : t('Next: choose or draw the outline of the glacier.')),
    async run(job) {
      const input = await loadDifference(job, { around: 0.4, stable: (area) => stableJob(job, area.work, area.ring) });
      const { area, newer, base } = input;
      const typed = numberOrNull(job.v.years);
      const years = typed > 0 ? typed : yearsBetween(newer, base);
      const step = Number(job.v.step);
      const result = await job.work('bands', { dh: input.dh, heights: input.older, ring: area.ring, stable: stableJob(job, area.work, area.ring), bias: job.v.bias, step, outliers: job.v.outliers ? 5 : 0 }, 0.6, 1, t('Calculating the balance per elevation band …'));
      const dh = { ...result.dh, epsg: area.work.epsg };
      const balance = massBalance(result, { density: Number(job.v.density), densityError: Number(job.v.densityError), years, meanError: result.meanError });
      const we = (value, error) => `${signed(value)} ± ${num(Z95 * error, 2)} m w.e.`;
      const measured = result.measured / result.area;
      const seasons = [newer, base].map(timeOf).filter(Number.isFinite);
      const gap = seasons.length === 2 ? Math.abs(dayOfYear(seasons[0]) - dayOfYear(seasons[1])) : 0;
      const season = Math.min(gap, 365 - gap);
      const warnings = [
        years && years < 5 ? t('Period shorter than 5 years: the density of 850 kg/m³ is then uncertain (Huss 2013).') : '',
        season > 30 ? t('The surveys lie {n} days apart in season: snow and melt of this time are part of the balance.', { n: num(season) }) : '',
        measured < 0.7 ? t('Only {share} of the glacier was measured; the rest is estimated from the bands.', { share: percent(measured) }) : '',
      ].filter(Boolean);
      const { name } = area;
      if (job.v.diffLayer) addDifference(job.ctx, { ...input, dh }, `DSM-DIFF · ${name}`);
      const figures = [
        {
          title: t('Mass balance (± 95 % range)'),
          rows: [
            { label: t('Specific balance'), value: we(balance.specific, balance.specificError), strong: true },
            ...(years ? [{ label: t('Per year'), value: `${we(balance.rate, balance.rateError)}/${t('year')}`, strong: true }] : []),
            { label: t('Mass change'), value: `${signed(balance.mass / 1e6, 3)} ± ${num((Z95 * balance.massError) / 1e6, 3)} Mt` },
            { label: t('Volume change'), value: volumeText(result.volume, Z95 * result.meanError * result.area) },
            { label: t('Mean height change'), value: `${signed(result.mean)} ± ${num(Z95 * result.meanError, 2)} m` },
          ],
        },
        { title: t('Glacier'), rows: [{ label: t('Area'), value: areaText(result.area) }, { label: t('measured'), value: percent(measured) }, { label: t('Elevation'), value: `${num(result.bands[0].from)} – ${num(result.bands.at(-1).to)} m` }, ...(years ? [{ label: t('Period'), value: `${num(years, 2)} ${t('years')}` }] : []), ...(result.removed ? [{ label: t('Outliers left out'), value: num(result.removed) }] : [])] },
        { title: t('Accuracy'), rows: errorRows(result.error, result.stableArea) },
      ];
      const middle = (band) => (band.from + band.to) / 2;
      const factor = Number(job.v.density) / 1000 / (years || 1);
      return {
        rows: [...figures[0].rows, ...figures[1].rows.slice(0, 2)],
        kind: warnings.length || input.coarser ? 'warn' : 'ok',
        text: `${t('Mass balance calculated for {n} elevation bands.', { n: result.bands.length })} ${warnings.join(' ')}${coarseNote(input.coarser, input.res)}`.trim(),
        report: toolReport({
          title: `${t('Glacier mass balance')} · ${name}`,
          summary: [
            t('Between {from} and {to} the glacier "{name}" changed by {volume}.', { from: dateText(base), to: dateText(newer), name, volume: volumeText(result.volume, Z95 * result.meanError * result.area) }),
            years ? t('This is a specific balance of {rate} per year.', { rate: we(balance.rate, balance.rateError) }) : t('This is a specific balance of {rate}.', { rate: we(balance.specific, balance.specificError) }),
            ...warnings,
          ],
          base: [...pairBase({ ...input, dh }), { label: t('Density'), value: `${num(job.v.density)} ± ${num(job.v.densityError)} kg/m³` }, { label: t('Height of a band'), value: `${step} m` }, { label: t('Stable terrain'), value: `${job.v.stable === 'outside' ? t('Everything outside the polygon') : t('chosen by polygon')} · ${areaText(result.stableArea)}` }],
          method: [
            t('Per elevation band of the older model the mean height change is multiplied by the area of the band; gaps get the mean of their band (McNabb et al. 2019). The sum is the volume change.'),
            t('Mass = volume × density; the specific balance is the mass divided by the area, in metres of water equivalent.'),
            t('The uncertainty contains the spatially correlated errors of the height difference (Rolstad et al. 2009), the uncertainty of the offset, a five times larger error for parts without data and the uncertainty of the density.'),
            t('Limits: the area of the older date is used for the whole period; a retreat of the glacier lowers the specific balance slightly. Internal and basal melt are not resolved.'),
          ],
          sources: [SOURCES.huss, SOURCES.mcnabb, SOURCES.rolstad, input.found ? SOURCES.nuth : ''],
          figures,
          charts: [
            {
              title: t('Mean height change by elevation'),
              note: t('Bars: 95 % range of a band.'),
              chart: { lines: [{ points: result.bands.map((band, i) => ({ x: middle(band), y: band.mean, error: Z95 * result.bandErrors[i], label: `${band.from}–${band.to} m: ${signed(band.mean)} m` })), color: [31, 111, 181], dots: true }], x: { label: t('Elevation (m)') }, y: { label: `${t('Height change')} (m)`, zero: true } },
            },
            {
              title: t('Area by elevation (hypsometry)'),
              note: '',
              chart: { lines: [{ points: result.bands.map((band) => ({ x: middle(band), y: band.area / 1e6 })), color: [96, 104, 116], dots: true }], x: { label: t('Elevation (m)') }, y: { label: `${t('Area')} (km²)`, zero: true } },
            },
          ],
          tables: [
            {
              title: t('Balance by elevation band'),
              head: [t('Elevation (m)'), t('Area'), t('measured'), 'dh (m)', t('Volume'), years ? t('m w.e. per year') : 'm w.e.'],
              rows: [...result.bands].reverse().map((band) => [`${num(band.from)} – ${num(band.to)}`, areaText(band.area), percent(band.measured / band.area, 0), signed(band.mean), volumeText(band.volume), signed(band.mean * factor)]),
            },
          ],
          pictures: [{ diff: changeOverlay(dh, Z95 * result.error.sigma), text: t('Height change of the glacier') }],
          polygon: area.work.epsg === 2056 ? area.ring : null,
          areaName: name,
        }),
      };
    },
  });
