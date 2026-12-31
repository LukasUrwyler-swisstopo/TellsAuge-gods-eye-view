<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { css, epochColor, lineChartSvg, trendLine } from '../../../dataCube/cubeCharts.js';
import { kendallP, theilSen } from '../../../dataCube/cubeModel.js';
import { seriesAt } from '../../../dataCube/cubeRun.js';
import { createCubeScene } from '../../../dataCube/cubeScene.js';
import { cubes } from '../../../dataCube/cubeStore.js';
import { flowAt, flowSpan } from '../../../dataCube/flowRun.js';
import { areaSeries, areaText, flowSeries, flowText, num, spanText, volumeText, zChange, zName, zRate, zText, zUnit } from '../../../dataCube/cubeText.js';
import { rampCss } from '../../../data/colorRamps.js';
import { formatNumber, t } from '../../../i18n/index.js';
import CheckChoice from '../../kit/CheckChoice.vue';

// Register "Data Cube – NAME" (dataCube/cubeTool.js): links der Würfel
// (WebGL, cubeScene.js) als Oberfläche, die sich mit der Zeit verformt, oder
// als Raum-Zeit-Würfel, darunter die Zeitachse; rechts Zeitreihe der
// angeklickten Zelle, Verlauf des ganzen Gebiets, Schnitt und Zeiträume.
const props = defineProps({ cubeId: { type: String, required: true } });
const entry = cubes.get(props.cubeId) ?? null;
const cube = entry?.cube ?? null;
const height = cube?.z.kind === 'height';

const canvas = ref(null);
const overlay = ref(null);
const failed = ref(false);
const scene = shallowRef(null);
const view = reactive({ mode: 'surface', color: cube?.images ? 'image' : height ? 'change' : 'value', step: 0, exaggeration: 1, ghost: false, interpolate: false, walls: true, arrows: Boolean(cube?.flow), alpha: 0.85, seconds: 1.2 });
const playing = ref(false);
const status = ref('');
const point = shallowRef(null);
const direction = ref('we');

const steps = computed(() => scene.value?.steps ?? []);
const step = computed(() => steps.value[view.step] ?? null);
const modes = [{ value: 'surface', label: t('Surface over time') }, { value: 'cube', label: t('Space-time cube') }];
const colors = cube
  ? [
      ...(cube.images ? [{ value: 'image', label: t('Aerial image') }] : []),
      { value: 'change', label: t('Change since the first') },
      { value: 'value', label: zName(cube.z) },
      ...(cube.flow ? [{ value: 'flow', label: t('Flow speed') }] : []),
      ...(cube.relief ? [{ value: 'relief', label: t('Relief only') }] : []),
    ]
  : [];
/** Bei ungleichen Daten: welche Aufnahme zu diesem Zeitpunkt wirklich gezeigt wird. */
const shown = computed(() => {
  if (!step.value) return '';
  const parts = [];
  if (cube.relief) parts.push(`${t('Surface')} ${cube.relief.epochs[step.value.shape].label}`);
  if (view.color === 'image' && cube.images) parts.push(`${t('Aerial image')} ${cube.images.epochs[step.value.image].label}`);
  else if (view.color !== 'relief' && view.color !== 'flow' && !height) parts.push(`${zName(cube.z)} ${cube.epochs[step.value.z].label}`);
  if (cube.flow && (view.color === 'flow' || view.arrows)) parts.push(`${t('Flow speed')} ${flowSpan(cube.flow, cube.flow.pairs[flowAt(cube.flow, step.value.time)])}`);
  return parts.join(' · ');
});
const legend = computed(() => {
  if (!scene.value || view.color === 'image' || view.color === 'relief') return null;
  const { range, span, valueRamp, speedHigh } = scene.value;
  if (view.color === 'flow') return { css: rampCss('viridis'), from: '0', middle: '', to: `${num(speedHigh, 0)} m/${t('year')}`, title: t('Flow speed') };
  return view.color === 'change'
    ? { css: rampCss('rdbu'), from: zChange(cube.z, -span), middle: `± ${zText(cube.z, cube.total.lod)}`, to: zChange(cube.z, span), title: t('Change since {first}', { first: cube.epochs[0].label }) }
    : { css: rampCss(valueRamp), from: zText(cube.z, range[0]), middle: '', to: zText(cube.z, range[1]), title: zName(cube.z) };
});

