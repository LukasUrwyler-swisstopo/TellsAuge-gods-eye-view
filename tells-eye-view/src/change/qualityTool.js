import { t, tn } from '../i18n/index.js';
import { createFormTool } from '../gisTools/formTool.js';
import { advanced, numberOrNull } from '../gisTools/environment.js';
import { DRAW_CLIP, takeClip } from '../gisTools/clipAreas.js';
import { drawnAreas, loadSourceGrid, nativeResOf, pickResolution, sourceAbout, sourceAnchor } from '../gisTools/rasterSources.js';
import { SOURCES, changeOverlay, gridRing, toolReport } from '../gisTools/toolReport.js';
import { ringCells } from '../gisTools/calcTasks.js';
import { rowMask } from '../gisTools/ringMask.js';
import { alignGrid } from '../export/exportDialog.js';
import { crsSync, inSwissArea } from '../data/crsRegistry.js';
import { LAYER_COLOR } from '../data/layerColor.js';
import { decodeText, officialPoints, parsePointTable } from './controlPoints.js';
import { MAX_ROUGHNESS, OPEN_LIMIT, OUTLIER, errorStatistics, fieldMap, pointQuality, sampleFields, windowReach } from './quality.js';
import { areaText, dateText, num, percent, signed } from './changeInput.js';

/**
 * @file Ribbon ▸ DEM ▸ DSM-Qualität: prüft ein Höhenmodell, ohne es zu
 * verändern. Flächen gegen eine Referenz (Vorgabe swissSURFACE3D) auf offenem
 * Gelände oder eigenen Kontrollflächen, Punkte gegen die amtlichen Fixpunkte und
 * eigene GNSS-Punkte. Verglichen werden immer Originalzellen: Grosse Gebiete
 * werden mit gleichmässig verteilten Feldern geprüft statt mit groben Zellen, die
 * das Rauschen wegmitteln würden.
 * @module change/qualityTool
 */

const SURFACE = 'layer:ch-swisssurface3d-raster';
const TERRAIN = 'layer:ch-swissalti3d-raster';
/** So viele Zellen auf einmal; darüber Stichprobenfelder. */
const WHOLE_CELLS = 9_000_000;
const FIELD_CELLS = 400;
const MAX_FIELDS = 49;
const MAX_POINTS = 500;
/** Ab so vielen Punkten ist ein 95-%-Wert sinnvoll. */
const MIN_QUANTILE = 20;
/** Angaben von swisstopo zu den beiden Landesmodellen. */
const REFERENCE_ACCURACY = {
  [SURFACE]: () => t('swissSURFACE3D: height ±0.1 m, position ±0.2 m (1 σ, swisstopo)'),
  [TERRAIN]: () => t('swissALTI3D: ±0.3 m with newer laser scanning, ±1 to 3 m from aerial images above 2000 m (1 σ, swisstopo)'),
};
const REASONS = {
  wall: () => t('mark in a wall'),
  pillar: () => t('pillar or tower'),
  steep: () => t('too steep'),
  rough: () => t('uneven ground or edge'),
  'no-data': () => t('no DSM data'),
};
const CSV_ERRORS = {
  'csv-empty': () => t('The file contains no points.'),
  'csv-coordinates': () => t('No coordinates found. The file needs columns for east, north and height, in LV95 (2 600 000 / 1 200 000) or WGS 84 (degrees).'),
  'csv-lv03': () => t('These are old LV03 coordinates (600 000 / 200 000). Convert them to LV95 first, e.g. with REFRAME from swisstopo.'),
  'csv-height': () => t('No heights found. The file needs a column with the height in LN02.'),
  'csv-ellipsoid': () => t('This file only has ellipsoidal heights. The DSM is in LN02: convert the heights first, e.g. with REFRAME from swisstopo.'),
};
const OFFICIAL = 'official';
const OWN = 'own';

/** Aufträge der Reihe nach, `n` gleichzeitig. */
async function pool(list, n, run) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (next < list.length) {
      const i = next;
      next += 1;
      out[i] = await run(list[i], i);
    }
  }));
  return out;
}

/** Eine Textdatei wählen lassen; null bei Abbruch. */
const pickFile = () =>
  new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.csv,.txt,.asc,.pts' });
    input.addEventListener('change', () => resolve(input.files[0] ?? null), { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    input.click();
  });

const single = (entry) => !entry.difference && entry.bands === 1;
const polygonsOf = (ctx, project) => drawnAreas(ctx.annotations?.list?.() || [], undefined, project);

/** Ausschnitte einer Quelle auf festem Gitter; null, wo sie keine Daten hat. */
const windowOf = (job, area) => async (source, grid) => {
  try {
    return await loadSourceGrid(job.ctx, source, { ...area, ring: null, maskRing: null, bbox: [grid.originX, grid.originY - grid.height * grid.res, grid.originX + grid.width * grid.res, grid.originY] }, { grid: { ...grid }, signal: job.signal });
  } catch (error) {
    if (error?.code !== 'no-data') throw error;
    return null;
  }
};

