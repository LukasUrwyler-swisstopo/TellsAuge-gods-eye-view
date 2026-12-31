import { formatNumber, t } from '../i18n/index.js';
import { gridAnchor } from '../data/rasterGrid.js';
import { textBytes } from '../export/exportFormats.js';
import { ANALYSIS_LAYER_ID, newResultGroup } from '../gisTools/analysisLayer.js';
import { clipField, takeClip } from '../gisTools/clipAreas.js';
import { advanced, defaultEnvironment, environmentArea, environmentFields, environmentText, numberOrNull, setEnvironment, stepMessage, transparencyField } from '../gisTools/environment.js';
import { MAX_TOOL_CELLS, areaText as plainArea, resolutionChoices, sourceAnchor, toolArea } from '../gisTools/rasterSources.js';
import { createRunner, crsText } from '../gisTools/rasterTools.js';
import { useWorkspaceStore } from '../ui/stores/workspace.js';
import { applicationPinia } from '../ui/vueRuntime.js';
import { CELL_RESULTS, IMAGE_INDICES, buildEpochs, seasonSpread } from './cubeModel.js';
import { cubeCsv, netcdfFiles, tiffFiles } from './cubeExport.js';
import { buildCubeReport, cubeReportPdf } from './cubeReport.js';
import { cubeBbox, runCube } from './cubeRun.js';
import { LAYER_COLOR } from '../data/layerColor.js';
import { changeSpan, nearestIndex, percentRange } from './cubeScene.js';
import { assetRes, createSwissimageYears, cubeAssets } from './cubeSources.js';
import { cubes } from './cubeStore.js';
import { MAX_FLOW_POINTS, azimuthOf, flowArrows, flowHigh, flowPairs, flowSpan } from './flowRun.js';
import { areaText, cubeWarnings, flowFailure, flowText, imageNote, num, percent, resultStyles, spanText, volumeText, zChange, zName, zRate, zText, zUnit } from './cubeText.js';

/**
 * @file Ribbon ▸ Veränderung ▸ 4D Data Cube (x, y, z, t): Assets der
 * eingeschalteten Layer im Ausschnitt wählen, auf ein gemeinsames Gitter
 * bringen und als Zeitreihe je Zelle auswerten. Ergebnisse: Layer und
 * Zeitanimation in der Karte, der Würfel selbst im Register "Data Cube – NAME"
 * (ui/views/workspace/DataCubeDocument.vue), Bericht und Exporte.
 * @module dataCube/cubeTool
 */

const ID = 'data-cube';
const STABLE = `${ID}:stable`;
/** "Automatisch" rechnet in der feinsten Zellgrösse mit höchstens so vielen Werten (Zellen × Zeitpunkte). */
const AUTO_VALUES = 60_000_000;
/** Zellen × Ergebnis-Layer im Speicher. */
const MAX_LAYER_VALUES = 200_000_000;
const DEFAULT_RESULTS = Object.freeze(['change', 'trend', 'sigTrend']);
const FLOW_LAYERS = Object.freeze(['speed', 'arrows', 'direction', 'periods']);
/** Abstände der Messpunkte (m); "Automatisch" nimmt den feinsten mit höchstens so vielen Punkten. */
const FLOW_SPACINGS = Object.freeze([5, 10, 20, 25, 50, 100, 200, 500]);
const AUTO_FLOW_POINTS = 4000;
const SPEEDS = Object.freeze([['2000', '0.5'], ['1200', '1'], ['700', '2']]);
const metres = (value) => `${formatNumber(value, { maximumFractionDigits: 3 })} m`;