const push = (patch) => scene.value?.set(patch);
watch(() => [view.mode, view.color, view.exaggeration, view.ghost, view.walls, view.arrows, view.alpha], () => push({ arrows: view.arrows, mode: view.mode, color: view.color, exaggeration: view.exaggeration, ghost: view.ghost, walls: view.walls, alpha: view.alpha }));
watch(() => view.step, (value) => push({ step: value, mix: 0 }));

// ── Abspielen ───────────────────────────────────────────────────────────────
let frameId = 0;
let begun = 0;
function stop() {
  cancelAnimationFrame(frameId);
  playing.value = false;
  push({ mix: 0 });
}
function advance(now) {
  if (!playing.value) return;
  begun ||= now;
  const share = (now - begun) / 1000 / view.seconds;
  const last = steps.value.length - 1;
  if (view.step >= last) {
    // Am Ende kurz stehen bleiben.
    if (share >= 1) stop();
  } else if (share >= 1) {
    begun = now;
    view.step += 1;
  } else if (view.interpolate && view.mode === 'surface' && view.color !== 'image') push({ mix: share });
  if (playing.value) frameId = requestAnimationFrame(advance);
}
function play() {
  if (playing.value) {
    stop();
    return;
  }
  if (view.step >= steps.value.length - 1) view.step = 0;
  begun = 0;
  playing.value = true;
  frameId = requestAnimationFrame(advance);
}
function go(k) {
  stop();
  view.step = Math.min(steps.value.length - 1, Math.max(0, k));
}

// ── Gewählte Zelle ──────────────────────────────────────────────────────────
let reading = null;
async function select({ col, row }) {
  const { frame, frames } = cube;
  const [x, y] = [frame.originX + (col + 0.5) * frame.res, frame.originY - (row + 0.5) * frame.res];
  push({ selected: { col, row } });
  const own = { col, row, x, y, values: frames.map((values) => values[row * frame.width + col]), exact: frame.k === 1 };
  point.value = own;
  reading?.abort();
  if (own.exact) return;
  // Zeitscheiben sind gröber als die Rechnung: die Zelle selbst nachlesen.
  reading = new AbortController();
  try {
    const exact = await seriesAt(entry.ctx, cube, x, y, reading.signal);
    if (exact && point.value === own) point.value = { ...own, ...exact, exact: true };
  } catch (error) {
    if (error?.name !== 'AbortError') console.warn('[DataCube] cell failed:', error);
  }
}
const pointFacts = computed(() => {
  if (!point.value) return null;
  const { values } = point.value;
  const pairs = cube.epochs.map((epoch, k) => ({ x: epoch.year, y: values[k], error: cube.total.lod / Math.SQRT2, label: `${epoch.label}: ${zText(cube.z, values[k])}` }));
  const valid = pairs.filter((pair) => Number.isFinite(pair.y));
  const slope = valid.length >= 3 ? theilSen(valid.map((p) => p.x), valid.map((p) => p.y), valid.length, new Float64Array((valid.length * (valid.length - 1)) / 2)) : Number.NaN;
  const change = valid.length > 1 ? valid.at(-1).y - valid[0].y : Number.NaN;
  return { pairs, slope, p: kendallP(valid.map((pair) => pair.y)), change, proven: Math.abs(change) > cube.total.lod, n: valid.length };
});
const unit = cube && zUnit(cube.z) ? ` (${zUnit(cube.z)})` : '';
const pointSvg = computed(() => {
  if (!pointFacts.value) return '';
  const trend = trendLine(pointFacts.value.pairs, pointFacts.value.slope);
  return lineChartSvg({ title: t('Time series of the cell'), lines: [{ points: pointFacts.value.pairs, color: [47, 150, 224], dots: true }, ...(trend ? [{ points: trend, color: [232, 130, 30], dash: true }] : [])], x: { label: t('Year'), years: true }, y: { label: `${zName(cube.z)}${unit}` } }, { mark: step.value?.year });
});
const areaSvg = computed(() => (cube ? lineChartSvg({ title: t('Mean change of the area over time'), lines: [{ points: areaSeries(cube), color: [47, 150, 224], dots: true }], x: { label: t('Year'), years: true }, y: { label: `${t('Mean change')}${unit}`, zero: true } }, { mark: step.value?.year }) : ''));