/** Abdeckung und Vorschau: das ganze Gebiet mit groben Zellen. */
async function overviewOf(job, area, native) {
  const res = pickResolution(area.bbox, native, 400_000);
  if (!res) throw Object.assign(new Error('area'), { code: 'too-large' });
  const grid = await loadSourceGrid(job.ctx, job.source('aId'), area, { res, signal: job.signal, onProgress: (value) => job.progress(0.1 * value) });
  const inside = area.ring ? ringCells(grid, area.ring).reduce((sum, v) => sum + v, 0) * res * res : (area.bbox[2] - area.bbox[0]) * (area.bbox[3] - area.bbox[1]);
  let valid = 0;
  for (const v of grid.values) if (v === v) valid += 1;
  return { grid, share: Math.min(1, (valid * res * res) / inside), area: valid * res * res };
}

/** Flächenvergleich: Ausschnitte laden und im Worker auswerten. */
async function compareSurface(job, area, overview, res) {
  const { v, ctx } = job;
  const dem = job.source('aId');
  const reference = job.source('bId');
  const auto = v.control === 'auto';
  const zones = auto ? [{ name: t('Open terrain'), ring: area.ring }] : polygonsOf(ctx, area.work.forward).filter(({ id }) => v.zones.includes(id));
  if (!zones.length) throw new Error(t('The chosen control areas no longer exist.'));
  // Offenes Gelände: beide Landesmodelle, soweit sie nicht schon die Referenz sind.
  const national = (id) => job.sources.find((entry) => entry.id === id) ?? null;
  const [high, low] = [national(SURFACE), national(TERRAIN)];
  const swiss = area.work.epsg === 2056;
  const open = (auto || v.openOnly) && swiss && Boolean(high && low);
  const anchor = area.anchor ?? (await sourceAnchor(ctx, dem, area.work, res));
  const budget = WHOLE_CELLS / zones.length;
  const boxes = zones.flatMap(({ ring }, zone) => {
    const bbox = ring && !auto ? [0, 1].map((axis) => Math.min(...ring.map((p) => p[axis]))).concat([0, 1].map((axis) => Math.max(...ring.map((p) => p[axis])))) : area.bbox;
    const cells = ((bbox[2] - bbox[0]) * (bbox[3] - bbox[1])) / (res * res);
    if (cells <= budget) return [{ zone, bbox, whole: true }];
    return sampleFields(bbox, FIELD_CELLS * res, Math.max(1, Math.floor(MAX_FIELDS / zones.length)), overview.grid, ring).map((box) => ({ zone, bbox: box, whole: false }));
  });
  const read = windowOf(job, area);
  let done = 0;
  const loaded = await pool(boxes, 4, async ({ zone, bbox, whole }) => {
    const grid = alignGrid(bbox, res, anchor);
    const [own, ref, up, down] = await Promise.all([
      read(dem, grid),
      read(reference, grid),
      open && reference.id !== SURFACE ? read(high, grid) : null,
      open && reference.id !== TERRAIN ? read(low, grid) : null,
    ]);
    job.check();
    done += 1;
    job.progress(0.1 + (0.55 * done) / boxes.length);
    const complete = own && ref && (!open || ((up || reference.id === SURFACE) && (down || reference.id === TERRAIN)));
    return complete ? { zone, whole, dem: own, ref: ref.values, high: up?.values ?? null, low: down?.values ?? null } : null;
  });
  const blocks = loaded.filter(Boolean).sort((a, b) => a.zone - b.zone);
  if (!blocks.length) throw Object.assign(new Error('no blocks'), { code: 'few-control' });
  const sampled = blocks.filter(({ whole }) => !whole).length;
  const used = blocks.map(({ dem: { originX, originY, width, height } }) => [originX, originY - height * res, originX + width * res, originY]);
  const years = await Promise.resolve(reference.source?.years?.(used)).catch((error) => {
    console.warn('[dsm-quality] tile years failed:', error);
    return null;
  });
  const result = await job.work('quality', { blocks, rings: zones.map(({ ring }) => ring ?? null), clip: auto ? null : area.ring, auto, open, maxSlope: Number(v.maxSlope), most: v.diffLayer ? 16_000_000 : 4_000_000 }, 0.65, 0.85, t('Comparing the heights …'));
  return { ...result, reference, zones: result.zones.map((zone, i) => ({ ...zone, name: zones[i].name })), auto, open, sampled, res, years };
}

