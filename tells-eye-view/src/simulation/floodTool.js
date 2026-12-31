import * as Cesium from 'cesium';
import { formatDate, formatNumber, msg, t } from '../i18n/index.js';
import { inMosaic } from '../data/swissHeightMosaic.js';
import { createWaterGauges, stationsInside } from '../data/waterGauges.js';
import { claimPointer, releasePointer } from '../data/inputOwnership.js';
import { pickSurface } from '../geoprocessing/sketch.js';
import { alignGrid } from '../export/exportDialog.js';
import { readCopcBox } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { ANALYSIS_LAYER_ID, newResultGroup } from '../gisTools/analysisLayer.js';
import { clipField, takeClip, zoneOptions } from '../gisTools/clipAreas.js';
import { advanced, numberOrNull } from '../gisTools/environment.js';
import { cloudSources, createPointGridder, takeClouds } from '../gisTools/pointCloudTools.js';
import { fillGaps } from '../gisTools/pointFilter.js';
import { defaultSource, drawnAreas, loadSourceGrid, nativeResOf, pickResolution, refreshToolSources, resolutionChoices, rowMask, sourceAbout, nativeAnchor, toolArea } from '../gisTools/rasterSources.js';
import { crsText } from '../gisTools/rasterTools.js';
import { ROUGHNESS, buildFloodModel, floodResults, openCulvert, scaleTop } from './floodModel.js';
import { hydrograph, parseHydrograph } from './floodRun.js';
import { buildFloodReport } from './floodReport.js';
import { simulationReportPdf } from './simulationReport.js';
import { clockText, flowSeries } from './floodView.js';

/**
 * @file Ribbon ▸ Simulationen ▸ Hochwasser: Wasser aus Quellen
 * und/oder Regen fliesst über ein Höhenmodell innerhalb eines Perimeters.
 * Gerechnet wird mit den vollen zweidimensionalen Flachwassergleichungen
 * (shallowWater.js, shallowWaterGpu.js) in einem Worker. Ergebnisse unter
 * "Temporäre Layer": Verlauf der Wassertiefe (Zeitregler), grösste Tiefe,
 * grösste Geschwindigkeit, Intensität und Ankunftszeit; Kennzahlen, Diagramm
 * und Karten im Bericht (Pop-up und PDF, floodReport.js).
 *
 * Gerechnet wird auf den Quellhöhen: Jede Zelle trägt die Höhe der
 * Originalzelle in ihrer Mitte, nie einen Wert aus einer Pyramidenstufe.
 * Zufluss und Regen lassen sich aus aktuellen Messwerten übernehmen (BAFU,
 * MeteoSchweiz; data/waterGauges.js) und danach frei ändern.
 *
 * Schliessen beendet die Rechnung nicht; die Angaben bleiben für die Sitzung.
 * @module simulation/floodTool
 */

const ID = 'flood-sim';
/** Automatische Zellgrösse: etwa so viele Zellen. */
const AUTO_CELLS = 1_000_000;
export const MAX_FLOOD_CELLS = 16_000_000;
/** Zellen Rand um den Perimeter (Abfluss braucht das Gelände dahinter). */
const MARGIN = 2;
/** Speicher für die Zeitbilder (Byte). */
const FRAME_BYTES = 800e6;
/** Punktwolken: feinste automatische Zellgrösse (m) und höchstens gelesene Punkte. */
const CLOUD_RES = 0.5;
const MAX_POINTS = 40_000_000;
const PLAY_MS = 900;

const SURFACES = Object.freeze({
  mixed: msg('Mixed terrain'),
  concrete: msg('Asphalt, concrete'),
  settlement: msg('Settlement'),
  river: msg('River bed, gravel'),
  torrent: msg('Mountain stream, blocks'),
  meadow: msg('Meadow'),
  field: msg('Field, bushes'),
  forest: msg('Forest'),
});