/** Fliessgeschwindigkeit an der gewählten Stelle, je Zeitraum. */
const flowPoint = computed(() => {
  const flow = cube?.flow;
  if (!flow || !point.value) return null;
  const { grid } = flow;
  const [c, r] = [Math.floor((point.value.x - grid.originX) / grid.res), Math.floor((grid.originY - point.value.y) / grid.res)];
  if (c < 0 || r < 0 || c >= grid.width || r >= grid.height) return null;
  const i = r * grid.width + c;
  const points = flow.pairs.map((pair) => ({ x: (flow.epochs[pair.from].year + flow.epochs[pair.to].year) / 2, y: pair.speed[i], error: pair.lod, label: `${flowSpan(flow, pair)}: ${flowText(pair.speed[i])}` }));
  return { median: flow.speed[i], n: points.filter((one) => Number.isFinite(one.y)).length, points };
});
const flowChart = (title, points) => lineChartSvg({ title, lines: [{ points, color: [47, 150, 224], dots: true }], x: { label: t('Year'), years: true }, y: { label: `${t('Flow speed')} (m/${t('year')})`, zero: true } }, { mark: step.value?.year });
const flowPointSvg = computed(() => (flowPoint.value?.n ? flowChart(t('Flow speed of the place'), flowPoint.value.points) : ''));
const flowAreaSvg = computed(() => (cube?.flow ? flowChart(t('Flow speed over time'), flowSeries(cube.flow)) : ''));

/** Schnitt durch die gewählte Zelle: die Werte aller Zeitpunkte entlang einer Linie. */
const sectionSvg = computed(() => {
  if (!point.value) return '';
  const { frame, frames, epochs } = cube;
  const across = direction.value === 'we';
  const count = across ? frame.width : frame.height;
  const stride = Math.max(1, Math.floor(count / 500));
  const at = (k, i) => frames[k][across ? point.value.row * frame.width + i : i * frame.width + point.value.col];
  const lines = epochs.map((epoch, k) => ({
    label: epoch.label,
    color: epochColor(k / Math.max(1, epochs.length - 1)),
    width: 1.3,
    points: Array.from({ length: Math.ceil(count / stride) }, (_, i) => ({ x: i * stride * frame.res, y: at(k, i * stride) })),
  }));
  return lineChartSvg({ title: t('Section'), lines, x: { label: across ? t('Distance from the west (m)') : t('Distance from the north (m)') }, y: { label: `${zName(cube.z)}${unit}` } }, { mark: (across ? point.value.col : point.value.row) * frame.res });
});
const epochKeys = cube ? cube.epochs.map((epoch, k) => ({ label: epoch.label, color: css(epochColor(k / Math.max(1, cube.epochs.length - 1))) })) : [];