/** Kontrollpunkte holen, auf dem DSM ablesen und beurteilen. */
async function comparePoints(job, area, overview, native) {
  const { v } = job;
  const out = { list: [], without: 0, outside: 0, failed: null, thinned: 0 };
  const candidates = [];
  if (v.pointSets.includes(OWN) && v.own) candidates.push(...v.own.points.map((point, i) => ({ ...point, id: `GNSS:${i}`, kind: 'GNSS', mark: '', url: '', reason: null })));
  if (v.pointSets.includes(OFFICIAL)) {
    job.progress(0.86, t('Reading the control points …'));
    try {
      const { points, without } = await officialPoints(area.bbox, { fetchImpl: job.ctx.fetchImpl, signal: job.signal });
      candidates.push(...points);
      out.without = without;
    } catch (error) {
      job.check();
      console.warn('[dsm-quality] control points failed:', error);
      out.failed = error;
    }
  }
  const inside = (e, n) => e >= area.bbox[0] && e <= area.bbox[2] && n >= area.bbox[1] && n <= area.bbox[3] && (!area.ring || rowMask(area.ring, n)(e));
  const { originX, originY, width, height, res, values } = overview.grid;
  /** Grobe Zelle oder eine Nachbarin mit Daten? Sonst liegt der Punkt neben dem DSM. */
  const near = ({ e, n }) => {
    const [c, r] = [Math.floor((e - originX) / res), Math.floor((originY - n) / res)];
    for (let y = Math.max(0, r - 1); y <= Math.min(height - 1, r + 1); y += 1) for (let x = Math.max(0, c - 1); x <= Math.min(width - 1, c + 1); x += 1) if (values[y * width + x] === values[y * width + x]) return true;
    return false;
  };
  let points = candidates.filter((point) => inside(point.e, point.n) && near(point));
  out.outside = candidates.length - points.length;
  if (points.length > MAX_POINTS) {
    // Eigene Punkte zuerst, von den amtlichen eine gleichmässige Auswahl.
    const own = points.filter(({ kind }) => kind === 'GNSS').slice(0, MAX_POINTS);
    const rest = points.filter(({ kind }) => kind !== 'GNSS');
    const room = MAX_POINTS - own.length;
    out.thinned = points.length;
    points = [...own, ...rest.filter((_, i) => Math.floor((i * room) / rest.length) !== Math.floor(((i - 1) * room) / rest.length))];
  }
  const anchor = await sourceAnchor(job.ctx, job.source('aId'), area.work, native);
  const read = windowOf(job, area);
  let done = 0;
  const checked = await pool(points, 8, async (point) => {
    const half = 4 * native;
    const grid = alignGrid([point.e - half, point.n - half, point.e + half, point.n + half], native, anchor);
    const own = await read(job.source('aId'), grid);
    job.check();
    done += 1;
    job.progress(0.88 + (0.1 * done) / points.length);
    const found = pointQuality(own, point, { maxSlope: Number(v.pointSlope) });
    return { ...point, ...found, reason: found.reason === 'no-data' ? 'no-data' : (point.reason ?? found.reason) };
  });
  out.list = checked.filter(({ reason }) => reason !== 'no-data');
  out.outside += checked.length - out.list.length;
  out.list.sort((a, b) => Number(Boolean(a.reason)) - Number(Boolean(b.reason)) || Number(b.kind === 'GNSS') - Number(a.kind === 'GNSS') || Math.abs(b.dh) - Math.abs(a.dh));
  out.good = out.list.filter(({ reason }) => !reason);
  out.stats = errorStatistics(out.good.map(({ dh }) => dh));
  return out;
}

const metres = (value, digits = 2) => (Number.isFinite(value) ? `${num(value, digits)} m` : '–');
const delta = (value, digits = 2) => (Number.isFinite(value) ? `${signed(value, digits)} m` : '–');
const round = (value, digits) => (Number.isFinite(value) ? Number(value.toFixed(digits)) : null);
const yearsText = (years) => (years?.length ? years.map(([year, n]) => (years.length > 1 ? `${year} (${n})` : String(year))).join(', ') : null);

/** Kennzahlen einer Gruppe für Bericht und Panel. */
const statisticRows = (s) => [
  { label: t('Median (systematic offset)'), value: delta(s.median) },
  { label: t('Mean'), value: delta(s.mean) },
  { label: 'RMSE', value: metres(s.rmse) },
  { label: t('Standard deviation'), value: metres(s.sd) },
  { label: t('NMAD (robust spread, 1 σ)'), value: metres(s.nmad) },
  { label: t('68.3 % of the deviations are below'), value: metres(s.q68) },
  { label: t('95 % of the deviations are below'), value: metres(s.q95) },
  { label: t('Smallest / largest'), value: `${delta(s.min)} / ${delta(s.max)}` },
];

/** Kennzahlen der Punkte: nur, was mit ihrer Anzahl sinnvoll ist. */
const pointRows = (s) => (!s.n ? [] : s.n === 1 ? [{ label: t('Deviation at the control point'), value: delta(s.median) }] : statisticRows(s).filter((_, i) => (s.n >= MIN_QUANTILE || ![5, 6].includes(i)) && (s.n >= 5 || ![3, 4].includes(i))));

/** Häufigkeitsverteilung als Diagramm. */
const histogramChart = ({ histogram }) => ({
  title: t('Distribution of the height differences'),
  note: t('Blue: measured. Orange: normal distribution with the same median and NMAD. A shifted curve means a systematic offset, long tails mean gross errors.'),
  chart: {
    lines: [
      { points: histogram.measured, color: [31, 111, 181], width: 2 },
      { points: histogram.normal, color: [214, 110, 20], dash: true },
    ],
    x: { label: `${t('DSM minus reference')} (m)` },
    y: { label: t('Share per class (%)'), zero: true },
  },
});