const metres = (value, digits = 2) => `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;
const resText = (res) => `${formatNumber(res, { maximumFractionDigits: 3 })} m`;
const flowText = (litres) => `${formatNumber(litres / 1000, { maximumFractionDigits: 3 })} m³/s`;
const whenText = (time) => formatDate(new Date(time), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
/** Drei gültige Stellen genügen für Messwerte (l/s). */
const round3 = (value) => Number(value.toPrecision(3));
const clamp = (value, min, max, standard) => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : standard);

/** Zahlenfelder: [kleinster, grösster, Vorgabe]. */
const NUMBERS = Object.freeze({
  flow: [0.1, 20_000_000, 5000],
  inflowMinutes: [1, 14_400, 60],
  inflowPeak: [0, 100, 33],
  rain: [0.1, 1000, 60],
  rainMinutes: [1, 14_400, 60],
  rainPeak: [0, 100, 33],
  runoff: [1, 100, 100],
  infiltration: [0, 500, 0],
  duration: [1, 14_400, 90],
  culvertWidth: [0.5, 100, 3],
  threshold: [0.1, 50, 2],
  frames: [6, 240, 48],
  boost: [0.1, 100, 1],
});

const freshState = () => ({
  ...Object.fromEntries(Object.entries(NUMBERS).map(([id, [, , standard]]) => [id, standard])),
  raster: { sources: [], sourceId: null, picked: {}, loading: false },
  cloud: { clouds: [], cloudId: null, pickedCloud: null },
  cloudsLoading: false,
  pickedId: null,
  areaId: null,
  areaCount: -1,
  water: 'inflow',
  sources: [],
  inflowShape: 'constant',
  inflowPoints: '',
  rainShape: 'constant',
  rainPoints: '',
  surface: 'mixed',
  strickler: '',
  resolution: 'auto',
  edge: 'open',
  culverts: [],
  engine: 'auto',
  name: '',
  native: null,
  nativeKey: '',
  progress: null,
  message: null,
  /** Messstationen im Perimeter: {key, loading, failed, flow, rain}. */
  gauges: { key: '', loading: false, failed: false, flow: [], rain: [] },
  gaugeFlow: '',
  gaugeRain: '',
  /** Übernommener Messwert für den Regen: {value, text}. */
  rainMeasured: null,
  report: null,
  reportOpen: false,
  /** Letzte Simulation: Gitter, Zeitbilder und Ids der Ergebnisse. */
  sim: null,
  frame: 0,
});

/** Tiefen eines Zeitbilds (mm) in Metern; trocken = NaN. */
export function frameDepth(millimetres, wetFrom) {
  const least = Math.max(1, Math.round(wetFrom * 1000));
  const out = new Float32Array(millimetres.length);
  for (let i = 0; i < out.length; i += 1) out[i] = millimetres[i] >= least ? millimetres[i] / 1000 : Number.NaN;
  return out;
}

/** Das Rechengitter um den Perimeter, am Gitter des Eingangs, mit Rand. */
export function floodGrid(bbox, res, anchor) {
  const inner = alignGrid(bbox, res, anchor);
  return { originX: inner.originX - MARGIN * res, originY: inner.originY + MARGIN * res, width: inner.width + 2 * MARGIN, height: inner.height + 2 * MARGIN, res };
}

/** Ganglinie eines Eingangs ('inflow' | 'rain'); wirft bei einer falschen eigenen Ganglinie. */
export function hydrographOf(state, kind) {
  const shape = state[`${kind}Shape`];
  const points = shape === 'custom' ? parseHydrograph(state[`${kind}Points`]) : null;
  if (shape === 'custom' && !points) throw new Error(t('Own hydrograph: enter at least two pairs "minute:percent" in ascending order, e.g. 0:0; 20:100; 60:0.'));
  return hydrograph({ shape, duration: state[`${kind}Minutes`] * 60, peak: state[`${kind}Peak`] / 100, points: points ?? [] });
}

/** Regen als Rate bei Anteil 1 (m/s): die Intensität ist das Mittel über die Dauer. */
export const rainRateOf = ({ rain, rainShape, runoff }) => ((rain * (rainShape === 'triangle' ? 2 : 1)) / 3.6e6) * (runoff / 100);

export function createFloodTool(ctx, { createWorker = () => new Worker(new URL('./flood.worker.js', import.meta.url), { type: 'module' }), gauges = createWaterGauges({ fetchImpl: ctx.fetchImpl }) } = {}) {
  let state = null;
  let open = false;
  /** Laufende Rechnung: {controller, worker, stopping}. */
  let job = null;
  /** Punkt setzen in der Karte: 'source' | 'culvert' | null. */
  let picking = null;
  let firstPoint = null;
  let handler = null;
  let lease = null;
  let autoPick = null;
  let player = null;
  let shownMarks = '';

  const layer = () => ctx.dataManager?.layers?.get(ANALYSIS_LAYER_ID)?.module ?? null;
  const withInflow = () => state.water !== 'rain';
  const withRain = () => state.water !== 'inflow';

  /** Wählbare Höhenmodelle: Raster mit Höhen, dann Punktwolken. */
  function sourceList() {
    const rasters = state.raster.sources.filter((entry) => entry.heights || entry.kind === 'import').map((entry) => ({ ...entry, group: t('Raster') }));
    const clouds = state.cloud.clouds.map((cloud) => ({ id: cloud.id, label: cloud.label, kind: 'cloud', cloud, dataDate: cloud.dataDate ?? null, group: t('Point clouds') }));
    return [...rasters, ...clouds];
  }
  const selected = (list = sourceList()) => list.find((entry) => entry.id === state.pickedId) ?? defaultSource(list);
  const areaOf = (source) => (state.areaId ? toolArea(ctx, state.areaId, { work: source?.kind === 'cloud' ? source.cloud.frame.crs : null }) : null);
  const strickler = () => numberOrNull(state.strickler) ?? ROUGHNESS[state.surface];

  // ── Anzeige ───────────────────────────────────────────────────────────────
  function marks() {
    const next = open ? { points: withInflow() ? state.sources : [], lines: state.culverts, start: firstPoint } : { points: [], lines: [], start: null };
    const key = JSON.stringify(next);
    if (key === shownMarks) return;
    shownMarks = key;
    ctx.showFloodMarks?.(next);
  }

  function shapeFields(kind) {
    const shape = state[`${kind}Shape`];
    return [
      {
        id: `${kind}Shape`,
        type: 'select',
        label: kind === 'rain' ? t('Course of the rain') : t('Course of the inflow'),
        value: shape,
        options: [
          { value: 'constant', label: t('Constant') },
          { value: 'triangle', label: t('Rise and fall (flood wave)') },
          { value: 'custom', label: t('Own hydrograph') },
        ],
      },
      ...(shape === 'custom'
        ? [{ id: `${kind}Points`, type: 'text', lazy: true, label: t('Own hydrograph (minute:percent; …)'), value: state[`${kind}Points`], placeholder: '0:0; 20:100; 60:0', hint: t('100 % is the value entered above.') }]
        : []),
      ...(shape === 'triangle' ? [advanced({ id: `${kind}Peak`, type: 'number', label: kind === 'rain' ? t('Peak of the rain after (% of the duration)') : t('Peak of the inflow after (% of the duration)'), value: state[`${kind}Peak`], min: 0, max: 100, step: 1 }, NUMBERS[`${kind}Peak`][2])] : []),
    ];
  }

  // ── Messwerte ─────────────────────────────────────────────────────────────
  /** Auswahl einer Messstation; `kind`: 'flow' | 'rain'. */
  function gaugeField(kind) {
    const { loading, failed, key } = state.gauges;
    if (!key) return [];
    const list = state.gauges[kind];
    const id = kind === 'flow' ? 'gaugeFlow' : 'gaugeRain';
    const value = (entry) => (kind === 'flow' ? flowText(1000 * entry.flow) : `${formatNumber(entry.rain)} mm/h`);
    return [
      {
        id,
        type: 'select',
        label: kind === 'flow' ? t('Current discharge (FOEN stations)') : t('Current rain (MeteoSwiss)'),
        value: list.some((entry) => entry.id === state[id]) ? state[id] : '',
        options: [
          { value: '', label: loading && !list.length ? t('Loading measured values …') : list.length ? t('Own value (no measured value)') : t('No station in the perimeter') },
          ...list.map((entry) => ({ value: entry.id, label: `${stationName(entry)}: ${value(entry)} · ${whenText(entry.time)}` })),
        ],
        hover: 'show-station',
        hint: failed ? t('The measured values are not available at the moment.') : '',
      },
    ];
  }
  /** Die Station unter dem Zeiger im Dropdown blinkt in der Karte; das Radar gilt für den ganzen Perimeter. */
  function showStation(id) {
    const entry = id ? [...state.gauges.flow, ...state.gauges.rain].find((station) => station.id === id) : null;
    ctx.flashPoint?.(entry && entry.id !== 'radar' ? { lon: entry.lon, lat: entry.lat, label: stationName(entry) } : null);
    ctx.flashBox?.(entry?.id === 'radar' ? (areaOf(selected())?.wgs84 ?? null) : null);
  }
  const stationName = (entry) => (entry.id === 'radar' ? t('Rain radar') : [entry.water, entry.name].filter(Boolean).join(' – '));
  const measuredText = (measured) => t('Measured: {value}. You can change the value freely.', { value: measured.text });

  /** Faktor auf alle übernommenen Messwerte: "Was, wenn es mehr wäre?" */
  function boostField() {
    if (!((withInflow() && state.sources.some((source) => source.measured)) || (withRain() && state.rainMeasured?.value > 0))) return [];
    return [{ id: 'boost', type: 'number', label: t('Multiply the measured values by'), value: state.boost, min: 0.1, step: 0.5, hint: t('1 = as measured now; 2 = twice as much water.') }];
  }
  function applyBoost() {
    const scaled = (measured, [min, max]) => clamp(round3(measured.value * state.boost), min, max, min);
    for (const source of state.sources) if (source.measured) source.flow = scaled(source.measured, NUMBERS.flow);
    if (state.rainMeasured?.value > 0) state.rain = scaled(state.rainMeasured, NUMBERS.rain);
  }

  function takeFlow(id) {
    state.gaugeFlow = id;
    const station = state.gauges.flow.find((entry) => entry.id === id);
    if (!station) return;
    const measured = { value: 1000 * station.flow, text: `${flowText(1000 * station.flow)}, ${stationName(station)}, ${whenText(station.time)} (${t('FOEN')})` };
    const known = state.sources.find((source) => source.gauge === id);
    if (known) known.measured = measured;
    else state.sources.push({ lon: station.lon, lat: station.lat, flow: 0, gauge: id, measured });
    stopPicking();
    applyBoost();
  }

  function takeRain(id) {
    state.gaugeRain = id;
    const entry = state.gauges.rain.find((item) => item.id === id);
    if (!entry) {
      state.rainMeasured = null;
      return;
    }
    state.rainMeasured = { value: entry.rain, text: `${formatNumber(entry.rain)} mm/h, ${stationName(entry)}, ${whenText(entry.time)} (${t('MeteoSwiss')})` };
    applyBoost();
    state.message = entry.rain > 0 ? null : { kind: 'info', text: t('It is not raining there at the moment. The entered rain intensity stays; change it for your case.') };
  }

  /** Welche Stationen gelten: auch ein umgeformtes Polygon enthält andere. */
  const gaugeKey = (area) => `${state.areaId}|${state.water}|${area.ring}`;
  /** Stationen im Perimeter lesen; nur in der Schweiz. */
  async function updateGauges(area) {
    const key = gaugeKey(area);
    state.gauges = { ...state.gauges, key, loading: true, failed: false };
    const centre = [(area.wgs84[0] + area.wgs84[2]) / 2, (area.wgs84[1] + area.wgs84[3]) / 2];
    const next = { flow: [], rain: [] };
    let failed = false;
    const jobs = [];
    const fail = (error) => {
      console.warn('[Flood] measured values not available:', error);
      return null;
    };
    if (withInflow())
      jobs.push(gauges.discharge().catch(fail).then((all) => {
        if (all) next.flow = stationsInside(all, inPerimeter, centre);
        else failed = true;
      }));
    if (withRain()) {
      const box = area.work.epsg === 2056 ? area.bbox : null;
      jobs.push(Promise.all([box ? gauges.radar(box).catch(fail) : null, gauges.rain().catch(fail)]).then(([radar, all]) => {
        next.rain = [...(radar ? [radar] : []), ...stationsInside(all ?? [], inPerimeter, centre)];
        if (!radar && !all) failed = true;
      }));
    }
    await Promise.all(jobs);
    if (state.gauges.key !== key) return;
    state.gauges = { key, loading: false, failed, ...next };
    if (open) present();
  }

  function inflowFields() {
    const place = {
      action: { id: 'pick-source', icon: 'pin_drop', label: picking === 'source' ? t('Cancel placing') : state.sources.length ? t('Add another water source') : t('Set the water source in the map') },
      hint: picking === 'source' ? t('Click the position of the water source inside the polygon; Esc cancels.') : '',
    };
    const flows = state.sources.length
      ? state.sources.map((source, i) => ({ id: `flow:${i}`, type: 'number', label: t('Source {n}: discharge (l/s) = {flow}', { n: i + 1, flow: flowText(source.flow) }), value: source.flow, min: NUMBERS.flow[0], step: 100, hint: source.measured ? measuredText(source.measured) : '' }))
      : [{ id: 'flow', type: 'number', label: t('Discharge (l/s) = {flow}', { flow: flowText(state.flow) }), value: state.flow, min: NUMBERS.flow[0], step: 100, hint: '' }];
    Object.assign(flows.at(-1), { action: place.action, hint: place.hint || flows.at(-1).hint });
    return [
      ...gaugeField('flow'),
      ...flows,
      ...(state.inflowShape === 'custom' ? [] : [{ id: 'inflowMinutes', type: 'number', label: t('Duration of the inflow (min)'), value: state.inflowMinutes, min: 1, step: 5 }]),
      ...shapeFields('inflow'),
    ];
  }

  function rainFields() {
    return [
      ...gaugeField('rain'),
      {
        id: 'rain',
        type: 'number',
        label: t('Rain intensity (mm/h)'),
        value: state.rain,
        min: 0.1,
        step: 5,
        hint: state.rainMeasured ? measuredText(state.rainMeasured) : state.rainShape === 'custom' ? '' : t('Mean over the duration: {sum} mm in total. Values for your place: MeteoSwiss, extreme value analyses.', { sum: formatNumber((state.rain * state.rainMinutes) / 60, { maximumFractionDigits: 1 }) }),
      },
      ...(state.rainShape === 'custom' ? [] : [{ id: 'rainMinutes', type: 'number', label: t('Duration of the rain (min)'), value: state.rainMinutes, min: 1, step: 5 }]),
      ...shapeFields('rain'),
      { id: 'runoff', type: 'number', label: t('Share of the rain that runs off (%)'), value: state.runoff, min: 1, max: 100, step: 5, hint: t('100 % = sealed or saturated ground (unfavourable case).') },
    ];
  }

  function resolutionField(source, area) {
    const native = source && state.native?.id === source.id ? state.native.res : null;
    if (!native) return [];
    const size = (res) => (area ? ((area.bbox[2] - area.bbox[0]) * (area.bbox[3] - area.bbox[1])) / (res * res) : 0);
    const auto = autoResolution(source, area);
    return [
      {
        id: 'resolution',
        type: 'select',
        label: t('Cell size'),
        value: state.resolution,
        options: [
          { value: 'auto', label: t('Automatic ({res})', { res: resText(auto) }) },
          ...resolutionChoices(native).map((res, i) => ({ value: String(res), label: i || source.kind === 'cloud' ? resText(res) : t('Input ({res})', { res: resText(res) }), disabled: size(res) > MAX_FLOOD_CELLS })),
        ],
        hint: t('Every cell carries an original height, never an averaged one. Smaller cells show narrow passages better, but half the size takes about eight times as long.'),
      },
    ];
  }
  function autoResolution(source, area) {
    const native = source && state.native?.id === source.id ? state.native.res : CLOUD_RES;
    return area ? (pickResolution(area.bbox, native, AUTO_CELLS) ?? native) : native;
  }

  function timeField() {
    const { sim } = state;
    if (!sim || sim.frames.length < 2) return [];
    const frame = sim.frames[state.frame] ?? sim.frames.at(-1);
    return [
      {
        id: 'frame',
        type: 'range',
        label: t('Time (h:min)'),
        value: state.frame,
        min: 0,
        max: sim.frames.length - 1,
        step: 1,
        output: clockText(frame.time),
        action: { id: 'play', icon: player ? 'pause' : 'play_arrow', label: player ? t('Pause') : t('Play the course') },
      },
    ];
  }

  function listView() {
    const items = [
      ...(withInflow() ? state.sources : []).map(({ lon, lat, flow }, i) => ({ id: `s${i}`, title: `${t('Source {n}', { n: i + 1 })} · ${formatNumber(flow)} l/s`, subtitle: placeText(lon, lat), buttons: [{ id: 'remove', icon: 'delete', label: t('Remove'), disabled: Boolean(job) }] })),
      ...state.culverts.map(({ path, width }, i) => ({ id: `c${i}`, title: `${t('Culvert {n}', { n: i + 1 })} · ${formatNumber(width)} m`, subtitle: path.map(([lon, lat]) => placeText(lon, lat)).join(' → '), buttons: [{ id: 'remove', icon: 'delete', label: t('Remove'), disabled: Boolean(job) }] })),
    ];
    return items.length ? { title: t('Water sources and culverts'), empty: '', items } : null;
  }
  function placeText(lon, lat) {
    const area = toolArea(ctx, state.areaId || 'view');
    const crs = area?.work;
    if (!crs) return `${lat.toFixed(5)}° / ${lon.toFixed(5)}°`;
    const [x, y] = crs.forward(lon, lat);
    return `E ${formatNumber(Math.round(x))} · N ${formatNumber(Math.round(y))}`;
  }

  function present() {
    if (!open) {
      ctx.annotations?.release?.(ID);
      if (state) marks();
      ctx.publish(ID, { open: false, icon: 'flood', startLabel: job ? t('Show the running simulation') : t('New simulation') });
      return;
    }
    const areas = drawnAreas(ctx.annotations?.list?.() || []);
    // Ein neues Polygon (auch eben hier gezeichnet) wird gleich gewählt.
    if (!job && areas.length > state.areaCount && state.areaCount >= 0) state.areaId = areas.at(-1).id;
    state.areaCount = areas.length;
    if (!areas.some((area) => area.id === state.areaId)) state.areaId = areas.at(-1)?.id ?? null;
    const list = sourceList();
    const source = selected(list);
    const area = areaOf(source);
    if (source && state.nativeKey !== source.id) void updateNative(source);
    if (!job && area?.wgs84 && inMosaic((area.wgs84[0] + area.wgs84[2]) / 2, (area.wgs84[1] + area.wgs84[3]) / 2)) {
      if (state.gauges.key !== gaugeKey(area)) void updateGauges(area);
    } else if (!job) state.gauges = { key: '', loading: false, failed: false, flow: [], rain: [] };
    const loading = state.raster.loading || state.cloudsLoading;
    const missing = !source ? '' : !state.areaId ? t('Next: choose or draw the polygon.') : withInflow() && !state.sources.length ? t('Next: set the water source in the map.') : '';
    ctx.publish(ID, {
      open: true,
      picking: Boolean(picking),
      note: t('Calculates how water spreads over a height model: depth, velocity, intensity and arrival time inside a polygon. An estimate without calibration, not an official hazard map.'),
      fields: [
        {
          id: 'source',
          type: 'select',
          pick: true,
          label: t('Height model'),
          value: source?.id ?? null,
          options: list.map((entry) => ({ value: entry.id, label: entry.label, group: entry.group })),
          hint: loading && !list.length ? t('Looking for height models in the map view …') : !list.length ? t('No height raster or point cloud in this view. Import one or move the map to a special flight (Switzerland › swisstopo).') : '',
        },
        clipField(ctx.annotations, { owner: ID, value: state.areaId, label: t('Perimeter of the simulation (polygon)'), ...zoneOptions(areas.length > 0), hint: areas.length ? '' : t('The water starts, flows and ends inside this polygon.') }),
        {
          id: 'water',
          type: 'segmented',
          label: t('Where the water comes from'),
          value: state.water,
          options: [
            { value: 'inflow', label: t('Water source at a position') },
            { value: 'rain', label: t('Rain on the whole perimeter') },
            { value: 'both', label: t('Water source and rain') },
          ],
        },
        ...(withInflow() ? inflowFields() : []),
        ...(withRain() ? rainFields() : []),
        ...boostField(),
        { id: 'duration', type: 'number', label: t('Simulated time (min)'), value: state.duration, min: 1, step: 10, hint: t('Longer than the inflow or rain, so that the water can run off.') },
        {
          id: 'surface',
          type: 'select',
          label: t('Surface (roughness)'),
          value: state.surface,
          options: Object.entries(SURFACES).map(([value, label]) => ({ value, label: `${t(label)} (kSt ${ROUGHNESS[value]})` })),
        },
        ...resolutionField(source, area),
        { id: 'name', type: 'text', label: t('Output name (temporary layers)'), value: state.name, placeholder: t('Flood') },
        // Erweitert (Abschnitt "Erweiterte Einstellungen").
        advanced({ id: 'strickler', type: 'text', lazy: true, label: t('Own roughness kSt (m^⅓/s)'), value: state.strickler, placeholder: t('as chosen above') }, ''),
        advanced({ id: 'infiltration', type: 'number', label: t('Infiltration into the ground (mm/h)'), value: state.infiltration, min: 0, step: 1 }, NUMBERS.infiltration[2]),
        advanced(
          {
            id: 'edge',
            type: 'segmented',
            label: t('Edge of the perimeter'),
            value: state.edge,
            options: [
              { value: 'open', label: t('Open: water flows out') },
              { value: 'closed', label: t('Closed: water is held back like by a wall') },
            ],
          },
          'open',
        ),
        advanced(
          {
            id: 'culvertWidth',
            type: 'number',
            label: t('Culverts and bridges: width of the opening (m)'),
            value: state.culvertWidth,
            min: 0.5,
            step: 0.5,
            action: { id: 'pick-culvert', icon: 'pin_drop', label: picking === 'culvert' ? t('Cancel placing') : t('Open a culvert or bridge') },
            hint: picking === 'culvert' ? (firstPoint ? t('Now click the end on the other side; Esc cancels.') : t('Click the stream bed in front of the obstacle; Esc cancels.')) : t('A surface model contains bridges as dams. Two clicks (before and behind) lower the model to the stream bed.'),
          },
          NUMBERS.culvertWidth[2],
        ),
        advanced({ id: 'threshold', type: 'number', label: t('Counts as flooded from a depth of (cm)'), value: state.threshold, min: 0.1, step: 0.5 }, NUMBERS.threshold[2]),
        advanced({ id: 'frames', type: 'number', label: t('Number of time images'), value: state.frames, min: 6, max: 240, step: 6 }, NUMBERS.frames[2]),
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
        ...timeField(),
      ],
      busy: Boolean(job),
      progress: state.progress,
      message: state.message ?? (missing && !job ? { kind: 'info', text: missing } : null),
      report: state.reportOpen ? state.report : null,
      actions: [
        { id: 'close', label: t('Close') },
        ...(courseShown() ? [{ id: 'unshow', label: t('Remove animation'), icon: 'visibility_off', title: t('Takes the animation out of the map view. The results stay in the contents pane; "Play the course" shows it again.') }] : []),
        ...(state.report ? [{ id: 'report', label: t('Show report'), icon: 'query_stats' }] : []),
        ...(job ? [{ id: 'cancel', label: t('Stop'), disabled: job.stopping }] : []),
        { id: 'compute', label: t('Start simulation'), primary: true, disabled: Boolean(job) || !source || Boolean(missing) },
      ],
      list: listView(),
    });
    marks();
  }

  // ── Quellen ───────────────────────────────────────────────────────────────
  async function updateNative(source) {
    state.nativeKey = source.id;
    let res = null;
    try {
      res = source.kind === 'cloud' ? CLOUD_RES : await nativeResOf(ctx, source);
    } catch (error) {
      console.warn('[Flood] cell size of the input unknown:', error);
    }
    if (state.nativeKey !== source.id) return;
    state.native = res ? { id: source.id, res } : null;
    if (open) present();
  }

  async function refreshClouds() {
    const token = (state.cloudToken = {});
    state.cloudsLoading = true;
    try {
      const clouds = await cloudSources(ctx, {
        onImports: (own) => {
          takeClouds(state.cloud, [...own, ...state.cloud.clouds.filter((cloud) => !cloud.id.startsWith('import:') && !cloud.outside)]);
          if (open) present();
        },
      });
      if (state.cloudToken === token) takeClouds(state.cloud, clouds);
    } finally {
      if (state.cloudToken === token) state.cloudsLoading = false;
      if (open) present();
    }
  }
  const refresh = () => {
    // Während der Rechnung bleibt die Liste stehen.
    if (!open || job) return undefined;
    return Promise.all([refreshToolSources(ctx, () => (open ? state.raster : null), () => open && present()), refreshClouds()]);
  };

  // ── Punkte setzen ─────────────────────────────────────────────────────────
  const onKey = (event) => {
    if (event.key === 'Escape') stopPicking(true);
  };
  function startPicking(kind) {
    stopPicking();
    if (!open || job) return;
    lease = claimPointer(ID, { onYield: () => stopPicking(true) });
    if (!lease) {
      state.message = { kind: 'warn', text: t('Another tool is using the pointer: finish it first.') };
      present();
      return;
    }
    picking = kind;
    state.message = null;
    if (ctx.viewer?.scene?.canvas) {
      handler = new Cesium.ScreenSpaceEventHandler(ctx.viewer.scene.canvas);
      handler.setInputAction((event) => {
        if (ctx.map2d?.active) return;
        const hit = pickSurface(ctx.viewer, event.position);
        if (!hit) return;
        const at = Cesium.Cartographic.fromCartesian(hit);
        pickAt({ lon: Cesium.Math.toDegrees(at.longitude), lat: Cesium.Math.toDegrees(at.latitude) });
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    }
    globalThis.document?.body?.classList.add('gev-probing');
    globalThis.addEventListener?.('keydown', onKey);
    present();
  }
  function stopPicking(show = false) {
    clearTimeout(autoPick);
    handler?.destroy();
    handler = null;
    releasePointer(lease);
    lease = null;
    if (picking) globalThis.document?.body?.classList.remove('gev-probing');
    picking = null;
    firstPoint = null;
    globalThis.removeEventListener?.('keydown', onKey);
    if (show && open) present();
  }
  /** Ob der Punkt (Grad) im gewählten Polygon liegt; ohne Polygon immer. */
  function inPerimeter(lon, lat) {
    const area = drawnAreas(ctx.annotations?.list?.() || [], undefined, (x, y) => [x, y]).find((entry) => entry.id === state.areaId);
    return !area || rowMask(area.ring, lat)(lon);
  }
  function pickAt({ lon, lat }) {
    if (!picking || !Number.isFinite(lon) || !Number.isFinite(lat)) return;
    if (picking === 'source') {
      if (!inPerimeter(lon, lat)) state.message = { kind: 'warn', text: t('This position is outside the polygon.') };
      else {
        const first = !state.sources.length;
        state.sources.push({ lon, lat, flow: state.sources.at(-1)?.flow ?? state.flow });
        state.message = null;
        stopPicking();
      }
    } else if (!firstPoint) firstPoint = [lon, lat];
    else {
      state.culverts.push({ path: [firstPoint, [lon, lat]], width: state.culvertWidth });
      stopPicking();
    }
    present();
  }

  // ── Höhenmodell ───────────────────────────────────────────────────────────
  async function loadTerrain(source, area, res, signal) {
    const onProgress = (value) => {
      state.progress = 0.99 * Math.min(1, value);
      present();
    };
    const box = floodGrid(area.bbox, res, source.kind === 'cloud' ? undefined : await nativeAnchor(ctx, source, area.work, res));
    if (box.width * box.height > MAX_FLOOD_CELLS)
      throw new Error(t('{n} million cells are too many (at most {max} million): choose a larger cell size or a smaller polygon.', { n: formatNumber((box.width * box.height) / 1e6, { maximumFractionDigits: 1 }), max: formatNumber(MAX_FLOOD_CELLS / 1e6) }));
    if (source.kind !== 'cloud') return { grid: await loadSourceGrid(ctx, source, area, { grid: box, native: true, signal, onProgress }), about: [] };
    // Punktwolke: höchster Punkt je Zelle aus Boden, Gebäuden und Wasser; ohne Klassen aus allen Punkten.
    const classed = createPointGridder(box, 'max', (c) => c === 2 || c === 6 || c === 9);
    const all = createPointGridder(box, 'max', (c) => c !== 7 && c !== 18);
    const read = await readCopcBox(source.cloud.href, [box.originX, box.originY - box.height * res, box.originX + box.width * res, box.originY], {
      spacing: res / 2,
      maxPoints: MAX_POINTS,
      thin: true,
      signal,
      fetchImpl: ctx.fetchImpl,
      onPoints: (...points) => {
        classed.add(...points);
        all.add(...points);
      },
      onProgress: (done, total) => onProgress(done / Math.max(1, total)),
    });
    const ground = classed.finish();
    const every = all.finish();
    // Ohne brauchbare Klassierung (weniger als 5 % der Punkte) zählen alle Punkte.
    const useClasses = ground.used >= 0.05 * every.used;
    const { grid, used } = useClasses ? ground : every;
    if (!used) throw new Error(t('No points of these classes in this area.'));
    let filled = 0;
    for (let pass = 0; pass < 12; pass += 1) {
      const now = fillGaps(grid, 3);
      filled += now;
      if (!now) break;
    }
    return {
      grid,
      about: [
        { label: t('Points used'), value: `${formatNumber(used)} · ${useClasses ? t('ground, buildings, water') : t('all without noise (not classified)')}` },
        ...(read.thinned ? [{ label: t('Thinned'), value: t('point spacing ≈ {spacing}', { spacing: metres(read.spacing) }) }] : []),
        ...(filled ? [{ label: t('Cells without points'), value: t('{n} filled from neighbours', { n: formatNumber(filled) }) }] : []),
      ],
    };
  }

  // ── Rechnung ──────────────────────────────────────────────────────────────
  async function compute() {
    const source = selected();
    const area = areaOf(source);
    if (!source || !area?.ring || job) return;
    stopPicking();
    stopPlayer();
    const controller = new AbortController();
    const own = (job = { controller, worker: null, stopping: false });
    state.report = null;
    state.reportOpen = false;
    // Die vorige Simulation läge sonst sichtbar unter der neuen.
    for (const id of Object.values(state.sim?.layers ?? {})) if (layer()?.getResultById(id)?.visible) layer().updateResult(id, { visible: false });
    state.sim = null;
    state.frame = 0;
    state.progress = 0;
    state.message = { kind: 'info', text: t('Reading the height model …') };
    present();
    try {
      const inflow = withInflow() ? hydrographOf(state, 'inflow') : [];
      const rain = withRain() ? hydrographOf(state, 'rain') : [];
      const kSt = strickler();
      if (!(kSt >= 2 && kSt <= 150)) throw new Error(t('Roughness kSt: enter a value between 2 and 150.'));
      const res = state.resolution === 'auto' ? autoResolution(source, area) : Number(state.resolution);
      const { grid, about } = await loadTerrain(source, area, res, controller.signal);
      if (controller.signal.aborted) return;
      const flat = ([lon, lat]) => area.work.forward(lon, lat).slice(0, 2);
      const lowered = state.culverts.map(({ path, width }) => openCulvert(grid, path.map(flat), width));
      const sources = (withInflow() ? state.sources : []).map(({ lon, lat, flow }) => {
        const [x, y] = flat([lon, lat]);
        return { x, y, flow: flow / 1000 };
      });
      const wetFrom = state.threshold / 100;
      const built = buildFloodModel({ grid, ring: area.ring, closed: state.edge === 'closed', strickler: kSt, wetFrom, sources });
      if (!built.cells) throw new Error(t('The height model has no data inside this polygon.'));
      const dry = built.spots.indexOf(0);
      if (dry >= 0) throw new Error(t('Source {n} lies outside the polygon or on a cell without height.', { n: dry + 1 }));
      const frames = Math.max(6, Math.min(state.frames, Math.floor(FRAME_BYTES / (2 * grid.width * grid.height))));
      const run = {
        res,
        duration: state.duration * 60,
        frames,
        inflow,
        discharge: sources.reduce((sum, entry) => sum + entry.flow, 0),
        rain,
        rainRate: withRain() ? rainRateOf(state) : 0,
        area: built.area,
        infiltration: state.infiltration / 3.6e6,
      };
      const { values, ...box } = grid;
      const base = state.name.trim() || `${t('Flood')} ${waterText()}`;
      state.sim = {
        box: { ...box, epsg: area.work.epsg },
        wetFrom,
        frames: [],
        layers: {},
        done: false,
        base,
        common: { group: newResultGroup(base), source: source.label, dataDate: source.dataDate ?? null, origin: source.kind === 'cloud' ? source.cloud.about : sourceAbout(source), method: methodText({ kSt, res, wetFrom }) },
      };
      state.progress = 0;
      state.message = { kind: 'info', text: t('Calculating the flood …') };
      present();
      const started = performance.now();
      const { result, engine } = await runWorker(own, built.model, run, started);
      if (own.controller.signal.aborted) return;
      finish({ result, engine, run, built, about, lowered, source, area, kSt, seconds: (performance.now() - started) / 1000 });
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

  function runWorker(own, model, run, started) {
    return new Promise((resolve, reject) => {
      const worker = createWorker();
      own.worker = worker;
      let engine = '';
      own.controller.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      worker.onerror = (event) => reject(new Error(event.message || t('The calculation could not be started.')));
      worker.onmessage = ({ data }) => {
        if (data.type === 'engine') engine = data.engine;
        else if (data.type === 'progress') {
          const share = data.time / run.duration;
          state.progress = share;
          const rest = share > 0.02 ? ((performance.now() - started) / 1000 / share) * (1 - share) : null;
          state.message = {
            kind: engine === 'cpu' && state.engine === 'auto' ? 'warn' : 'info',
            text: [
              t('Simulated: {time} of {end} h', { time: clockText(data.time), end: clockText(run.duration) }),
              rest === null ? '' : rest < 90 ? t('about {n} s left', { n: Math.ceil(rest) }) : t('about {n} min left', { n: Math.ceil(rest / 60) }),
              engine === 'cpu' && state.engine === 'auto' ? t('no graphics card available: the processor is much slower') : '',
            ].filter(Boolean).join(' · '),
          };
          if (open) present();
        } else if (data.type === 'frame') {
          const { type: _type, ...frame } = data;
          state.sim.frames.push(frame);
          showFrame(state.sim.frames.length - 1);
        } else if (data.type === 'done') resolve({ result: data, engine });
        else if (data.type === 'error') reject(Object.assign(new Error(data.message), { code: data.code }));
      };
      worker.postMessage({ type: 'start', model, run, engine: state.engine }, [model.z.buffer, model.kind.buffer, model.source.buffer]);
    });
  }

  const waterText = () => [withInflow() ? flowText(state.sources.reduce((sum, entry) => sum + entry.flow, 0)) : '', withRain() ? `${formatNumber(state.rain)} mm/h` : ''].filter(Boolean).join(' + ');

  const course = (kind) => {
    const shape = { constant: t('Constant'), triangle: t('Rise and fall (flood wave)'), custom: t('Own hydrograph') };
    return state[`${kind}Shape`] === 'custom' ? `${shape.custom} ${state[`${kind}Points`]}` : `${shape[state[`${kind}Shape`]]}, ${state[`${kind}Minutes`]} min`;
  };
  const measuredNote = (measured) => (measured ? ` (${t('measured')}: ${measured.text})` : '');
  const inflowText = () => `${state.sources.map(({ lon, lat, flow, measured }) => `${flowText(flow)}, ${placeText(lon, lat)}${measuredNote(measured)}`).join('; ')}; ${course('inflow')}`;
  const rainText = () => `${formatNumber(state.rain)} mm/h${measuredNote(state.rainMeasured)}; ${course('rain')}; ${t('runoff share')} ${state.runoff} %`;

  /** Rechenweg für die Metadaten der Exporte. */
  function methodText({ kSt, res, wetFrom }) {
    return [
      t('Two-dimensional shallow water equations, explicit finite volumes (HLL flux, Toro 2001; hydrostatic reconstruction, Chen & Noelle 2017), friction after Manning-Strickler. Estimate without calibration, not an official hazard map.'),
      withInflow() ? `${t('Inflow')}: ${inflowText()}` : '',
      withRain() ? `${t('Rain')}: ${rainText()}` : '',
      t('Heights: original cells of the input, without pyramid levels or averaging'),
      `${t('Simulated time (min)')}: ${state.duration}`,
      `kSt ${formatNumber(kSt)} m^⅓/s`,
      `${t('Cell size')} ${resText(res)}`,
      state.infiltration ? `${t('Infiltration into the ground (mm/h)')}: ${state.infiltration}` : '',
      `${t('Edge of the perimeter')}: ${state.edge === 'closed' ? t('closed') : t('open')}`,
      state.culverts.length ? `${t('Opened culverts')}: ${state.culverts.length}` : '',
      `${t('Counts as flooded from a depth of (cm)')}: ${formatNumber(wetFrom * 100)}`,
    ].filter(Boolean).join('; ');
  }

  function finish({ result, engine, run, built, about, lowered, source, area, kSt, seconds }) {
    const { sim } = state;
    const { box, frames, common, base } = sim;
    const last = frames.at(-1);
    const out = floodResults(result, box.res);
    sim.done = true;
    if (!out.flooded) {
      state.message = { kind: 'warn', text: t('No cell became deeper than {depth} cm.', { depth: formatNumber(state.threshold) }) };
      return;
    }
    const top = scaleTop(out.depth);
    const module = layer();
    if (sim.layers.course) module?.updateResult(sim.layers.course, { range: [0, top], visible: false });
    const add = (name, values, more, visible = false) => {
      const id = ctx.addAnalysisResult({ kind: 'grid', name: `${name} · ${base}`, grid: { ...box, values }, ...common, ...more });
      if (!visible) module?.updateResult(id, { visible: false });
      return id;
    };
    add(t('Arrival time'), out.minutes, { ramp: 'viridis', unit: 'min', info: t('Minutes until the water arrives'), range: [0, result.time / 60] });
    add(t('Intensity'), out.intensity, { ramp: 'intensity', unit: t('(1 low, 2 medium, 3 high)'), info: t('Low, medium, high: limits 0.5 and 2 for depth (m) and depth × velocity (m²/s), BWW/BRP/BUWAL 1997'), range: [1, 3] });
    add(t('Greatest velocity'), out.speed, { ramp: 'viridis', unit: 'm/s', info: `≤ ${formatNumber(out.topSpeed, { maximumFractionDigits: 1 })} m/s`, range: [0, scaleTop(out.speed)] });
    sim.layers.max = add(t('Greatest depth'), out.depth, { ramp: 'water', unit: 'm', info: `≤ ${metres(out.topDepth)}`, range: [0, top] }, true);
    const error = last.inflow > 0 ? (100 * (last.inflow - last.stored - last.outflow - last.infiltrated)) / last.inflow : 0;
    const native = state.native?.id === source.id && source.kind !== 'cloud' ? state.native.res : null;
    state.report = buildFloodReport({
      name: base,
      areaName: area.name ?? t('Polygon'),
      area: built.area,
      water: waterText(),
      out,
      last,
      box,
      polygon: area.work.epsg === 2056 ? area.ring : null,
      time: result.time,
      threshold: state.threshold,
      error,
      series: flowSeries(frames),
      closed: state.edge === 'closed',
      measured: Boolean((withInflow() && state.sources.some((entry) => entry.measured)) || (withRain() && state.rainMeasured)),
      base: [
        { label: t('Height model'), value: source.label },
        ...about,
        { label: t('Heights'), value: source.kind === 'cloud' ? t('highest measured point per cell') : native ? t('original cells of the input ({res}), without pyramid levels or averaging', { res: resText(native) }) : t('original cells of the input, without pyramid levels or averaging') },
        { label: t('Coordinate system'), value: source.kind === 'cloud' ? `${source.cloud.frame.label}${source.cloud.frame.heights ? ` · ${source.cloud.frame.heights}` : ''}` : crsText(box.epsg) },
        { label: t('Perimeter of the simulation (polygon)'), value: area.name ?? t('Polygon') },
        ...(withInflow() ? [{ label: t('Water source'), value: inflowText() }] : []),
        ...(withRain() ? [{ label: t('Rain'), value: rainText() }] : []),
        { label: t('Simulated time (h:min)'), value: clockText(result.time) },
        { label: t('Surface (roughness)'), value: `kSt ${formatNumber(kSt)} m^⅓/s${numberOrNull(state.strickler) ? '' : ` (${t(SURFACES[state.surface])})`}` },
        ...(state.infiltration ? [{ label: t('Infiltration into the ground (mm/h)'), value: formatNumber(state.infiltration) }] : []),
        { label: t('Edge of the perimeter'), value: state.edge === 'closed' ? t('closed') : t('open') },
        ...(lowered.length ? [{ label: t('Opened culverts'), value: lowered.map((n) => t('{n} cells lowered', { n: formatNumber(n) })).join(', ') }] : []),
      ],
      run: [
        { label: t('Cell size'), value: `${resText(box.res)} · ${formatNumber(built.cells)} ${t('cells')}` },
        ...(built.holes ? [{ label: t('Cells without height'), value: `${formatNumber(built.holes)} · ${t('act like a wall')}` }] : []),
        { label: t('Calculated'), value: `${formatNumber(result.steps)} ${t('time steps')} · ${formatNumber(seconds, { maximumFractionDigits: 0 })} s · ${engine === 'gpu' ? t('graphics card') : t('processor')}` },
        ...(run.frames < state.frames ? [{ label: t('Number of time images'), value: `${run.frames} (${t('limited by memory')})` }] : []),
      ],
    });
    state.reportOpen = open;
    state.message = result.stopped
      ? { kind: 'warn', text: t('Stopped after {time} h: the results show the state up to then.', { time: clockText(result.time) }) }
      : { kind: 'ok', text: t('"Analysis-{name}" is listed under Temporary layers: greatest depth is shown, the other results are switched off.', { name: base }) };
  }

  // ── Zeitbilder ────────────────────────────────────────────────────────────
  function showFrame(index) {
    const { sim } = state;
    const frame = sim?.frames[index];
    if (!frame) return;
    state.frame = index;
    const values = frameDepth(frame.depth, sim.wetFrom);
    const module = layer();
    if (sim.layers.course && module?.replaceValues(sim.layers.course, values)) {
      if (!module.getResultById(sim.layers.course)?.visible) module.updateResult(sim.layers.course, { visible: true });
    } else sim.layers.course = ctx.addAnalysisResult({ kind: 'grid', name: `${t('Course of the depth')} · ${sim.base}`, grid: { ...sim.box, values }, ...sim.common, ramp: 'water', unit: 'm', info: t('Moved with the time slider of the tool'), range: module?.getResultById(sim.layers.max)?.range ?? [0, 1] });
    if (module?.getResultById(sim.layers.max)?.visible) module.updateResult(sim.layers.max, { visible: false });
    if (open) present();
  }
  const courseShown = () => Boolean(state.sim?.layers.course && layer()?.getResultById(state.sim.layers.course)?.visible);
  function stopPlayer() {
    clearTimeout(player);
    player = null;
  }
  function play() {
    const count = state.sim?.frames.length ?? 0;
    if (player || !count) {
      stopPlayer();
      present();
      return;
    }
    let next = state.frame >= count - 1 ? 0 : state.frame + 1;
    const tick = () => {
      player = next < count - 1 ? setTimeout(tick, PLAY_MS) : null;
      showFrame(next);
      next += 1;
    };
    tick();
  }

  /** Tabellen des Berichts und die Zeitreihe in die Zwischenablage. */
  function copyCsv() {
    const { report } = state;
    const row = ({ label, value }) => `"${label}";"${value}"`;
    const lines = report.chart.series.map((entry) => [(entry.time / 60).toFixed(2), entry.inflow.toFixed(3), entry.outflow.toFixed(3), entry.stored.toFixed(1)].join(';'));
    const text = [...report.base.map(row), ...report.figures.flatMap((group) => group.rows.map(row)), '', 'minute;zufluss_m3s;abfluss_m3s;wasser_im_perimeter_m3', ...lines].join('\n');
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
      files: async () => [{ name: 'hochwasser.pdf', bytes: await simulationReportPdf(report), type: 'application/pdf' }],
    });
  }

  function setArea(id) {
    state.areaId = id;
    // Danach fehlt meist nur die Quelle: gleich setzen lassen (nach dem Doppelklick des Zeichnens).
    clearTimeout(autoPick);
    if (withInflow() && !state.sources.length) autoPick = setTimeout(() => open && !job && !picking && startPicking('source'), 450);
  }

  return {
    id: ID,
    present,
    refresh,
    pickAt,
    get picking() {
      return Boolean(picking);
    },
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
      stopPicking();
      stopPlayer();
      open = false;
      showStation(null);
      state.reportOpen = false;
      present();
    },
    field(id, value) {
      if (!open) return;
      if (id === 'frame') {
        stopPlayer();
        showFrame(clamp(Math.round(Number(value)), 0, (state.sim?.frames.length ?? 1) - 1, 0));
        return;
      }
      if (job) return;
      state.message = null;
      if (id.startsWith('flow:')) {
        const source = state.sources[Number(id.slice(5))];
        if (source) source.flow = clamp(Number(value), NUMBERS.flow[0], NUMBERS.flow[1], source.flow);
      } else if (id === 'gaugeFlow') takeFlow(String(value));
      else if (id === 'gaugeRain') takeRain(String(value));
      else if (NUMBERS[id]) state[id] = clamp(Number(value), NUMBERS[id][0], NUMBERS[id][1], NUMBERS[id][2]);
      else if (id === 'source') {
        state.pickedId = value;
        state.resolution = 'auto';
        if (state.cloud.clouds.some((cloud) => cloud.id === value)) state.cloud.pickedCloud = value;
        else state.raster.picked.source = value;
      } else if (id === 'area') {
        stopPicking();
        takeClip(ctx.annotations, ID, value, setArea, present);
      } else if (id === 'water') {
        state.water = value;
        if (picking === 'source' && !withInflow()) stopPicking();
      } else if (['inflowShape', 'rainShape', 'surface', 'resolution', 'edge', 'engine'].includes(id)) state[id] = String(value);
      else if (['inflowPoints', 'rainPoints'].includes(id)) state[id] = String(value).slice(0, 2000);
      else if (id === 'strickler') state.strickler = String(value).slice(0, 20);
      else if (id === 'name') state.name = String(value).slice(0, 80);
      if (id === 'boost') applyBoost();
      present();
    },
    action(id, payload) {
      if (id === 'compute') void compute();
      else if (id === 'cancel' && job) {
        // Beim Lesen abbrechen; während der Rechnung anhalten und das Bisherige zeigen.
        if (job.worker) job.worker.postMessage({ type: 'stop' });
        else job.controller.abort();
        job.stopping = true;
        present();
      } else if (id === 'close') this.close();
      else if (id === 'show-station' && state) showStation(open ? payload : null);
      else if (id === 'unshow' && state?.sim) {
        stopPlayer();
        state.frame = 0;
        if (courseShown()) layer().updateResult(state.sim.layers.course, { visible: false });
        present();
      } else if (id === 'play') play();
      else if ((id === 'report' || id === 'reportClose') && state) {
        state.reportOpen = id === 'report';
        present();
      } else if (id === 'copy' && state?.report) copyCsv();
      else if (id === 'reportPdf' && state?.report) exportPdf();
      else if (id === 'pick-source' || id === 'pick-culvert') {
        const kind = id.slice(5);
        if (picking === kind) stopPicking(true);
        else startPicking(kind);
      } else if (id === 'remove' && !job) {
        const index = Number(String(payload).slice(1));
        (String(payload).startsWith('s') ? state.sources : state.culverts).splice(index, 1);
        present();
      }
    },
    destroy() {
      stopPicking();
      stopPlayer();
      job?.controller.abort();
      job?.worker?.terminate();
    },
  };
}