// ── Video der Zeitreihe ─────────────────────────────────────────────────────
const recording = ref(false);
const videoType = ['video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9', 'video/webm'].find((type) => globalThis.MediaRecorder?.isTypeSupported?.(type));
async function record() {
  if (recording.value || !videoType) return;
  stop();
  recording.value = true;
  status.value = t('Recording the animation …');
  const picture = document.createElement('canvas');
  // Gerade Kantenlängen: H.264 verlangt sie.
  picture.width = canvas.value.width & ~1;
  picture.height = canvas.value.height & ~1;
  const pen = picture.getContext('2d');
  const copy = () => {
    pen.drawImage(canvas.value, 0, 0);
    pen.drawImage(overlay.value, 0, 0);
  };
  try {
    view.step = 0;
    copy();
    const recorder = new MediaRecorder(picture.captureStream(30), { mimeType: videoType, videoBitsPerSecond: 12_000_000 });
    const pieces = [];
    recorder.ondataavailable = ({ data }) => data.size && pieces.push(data);
    const ended = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start(500);
    play();
    await new Promise((resolve) => {
      const tick = () => {
        copy();
        if (playing.value) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    recorder.stop();
    await ended;
    const mp4 = videoType.startsWith('video/mp4');
    const blob = new Blob(pieces, { type: mp4 ? 'video/mp4' : 'video/webm' });
    entry.ctx.requestExport({ kind: 'files', title: `Data Cube · ${cube.name}`, baseName: `DataCube_${cube.name}`.replace(/[^\w.-]+/g, '_'), bbox: null, files: async (name) => [{ name: `${name}.${mp4 ? 'mp4' : 'webm'}`, bytes: blob, type: blob.type }] });
    status.value = '';
  } catch (error) {
    status.value = t('The video could not be recorded ({error}).', { error: error?.message || error });
  }
  recording.value = false;
}

onMounted(() => {
  if (!cube) return;
  try {
    scene.value = createCubeScene(canvas.value, overlay.value, cube);
  } catch (error) {
    console.warn('[DataCube] viewer failed:', error);
  }
  failed.value = !scene.value;
  if (!scene.value) return;
  view.step = scene.value.steps.length - 1;
  scene.value.onSelect(select);
  push({ mode: view.mode, color: view.color, step: view.step, betweenText: t('interpolated between the surveys') });
  // Zu Beginn: die Zelle mit der grössten Änderung unter jenen nahe der Mitte.
  const { frame, frames } = cube;
  let best = null;
  for (let row = Math.floor(frame.height * 0.2); row < frame.height * 0.8; row += Math.max(1, Math.floor(frame.height / 60)))
    for (let col = Math.floor(frame.width * 0.2); col < frame.width * 0.8; col += Math.max(1, Math.floor(frame.width / 60))) {
      const change = Math.abs(frames.at(-1)[row * frame.width + col] - frames[0][row * frame.width + col]);
      if (change === change && (!best || change > best.change)) best = { col, row, change };
    }
  if (best) void select(best);
});
onBeforeUnmount(() => {
  stop();
  reading?.abort();
  scene.value?.destroy();
});
</script>

<template>
  <article v-if="cube" class="cube-doc" :aria-label="`Data Cube – ${cube.name}`">
    <header class="gev-profile-head">
      <div>
        <h2>Data Cube – {{ cube.name }}</h2>
        <p translate="no">{{ zName(cube.z) }} · {{ formatNumber(cube.grid.width) }} × {{ formatNumber(cube.grid.height) }} × {{ cube.epochs.length }} · {{ t('Cell size') }} {{ num(cube.grid.res, 2) }} m · {{ t('shown with') }} {{ num(cube.frame.res, 2) }} m · {{ spanText(cube, cube.total) }}</p>
      </div>
      <div class="gev-profile-actions">
        <button type="button" class="is-primary" @click="entry.showReport()"><span class="material-symbols-outlined" aria-hidden="true">query_stats</span>{{ t('Show report') }}</button>
        <button type="button" :title="t('Whole cube with time axis and results, CF conventions (QGIS, ArcGIS Pro, Python, R)')" @click="entry.exportFiles('nc')"><span class="material-symbols-outlined" aria-hidden="true">deployed_code</span>NetCDF</button>
        <button type="button" :title="t('One band per time step (COG)')" @click="entry.exportFiles('tif')"><span class="material-symbols-outlined" aria-hidden="true">layers</span>GeoTIFF</button>
        <button type="button" :title="t('Time steps, periods, elevation bands and the selected cell, semicolon-separated')" @click="entry.exportFiles('csv', point)"><span class="material-symbols-outlined" aria-hidden="true">table</span>CSV</button>
        <button type="button" :disabled="recording || !videoType || failed" :title="t('Records the animation as seen here')" @click="record"><span class="material-symbols-outlined" aria-hidden="true">movie</span>{{ t('Video') }}</button>
        <button type="button" @click="entry.showOnMap()"><span class="material-symbols-outlined" aria-hidden="true">map</span>{{ t('Show in the Map-Viewer') }}</button>
      </div>
    </header>
    <p v-if="status" class="gev-profile-status" role="status">{{ status }}</p>
    <div class="cube-main">
      <section class="cube-stage" :aria-label="t('View of the cube')">
        <p v-if="failed" class="gev-workspace-empty">{{ t('The 3D view needs WebGL 2. Charts, report and exports work without it.') }}</p>
        <div v-show="!failed" class="cube-canvas">
          <canvas ref="canvas" aria-hidden="true"></canvas>
          <canvas ref="overlay" class="cube-overlay" role="img" :aria-label="t('Drag: rotate · right button or Shift: move · wheel: zoom · click: choose a cell')" :title="t('Drag: rotate · right button or Shift: move · wheel: zoom · click: choose a cell')"></canvas>
          <div v-if="legend" class="cube-legend">
            <strong>{{ legend.title }}</strong>
            <i :style="{ background: legend.css }"></i>
            <span translate="no"><b>{{ legend.from }}</b><b>{{ legend.middle }}</b><b>{{ legend.to }}</b></span>
          </div>
        </div>
        <div v-if="!failed" class="cube-time">
          <div class="gev-profile-actions">
            <button type="button" :aria-label="t('Previous time step')" :title="t('Previous time step')" @click="go(view.step - 1)"><span class="material-symbols-outlined" aria-hidden="true">skip_previous</span></button>
            <button type="button" class="is-primary" @click="play"><span class="material-symbols-outlined" aria-hidden="true">{{ playing ? 'pause' : 'play_arrow' }}</span>{{ playing ? t('Stop') : t('Play') }}</button>
            <button type="button" :aria-label="t('Next time step')" :title="t('Next time step')" @click="go(view.step + 1)"><span class="material-symbols-outlined" aria-hidden="true">skip_next</span></button>
          </div>
          <label class="cube-slider">
            <input type="range" min="0" :max="Math.max(0, steps.length - 1)" step="1" :value="view.step" :aria-label="t('Time step')" :aria-valuetext="step?.label" @input="go(Number($event.target.value))" />
            <span class="cube-ticks" aria-hidden="true"><i v-for="(one, i) in steps" :key="one.label" :class="{ 'is-on': i === view.step }" :style="{ left: `${steps.length > 1 ? (i / (steps.length - 1)) * 100 : 0}%` }">{{ steps.length > 9 ? one.label.slice(2, 4) : one.label.slice(0, 4) }}</i></span>
          </label>
          <output translate="no">{{ step?.label }}<small>{{ shown }}</small></output>
        </div>
      </section>
      <aside class="cube-side ui-scroll">
        <section v-if="!failed" class="cube-options">
          <CheckChoice :options="modes" :model-value="view.mode" :label="t('View')" @update:model-value="view.mode = $event" />
          <label class="cube-field"><span>{{ t('Colour') }}</span>
            <select v-model="view.color"><option v-for="one in colors" :key="one.value" :value="one.value">{{ one.label }}</option></select>
          </label>
          <label v-if="view.mode === 'surface' && cube.relief" class="cube-field"><span>{{ t('Exaggeration') }} <output translate="no">{{ formatNumber(view.exaggeration) }}×</output></span>
            <input v-model.number="view.exaggeration" type="range" min="0.5" max="5" step="0.5" />
          </label>
          <label v-if="view.mode === 'surface' && cube.relief && cube.relief.epochs.length > 1" class="geo-tool-check" :title="t('Blue and translucent: the surface of the first time step. Where it floats above the ground, material is missing today.')"><input v-model="view.ghost" type="checkbox" />{{ t('Also show the first surface') }}</label>
          <label v-if="view.mode === 'surface'" class="geo-tool-check" :title="t('Smooth transition when playing. The states in between are calculated, not measured.')"><input v-model="view.interpolate" type="checkbox" />{{ t('Interpolate between the time steps') }}</label>
          <label v-if="cube.flow" class="geo-tool-check" :title="t('Arrows in the direction of flow, length by speed; only above the level of detection.')"><input v-model="view.arrows" type="checkbox" />{{ t('Direction of flow (arrows)') }}</label>
          <label v-if="view.mode === 'cube'" class="geo-tool-check" :title="t('Two vertical sections through the selected cell: place against time.')"><input v-model="view.walls" type="checkbox" />{{ t('Sections through the selected cell') }}</label>
          <label v-if="view.mode === 'cube'" class="cube-field"><span>{{ t('Opacity of the slices') }}</span>
            <input v-model.number="view.alpha" type="range" min="0.05" max="1" step="0.05" />
          </label>
          <label class="cube-field"><span>{{ t('Seconds per time step') }} <output translate="no">{{ formatNumber(view.seconds) }}</output></span>
            <input v-model.number="view.seconds" type="range" min="0.3" max="4" step="0.1" />
          </label>
          <div class="gev-profile-actions"><button type="button" @click="scene.home()"><span class="material-symbols-outlined" aria-hidden="true">restart_alt</span>{{ t('Reset view') }}</button></div>
        </section>
        <section>
          <h3>{{ t('Time series of the cell') }}</h3>
          <p v-if="!point" class="cube-note">{{ t('Click a cell in the view.') }}</p>
          <template v-else>
            <p class="cube-note" translate="no">E {{ num(point.x) }} / N {{ num(point.y) }}<template v-if="!point.exact"> · {{ t('mean of the cells shown') }}</template></p>
            <!-- eslint-disable-next-line vue/no-v-html -- eigenes SVG, Texte maskiert (cubeCharts.js) -->
            <div class="cube-chart" v-html="pointSvg"></div>
            <dl class="geo-tool-summary">
              <dt>{{ t('Change since the first') }}</dt><dd translate="no">{{ zChange(cube.z, pointFacts.change) }} · {{ pointFacts.proven ? t('above the level of detection') : t('within the level of detection') }}</dd>
              <dt>{{ t('Trend (Theil-Sen)') }}</dt><dd translate="no">{{ Number.isFinite(pointFacts.slope) ? zRate(cube.z, pointFacts.slope) : '–' }}</dd>
              <dt>{{ t('Significance (Mann-Kendall)') }}</dt><dd translate="no">{{ Number.isFinite(pointFacts.p) ? `${pointFacts.p < 0.001 ? 'p < 0.001' : `p = ${num(pointFacts.p, 3)}`} (n = ${pointFacts.n})` : '–' }}</dd>
            </dl>
          </template>
        </section>
        <section v-if="cube.flow">
          <h3>{{ t('Flow velocity') }}</h3>
          <template v-if="point">
            <p class="cube-note" translate="no">{{ t('Selected place') }}: {{ flowPoint?.n ? `${t('Median')} ${flowText(flowPoint.median)}` : t('pattern not found again') }}</p>
            <!-- eslint-disable-next-line vue/no-v-html -- eigenes SVG, Texte maskiert (cubeCharts.js) -->
            <div v-if="flowPointSvg" class="cube-chart" v-html="flowPointSvg"></div>
          </template>
          <p class="cube-note" translate="no">{{ t('Whole area') }}: {{ t('Median') }} {{ flowText(cube.flow.median) }} · {{ t('Level of detection (95 %)') }} {{ flowText(cube.flow.lod) }}</p>
          <!-- eslint-disable-next-line vue/no-v-html -- eigenes SVG, Texte maskiert (cubeCharts.js) -->
          <div class="cube-chart" v-html="flowAreaSvg"></div>
        </section>
        <section v-if="point">
          <h3>{{ t('Section through the cell') }}</h3>
          <CheckChoice :options="[{ value: 'we', label: t('West – east') }, { value: 'ns', label: t('North – south') }]" :model-value="direction" :label="t('Direction')" @update:model-value="direction = $event" />
          <!-- eslint-disable-next-line vue/no-v-html -- eigenes SVG, Texte maskiert (cubeCharts.js) -->
          <div class="cube-chart" v-html="sectionSvg"></div>
          <p class="cube-keys" translate="no"><span v-for="one in epochKeys" :key="one.label"><i :style="{ background: one.color }"></i>{{ one.label }}</span></p>
        </section>
        <section>
          <h3>{{ t('Whole area') }}</h3>
          <!-- eslint-disable-next-line vue/no-v-html -- eigenes SVG, Texte maskiert (cubeCharts.js) -->
          <div class="cube-chart" v-html="areaSvg"></div>
          <p class="cube-note">{{ t('Mean change with 95 % range on {area}.', { area: areaText(cube.total.area) }) }}</p>
          <div class="cube-table">
            <table class="gev-profile-table">
              <thead><tr><th scope="col">{{ t('Period') }}</th><th scope="col">{{ t('Mean change') }}</th><th v-if="height" scope="col">{{ t('Volume') }}</th></tr></thead>
              <tbody>
                <tr v-for="one in [...cube.intervals, cube.total]" :key="`${one.from}-${one.to}`"><th scope="row">{{ spanText(cube, one) }}</th><td translate="no">{{ zChange(cube.z, one.mean, one.error) }}</td><td v-if="height" translate="no">{{ volumeText(one.volume, one.volumeError) }}</td></tr>
              </tbody>
            </table>
          </div>
          <p v-for="text in cube.warnings" :key="text" class="cube-note is-warn">{{ text }}</p>
        </section>
      </aside>
    </div>
  </article>
  <p v-else class="gev-workspace-empty">{{ t('This tab has no content any more.') }}</p>
</template>