/** Urteil gegen die Toleranz: null ohne Toleranz, sonst {ok, parts}. */
function verdictOf(tolerance, surface, points) {
  if (!(tolerance > 0)) return null;
  const parts = [];
  if (surface) {
    const groups = surface.auto ? [{ ...surface.result, name: t('Open terrain') }] : surface.zones;
    for (const zone of groups) parts.push({ name: zone.name, value: zone.q95, ok: zone.n > 0 && zone.q95 <= tolerance });
  }
  if (points?.good.length) {
    const within = points.good.filter(({ dh }) => Math.abs(dh) <= tolerance).length;
    parts.push({ name: t('Control points'), within, n: points.good.length, ok: within / points.good.length >= 0.95 });
  }
  return parts.length ? { ok: parts.every(({ ok }) => ok), parts } : null;
}

export const createQualityTool = (ctx) =>
  createFormTool(ctx, {
    id: 'dsm-quality',
    icon: 'verified',
    startLabel: () => t('New quality check'),
    note: () => t('Checks how accurate a surface model is and writes a report. It compares the DSM with a reference on control areas, and with surveyed points. The DSM is not changed: to correct an offset, use "Co-registration".'),
    values: () => ({ control: 'auto', zones: [], openOnly: true, pointSets: [OFFICIAL], own: null, tolerance: '', maxSlope: 40, pointSlope: 20, pointLayer: true, diffLayer: false }),
    rasters: () => [
      { id: 'aId', label: t('DSM to check'), title: t('The height model whose accuracy is of interest, e.g. the DSM of a special flight. It stays unchanged.'), filter: single, start: (list) => list.find((entry) => entry.kind === 'asset') ?? list.find((entry) => !entry.national) ?? list[0], hint: (entry) => (entry ? `${t('Recorded')}: ${dateText(entry)}` : '') },
      {
        id: 'bId',
        label: t('Reference', { context: 'quality' }),
        title: t('The more accurate model to compare with. swissSURFACE3D also contains vegetation and buildings, like a DSM. Without reference, only points are checked.'),
        filter: single,
        none: t('None (points only)'),
        start: (list) => list.find((entry) => entry.id === SURFACE) ?? list.find((entry) => entry.national) ?? null,
        hint: (entry) => (entry ? (REFERENCE_ACCURACY[entry.id]?.() ?? `${t('Recorded')}: ${dateText(entry)}`) : ''),
      },
    ],
    env: ['extent', 'validMin', 'validMax'],
    fields(form) {
      const { v } = form;
      const list = polygonsOf(ctx);
      v.zones = v.zones.filter((id) => list.some((entry) => entry.id === id));
      const drawing = Boolean(ctx.annotations?.drawing?.('dsm-quality:zones'));
      return [
        form.clip(t('Whole DSM')),
        ...(v.bId
          ? [
              {
                id: 'control',
                type: 'segmented',
                label: t('Control areas'),
                title: t('Where DSM and reference are compared. Automatic: open terrain, that is where swissSURFACE3D and swissALTI3D have the same height, without trees and buildings. Own polygons: areas you know to be unchanged, e.g. roads, squares or rock.'),
                value: v.control,
                options: [{ value: 'auto', label: t('Automatic (open terrain)') }, { value: 'zones', label: t('Own polygons') }],
                hint: v.control === 'auto' ? t('Good for an overview. For an acceptance, draw control areas on ground that has not changed.') : '',
              },
              ...(v.control === 'zones'
                ? [
                    {
                      id: 'zones',
                      type: 'checks',
                      label: t('Polygons used as control areas'),
                      title: t('Each polygon gets its own figures. Several areas spread over the DSM show whether the accuracy is the same everywhere.'),
                      buttons: [{ id: 'drawZone', label: drawing ? t('Click the corners; double-click finishes') : t('Draw polygon …') }, ...(list.length > 1 ? [{ id: 'allZones', label: t('All') }, { id: 'noZones', label: t('None') }] : [])],
                      options: list.map((entry) => ({ value: entry.id, label: entry.name, checked: v.zones.includes(entry.id) })),
                    },
                    { id: 'openOnly', type: 'check', label: t('Leave out trees and buildings in the polygons'), title: t('Uses only cells where swissSURFACE3D and swissALTI3D have the same height. Trees change with the seasons and say nothing about the accuracy.'), value: v.openOnly },
                  ]
                : []),
            ]
          : []),
        {
          id: 'pointSets',
          type: 'checks',
          label: t('Control points'),
          title: t('Surveyed points with a height in LN02. Points in walls, on pillars, on steep or uneven ground are marked as unsuitable and left out of the figures.'),
          buttons: [{ id: 'loadPoints', label: t('Load GNSS points (CSV) …'), hint: t('Text file with name, east, north and height. LV95 or WGS 84, heights in LN02. Separator and columns are recognised.') }],
          options: [
            { value: OFFICIAL, label: t('Official control points (LFP, HFP)'), checked: v.pointSets.includes(OFFICIAL), hint: t('Position and height control points of swisstopo and the cantons, loaded from map.geo.admin.ch.') },
            ...(v.own ? [{ value: OWN, label: tn(v.own.points.length, '{name} ({n} point)', '{name} ({n} points)', { name: v.own.name, n: num(v.own.points.length) }), checked: v.pointSets.includes(OWN) }] : []),
          ],
        },
        { id: 'tolerance', type: 'text', lazy: true, label: t('Tolerance for 95 % of the deviations (m)'), title: t('Limit you want to check against, e.g. from an order. The report then says "met" or "not met". Empty: figures without a verdict.'), value: v.tolerance, placeholder: t('empty: no verdict') },
        { id: 'pointLayer', type: 'check', label: t('Add the control points as a layer'), title: t('Points with height, deviation and suitability in the attribute table.'), value: v.pointLayer },
        ...(v.bId ? [{ id: 'diffLayer', type: 'check', label: t('Add the height difference as a layer'), title: t('Difference in the compared cells: DSM minus reference. Red: too low, blue: too high.'), value: v.diffLayer }] : []),
        ...(v.bId && v.control === 'auto' ? [advanced({ id: 'maxSlope', type: 'number', label: t('Steepest open terrain (°)'), title: t('Steeper cells are left out: there a small shift in position already gives a large height difference.'), value: v.maxSlope, min: 5, max: 80, step: 5 }, 40)] : []),
        advanced({ id: 'pointSlope', type: 'number', label: t('Steepest ground at a control point (°)'), title: t('On steeper ground a point counts as unsuitable, because its position error becomes a height error.'), value: v.pointSlope, min: 2, max: 60, step: 1 }, 20),
      ];
    },
    missing({ v }) {
      if (v.aId === v.bId) return t('DSM and reference are the same: choose another reference.');
      if (v.bId && v.control === 'zones' && !v.zones.length) return t('Next: choose or draw at least one control area.');
      if (!v.bId && !v.pointSets.length) return t('Next: choose a reference or control points.');
      if (v.tolerance.trim() && !(numberOrNull(v.tolerance) > 0)) return t('Tolerance: enter a number greater than 0, e.g. 0.3, or leave it empty.');
      return null;
    },
    runLabel: () => t('Check'),
    actions: {
      drawZone({ state, present }) {
        takeClip(ctx.annotations, 'dsm-quality:zones', DRAW_CLIP, (id) => (state.v.zones = [...state.v.zones, id]), present);
        present();
      },
      allZones({ state, present }) {
        state.v.zones = polygonsOf(ctx).map(({ id }) => id);
        present();
      },
      noZones({ state, present }) {
        state.v.zones = [];
        present();
      },
      /** `payload`: {name, text} statt des Dateidialogs (Tests). */
      async loadPoints({ state, present, payload }) {
        try {
          const file = payload?.text === undefined ? await pickFile() : payload;
          if (!file) return;
          const { points, system, skipped } = parsePointTable(typeof file.text === 'function' ? decodeText(new Uint8Array(await file.arrayBuffer())) : file.text);
          state.v.own = { name: file.name, points };
          state.v.pointSets = [...new Set([...state.v.pointSets, OWN])];
          state.message = { kind: skipped ? 'warn' : 'ok', text: `${tn(points.length, '{n} point loaded from "{name}" ({system}).', '{n} points loaded from "{name}" ({system}).', { n: num(points.length), name: file.name, system: system === 'lv95' ? 'LV95' : 'WGS 84' })}${skipped ? ` ${t('{n} lines without complete coordinates were left out.', { n: num(skipped) })}` : ''} ${t('The heights must be in LN02.')}` };
        } catch (error) {
          if (!CSV_ERRORS[error?.code]) console.warn('[dsm-quality] point file failed:', error);
          state.message = { kind: 'error', text: CSV_ERRORS[error?.code]?.() ?? t('The file could not be read.') };
        }
        present();
      },
    },
    closed: () => ctx.annotations?.release?.('dsm-quality:zones'),
    async run(job) {
      const { v } = job;
      const dem = job.source('aId');
      const reference = v.bId ? job.source('bId') : null;
      const of = reference && !reference.national ? ['aId', 'bId'] : ['aId'];
      let area = await job.area({ of });
      // Fixpunkte und Landesmodelle liegen in LV95.
      if (area.work.epsg !== 2056 && area.wgs84 && inSwissArea(area.wgs84)) area = await job.area({ of, work: crsSync(2056) });
      const swiss = area.work.epsg === 2056;
      const native = await nativeResOf(ctx, dem);
      const res = reference ? Math.max(native, await nativeResOf(ctx, reference)) : native;
      const overview = await overviewOf(job, area, native);
      job.check();
      const surface = reference ? await compareSurface(job, area, overview, res) : null;
      const points = swiss && v.pointSets.length ? await comparePoints(job, area, overview, native) : null;
      if (!surface && !points?.good.length) throw new Error(points?.failed ? t('The control points could not be loaded. Check the internet connection and try again.') : t('No suitable control point lies on this DSM. Choose a reference or load own GNSS points.'));

      const tolerance = numberOrNull(v.tolerance);
      const verdict = verdictOf(tolerance, surface, points);
      const title = `${t('DSM quality')} · ${dem.label.replace(/^DSM · /, '')}`;
      // Ellipsoidische Höhen liegen in der Schweiz rund 50 m über LN02.
      const own = points?.good.filter(({ kind }) => kind === 'GNSS').map(({ dh }) => dh) ?? [];
      const middle = errorStatistics(own).median;
      const ellipsoid = middle < -40 && middle > -60;

      const crs = area.work;
      const names = { kind: t('Type'), h: `${t('Height')}_LN02_m`, dsm: `${t('Height')}_DSM_m`, dh: 'dh_m', use: t('Suitable'), why: t('Reason'), slope: `${t('Slope')}_°`, mark: t('Mark', { context: 'control point' }), url: t('Record', { context: 'control point' }) };
      if (v.pointLayer && points?.list.length) {
        const colorOf = ({ reason, dh }) => (reason ? '#8a8f98' : tolerance > 0 && Math.abs(dh) > tolerance ? '#d9480f' : LAYER_COLOR);
        ctx.addFeatureLayer({
          name: `${t('Control points')} · ${dem.label.replace(/^DSM · /, '')}`,
          geometry: 'point',
          features: points.list.map((point) => ({
            name: point.name,
            geometry: { type: 'Point', coordinates: crs.inverse(point.e, point.n) },
            style: { pointColor: colorOf(point) },
            properties: { [names.kind]: point.kind, [names.h]: round(point.h, 3), [names.dsm]: round(point.dsm, 3), [names.dh]: round(point.dh, 3), [names.use]: point.reason ? t('no') : t('yes'), [names.why]: point.reason ? REASONS[point.reason]() : '', [names.slope]: round(point.slope, 1), [names.mark]: point.mark, [names.url]: point.url },
          })),
          fields: Object.values(names).map((name) => ([names.h, names.dsm, names.dh, names.slope].includes(name) ? { name, type: 'double' } : { name, type: 'text', length: 254 })),
        });
      }
      if (v.diffLayer && surface) {
        // Nicht als DSM-DIFF: Dessen Farben blenden ±1 m aus, hier geht es um Zentimeter.
        const span = Math.ceil(10 * Math.max(0.2, 5 * surface.result.nmad)) / 10;
        ctx.addAnalysisResult({ kind: 'grid', name: `${t('DSM minus reference')} · ${dem.label.replace(/^DSM · /, '')}`, grid: { ...surface.dh, epsg: crs.epsg }, ramp: 'rdbu', range: [-span, span], unit: 'm', info: `${t('Median')} ${delta(surface.result.median)} · NMAD ${metres(surface.result.nmad)}`, source: `${dem.label} − ${reference.label}`, dataDate: dem.dataDate ?? sourceAbout(dem).dataDate, origin: sourceAbout(dem), method: t('Deviations are DSM minus reference, without moving the DSM. Positive: the DSM is too high.'), opacity: 1 });
      }

      const years = yearsText(surface?.years);
      const offset = surface?.offset;
      const distance = offset ? Math.hypot(offset.dx, offset.dy) : null;
      const s = surface?.result;
      const p = points?.stats;
      const count = points ? t('{n} suitable, {bad} unsuitable, {out} outside the DSM', { n: num(points.good.length), bad: num(points.list.length - points.good.length), out: num(points.outside) }) : '';
      const verdictText = verdict && (verdict.ok ? t('Tolerance {limit} met.', { limit: metres(tolerance) }) : t('Tolerance {limit} not met.', { limit: metres(tolerance) }));
      const rows = [
        ...(verdict ? [{ label: `${t('Verdict')} (${metres(tolerance)})`, value: verdict.ok ? t('met') : t('not met') }] : []),
        ...(s
          ? [
              { label: t('Offset in height (median)'), value: delta(s.median) },
              { label: t('Spread (NMAD, 1 σ)'), value: metres(s.nmad) },
              { label: 'RMSE', value: metres(s.rmse) },
              { label: t('95 % of the deviations are below'), value: metres(s.q95) },
              { label: t('Offset in position'), value: distance === null ? t('not measurable (terrain too flat)') : metres(distance) },
            ]
          : []),
        ...(points ? [{ label: t('Suitable control points'), value: !points.list.length ? t('none on this DSM') : t('{n} of {all}', { n: num(points.good.length), all: num(points.list.length) }) }] : []),
        ...(p?.n === 1 ? [{ label: t('Deviation at the control point'), value: delta(p.median) }] : p?.n ? [{ label: t('Control points: median / RMSE'), value: `${delta(p.median)} / ${metres(p.rmse)}` }] : []),
      ];
      // Grobe Abweichungen bestimmen RMSE und 95 %, nicht die Genauigkeit des DSM.
      const disturbed = surface && !surface.auto ? surface.zones.filter((zone) => zone.n && zone.rmse > 4 * Math.max(zone.nmad, 0.02)).map(({ name }) => name) : [];
      const notes = [
        disturbed.length ? t('Large deviations in {names}: the ground there has probably changed, or trees and buildings are inside. Check these control areas.', { names: disturbed.join(', ') }) : '',
        points?.failed ? t('The official control points could not be loaded; the check is without them.') : '',
        ellipsoid ? t('The own points lie about 50 m above the DSM: their heights are probably ellipsoidal. Convert them to LN02, e.g. with REFRAME from swisstopo.') : '',
        !swiss && v.pointSets.length ? t('Control points are only checked in Switzerland (LV95).') : '',
      ].filter(Boolean);
      const compared = s ? s.n * surface.res ** 2 : 0;
      const shiftText = offset && `E ${signed(offset.dx)} m · N ${signed(offset.dy)} m`;
      // Aus kleinen Flächen wäre die Kippung nur hochgerechnet.
      const tilt = offset && offset.span >= 1000 ? Math.hypot(...offset.tilt) : null;
      const fields = surface?.sampled && surface.fields ? fieldMap(surface.fields) : null;
      const areaRing = swiss && surface ? gridRing(fields ?? surface.dh) : null;
      const zoneHead = [t('Control area'), t('Area'), t('Compared'), 'Median', 'RMSE', 'NMAD', '95 %'];
      const zoneRow = (zone) => [zone.name, areaText(zone.inside * surface.res ** 2), percent(zone.n / Math.max(1, zone.inside), 0), delta(zone.median), metres(zone.rmse), metres(zone.nmad), metres(zone.q95)];
      return {
        rows,
        kind: (verdict && !verdict.ok) || notes.length ? 'warn' : 'ok',
        text: [verdictText ?? t('Checked. The report shows all figures.'), ...notes].join(' '),
        report: toolReport({
          title,
          summary: [
            verdict ? verdictText : '',
            s ? `${Math.abs(s.median) < 0.005 ? t('On {area} the DSM has the same height as the reference (median).', { area: areaText(compared) }) : t(s.median > 0 ? 'On {area} the DSM lies {median} above the reference (median).' : 'On {area} the DSM lies {median} below the reference (median).', { area: areaText(compared), median: metres(Math.abs(s.median)) })} ${t('95 % of the deviations are below {q95}.', { q95: metres(s.q95) })}` : '',
            distance === null ? '' : t('In position it is shifted by {distance}.', { distance: metres(distance) }),
            p?.n === 1 ? t('At the only suitable control point the deviation is {dh}.', { dh: delta(p.median) }) : p?.n ? t('At {n} suitable control points the median deviation is {median}, the largest {max}.', { n: num(p.n), median: delta(p.median), max: metres(Math.max(Math.abs(p.min), Math.abs(p.max))) }) : points?.list.length ? t('No control point was suitable.') : points ? t('No control point lies on this DSM.') : '',
            ...notes,
          ],
          base: [
            { label: t('DSM checked'), value: `${dem.label} (${dateText(dem)})` },
            { label: t('Reference', { context: 'quality' }), value: reference ? `${reference.label} (${years ? `${t('year of the tiles')}: ${years}` : dateText(reference)})` : t('None (points only)') },
            ...(REFERENCE_ACCURACY[reference?.id] ? [{ label: t('Accuracy of the reference'), value: REFERENCE_ACCURACY[reference.id]() }] : []),
            { label: t('Area', { context: 'survey' }), value: area.name ?? (v.area === 'view' ? t('Map view') : t('Whole DSM')) },
            { label: t('DSM coverage of the area'), value: `${percent(overview.share, 1)} · ${areaText(overview.area)}` },
            ...(surface
              ? [
                  { label: t('Control areas'), value: surface.auto ? `${t('Automatic (open terrain)')}${surface.open ? '' : ` – ${t('without swissSURFACE3D and swissALTI3D: all cells')}`}` : `${tn(surface.zones.length, '{n} polygon', '{n} polygons', { n: num(surface.zones.length) })}${surface.open ? ` (${t('without trees and buildings')})` : ''}` },
                  { label: t('Compared'), value: `${areaText(compared)}${surface.sampled ? ` · ${t('{n} fields of {side} m, evenly spread', { n: num(surface.sampled), side: num(FIELD_CELLS * surface.res) })}` : ''}` },
                  { label: t('Cell size'), value: `${metres(surface.res)} (${t('original cells')})` },
                ]
              : []),
            ...(points ? [{ label: t('Control points'), value: [v.pointSets.includes(OFFICIAL) && t('Official control points (LFP, HFP)'), v.pointSets.includes(OWN) && v.own?.name].filter(Boolean).join(' · ') }] : []),
            { label: t('Reference system'), value: swiss ? 'LV95 (EPSG:2056) · LN02 (EPSG:5728)' : `EPSG:${crs.epsg}` },
            ...(tolerance > 0 ? [{ label: t('Tolerance for 95 % of the deviations (m)'), value: metres(tolerance) }] : []),
          ],
          method: [
            t('Deviations are DSM minus reference, without moving the DSM. Positive: the DSM is too high.'),
            surface?.open ? t('Open terrain: swissSURFACE3D and swissALTI3D differ by at most {limit} m, also in the neighbouring cells.', { limit: num(OPEN_LIMIT, 1) }) : '',
            surface?.auto ? t('The slope is at most {slope}°.', { slope: num(Number(v.maxSlope)) }) : '',
            surface?.auto ? t('Cells further than {k} × NMAD from the median ({limit}) count as changed terrain or gross errors. They are counted separately and not part of the figures.', { k: num(OUTLIER), limit: metres(surface.limit) }) : surface ? (surface.open ? t('All open cells in the control areas count, also outliers.') : t('All cells in the control areas count, also outliers.')) : '',
            surface?.sampled ? t('The area is large: evenly spread fields with the original cells were checked. Coarser cells would average the noise and make the DSM look better than it is.') : '',
            surface ? t(tilt === null ? 'The position comes from a robust adjustment of the differences on slopes (Nuth & Kääb 2011). It is only measured.' : 'Position and tilt come from a robust adjustment of the differences on slopes (Nuth & Kääb 2011). They are only measured.') : '',
            points ? t('At a point, the DSM height is interpolated between the four nearest cells. A point is unsuitable if its mark sits in a wall or on a pillar, if the ground is steeper than {slope}° or if the surrounding {k} × {k} cells deviate by more than {rough} m from a plane.', { slope: num(Number(v.pointSlope)), rough: num(MAX_ROUGHNESS, 2), k: num(2 * windowReach(native) + 1) }) : '',
            verdict ? t('The tolerance is met if 95 % of the deviations are below it, in every control area and at the control points.') : '',
            t('Limits: the figures contain the errors of the reference and real changes between the two dates (snow, vegetation, construction). The DSM cannot be proven to be better than the reference.'),
            p?.n && p.n < 30 ? t('With {n} suitable points, the point figures are only a hint; the ASPRS standard asks for at least 30.', { n: num(p.n) }) : '',
          ],
          sources: [SOURCES.hoehle, surface ? SOURCES.nuth : '', SOURCES.asprs, SOURCES.iso, points ? t('Control points: swisstopo and cantons (map.geo.admin.ch)') : ''],
          figures: [
            ...(verdict ? [{ title: t('Verdict'), rows: verdict.parts.map((part) => ({ label: part.name, value: `${part.n ? t('{k} of {n} points within {limit}', { k: num(part.within), n: num(part.n), limit: metres(tolerance) }) : t('95 %: {value}', { value: metres(part.value) })} – ${part.ok ? t('met') : t('not met')}` })) }] : []),
            ...(s
              ? [
                  {
                    title: t('Height against the reference'),
                    rows: [
                      ...statisticRows(s),
                      { label: t('Cells compared'), value: num(s.n) },
                      ...(surface.auto ? [{ label: t('Changed terrain and gross errors'), value: `${percent(surface.outliers, 1)} (${t('RMSE with them: {value}', { value: metres(surface.raw.rmse) })})` }] : []),
                      ...(surface.sampled && surface.fields ? [{ label: t('Median of the {n} fields, from … to', { n: num(surface.fields.length) }), value: `${delta(Math.min(...surface.fields.map((field) => field.median)))} … ${delta(Math.max(...surface.fields.map((field) => field.median)))}` }] : []),
                    ],
                  },
                  {
                    title: t('Position against the reference'),
                    rows: distance === null
                      ? [{ label: t('Offset in position'), value: t('not measurable (terrain too flat)') }]
                      : [
                          { label: t('Offset in position'), value: `${metres(distance)} (${percent(distance / surface.res, 0)} ${t('of a cell')})` },
                          { label: t('DSM lies by'), value: shiftText },
                          ...(tilt === null ? [] : [{ label: t('Tilt'), value: `${num(100 * tilt, 1)} cm/km` }]),
                        ],
                  },
                ]
              : []),
            ...(points
              ? [
                  {
                    title: t('Control points'),
                    rows: [
                      { label: t('Points'), value: count },
                      ...pointRows(p),
                      ...(points.without ? [{ label: t('Official points without a height (not usable)'), value: num(points.without) }] : []),
                      ...(points.thinned ? [{ label: t('Evenly chosen from'), value: num(points.thinned) }] : []),
                    ],
                  },
                ]
              : []),
          ],
          charts: surface ? [histogramChart(surface)] : [],
          tables: [
            ...(surface && !surface.auto ? [{ title: t('Control areas'), head: zoneHead, rows: surface.zones.map(zoneRow) }] : []),
            ...(surface?.classes.length > 1 ? [{ title: t('Accuracy by slope'), head: [t('Slope'), t('Cells'), 'Median', 'RMSE', 'NMAD', '95 %'], rows: surface.classes.map((c) => [`${num(c.from)}–${num(c.to)}°`, num(c.n), delta(c.median), metres(c.rmse), metres(c.nmad), metres(c.q95)]) }] : []),
            ...(points?.list.length
              ? [
                  {
                    title: points.list.length > 40 ? t('Control points (first 40, all in the layer)') : t('Control points'),
                    head: [t('Point'), t('Type'), `${t('Height')} LN02`, 'DSM', 'dh', t('Slope'), t('Suitable')],
                    rows: points.list.slice(0, 40).map((point) => [point.name, point.kind, num(point.h, 2), num(point.dsm, 2), delta(point.dh), Number.isFinite(point.slope) ? `${num(point.slope)}°` : '–', point.reason ? `${t('no')}: ${REASONS[point.reason]()}` : t('yes')]),
                  },
                ]
              : []),
          ],
          pictures: !surface ? [] : fields
            ? [{ diff: changeOverlay({ ...fields, epsg: crs.epsg }, 0.1, t('Red: DSM too low, blue: too high, grey: within ±0.1 m. The fields are drawn enlarged.')), text: t('Median of the height difference in every field') }]
            : [{ diff: changeOverlay({ ...surface.dh, epsg: crs.epsg }, Math.max(0.05, 1.96 * s.nmad), t('Red: DSM too low, blue: too high, grey: within the usual spread (95 %).')), text: t('Height difference DSM minus reference in the compared cells') }],
          polygon: areaRing,
          areaName: area.name ?? '',
        }),
      };
    },
  });
