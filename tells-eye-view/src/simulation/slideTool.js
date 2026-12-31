import { formatNumber, msg, t } from '../i18n/index.js';
import { alignGrid } from '../export/exportDialog.js';
import { rasterHeights } from '../data/heightShift.js';
import { ANALYSIS_LAYER_ID, newResultGroup } from '../gisTools/analysisLayer.js';
import { clipField, takeClip, zoneOptions } from '../gisTools/clipAreas.js';
import { advanced, numberOrNull } from '../gisTools/environment.js';
import { areaText, defaultSource, drawnAreas, loadSourceGrid, nativeResOf, pickResolution, refreshToolSources, resolutionChoices, sourceAbout, nativeAnchor, toolArea } from '../gisTools/rasterSources.js';
import { crsText } from '../gisTools/rasterTools.js';
import { scaleTop } from './floodModel.js';
import { floodGrid } from './floodTool.js';
import { MASSES, boxRing, buildSlideModel, frameThickness, reachBox, scheidegger, slideResults } from './slideModel.js';
import { buildSlideReport } from './slideReport.js';
import { simulationReportPdf } from './simulationReport.js';
import { loadReleasePhoto } from './releasePhoto.js';
import { createSlideScene } from './slideScene.js';

/**
 * @file Ribbon ▸ Simulationen ▸ Bergsturz: Eine Masse löst sich aus dem
 * gezeichneten Abbruchgebiet und fliesst über das Höhenmodell ins Tal (Fels
 * oder Fels mit Eis wie bei einem Gletscherabbruch). Rechnung in einem Worker
 * (slideRun.js, shallowWater.js mit Voellmy-Reibung).
 *
 * Auf dem Globus läuft das Ergebnis als 3D-Animation mit Sturzmasse, Blöcken
 * und Staubwolken (slideScene.js), in der 2D-Karte als Verlauf der
 * Mächtigkeit. Ergebnisse unter "Temporäre Layer", Kennzahlen und Karten im
 * Bericht (Pop-up und PDF, slideReport.js). Gerechnet wird auf Quellhöhen.
 * @module simulation/slideTool
 */

const ID = 'rockslide-sim';
/** Das Zeichnen des Perimeters neben dem des Abbruchgebiets. */
const PERIMETER = `${ID}:perimeter`;
const AUTO_CELLS = 3_000_000;
export const MAX_SLIDE_CELLS = 16_000_000;
/** Speicher für die Zeitbilder (Byte). */
const FRAME_BYTES = 900e6;
/** Zellgrösse des groben Geländes für den automatischen Perimeter (m). */
const COARSE = 40;
/** Der automatische Perimeter reicht weiter als die erwartete Fahrböschung. */
const SAFETY = 0.55;
const DTM = 'layer:ch-swissalti3d-raster';
const SPEEDS = [1, 2, 5, 10];

const MASS_NAMES = Object.freeze({
  rock: msg('Rock (rock avalanche)'),
  ice: msg('Rock and ice (glacier collapse)'),
  dry: msg('Rock on dry bedrock (less mobile)'),
});

const resText = (res) => `${formatNumber(res, { maximumFractionDigits: 3 })} m`;
const volumeText = (m3) => (m3 >= 1e6 ? `${formatNumber(m3 / 1e6, { maximumFractionDigits: 2 })} Mio. m³` : `${formatNumber(Math.round(m3))} m³`);
const clamp = (value, min, max, standard) => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : standard);
/** Fläche eines Rings (m²). */
const ringArea = (ring) => Math.abs(ring.reduce((sum, [x, y], i) => sum + (x - ring[0][0]) * (ring[(i + 1) % ring.length][1] - ring[0][1]) - (ring[(i + 1) % ring.length][0] - ring[0][0]) * (y - ring[0][1]), 0)) / 2;

/** Zahlenfelder: [kleinster, grösster, Vorgabe]. */
const NUMBERS = Object.freeze({
  thickness: [0.5, 400, 20],
  duration: [20, 3600, 300],
  interval: [0.5, 20, 1],
  threshold: [0.05, 5, 0.3],
});

const freshState = () => ({
  ...Object.fromEntries(Object.entries(NUMBERS).map(([id, [, , standard]]) => [id, standard])),
  raster: { sources: [], sourceId: null, picked: {}, loading: false },
  pickedId: null,
  releaseId: null,
  releaseCount: -1,
  perimeterId: '',
  mass: 'rock',
  mu: '',
  xi: '',
  bulking: '',
  resolution: 'auto',
  engine: 'auto',
  name: '',
  native: null,
  nativeKey: '',
  progress: null,
  message: null,
  report: null,
  reportOpen: false,
  /** Letzte Simulation: Gitter, Zeitbilder, Ids der Ergebnisse, 3D-Szene. */
  sim: null,
  time: 0,
  speed: 1,
  dust: true,
});

/** Ab diesem Anteil ohne Höhe wird gewarnt. */
const GAP_SHARE = 0.005;
const shareText = (share) => `${formatNumber(100 * share, { maximumFractionDigits: 1 })} %`;
const gapText = (built) =>
  t('The height model has gaps: {release} of the release area and {perimeter} of the perimeter have no height. Volume is missing there and mass flowing in is lost. Choose a model that covers the whole area, e.g. swissALTI3D.', { release: shareText(built.release.gap), perimeter: shareText(built.gap) });