export function createDataCubeTool(ctx, { createWorker = () => new Worker(new URL('./cube.worker.js', import.meta.url), { type: 'module' }), workspace = null, list = cubeAssets, run = runCube } = {}) {
  let state = null;
  /** Letzter Würfel dieser Sitzung: steht nach dem Schliessen des Werkzeugs wieder bereit. */
  let latest = null;
  let count = 0;
  let waiting = null;
  let timer = null;
  let clock = null;
  const runner = createRunner(() => present());
  const years = createSwissimageYears(ctx, () => state && void refresh());
  const tabs = () => (workspace ??= useWorkspaceStore(applicationPinia()));
  const layer = () => ctx.dataManager?.layers?.get(ANALYSIS_LAYER_ID)?.module ?? null;

  // ── Auswahl der Assets ────────────────────────────────────────────────────
  const inYears = ({ time }) => {
    const year = new Date(time ?? 0).getUTCFullYear();
    return year >= (numberOrNull(state.from) ?? -Infinity) && year <= (numberOrNull(state.to) ?? Infinity);
  };
  const usable = () => state.assets.filter((asset) => asset.time !== null && inYears(asset));
  /** Vorwahl: was die Bildmitte abdeckt, sonst das nächste Gebiet (cubeSources.js). */
  const isOn = (asset) => state.choice.get(asset.id) ?? (!asset.old && asset.centre);
  const chosen = (group) => usable().filter((asset) => asset.group === group && isOn(asset));
  /** Was z sein kann: Höhe ab zwei Höhenrastern, ein Bildindex ab zwei Bildern. */
  function zChoices() {
    const [heights, images] = [chosen('heights'), chosen('images')];
    const nir = images.length > 0 && images.every((asset) => asset.nir);
    const colour = images.filter((asset) => !asset.old).length;
    return [
      ...(heights.length >= 2 ? [{ value: 'height', label: t('Height (DSM)') }] : []),
      ...(images.length >= 2 ? Object.entries(IMAGE_INDICES).filter(([id, index]) => (id === 'brightness' || colour >= 2) && (!index.nir || nir)).map(([id, index]) => ({ value: id, label: `${zName({ kind: 'index', id })}${index.nir ? ' (NIR)' : ''}` })) : []),
    ];
  }
  const zOf = () => {
    const choices = zChoices();
    const id = choices.some(({ value }) => value === state.z) ? state.z : choices[0]?.value;
    return !id ? null : id === 'height' ? { kind: 'height' } : { kind: 'index', id, nir: IMAGE_INDICES[id].nir };
  };
  /** Schwarzweissbilder zählen nur für die Helligkeit. */
  const imagesFor = (id) => chosen('images').filter((asset) => id === 'brightness' || !asset.old);
  const zItems = (z) => (!z ? [] : z.kind === 'height' ? chosen('heights') : imagesFor(z.id));

  /** Woraus sich eine Verschiebung messen lässt: Bilder (auch schwarzweiss) oder Höhenmodelle. */
  const flowSources = () => [
    ...(chosen('images').length >= 2 ? [{ value: 'images', label: t('Aerial images') }] : []),
    ...(chosen('heights').length >= 2 ? [{ value: 'heights', label: t('Height models') }] : []),
  ];
  const flowSourceOf = () => {
    const list = flowSources();
    return list.some(({ value }) => value === state.flowSource) ? state.flowSource : list[0]?.value;
  };
  const autoSpacing = (bbox) => (bbox ? (FLOW_SPACINGS.find((s) => s >= state.flowWindow / 4 && ((bbox[2] - bbox[0]) * (bbox[3] - bbox[1])) / s ** 2 <= AUTO_FLOW_POINTS) ?? FLOW_SPACINGS.at(-1)) : 50);
  function flowFields(hasStable) {
    const sources = flowSources();
    const on = state.flowOn && sources.length > 0;
    const check = {
      id: 'flowOn',
      type: 'check',
      label: t('Measure the flow velocity (image correlation)'),
      value: on,
      disabled: !sources.length,
      hint: !sources.length
        ? t('Needs at least two aerial images or two height models of different dates.')
        : on
          ? t('Finds the pattern of the surface (crevasses, debris, moraines) again in the next survey. Only the horizontal movement is measured; where snow or melt changed the pattern, the place stays empty.')
          : '',
    };
    if (!on) return [check];
    const labels = { speed: t('Flow speed (median)'), arrows: t('Direction of flow (arrows)'), direction: t('Direction of flow (raster)'), periods: t('Flow speed of every period') };
    return [
      check,
      { id: 'flowSource', type: 'segmented', label: t('Search the pattern in'), value: flowSourceOf(), options: sources },
      { id: 'flowSpeed', type: 'number', label: t('Highest expected speed (m/year)'), value: state.flowSpeed, min: 1, max: 20_000, step: 10 },
      { id: 'flowWindow', type: 'number', label: t('Size of the search pattern (m)'), value: state.flowWindow, min: 2, max: 1000, step: 5 },
      { id: 'flowSpacing', type: 'select', label: t('Distance between the measuring points'), value: state.flowSpacing, options: [{ value: 'auto', label: t('Automatic ({res})', { res: metres(autoSpacing(currentBox())) }) }, ...FLOW_SPACINGS.map((s) => ({ value: String(s), label: metres(s) }))] },
      ...(hasStable ? [] : [{ id: 'flowSigma', type: 'number', label: t('Positional accuracy of one survey (1 σ, m)'), value: state.flowSigma, min: 0, max: 50, step: 0.05 }]),
      { id: 'flowLayers', type: 'checks', label: t('Flow velocity as layers'), options: FLOW_LAYERS.map((id) => ({ value: id, label: labels[id], checked: state.flowLayers.has(id) })) },
    ];
  }

  /**
   * Je Jahr und Art eine Aufnahme: zuerst das Gebiet, das in den meisten Jahren
   * vorkommt (Namensteil wie "ALETSCH"), dann die Jahreszeit, die am besten zu
   * den übrigen passt. Mehrere Assets desselben Tages bleiben zusammen.
   */
  function onePerYear() {
    for (const group of ['heights', 'images']) {
      const all = usable().filter((asset) => asset.group === group && !asset.old);
      for (const asset of state.assets) if (asset.old) state.choice.set(asset.id, false);
      const centred = all.some((asset) => asset.centre) ? all.filter((asset) => asset.centre) : all;
      const dayOf = (asset) => (asset.time - Date.UTC(new Date(asset.time).getUTCFullYear(), 0, 1)) / 86_400_000;
      const days = centred.filter((asset) => !asset.yearOnly).map(dayOf).sort((a, b) => a - b);
      const middle = days[Math.floor(days.length / 2)] ?? 230;
      const yearOfAsset = (asset) => new Date(asset.time).getUTCFullYear();
      const wordsOf = (asset) => (asset.source?.asset?.area ?? '').toUpperCase().split(/[^A-ZÄÖÜ]+/).filter((word) => word.length > 3);
      const seen = new Map();
      for (const asset of centred) for (const word of wordsOf(asset)) seen.set(word, (seen.get(word) ?? new Set()).add(yearOfAsset(asset)));
      const best = new Map();
      for (const asset of centred) {
        const year = yearOfAsset(asset);
        const often = Math.max(0, ...wordsOf(asset).map((word) => seen.get(word).size));
        const gap = asset.yearOnly ? 200 : Math.abs(dayOf(asset) - middle);
        const known = best.get(year);
        if (!known || often > known.often || (often === known.often && gap < known.gap)) best.set(year, { often, gap, time: asset.time, yearOnly: asset.yearOnly });
      }
      const day = (time) => Math.floor(time / 86_400_000);
      const keep = new Set(centred.filter((asset) => {
        const chosenOne = best.get(yearOfAsset(asset));
        // Mit dem Zeitpunkt "Jahr" ergänzen sich Flüge, die wenige Wochen auseinanderliegen.
        return chosenOne.yearOnly === asset.yearOnly && Math.abs(day(chosenOne.time) - day(asset.time)) <= (state.merge === 'year' ? 30 : 0);
      }).map(({ id }) => id));
      for (const asset of all) state.choice.set(asset.id, keep.has(asset.id));
    }
  }

  /** Zellgrössen der gewählten z-Assets; die gröbste bestimmt die Rechnung. */
  async function updateNative() {
    const own = state;
    const items = zItems(zOf());
    const key = items.map(({ id }) => id).sort().join('|');
    if (!items.length || key === state.nativeKey) return;
    state.nativeKey = key;
    const sizes = await Promise.all(items.map((asset) => assetRes(ctx, asset, ctx.area()?.wgs84?.[1]).catch(() => null)));
    if (state !== own || state.nativeKey !== key) return;
    const known = sizes.filter((size) => size > 0);
    state.nativeRes = known.length ? Math.max(...known) : null;
    present();
  }
  /** Feinste Zellgrösse ab dem Eingang, die ohne lange Rechnung geht; steht in der Auswahl. */
  function autoRes(bbox, epochs) {
    const native = state.nativeRes;
    if (!native || !bbox) return native;
    const cells = ((bbox[2] - bbox[0]) * (bbox[3] - bbox[1]) * Math.max(2, epochs));
    return resolutionChoices(native).find((res) => cells / res ** 2 <= AUTO_VALUES) ?? Math.ceil(Math.sqrt(cells / AUTO_VALUES));
  }
  function currentBox() {
    try {
      return toolArea(ctx, state.areaId)?.bbox ?? null;
    } catch {
      return null;
    }
  }
  const currentAuto = () => autoRes(currentBox(), buildEpochs(zItems(zOf()), state.merge).length);
  /** Hinweis bei "Stabile Fläche": was sie bewirkt und was ohne sie gilt. */
  function stableHint(field, height) {
    if (ctx.annotations?.drawing?.(STABLE)) return field.hint;
    if (field.value !== 'none') return t('From this area the tool measures the offset between the surveys and their real accuracy. Nothing may have changed there: no ice, snow, forest or scree.');
    return height
      ? t('Draw a stable area, e.g. rock beside the glacier. From it the tool measures the offset between the surveys and their real accuracy. Without it an assumed accuracy applies, and the uncertainty is deliberately shown much larger.')
      : t('Draw a stable area, e.g. rock beside the glacier. From it the tool measures the offset between the surveys and their real accuracy. Without it the accuracy of the image values stays unknown.');
  }

  async function refresh() {
    if (!state) return;
    const own = state;
    const token = (state.token = {});
    state.loading = true;
    present();
    let assets = [];
    try {
      assets = await list(ctx, { all: state.all, years });
    } catch (error) {
      console.warn('[DataCube] asset list failed:', error);
    }
    if (state !== own || state.token !== token) return;
    // Gewähltes bleibt in der Liste, auch wenn die Karte weiterzieht.
    const ids = new Set(assets.map(({ id }) => id));
    state.assets = [...assets, ...state.assets.filter((asset) => !ids.has(asset.id) && state.choice.get(asset.id) === true).map((asset) => ({ ...asset, outside: true }))];
    state.loading = false;
    present();
    void updateNative();
  }

  // ── Formular ──────────────────────────────────────────────────────────────
  function assetField() {
    const groups = [['heights', t('Heights (DSM, 2.5D raster)')], ['images', t('Aerial images (RGB, RGBN)')]];
    const options = groups.flatMap(([group, title]) =>
      state.assets
        .filter((asset) => asset.group === group && (asset.time === null || inYears(asset)))
        .map((asset) => ({ value: asset.id, group: title, label: `${asset.label}${asset.outside ? ` · ${t('outside the map view')}` : ''}`, hint: asset.time === null ? t('Without a date an asset has no place on the time axis.') : asset.hint, checked: asset.time !== null && isOn(asset), disabled: asset.time === null })),
    );
    const on = options.filter((option) => option.checked).length;
    return {
      id: 'assets',
      type: 'checks',
      label: t('Assets of the active layers in the map view ({n} selected)', { n: formatNumber(on) }),
      options,
      buttons: options.length ? [{ id: 'assetsAll', label: t('All') }, { id: 'assetsNone', label: t('None') }, { id: 'assetsYear', label: t('One per year'), hint: t('Per year the survey whose season matches the others best.') }] : [],
      hint: state.loading ? t('Looking for assets in the map view …') : !options.length ? t('No assets: switch on layers with surveys in the Contents Pane (e.g. GLAMOS DSM-Raster, GLAMOS DOP, SWISSIMAGE), import rasters or tick the box below.') : '',
    };
  }

  function present() {
    if (!state) {
      ctx.annotations?.release?.(ID);
      ctx.annotations?.release?.(STABLE);
      ctx.publish(ID, { open: false, icon: 'view_in_ar', startLabel: t('New Data Cube') });
      return;
    }
    const z = zOf();
    const choices = zChoices();
    const styles = resultStyles(z ?? { kind: 'height' });
    const height = z?.kind !== 'index';
    const auto = currentAuto();
    const stable = clipField(ctx.annotations, { owner: STABLE, id: 'stable', value: state.stableId, onGone: (value) => (state.stableId = value), label: t('Stable area (recommended)'), drawLabel: t('Draw stable area …'), base: [{ value: 'none', label: t('None: use the accuracy below') }] });
    const hasStable = stable.value !== 'none';
    const { cube } = state;
    ctx.publish(ID, {
      open: true,
      note: t('Stacks surveys of the same place to a data cube (x, y, z, t): every cell becomes a time series. Shows and measures change – height with DSM rasters, appearance with aerial images – as animation, statistics, layers and report. The finished cube can be exported as NetCDF.'),
      fields: [
        ...(cube ? playbackFields(cube) : []),
        assetField(),
        { id: 'allAssets', type: 'check', label: t('Also list assets of layers that are switched off'), value: state.all },
        clipField(ctx.annotations, { owner: ID, value: state.areaId, onGone: (value) => (state.areaId = value), base: [{ value: 'view', label: t('Map view') }] }),
        { id: 'z', type: 'select', label: t('Value per cell (z)'), value: z ? (z.kind === 'height' ? 'height' : z.id) : '', options: choices.length ? choices : [{ value: '', label: t('at least two dated assets of the same kind needed') }], hint: height ? '' : imageNote() },
        { id: 'merge', type: 'segmented', label: t('Time step'), value: state.merge, options: [{ value: 'date', label: t('Day') }, { value: 'year', label: t('Year') }] },
        ...(state.nativeRes
          ? [
              {
                id: 'resolution',
                type: 'select',
                label: t('Cell size'),
                value: state.resolution,
                options: [{ value: 'auto', label: t('Automatic ({res}, input {native})', { res: metres(auto), native: metres(state.nativeRes) }) }, ...resolutionChoices(state.nativeRes).map((res) => ({ value: String(res), label: metres(res) }))],
              },
            ]
          : []),
        { ...stable, hint: stableHint(stable, height) },
        ...(hasStable ? [{ id: 'align', type: 'segmented', label: t('Correct the surveys with it'), value: height ? state.align : state.align === 'none' ? 'none' : 'vertical', options: [{ value: 'none', label: t('No') }, { value: 'vertical', label: height ? t('Height') : t('Value') }, ...(height ? [{ value: 'full', label: t('Position and height') }] : [])] }] : []),
        ...(!hasStable && height ? [{ id: 'sigma', type: 'number', label: t('Accuracy of one height model (1 σ, m)'), value: state.sigma, min: 0, max: 20, step: 0.05 }] : []),
        ...flowFields(hasStable),
        { id: 'results', type: 'checks', label: t('Results as layers'), options: CELL_RESULTS.map((id) => ({ value: id, label: styles[id].label, checked: state.results.has(id) })) },
        { id: 'name', type: 'text', label: t('Output name (temporary layer)'), value: state.name, placeholder: 'Data Cube' },
        transparencyField(state),
        // Erweitert.
        advanced({ id: 'from', type: 'text', lazy: true, label: t('From year'), value: state.from, placeholder: t('all values') }, ''),
        advanced({ id: 'to', type: 'text', lazy: true, label: t('To year'), value: state.to, placeholder: t('all values') }, ''),
        advanced({ id: 'common', type: 'check', label: t('Only cells with data at every time step'), value: state.common }, true),
        advanced({ id: 'alpha', type: 'select', label: t('Significance level (Mann-Kendall)'), value: state.alpha, options: ['0.1', '0.05', '0.01'].map((value) => ({ value, label: `p < ${formatNumber(Number(value))}` })) }, '0.05'),
        advanced({ id: 'correlation', type: 'number', label: t('Correlation length of the errors (m)'), value: state.correlation, min: 0, max: 20_000, step: 50 }, 200),
        advanced({ id: 'threshold', type: 'text', lazy: true, label: t('Measure the area with values from'), value: state.threshold, placeholder: t('do not measure') }, ''),
        ...(height
          ? [
              advanced({ id: 'band', type: 'select', label: t('Elevation bands'), value: state.band, options: ['0', '20', '50', '100', '200'].map((value) => ({ value, label: value === '0' ? t('none') : `${value} m` })) }, '100'),
              advanced({ id: 'mass', type: 'check', label: t('Glacier: also give the mass change (850 kg/m³)'), value: state.mass }, false),
            ]
          : []),
        ...(state.flowOn && flowSources().length ? [advanced({ id: 'flowCorr', type: 'number', label: t('Flow velocity: smallest correlation (0–1)'), value: state.flowCorr, min: 0.1, max: 0.95, step: 0.05 }, 0.25)] : []),
        ...environmentFields(state.env, { use: ['extent', 'epsg', 'resampling', 'snap', 'validMin', 'validMax'], sources: state.assets.filter((asset) => asset.source).map((asset) => ({ ...asset.source, label: asset.label })) }),
      ],
      busy: runner.busy,
      progress: state.progress,
      message: stepMessage(state, !runner.busy && !state.loading && !z, t('Next: tick at least two surveys of the same kind from different dates.')),
      rows: state.rows,
      report: state.reportOpen ? cube?.report : null,
      actions: [
        { id: 'close', label: t('Close') },
        ...(runner.busy ? [{ id: 'cancel', label: t('Cancel') }] : []),
        ...(cube && !runner.busy
          ? [
              { id: 'play', label: timer ? t('Stop') : t('Play in the Map-Viewer'), icon: timer ? 'pause' : 'play_arrow' },
              { id: 'cube', label: t('Open the cube'), icon: 'view_in_ar' },
              { id: 'report', label: t('Show report'), icon: 'query_stats' },
            ]
          : []),
        { id: 'compute', label: t('Calculate'), primary: true, disabled: runner.busy || !z },
      ],
    });
  }

  // ── Zeitscheibe in der Karte ──────────────────────────────────────────────
  const slices = (cube) =>
    state.show === 'image' && cube.images
      ? cube.images
      : state.show === 'flow' && cube.flow
        ? { epochs: cube.flow.pairs.map((pair) => ({ label: flowSpan(cube.flow, pair), time: cube.flow.epochs[pair.to].time, start: cube.flow.epochs[pair.from].time })) }
        : { epochs: cube.epochs };
  function playbackFields(cube) {
    const { epochs } = slices(cube);
    return [
      { id: 'frame', type: 'range', label: t('Time step in the Map-Viewer'), value: Math.min(state.frame, epochs.length - 1), min: 0, max: epochs.length - 1, step: 1, output: epochs[Math.min(state.frame, epochs.length - 1)].label },
      {
        id: 'show',
        type: 'segmented',
        label: t('Show in the Map-Viewer'),
        value: state.show,
        options: [{ value: 'change', label: t('Change since the first') }, { value: 'value', label: zName(cube.z) }, ...(cube.images ? [{ value: 'image', label: t('Aerial image') }] : []), ...(cube.flow ? [{ value: 'flow', label: t('Flow speed') }] : [])],
      },
      { id: 'speed', type: 'segmented', label: t('Time steps per second'), value: state.speed, options: SPEEDS.map(([value, label]) => ({ value, label: formatNumber(Number(label)) })) },
    ];
  }
  /** Werte und Darstellung der Zeitscheibe `k`. */
  function sliceOf(cube, k) {
    const { frame, frames, z } = cube;
    if (state.show === 'image' && cube.images) {
      const { grid, frames: photos } = cube.images;
      const rgba = photos[k];
      const values = new Float32Array(rgba.length / 4);
      for (let i = 0; i < values.length; i += 1) values[i] = rgba[i * 4 + 3] ? (rgba[i * 4] + rgba[i * 4 + 1] + rgba[i * 4 + 2]) / 3 : Number.NaN;
      return { grid, values, rgba, ramp: 'gray', range: [0, 255], unit: '' };
    }
    if (state.show === 'flow' && cube.flow) return { grid: cube.flow.grid, values: Float32Array.from(cube.flow.pairs[k].speed), ramp: 'viridis', range: [0, flowHigh(cube.flow)], unit: `m/${t('year')}` };
    if (state.show === 'change') {
      const span = (cube.changeRange ??= changeSpan(frames));
      return { grid: frame, values: Float32Array.from(frames[k], (value, i) => value - frames[0][i]), ramp: 'rdbu', range: [-span, span], unit: zUnit(z) };
    }
    return { grid: frame, values: Float32Array.from(frames[k]), ramp: z.kind === 'height' ? 'terrain' : 'gray', range: (cube.valueRange ??= percentRange(frames)), unit: zUnit(z) };
  }
  function showSlice(k) {
    const { cube } = state;
    const { epochs } = slices(cube);
    state.frame = Math.min(epochs.length - 1, Math.max(0, k));
    const epoch = epochs[state.frame];
    const next = sliceOf(cube, state.frame);
    const module = layer();
    const patch = { info: `${epoch.label} · ${metres(next.grid.res)}`, dataDate: dateOf(epoch), rgba: next.rgba ?? null };
    const known = cube.slice && module?.getResultById(cube.slice.id);
    if (known && cube.slice.show === state.show && module.replaceValues(cube.slice.id, next.values, patch)) {
      if (!known.visible) module.updateResult(cube.slice.id, { visible: true });
    } else {
      if (known) module.removeResult(cube.slice.id);
      const id = ctx.addAnalysisResult({ kind: 'grid', name: `${t('Time slice')} · ${cube.name}`, group: cube.group, grid: { ...next.grid, values: next.values, ...(next.rgba ? { rgba: next.rgba } : {}) }, ramp: next.ramp, range: next.range, unit: next.unit, info: patch.info, dataDate: patch.dataDate, source: 'Data Cube', method: cube.method, origin: () => cube.about(), measure: 'cube', opacity: 1 - state.transparency / 100 });
      cube.slice = { id, show: state.show };
    }
    showClock(epoch.label);
  }
  /** Datum der gezeigten Scheibe gross über der Karte. */
  function showClock(text) {
    if (!globalThis.document?.body) return;
    if (!text) {
      clock?.remove();
      clock = null;
      return;
    }
    if (!clock) {
      clock = document.createElement('output');
      clock.className = 'cube-clock';
      clock.translate = false;
      document.body.append(clock);
    }
    clock.textContent = text;
  }
  function stop() {
    clearInterval(timer);
    timer = null;
  }
  function play() {
    if (timer) {
      stop();
      return;
    }
    const { length } = slices(state.cube).epochs;
    // Am Ende von vorne; noch keine Scheibe gezeigt: mit dem gewählten Zeitpunkt beginnen.
    if (state.frame >= length - 1) state.frame = -1;
    else if (!state.cube.slice) state.frame -= 1;
    const step = () => {
      showSlice((state.frame + 1) % length);
      present();
    };
    timer = setInterval(step, Number(state.speed));
    step();
  }

  // ── Rechnung ──────────────────────────────────────────────────────────────
  const failure = (error) =>
    ({
      'too-few': () => t('At least two time steps are needed: choose more assets or the time step "Day".'),
      'too-small': () => t('The area is smaller than one cell.'),
      'empty-epoch': () => t('{epoch} has no data in this area: untick it or choose another area.', { epoch: error.epoch }),
      'stable-empty': () => t('The stable area has too little data at {epoch}: draw it where every survey has data.', { epoch: error.epoch }),
    })[error?.code]?.() ?? error?.message ?? String(error);

  async function compute() {
    const z = zOf();
    if (!z || runner.busy) return;
    stop();
    const own = state;
    state.message = { kind: 'info', text: t('Reading the surveys …') };
    state.rows = null;
    state.progress = 0;
    state.reportOpen = false;
    present();
    await runner.run(async (signal) => {
      try {
        const items = zItems(z);
        const sources = state.assets.filter((asset) => asset.source).map((asset) => asset.source);
        const area = await environmentArea(ctx, state.areaId, state.env, { sources });
        if (!area?.bbox) throw new Error(t('The map view could not be determined.'));
        const sizes = await Promise.all(items.map((asset) => assetRes(ctx, asset, area.wgs84?.[1])));
        state.nativeRes = Math.max(...sizes);
        const epochs = buildEpochs(items, state.merge);
        const res = state.resolution === 'auto' ? autoRes(area.bbox, epochs.length) : Math.max(state.nativeRes, Number(state.resolution));
        const cells = ((area.bbox[2] - area.bbox[0]) * (area.bbox[3] - area.bbox[1])) / res ** 2;
        const want = CELL_RESULTS.filter((id) => state.results.has(id));
        const most = Math.min(MAX_TOOL_CELLS, MAX_LAYER_VALUES / Math.max(1, want.length));
        if (cells > most) throw new Error(t('{cells} million cells are too many for the result layers (at most {max} million): choose cells of at least {res} or a smaller area.', { cells: num(cells / 1e6), max: num(most / 1e6), res: metres(Math.ceil(res * Math.sqrt(cells / most) * 10) / 10) }));
        const stableArea = state.stableId === 'none' ? null : toolArea(ctx, state.stableId, { work: area.work });
        const images = chosen('images');
        const flow = await flowInput(area);
        const imageSizes = await Promise.all(images.map((asset) => assetRes(ctx, asset, area.wgs84?.[1])));
        const texts = { stable: t('Comparing the surveys in the stable area …'), read: t('Reading and calculating the surveys …'), images: t('Reading the aerial images …'), flow: t('Measuring the flow velocity …') };
        // Anteile am Fortschritt: stabiles Gebiet, Rechnung, Bilder.
        const end = flow ? 0.5 : 1;
        const parts = { stable: [0, stableArea?.ring ? 0.2 * end : 0], read: [stableArea?.ring ? 0.2 * end : 0, images.length ? 0.75 * end : end], images: [0.75 * end, end], flow: [end, 1] };
        let shown = 0;
        const cube = await run(
          ctx,
          {
            area,
            res,
            anchor: area.anchor ?? (items[0].source ? await sourceAnchor(ctx, items[0].source, area.work, res) : gridAnchor({ originX: 0, originY: 0 }, res, res)),
            z,
            items,
            images,
            flow,
            relief: z.kind === 'height' ? [] : chosen('heights'),
            merge: state.merge,
            stable: stableArea?.ring ? { ring: stableArea.ring, name: stableArea.name } : null,
            alignMode: stableArea?.ring ? (z.kind === 'height' || state.align === 'none' ? state.align : 'vertical') : 'none',
            sigma: z.kind === 'height' ? state.sigma : 0,
            correlation: state.correlation,
            want,
            common: state.common,
            threshold: numberOrNull(state.threshold),
            band: Number(state.band),
            alpha: Number(state.alpha),
            imageRes: imageSizes.length ? Math.min(...imageSizes) : res,
            onStep: (part, share) => {
              if (state !== own) return;
              const [from, to] = parts[part];
              state.progress = from + (to - from) * share;
              state.message = { kind: 'info', text: texts[part] };
              // Das Formular nicht bei jeder Kachel neu aufbauen.
              if (performance.now() - shown < 150) return;
              shown = performance.now();
              present();
            },
          },
          { signal, createWorker },
        );
        if (signal.aborted || state !== own) return;
        finish(cube);
      } catch (error) {
        if (state === own) state.message = error?.name === 'AbortError' ? null : { kind: 'error', text: failure(error) };
        if (error?.name !== 'AbortError') console.warn('[DataCube]', error);
      } finally {
        if (state === own) state.progress = null;
      }
    });
  }

  const dateOf = (epoch) => epoch.start ? { start: new Date(epoch.start).toISOString(), end: new Date(epoch.time).toISOString(), time: false, origin: 'source' } : (epoch.label.length === 4 ? { start: `${epoch.label}-01-01T00:00:00.000Z`, year: true, origin: 'source' } : { start: new Date(epoch.time).toISOString(), time: false, origin: 'source' });

  /** Angaben für die Fliessgeschwindigkeit (flowRun.js), oder null. */
  async function flowInput(area) {
    const source = state.flowOn ? flowSourceOf() : null;
    if (!source) return null;
    const items = chosen(source);
    if (!flowPairs(buildEpochs(items, state.merge)).length) throw new Error(flowFailure({ code: 'flow-few' }));
    const sizes = await Promise.all(items.map((asset) => assetRes(ctx, asset, area.wgs84?.[1])));
    const spacing = state.flowSpacing === 'auto' ? autoSpacing(area.bbox) : Number(state.flowSpacing);
    const points = ((area.bbox[2] - area.bbox[0]) * (area.bbox[3] - area.bbox[1])) / spacing ** 2;
    if (points > MAX_FLOW_POINTS) throw new Error(t('{points} measuring points are too many for the flow velocity (at most {max}): choose a larger distance or a smaller area.', { points: num(points), max: num(MAX_FLOW_POINTS) }));
    return { source, items, native: Math.max(...sizes), spacing, window: state.flowWindow, speed: state.flowSpeed, corr: state.flowCorr, sigma: state.flowSigma };
  }

  /** Layer der Fliessgeschwindigkeit; der zuletzt abgelegte liegt zuoberst. */
  function addFlowLayers(cube, common) {
    const { flow } = cube;
    const high = flowHigh(flow);
    const unit = `m/${t('year')}`;
    const span = flowSpan(flow, { from: flow.pairs[0].from, to: flow.pairs.at(-1).to });
    const method = [
      cube.method,
      `${t('Flow velocity')}: ${t('image correlation (NCC)')}, ${flow.source === 'images' ? t('Aerial images') : t('Height models')}, ${t('window {window}, points every {spacing}', { window: metres(flow.set.window), spacing: metres(flow.set.spacing) })}, r ≥ ${num(flow.set.corr, 2)}`,
    ].filter(Boolean).join(' · ');
    const base = { ...common, method, source: flow.epochs.map((epoch) => epoch.label).join(', ') };
    const raster = (name, values, info, patch) => ctx.addAnalysisResult({ ...base, kind: 'grid', name: `${name} · ${cube.name}`, grid: { ...flow.grid, values }, ramp: 'viridis', range: [0, high], unit, info: `${info} · ${metres(flow.grid.res)}`, visible: false, ...patch });
    if (state.flowLayers.has('periods'))
      for (const pair of flow.pairs) {
        const { label, time } = flow.epochs[pair.to];
        raster(`${t('Flow speed')} ${flowSpan(flow, pair)}`, pair.speed, `${t('Median')} ${flowText(pair.median)}`, { dataDate: dateOf({ label, time, start: flow.epochs[pair.from].time }) });
      }
    if (state.flowLayers.has('direction')) raster(t('Direction of flow'), Float32Array.from(flow.u, (u, i) => (u === u ? azimuthOf(u, flow.v[i]) : Number.NaN)), span, { ramp: 'aspect', range: [0, 360], unit: '°' });
    if (state.flowLayers.has('speed')) raster(t('Flow speed (median)'), flow.speed, span, { visible: true });
    if (state.flowLayers.has('arrows')) {
      const arrows = flowArrows({ ...flow, high });
      const lines = arrows.map((arrow) => ({ level: arrow.speed, azimuth: arrow.azimuth, shaft: [arrow.from, arrow.to], coords: [arrow.from, arrow.to, arrow.left, arrow.to, arrow.right] }));
      if (lines.length) ctx.addAnalysisResult({ ...base, kind: 'lines', arrows: true, name: `${t('Direction of flow (arrows)')} · ${cube.name}`, lines, epsg: flow.grid.epsg, color: LAYER_COLOR, unit, info: `${span} · ${formatNumber(lines.length)} ${t('arrows')}` });
    }
  }

  function finish(cube) {
    const { z, total, epochs } = cube;
    count += 1;
    cube.id = `cube-${Date.now().toString(36)}-${count}`;
    cube.name = state.name.trim() || `${cube.area.name || zName(z)} ${epochs[0].label.slice(0, 4)}–${epochs.at(-1).label.slice(0, 4)}`;
    cube.group = newResultGroup(cube.name);
    const environment = environmentText(state.env);
    cube.method = [
      `Data Cube · ${zName(z)} · ${epochs.length} ${t('time steps')} · ${metres(cube.grid.res)}`,
      cube.stable ? `${t('Stable area')} ${cube.stable.name}: ${{ none: t('no correction'), vertical: t('median difference removed'), full: t('shift and median difference removed') }[cube.set.alignMode]}` : z.kind === 'height' ? `σ ${num(cube.set.sigma, 2)} m` : '',
      environment,
    ].filter(Boolean).join(' · ');
    cube.about = async () => (await import('./cubeExport.js')).cubeAbout(cube);
    const styles = resultStyles(z);
    // `measure`: eigene Ergebnisse sind keine Aufnahmen für den nächsten Würfel (cubeSources.js).
    const common = { group: cube.group, measure: 'cube', source: cube.epochs.map((epoch) => epoch.label).join(', '), dataDate: { start: new Date(epochs[0].time).toISOString(), end: new Date(epochs.at(-1).time).toISOString(), time: false, origin: 'source' }, origin: () => cube.about(), method: cube.method, opacity: 1 - state.transparency / 100 };
    // Das erste Ergebnis liegt zuoberst und ist sichtbar.
    const ids = Object.keys(cube.layers);
    ids.sort((a, b) => CELL_RESULTS.indexOf(b) - CELL_RESULTS.indexOf(a));
    for (const id of ids) {
      const style = styles[id];
      const values = cube.layers[id];
      let range = style.range ?? percentRange([values]);
      if (style.diverging) range = [-1, 1].map((sign) => sign * Math.max(...range.map(Math.abs)));
      ctx.addAnalysisResult({ ...common, kind: 'grid', name: `${style.label} · ${cube.name}`, grid: { ...cube.grid, values }, ramp: style.ramp, invert: style.invert, unit: style.unit, range, info: `${spanText(cube, total)} · ${metres(cube.grid.res)}`, visible: id === ids.at(-1) });
    }
    if (cube.flow) addFlowLayers(cube, common);
    const warnings = cubeWarnings(cube, seasonSpread(epochs));
    const base = [
      { label: t('Area'), value: `${cube.area.name || t('Map view')} · ${plainArea(cube.stats.cells.any * cube.grid.res ** 2)}` },
      { label: t('Value per cell (z)'), value: zName(z) + (zUnit(z) ? ` (${zUnit(z)})` : '') },
      { label: t('Time steps'), value: epochs.map((epoch) => epoch.label).join(', ') },
      { label: t('Input'), value: [...new Set(epochs.flatMap((epoch) => epoch.items.map((item) => item.label)))].join('; ') },
      { label: t('Cell size'), value: `${metres(cube.grid.res)} · ${formatNumber(cube.grid.width)} × ${formatNumber(cube.grid.height)}` },
      { label: t('Stable area'), value: cube.stable ? `${cube.stable.name} · ${areaText(cube.stable.area)} · ${{ none: t('no correction'), vertical: t('median difference removed'), full: t('shift and median difference removed') }[cube.set.alignMode]}` : t('none') },
      ...(environment ? [{ label: t('Environment'), value: environment }] : []),
      { label: t('Reference system'), value: crsText(cube.grid.epsg) },
    ];
    cube.info = {
      name: cube.name,
      mass: state.mass,
      base,
      run: [
        { label: t('Cells'), value: `${formatNumber(cube.grid.width)} × ${formatNumber(cube.grid.height)} × ${epochs.length}` },
        { label: t('Cell size of the display'), value: metres(cube.frame.res) },
        ...(cube.images ? [{ label: t('Pixel size of the images shown'), value: metres(cube.images.grid.res) }] : []),
      ],
    };
    cube.report = buildCubeReport(cube, cube.info);
    cube.warnings = warnings;
    state.cube = cube;
    latest = cube;
    state.frame = 0;
    state.show = 'change';
    state.name = '';
    state.rows = [
      { label: t('Period'), value: spanText(cube, total) },
      { label: t('Mean change (± 95 %)'), value: zChange(z, total.mean, total.error) },
      { label: t('Change per year (± 95 %)'), value: zRate(z, total.rate, total.rateError) },
      ...(z.kind === 'height' ? [{ label: t('Volume change (± 95 %)'), value: volumeText(total.volume, total.volumeError) }] : []),
      { label: t('Level of detection per cell (95 %)'), value: zText(z, total.lod) },
      { label: t('Changed area'), value: `${areaText(total.sigArea)} (${percent(total.sigArea / total.area)})` },
      { label: t('Data at every time step'), value: percent(cube.stats.cells.all / cube.stats.cells.any) },
      ...(cube.flow ? [{ label: t('Flow speed (median)'), value: flowText(cube.flow.median) }, { label: t('Flow velocity: level of detection (95 %)'), value: flowText(cube.flow.lod) }, { label: t('Flow velocity: points found'), value: percent(cube.flow.share, 0) }] : []),
      { label: t('Cell size'), value: metres(cube.grid.res) },
    ];
    state.message = warnings.length ? { kind: 'warn', text: warnings.join(' ') } : { kind: 'ok', text: t('The cube is open in its own tab; the results are listed under Temporary layers as "Analysis-{name}".', { name: cube.name }) };
    openCube(cube);
  }

  /** Das Register "Data Cube – NAME"; sein Inhalt lebt so lange wie das Register. */
  function openCube(cube) {
    cubes.set(cube.id, {
      cube,
      ctx,
      showReport: () => {
        cube.reportShown = true;
        state ? ((state.cube = cube), (state.reportOpen = true), present()) : ctx.publish(ID, { open: false, icon: 'view_in_ar', startLabel: t('New Data Cube'), report: cube.report });
      },
      showOnMap: () => {
        tabs().activate(null);
        const box = cubeBbox(cube);
        if (box) ctx.flyToBbox(box);
      },
      exportFiles: (kind, point = null) => exportCube(cube, kind, point),
    });
    tabs().open({ id: cube.id, kind: 'data-cube', title: `Data Cube – ${cube.name}`, onClose: () => cubes.delete(cube.id) });
  }

  function exportCube(cube, kind, point) {
    const baseName = `DataCube_${cube.name}`.replace(/[^\w.-]+/g, '_');
    ctx.requestExport({
      kind: 'files',
      title: `Data Cube · ${cube.name}`,
      baseName,
      bbox: cubeBbox(cube),
      files: async (name) => {
        if (kind === 'csv') return [{ name: `${name}.csv`, bytes: textBytes(cubeCsv(cube, point)), type: 'text/csv' }];
        if (kind === 'pdf') return [{ name: `${name}.pdf`, bytes: await cubeReportPdf(cube.report), type: 'application/pdf' }];
        return kind === 'nc' ? netcdfFiles(ctx, cube, name) : tiffFiles(ctx, cube, name);
      },
    });
  }

  // Ein- und ausgeschaltete Layer ändern die Liste sofort.
  const offLayers = ctx.dataManager?.subscribe?.((change) => {
    if (change?.type !== 'visibility' || !state || runner.busy) return;
    clearTimeout(waiting);
    waiting = setTimeout(() => state && !runner.busy && void refresh(), 200);
  });

  return {
    id: ID,
    refresh: () => (state && !runner.busy ? refresh() : undefined),
    open() {
      state ||= { all: false, choice: new Map(), assets: [], from: '', to: '', merge: 'date', z: 'height', areaId: 'view', resolution: 'auto', nativeRes: null, nativeKey: '', stableId: 'none', align: 'vertical', sigma: 0.3, correlation: 200, alpha: '0.05', common: true, threshold: '', band: '100', mass: false, results: new Set(DEFAULT_RESULTS), flowOn: false, flowSource: 'images', flowSpeed: 200, flowWindow: 40, flowSpacing: 'auto', flowSigma: 0.5, flowCorr: 0.25, flowLayers: new Set(['speed', 'arrows']), name: '', transparency: 0, env: defaultEnvironment(), cube: latest, frame: 0, show: 'change', speed: '1200', reportOpen: false, progress: null, message: null, rows: null, loading: false };
      present();
      void refresh();
    },
    close() {
      stop();
      showClock(null);
      runner.cancel();
      state = null;
      present();
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (setEnvironment(state.env, id, value)) state.message = null;
      else if (id === 'assets') {
        state.choice.set(value.id, Boolean(value.on));
        void updateNative();
      } else if (id === 'results') state.results[value.on ? 'add' : 'delete'](value.id);
      else if (id === 'flowLayers') state.flowLayers[value.on ? 'add' : 'delete'](value.id);
      else if (id === 'allAssets') {
        state.all = Boolean(value);
        void refresh();
      } else if (id === 'area') takeClip(ctx.annotations, ID, value, (next) => state && (state.areaId = next), present);
      else if (id === 'stable') takeClip(ctx.annotations, STABLE, value, (next) => state && (state.stableId = next), present);
      else if (['z', 'merge', 'resolution', 'align', 'alpha', 'band', 'speed', 'flowSource', 'flowSpacing'].includes(id)) {
        state[id] = String(value);
        if (id === 'z') state.resolution = 'auto';
        if (id === 'z') void updateNative();
        if (id === 'speed' && timer) {
          stop();
          play();
        }
      } else if (['from', 'to', 'threshold', 'name'].includes(id)) {
        state[id] = String(value).slice(0, 120);
        if (id === 'from' || id === 'to') void updateNative();
      } else if (['sigma', 'correlation'].includes(id)) {
        if (Number.isFinite(value) && value >= 0) state[id] = value;
      } else if (['flowSpeed', 'flowWindow', 'flowSigma', 'flowCorr'].includes(id)) {
        const [min, max] = { flowSpeed: [1, 20_000], flowWindow: [2, 1000], flowSigma: [0, 50], flowCorr: [0.1, 0.95] }[id];
        if (Number.isFinite(value)) state[id] = Math.min(max, Math.max(min, value));
      } else if (['common', 'mass', 'flowOn'].includes(id)) state[id] = Boolean(value);
      else if (id === 'transparency') state.transparency = Math.min(95, Math.max(0, Number(value) || 0));
      else if (id === 'show' && state.cube) {
        // Beim selben Datum bleiben: die Bilder haben eigene Zeitpunkte.
        const { time } = slices(state.cube).epochs[state.frame];
        state.show = value;
        showSlice(nearestIndex(slices(state.cube).epochs, time));
      } else if (id === 'frame' && state.cube) {
        stop();
        showSlice(Number(value));
      }
      present();
    },
    action(id) {
      if (!state) {
        // Bericht aus dem Register, während das Werkzeug zu ist.
        if (id === 'reportClose') present();
        else if (id === 'copy' || id === 'reportPdf') {
          const entry = [...cubes.values()].findLast((one) => one.cube.reportShown);
          if (entry) id === 'copy' ? copyCsv(entry.cube) : exportCube(entry.cube, 'pdf');
        }
        return undefined;
      }
      if (id === 'compute') return compute();
      if (id === 'cancel') {
        runner.cancel();
        state.progress = null;
        state.message = null;
      } else if (id === 'close') {
        this.close();
        return undefined;
      } else if (id === 'assetsAll' || id === 'assetsNone') for (const asset of usable()) state.choice.set(asset.id, id === 'assetsAll');
      else if (id === 'assetsYear') onePerYear();
      else if (id === 'play' && state.cube) {
        // Nach der Rechnung liegt das Register des Würfels vorne: zum Map-Viewer wechseln.
        if (!timer) tabs().activate(null);
        play();
      }
      else if (id === 'cube' && state.cube) openCube(state.cube);
      else if (id === 'report' || id === 'reportClose') state.reportOpen = id === 'report';
      else if (id === 'copy' && state.cube) copyCsv(state.cube);
      else if (id === 'reportPdf' && state.cube) exportCube(state.cube, 'pdf');
      if (id.startsWith('assets')) void updateNative();
      present();
      return undefined;
    },
    present,
    destroy() {
      offLayers?.();
      clearTimeout(waiting);
      stop();
      showClock(null);
    },
  };

  function copyCsv(cube) {
    void globalThis.navigator?.clipboard?.writeText?.(cubeCsv(cube)).then(
      () => ctx.toast(t('Copied')),
      () => ctx.toast(t('Could not copy')),
    );
  }
}