/** So lange (ms) wartet die Animation nach der Rechnung noch auf das Luftbild. */
const PHOTO_WAIT = 8000;

export function createSlideTool(ctx, { createWorker = () => new Worker(new URL('./slide.worker.js', import.meta.url), { type: 'module' }), createScene = createSlideScene, loadPhoto = loadReleasePhoto } = {}) {
  let state = null;
  let open = false;
  let job = null;
  /** Laufende Animation: {last, published}. */
  let player = null;

  const layer = () => ctx.dataManager?.layers?.get(ANALYSIS_LAYER_ID)?.module ?? null;
  const flat = () => Boolean(ctx.map2d?.active);
  const sourceList = () => state.raster.sources.filter((entry) => entry.heights || entry.kind === 'import');
  /** Vorgabe: eigenes Raster, sonst das Geländemodell (Bäume und Häuser hielten die Masse wie Fels auf). */
  function selected(list = sourceList()) {
    const first = defaultSource(list);
    return list.find((entry) => entry.id === state.pickedId) ?? (first?.id.startsWith('import:') ? first : (list.find((entry) => entry.id === DTM) ?? first));
  }
  const releaseArea = () => (state.releaseId ? toolArea(ctx, state.releaseId) : null);
  const numbers = () => {
    const mass = MASSES[state.mass];
    return { mu: numberOrNull(state.mu) ?? mass.mu, xi: numberOrNull(state.xi) ?? mass.xi, bulking: (numberOrNull(state.bulking) ?? mass.bulking) / 100 };
  };

  // ── Anzeige ───────────────────────────────────────────────────────────────
  /** Ausdehnung für die Schätzung der Zellgrösse: gezeichneter Perimeter oder erwartete Reichweite. */
  function roughBox(release) {
    const drawn = state.perimeterId ? toolArea(ctx, state.perimeterId, { work: release?.work ?? null }) : null;
    if (drawn) return drawn.bbox;
    if (!release) return null;
    const reach = 0.6 * searchRadius(ringArea(release.ring) * state.thickness);
    const [x, y] = [(release.bbox[0] + release.bbox[2]) / 2, (release.bbox[1] + release.bbox[3]) / 2];
    return [x - reach, y - reach / 2, x + reach, y + reach / 2];
  }
  /** So weit (m) wird das Gelände für den automatischen Perimeter abgesucht. */
  const searchRadius = (volume) => clamp(1800 / scheidegger(Math.max(1e4, volume)), 1500, 8000, 3000);

  function resolutionField(source, release) {
    const native = source && state.native?.id === source.id ? state.native.res : null;
    if (!native) return [];
    const box = roughBox(release);
    const size = (res) => (box ? ((box[2] - box[0]) * (box[3] - box[1])) / (res * res) : 0);
    return [
      {
        id: 'resolution',
        type: 'select',
        label: t('Cell size'),
        value: state.resolution,
        options: [
          { value: 'auto', label: t('Automatic') },
          ...resolutionChoices(native).map((res, i) => ({ value: String(res), label: i ? resText(res) : t('Input ({res})', { res: resText(res) }), disabled: size(res) > MAX_SLIDE_CELLS })),
        ],
        hint: t('Every cell carries an original height, never an averaged one. 2 to 5 m are enough for large masses.'),
      },
    ];
  }

  function animationFields() {
    const { sim } = state;
    if (!sim?.done) return [];
    return [
      {
        id: 'time',
        type: 'range',
        label: t('Time (s)'),
        value: state.time,
        min: 0,
        max: Math.round(durationOf(sim)),
        step: 0.5,
        output: `${formatNumber(state.time, { maximumFractionDigits: 0 })} s`,
        action: { id: 'play', icon: player ? 'pause' : 'play_arrow', label: player ? t('Pause') : t('Play the course') },
      },
      { id: 'speed', type: 'segmented', label: t('Playback speed'), value: String(state.speed), options: SPEEDS.map((value) => ({ value: String(value), label: value === 1 ? t('1× (real time)') : `${value}×` })) },
      ...(sim.scene && !flat() ? [{ id: 'dust', type: 'check', label: t('Show the dust cloud'), title: t('Off: free view of the moving mass, which the dust hides in reality.'), value: state.dust }] : []),
    ];
  }
  const durationOf = (sim) => (sim.scene && !sim.scene.failed && !flat() ? sim.scene.duration : sim.frames.at(-1).time);

  function present() {
    if (!open) {
      ctx.annotations?.release?.(ID);
      ctx.annotations?.release?.(PERIMETER);
      ctx.publish(ID, { open: false, icon: 'landslide', startLabel: job ? t('Show the running simulation') : t('New simulation') });
      return;
    }
    const areas = drawnAreas(ctx.annotations?.list?.() || []);
    // Ein neues Polygon ist das Abbruchgebiet, ausser es wurde als Perimeter gezeichnet.
    if (!job && areas.length > state.releaseCount && state.releaseCount >= 0 && !state.releaseId && areas.at(-1).id !== state.perimeterId) state.releaseId = areas.at(-1).id;
    state.releaseCount = areas.length;
    if (!areas.some((area) => area.id === state.releaseId)) state.releaseId = areas.filter((area) => area.id !== state.perimeterId).at(-1)?.id ?? null;
    if (state.perimeterId && !areas.some((area) => area.id === state.perimeterId)) state.perimeterId = '';
    const list = sourceList();
    const source = selected(list);
    if (source && state.nativeKey !== source.id) void updateNative(source);
    const release = releaseArea();
    const size = release?.ring ? ringArea(release.ring) : 0;
    const mass = MASSES[state.mass];
    const missing = !source ? '' : !state.releaseId ? t('Next: draw the release area, i.e. the part of the slope that breaks off.') : '';
    // Zuerst der Perimeter: Umrandet wird das zuletzt gefragte Polygon, das Abbruchgebiet.
    const perimeterField = clipField(ctx.annotations, { owner: PERIMETER, id: 'perimeter', value: state.perimeterId, onGone: (value) => (state.perimeterId = value), label: t('Perimeter of the simulation (polygon)'), drawLabel: t('Draw polygon …'), base: [{ value: '', label: t('Automatic: as far as the mass can get') }] });
    const releaseField = clipField(ctx.annotations, { owner: ID, id: 'release', value: state.releaseId, label: t('Release area (polygon)'), ...zoneOptions(areas.length > 0), hint: '' });
    // Während der Animation liegt der Umriss nicht über dem Hang.
    if (state.sim?.scene?.shown) ctx.annotations?.release?.(ID);
    releaseField.hint = ctx.annotations?.drawing?.(ID) ? releaseField.hint : size ? `${areaText(size)}` : t('The part of the slope or glacier that breaks off.');
    ctx.publish(ID, {
      open: true,
      note: t('Calculates how a rock avalanche or a collapsing glacier runs out over a height model: reach, thickness, velocity and deposit, with a 3D animation on the globe. An estimate without calibration, not an official hazard map.'),
      fields: [
        {
          id: 'source',
          type: 'select',
          pick: true,
          label: t('Height model'),
          value: source?.id ?? null,
          options: list.map((entry) => ({ value: entry.id, label: entry.label })),
          hint: state.raster.loading && !list.length ? t('Looking for height models in the map view …') : /surface|dsm/i.test(source?.label ?? '') ? t('A surface model contains trees and houses, which hold the mass back like rock. A terrain model is usually better here.') : '',
        },
        releaseField,
        { id: 'thickness', type: 'number', label: t('Mean thickness of the release mass (m)'), value: state.thickness, min: NUMBERS.thickness[0], step: 1 },
        ...(size ? [{ id: 'volume', type: 'number', label: t('Volume (m³) = {volume}', { volume: volumeText(size * state.thickness) }), value: Math.round(size * state.thickness), min: 1, step: 10_000, hint: t('Thickness and volume belong together: change either one.') }] : []),
        {
          id: 'mass',
          type: 'select',
          label: t('Type of mass'),
          value: state.mass,
          options: Object.entries(MASS_NAMES).map(([value, label]) => ({ value, label: t(label) })),
          title: t('Decides on speed and reach. Rock and ice: much faster and further, calibrated on the event in Blatten (28 May 2025, front in the valley after about 50 s). Use it when a glacier breaks off or the mass falls onto ice or snow.'),
          hint: `µ ${formatNumber(numbers().mu)} · ξ ${formatNumber(numbers().xi)} m/s²`,
        },
        perimeterField,
        ...resolutionField(source, release),
        { id: 'name', type: 'text', label: t('Output name (temporary layers)'), value: state.name, placeholder: t('Rock avalanche') },
        advanced({ id: 'mu', type: 'text', lazy: true, label: t('Dry friction µ'), value: state.mu, placeholder: `${t('as chosen above')}: ${mass.mu}`, hint: t('Smaller = greater reach. Published values: 0.03 to 0.45.') }, ''),
        advanced({ id: 'xi', type: 'text', lazy: true, label: t('Turbulent friction ξ (m/s²)'), value: state.xi, placeholder: `${t('as chosen above')}: ${mass.xi}`, hint: t('Greater = faster. Published values: 100 to 2000 m/s².') }, ''),
        advanced({ id: 'bulking', type: 'text', lazy: true, label: t('Loosening when breaking up (%)'), value: state.bulking, placeholder: `${t('as chosen above')}: ${mass.bulking}` }, ''),
        advanced({ id: 'duration', type: 'number', label: t('Greatest duration (s)'), value: state.duration, min: NUMBERS.duration[0], step: 60, hint: t('The calculation ends earlier when the mass comes to rest.') }, NUMBERS.duration[2]),
        advanced({ id: 'interval', type: 'number', label: t('Time between two images (s)'), value: state.interval, min: NUMBERS.interval[0], step: 0.5 }, NUMBERS.interval[2]),
        advanced({ id: 'threshold', type: 'number', label: t('Counts as reached from a thickness of (m)'), value: state.threshold, min: NUMBERS.threshold[0], step: 0.1 }, NUMBERS.threshold[2]),
        advanced(
          {
            id: 'engine',
            type: 'segmented',
            label: t('Calculate with'),
            value: state.engine,
            options: [
              { value: 'auto', label: t('Graphics card, if available') },
              { value: 'cpu', label: t('Processor (double precision, much slower)') },
            ],
          },
          'auto',
        ),
        ...animationFields(),
      ],
      busy: Boolean(job),
      progress: state.progress,
      message: state.message ?? (missing && !job ? { kind: 'info', text: missing } : null),
      report: state.reportOpen ? state.report : null,
      actions: [
        { id: 'close', label: t('Close') },
        ...(state.sim?.done ? [{ id: 'view3d', label: t('3D animation'), icon: 'view_in_ar' }] : []),
        ...(state.sim?.done && (state.sim.scene?.shown || courseShown()) ? [{ id: 'unshow', label: t('Remove animation'), icon: 'visibility_off', title: t('Takes the animation out of the map view. The results stay in the contents pane; "Play the course" shows it again.') }] : []),
        ...(state.report ? [{ id: 'report', label: t('Show report'), icon: 'query_stats' }] : []),
        ...(job ? [{ id: 'cancel', label: t('Stop'), disabled: job.stopping }] : []),
        { id: 'compute', label: t('Start simulation'), primary: true, disabled: Boolean(job) || !source || Boolean(missing) },
      ],
    });
  }

  // ── Quellen ───────────────────────────────────────────────────────────────
  async function updateNative(source) {
    state.nativeKey = source.id;
    let res = null;
    try {
      res = await nativeResOf(ctx, source);
    } catch (error) {
      console.warn('[Slide] cell size of the input unknown:', error);
    }
    if (state.nativeKey !== source.id) return;
    state.native = res ? { id: source.id, res } : null;
    if (open) present();
  }
  const refresh = () => {
    if (!open || job) return undefined;
    return refreshToolSources(ctx, () => (open ? state.raster : null), () => open && present());
  };

  // ── Rechnung ──────────────────────────────────────────────────────────────
  /** Perimeter und Name: gezeichnet oder aus der Energielinie. */
  async function perimeterOf(source, release, signal) {
    const drawn = state.perimeterId ? toolArea(ctx, state.perimeterId, { work: release.work }) : null;
    if (drawn?.ring) return { ring: drawn.ring, bbox: drawn.bbox, name: drawn.name };
    const volume = ringArea(release.ring) * state.thickness;
    const radius = searchRadius(volume);
    const [x, y] = [(release.bbox[0] + release.bbox[2]) / 2, (release.bbox[1] + release.bbox[3]) / 2];
    const box = alignGrid([x - radius, y - radius, x + radius, y + radius], COARSE);
    // Grobes Gelände nur für die Ausdehnung; gerechnet wird auf den Quellhöhen.
    const coarse = await loadSourceGrid(ctx, source, { work: release.work, bbox: [x - radius, y - radius, x + radius, y + radius] }, { grid: box, signal, onProgress: (value) => progress(0.3 * value) });
    const found = reachBox(coarse, release.ring, SAFETY * Math.min(scheidegger(volume), 0.8));
    if (!found) throw new Error(t('The height model has no data inside this polygon.'));
    return { ring: boxRing(found.bbox), bbox: found.bbox, name: t('Automatic (energy line {angle}°)', { angle: formatNumber((Math.atan(SAFETY * Math.min(scheidegger(volume), 0.8)) * 180) / Math.PI, { maximumFractionDigits: 0 }) }) };
  }
  const progress = (value) => {
    state.progress = value;
    present();
  };

  async function compute() {
    const source = selected();
    const release = releaseArea();
    if (!source || !release?.ring || job) return;
    stopPlayer();
    const controller = new AbortController();
    const own = (job = { controller, worker: null, stopping: false });
    state.report = null;
    state.reportOpen = false;
    dropScene();
    for (const id of Object.values(state.sim?.layers ?? {})) if (layer()?.getResultById(id)?.visible) layer().updateResult(id, { visible: false });
    state.sim = null;
    state.time = 0;
    state.progress = 0;
    state.message = { kind: 'info', text: t('Reading the height model …') };
    present();
    try {
      const { mu, xi, bulking } = numbers();
      if (!(mu >= 0.01 && mu <= 1.5)) throw new Error(t('Dry friction µ: enter a value between 0.01 and 1.5.'));
      if (!(xi >= 20 && xi <= 10_000)) throw new Error(t('Turbulent friction ξ: enter a value between 20 and 10000.'));
      if (!(bulking >= 0 && bulking <= 1)) throw new Error(t('Loosening: enter a value between 0 and 100 %.'));
      const perimeter = await perimeterOf(source, release, controller.signal);
      const native = state.native?.id === source.id ? state.native.res : await nativeResOf(ctx, source);
      const res = state.resolution === 'auto' ? (pickResolution(perimeter.bbox, native, AUTO_CELLS) ?? native) : Number(state.resolution);
      const box = floodGrid(perimeter.bbox, res, await nativeAnchor(ctx, source, release.work, res));
      const cells = box.width * box.height;
      if (cells > MAX_SLIDE_CELLS)
        throw new Error(t('{n} million cells are too many (at most {max} million): choose a larger cell size or a smaller polygon.', { n: formatNumber(cells / 1e6, { maximumFractionDigits: 1 }), max: formatNumber(MAX_SLIDE_CELLS / 1e6) }));
      const grid = await loadSourceGrid(ctx, source, { work: release.work, bbox: perimeter.bbox }, { grid: box, native: true, signal: controller.signal, onProgress: (value) => progress(0.3 + 0.69 * Math.min(1, value)) });
      if (controller.signal.aborted) return;
      const built = buildSlideModel({ grid, ring: perimeter.ring, release: release.ring, thickness: state.thickness, bulking, mu, xi, wetFrom: state.threshold });
      if (!built.release.cells || !built.release.volume) throw new Error(t('The height model has no data inside this polygon.'));
      if (built.cut) throw new Error(t('The release area must lie completely inside the perimeter and the height model.'));
      const run = { duration: state.duration, interval: Math.max(state.interval, (state.duration * 6 * 0.35 * cells) / FRAME_BYTES) };
      const base = state.name.trim() || `${t('Rock avalanche')} ${volumeText(built.release.volume)}`;
      state.sim = {
        box: { originX: grid.originX, originY: grid.originY, width: grid.width, height: grid.height, res, epsg: release.work.epsg },
        work: release.work,
        wetFrom: state.threshold,
        // Der Worker übernimmt die Raster; für die 3D-Szene bleiben eigene.
        bed: Float32Array.from(built.model.z),
        scar: built.release.thickness,
        ice: MASSES[state.mass].tint,
        frames: [],
        shownFrame: -1,
        layers: {},
        done: false,
        base,
        common: { group: newResultGroup(base), source: source.label, dataDate: source.dataDate ?? null, origin: sourceAbout(source), method: methodText({ mu, xi, bulking, res, volume: built.release.volume }) },
      };
      // Farben der Masse: das Luftbild lädt, während gerechnet wird.
      state.sim.photo = ctx.viewer?.scene ? loadPhoto({ box: state.sim.box, scar: state.sim.scar, inverse: (x, y) => release.work.inverse(x, y), signal: controller.signal }).catch((error) => {
        console.warn('[Slide] aerial image not available:', error);
        return null;
      }) : null;
      state.progress = 0;
      state.message = { kind: 'info', text: t('Calculating the rock avalanche …') };
      present();
      const started = performance.now();
      const { result, engine } = await runWorker(own, built.model, run);
      if (own.controller.signal.aborted) return;
      built.model.z = state.sim.bed;
      await finish({ result, engine, built, source, release, perimeter, native, numbers: { mu, xi, bulking }, seconds: (performance.now() - started) / 1000 });
    } catch (error) {
      if (error?.name !== 'AbortError') state.message = { kind: 'error', text: failureText(error) };
    } finally {
      own.worker?.terminate();
      if (job === own) job = null;
      state.progress = null;
      if (state.message?.kind === 'info') state.message = null;
      if (!open && state.message) ctx.toast(state.message.text);
      present();
    }
  }

  function failureText(error) {
    if (error?.code === 'unstable') return t('The calculation became unstable. Choose another cell size or check the height model for outliers.');
    if (error?.code === 'gpu-lost') return t('The graphics card stopped the calculation. Choose a larger cell size or, in the tool window, the processor.');
    return error?.message || String(error);
  }

  function runWorker(own, model, run) {
    return new Promise((resolve, reject) => {
      const worker = createWorker();
      own.worker = worker;
      let engine = '';
      own.controller.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      worker.onerror = (event) => reject(new Error(event.message || t('The calculation could not be started.')));
      worker.onmessage = ({ data }) => {
        if (data.type === 'engine') engine = data.engine;
        else if (data.type === 'progress') {
          state.progress = Math.min(0.99, data.time / run.duration);
          state.message = {
            kind: engine === 'cpu' && state.engine === 'auto' ? 'warn' : 'info',
            text: [t('Simulated: {time} s', { time: formatNumber(data.time, { maximumFractionDigits: 0 }) }), t('ends when the mass comes to rest'), engine === 'cpu' && state.engine === 'auto' ? t('no graphics card available: the processor is much slower') : ''].filter(Boolean).join(' · '),
          };
          if (open) present();
        } else if (data.type === 'frame') {
          const { type: _type, ...frame } = data;
          state.sim.frames.push(frame);
          showCourse(state.sim.frames.length - 1);
        } else if (data.type === 'done') resolve({ result: data, engine });
        else if (data.type === 'error') reject(Object.assign(new Error(data.message), { code: data.code }));
      };
      worker.postMessage({ type: 'start', model, run, engine: state.engine }, [model.z.buffer, model.kind.buffer, model.source.buffer, model.gravity.buffer]);
    });
  }

  function methodText({ mu, xi, bulking, res, volume }) {
    return [
      t('Depth-averaged shallow flow equations, explicit finite volumes (HLL flux, Toro 2001; hydrostatic reconstruction, Chen & Noelle 2017; steep slopes, Hergarten & Robl 2015), friction after Voellmy. Estimate without calibration, not an official hazard map.'),
      `${t('Release')}: ${volumeText(volume)}, ${t('Mean thickness of the release mass (m)')} ${formatNumber(state.thickness)}`,
      `µ ${formatNumber(mu)}; ξ ${formatNumber(xi)} m/s²; ${t('Loosening')} ${formatNumber(100 * bulking)} %`,
      t('Heights: original cells of the input, without pyramid levels or averaging'),
      `${t('Cell size')} ${resText(res)}`,
      `${t('Counts as reached from a thickness of (m)')}: ${formatNumber(state.threshold)}`,
    ].join('; ');
  }

  async function finish({ result, engine, built, source, release, perimeter, native, numbers: { mu, xi, bulking }, seconds }) {
    const { sim } = state;
    const { box, frames, common, base } = sim;
    const out = slideResults(result, frames.at(-1), box, built);
    const module = layer();
    const top = scaleTop(out.thickness, 2);
    if (sim.layers.course) module?.updateResult(sim.layers.course, { range: [0, top], visible: false });
    const add = (name, values, more, visible = false) => {
      const id = ctx.addAnalysisResult({ kind: 'grid', name: `${name} · ${base}`, grid: { ...box, values }, ...common, ...more });
      if (!visible) module?.updateResult(id, { visible: false });
      return id;
    };
    const upTo = (value, unit, digits = 1) => `≤ ${formatNumber(value, { maximumFractionDigits: digits })} ${unit}`;
    add(t('Arrival time'), out.seconds, { ramp: 'viridis', unit: 's', info: t('Seconds until the mass arrives'), range: [0, Math.max(1, result.time)] });
    add(t('Greatest velocity'), out.speed, { ramp: 'viridis', unit: 'm/s', info: upTo(out.topSpeed, 'm/s'), range: [0, scaleTop(out.speed, 5)] });
    add(t('Deposit'), out.deposit, { ramp: 'debris', unit: 'm', info: upTo(out.topDeposit, 'm'), range: [0, top] });
    sim.layers.max = add(t('Greatest thickness'), out.thickness, { ramp: 'debris', unit: 'm', info: upTo(out.topThickness, 'm'), range: [0, top] }, true);
    sim.from = [built.release.top.x, built.release.top.y];
    sim.to = out.toe ? [out.toe.x, out.toe.y] : sim.from;
    state.report = buildSlideReport({
      name: base,
      out,
      built,
      box,
      last: frames.at(-1),
      series: frames.map(({ time, top: greatest, mean }) => ({ time, top: greatest, mean })),
      release: release.ring,
      swiss: release.work.epsg === 2056,
      mass: state.mass,
      density: MASSES[state.mass].density,
      bulking,
      threshold: state.threshold,
      result,
      base: [
        { label: t('Height model'), value: source.label },
        { label: t('Heights'), value: t('original cells of the input ({res}), without pyramid levels or averaging', { res: resText(native) }) },
        ...(Math.max(built.release.gap, built.gap) > GAP_SHARE ? [{ label: t('Gaps in the height model'), value: t('{release} of the release area, {perimeter} of the perimeter', { release: shareText(built.release.gap), perimeter: shareText(built.gap) }) }] : []),
        { label: t('Coordinate system'), value: crsText(box.epsg) },
        { label: t('Release area'), value: `${release.name ?? t('Polygon')}, ${t('drawn; thickness falls to 0 towards the edge')}` },
        { label: t('Type of mass'), value: t(MASS_NAMES[state.mass]) },
        { label: t('Friction (Voellmy)'), value: `µ ${formatNumber(mu)} · ξ ${formatNumber(xi)} m/s²` },
        { label: t('Loosening'), value: `${formatNumber(100 * bulking)} %` },
        { label: t('Perimeter of the simulation'), value: perimeter.name ?? t('Polygon') },
      ],
      run: [
        { label: t('Cell size'), value: `${resText(box.res)} · ${formatNumber(built.cells)} ${t('cells')}` },
        { label: t('Calculated'), value: `${formatNumber(result.steps)} ${t('time steps')} · ${formatNumber(seconds, { maximumFractionDigits: 0 })} s · ${engine === 'gpu' ? t('graphics card') : t('processor')}` },
      ],
    });
    sim.done = true;
    try {
      const toEllipsoid = await rasterHeights(box.epsg);
      // Ein langsames Netz hält die Animation nicht auf.
      let timer = null;
      const photo = await Promise.race([sim.photo, new Promise((resolve) => (timer = setTimeout(resolve, PHOTO_WAIT, null)))]);
      clearTimeout(timer);
      if (ctx.viewer?.scene)
        sim.scene = createScene({ scene: ctx.viewer.scene, box, inverse: (x, y) => sim.work.inverse(x, y), toEllipsoid, bed: sim.bed, scar: sim.scar, frames, volume: built.release.volume, ice: sim.ice, photo, onError: () => {
          state.message = { kind: 'warn', text: t('The 3D animation is not possible on this graphics card. The course of the thickness is shown as a layer instead.') };
          setTime(state.time);
        } });
    } catch (error) {
      console.warn('[Slide] 3D scene failed:', error);
    }
    sim.scene?.setDust?.(state.dust);
    // Lücken im Höhenmodell: im Abbruchgebiet fehlt Volumen, sonst zählt nur, ob Masse verloren ging.
    const gaps = built.release.gap > GAP_SHARE || (built.gap > GAP_SHARE && frames.at(-1).outflow > GAP_SHARE * built.release.volume);
    state.message = gaps
      ? { kind: 'warn', text: gapText(built) }
      : result.stopped
      ? { kind: 'warn', text: t('Stopped after {time} s: the results show the state up to then.', { time: formatNumber(result.time, { maximumFractionDigits: 0 }) }) }
      : { kind: 'ok', text: t('"Analysis-{name}" is listed under Temporary layers. "3D animation" plays the course on the globe, "Show report" opens figures and maps.', { name: base }) };
    if (!open) return;
    if (flat() || !sim.scene) state.reportOpen = true;
    else startAnimation();
  }

  // ── Animation ─────────────────────────────────────────────────────────────
  function dropScene() {
    state?.sim?.scene?.destroy();
    if (state?.sim) state.sim.scene = null;
  }
  /** Verlauf der Mächtigkeit als Layer (2D-Karte, während der Rechnung). */
  function showCourse(index) {
    const { sim } = state;
    const frame = sim?.frames[index];
    if (!frame) return;
    const module = layer();
    if (sim.shownFrame !== index) {
      sim.shownFrame = index;
      const values = frameThickness(frame, sim.box.width, sim.box.height, sim.wetFrom);
      if (!(sim.layers.course && module?.replaceValues(sim.layers.course, values)))
        sim.layers.course = ctx.addAnalysisResult({ kind: 'grid', name: `${t('Course of the thickness')} · ${sim.base}`, grid: { ...sim.box, values }, ...sim.common, ramp: 'debris', unit: 'm', info: t('Moved with the time slider of the tool'), range: [0, scaleTop(values, 2)] });
    }
    if (!module?.getResultById(sim.layers.course)?.visible) module?.updateResult(sim.layers.course, { visible: true });
    hideMax();
  }
  function hideMax() {
    const { layers } = state.sim;
    if (layers.max && layer()?.getResultById(layers.max)?.visible) layer().updateResult(layers.max, { visible: false });
  }
  function setTime(time) {
    const hidden = !state.sim?.scene?.shown;
    const { sim } = state;
    if (!sim?.done) return;
    state.time = clamp(time, 0, durationOf(sim), 0);
    if (sim.scene && !sim.scene.failed && !flat()) {
      const { course } = sim.layers;
      if (course && layer()?.getResultById(course)?.visible) layer().updateResult(course, { visible: false });
      hideMax();
      sim.scene.setTime(state.time);
      if (hidden) {
        sim.scene.show(true);
        present();
      }
      watchResults();
    } else {
      sim.scene?.show(false);
      let index = 0;
      while (index + 1 < sim.frames.length && sim.frames[index + 1].time <= state.time + 1e-6) index += 1;
      showCourse(index);
    }
  }
  const nextFrame = (run) => (globalThis.requestAnimationFrame ?? ((callback) => setTimeout(() => callback(performance.now()), 16)))(run);
  function stopPlayer() {
    if (!player) return;
    player = null;
    state.sim?.scene?.playing(false);
  }
  function play() {
    const { sim } = state;
    if (!sim?.done) return;
    if (player) {
      stopPlayer();
      present();
      return;
    }
    if (state.time >= durationOf(sim) - 0.01) setTime(0);
    const own = (player = { last: null, published: 0 });
    sim.scene?.playing(true);
    const tick = (now) => {
      if (player !== own) return;
      const passed = own.last === null ? 0 : Math.min(1, (now - own.last) / 1000);
      own.last = now;
      setTime(state.time + passed * state.speed);
      if (state.time >= durationOf(sim) - 1e-3) stopPlayer();
      if (!player || now - own.published > 250) {
        own.published = now;
        if (open) present();
      }
      if (player === own) nextFrame(tick);
    };
    nextFrame(tick);
    present();
  }
  /** Auf dem Globus schräg auf den Hang schauen und von vorne abspielen. */
  let launch = null;
  function startAnimation() {
    const { sim } = state;
    if (!sim?.done) return;
    if (flat()) ctx.map2d?.leave?.();
    stopPlayer();
    setTime(0);
    if (sim.scene && !sim.scene.failed) sim.scene.flyTo(ctx.viewer.camera, sim.from, sim.to);
    // Erst nach dem Anflug: sonst ist der Abbruch vorbei, bevor man ihn sieht.
    clearTimeout(launch);
    launch = setTimeout(() => open && state.sim === sim && !player && state.time === 0 && play(), 2300);
  }
  const courseShown = () => Boolean(state.sim?.layers.course && layer()?.getResultById(state.sim.layers.course)?.visible);
  /** Animation (Globus) und Verlauf (2D) aus der Karte nehmen; Abspielen zeigt sie wieder. */
  function removeAnimation() {
    clearTimeout(launch);
    stopPlayer();
    const { sim } = state;
    sim?.scene?.show(false);
    if (courseShown()) layer().updateResult(sim.layers.course, { visible: false });
    state.time = 0;
  }
  let unwatch = null;
  /** Werden die Ergebnisse im Contents Pane gelöscht, geht die Animation mit. */
  function watchResults() {
    const module = layer();
    if (unwatch || !module?.subscribe) return;
    unwatch = module.subscribe(() => {
      const ids = Object.values(state?.sim?.layers ?? {}).filter(Boolean);
      if (!state?.sim?.scene?.shown || !ids.length || ids.some((id) => module.getResultById(id))) return;
      removeAnimation();
      present();
    });
  }
  /** Das Werkzeug geht zu: statt der Animation die grösste Mächtigkeit. */
  function endAnimation() {
    stopPlayer();
    const { sim } = state;
    if (!sim?.done) return;
    const wasShown = sim.scene?.shown || layer()?.getResultById(sim.layers.course)?.visible;
    sim.scene?.show(false);
    if (!wasShown) return;
    if (layer()?.getResultById(sim.layers.course)) layer().updateResult(sim.layers.course, { visible: false });
    if (layer()?.getResultById(sim.layers.max)) layer().updateResult(sim.layers.max, { visible: true });
  }

  // ── Bericht ───────────────────────────────────────────────────────────────
  function copyCsv() {
    const { report } = state;
    const row = ({ label, value }) => `"${label}";"${value}"`;
    const lines = report.chart.series.map((entry) => [entry.time.toFixed(1), entry.top.toFixed(2), entry.mean.toFixed(2)].join(';'));
    const text = [...report.base.map(row), ...report.figures.flatMap((group) => group.rows.map(row)), '', 'sekunde;groesste_geschwindigkeit_ms;mittlere_geschwindigkeit_ms', ...lines].join('\n');
    void globalThis.navigator?.clipboard?.writeText?.(text).then(
      () => ctx.toast(t('Copied')),
      () => ctx.toast(t('Could not copy')),
    );
  }
  function exportPdf() {
    const { report } = state;
    ctx.requestExport({
      kind: 'files',
      title: report.title,
      baseName: report.title.replace(/[^\w.-]+/g, '_'),
      bbox: null,
      files: async () => [{ name: 'bergsturz.pdf', bytes: await simulationReportPdf(report), type: 'application/pdf' }],
    });
  }

  return {
    id: ID,
    present,
    refresh,
    get isOpen() {
      return open;
    },
    open() {
      state ||= freshState();
      open = true;
      present();
      void refresh();
    },
    close() {
      open = false;
      state.reportOpen = false;
      endAnimation();
      present();
    },
    field(id, value) {
      if (!open) return;
      if (id === 'time') {
        stopPlayer();
        setTime(Number(value));
        present();
        return;
      }
      if (id === 'speed') {
        state.speed = SPEEDS.includes(Number(value)) ? Number(value) : 1;
        present();
        return;
      }
      if (id === 'dust') {
        state.dust = Boolean(value);
        state.sim?.scene?.setDust(state.dust);
        present();
        return;
      }
      if (job) return;
      state.message = null;
      if (NUMBERS[id]) state[id] = clamp(Number(value), NUMBERS[id][0], NUMBERS[id][1], NUMBERS[id][2]);
      else if (id === 'volume') {
        const ring = releaseArea()?.ring;
        // Zwei Stellen genügen: die Dicke steht gerundet im Feld darüber.
        if (ring && Number(value) > 0) state.thickness = clamp(Number((Number(value) / ringArea(ring)).toPrecision(4)), NUMBERS.thickness[0], NUMBERS.thickness[1], state.thickness);
      } else if (id === 'source') {
        state.pickedId = value;
        state.raster.picked.source = value;
        state.resolution = 'auto';
      } else if (id === 'release') takeClip(ctx.annotations, ID, value, (next) => (state.releaseId = next), present);
      else if (id === 'perimeter') takeClip(ctx.annotations, PERIMETER, value, (next) => (state.perimeterId = next), present);
      else if (id === 'mass' && MASSES[value]) state.mass = value;
      else if (['resolution', 'engine'].includes(id)) state[id] = String(value);
      else if (['mu', 'xi', 'bulking'].includes(id)) state[id] = String(value).slice(0, 20);
      else if (id === 'name') state.name = String(value).slice(0, 80);
      present();
    },
    action(id) {
      if (id === 'compute') void compute();
      else if (id === 'cancel' && job) {
        if (job.worker) job.worker.postMessage({ type: 'stop' });
        else job.controller.abort();
        job.stopping = true;
        present();
      } else if (id === 'close') this.close();
      else if (id === 'play') play();
      else if (id === 'unshow' && state?.sim) {
        removeAnimation();
        present();
      } else if (id === 'view3d') {
        // Der Bericht läge über dem Globus.
        state.reportOpen = false;
        startAnimation();
        present();
      }
      else if ((id === 'report' || id === 'reportClose') && state) {
        if (id === 'report') stopPlayer();
        state.reportOpen = id === 'report';
        present();
      } else if (id === 'copy' && state?.report) copyCsv();
      else if (id === 'reportPdf' && state?.report) exportPdf();
    },
    destroy() {
      if (state) stopPlayer();
      clearTimeout(launch);
      unwatch?.();
      dropScene();
      job?.controller.abort();
      job?.worker?.terminate();
    },
  };
}
