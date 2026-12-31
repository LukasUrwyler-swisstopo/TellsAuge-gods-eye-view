import { t } from '../i18n/index.js';
import { crsSync, transformBox } from '../data/crsRegistry.js';
import { intersectBbox } from '../geoprocessing/dsmDiff.js';
import { alignGrid } from '../export/exportDialog.js';
import { readCopcBox, readCopcHeader } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { CALC_TASKS } from './calcTasks.js';
import { DRAW_CLIP, clipField, takeClip } from './clipAreas.js';
import { advanced, defaultEnvironment, environmentArea, environmentFields, environmentText, fullArea, numberOrNull, setEnvironment, transparencyField } from './environment.js';
import { CLASS_FILTERS, refreshClouds } from './pointCloudTools.js';
import { defaultPointFilter, pointFilterFields, pointLimit, pointTest, setPointFilter } from './pointFilter.js';
import { kindOf } from '../features/geometry.js';
import { drawnAreas, loadSourceGrid, nativeResOf, pickResolution, refreshToolSources, sourceAnchor, toolArea } from './rasterSources.js';
import { createRunner, runJob } from './rasterTools.js';
import { connectTinWorker } from './tinSession.js';
import { reportCsv, reportPdf } from './toolReport.js';
import { ringBbox } from './zonal.js';

/**
 * @file Gemeinsamer Rahmen für Werkzeuge, die nur aus einem Formular und einer
 * Rechnung bestehen: Listen der Raster und Punktwolken, Polygone (auch gleich
 * gezeichnet), Übernahme und Prüfung der Werte, Umgebungen, Fortschritt,
 * Abbruch, Kennzahlen und Bericht. Ein Werkzeug liefert seine Felder (`fields`)
 * und seine Rechnung (`run`); gerechnet wird im Worker (calcTasks.js).
 *
 * Werte: `form.v[feldId]`. Ein neuer Wert wird nach der Art seines Felds
 * geprüft (Zahl in den Grenzen, Auswahl nur aus der Liste).
 * @module gisTools/formTool
 */

/** Wählbare Zellgrössen; feiner als der Eingang wird nie gerechnet. */
const CELL_SIZES = [0.25, 0.5, 1, 2, 5, 10, 20, 50];
/** Mehrere eben gezeichnete Punkte als ein Wert: "drawn:id1,id2". */
const DRAWN = 'drawn:';
const drawnIds = (value) => (String(value ?? '').startsWith(DRAWN) ? value.slice(DRAWN.length).split(',') : []);
const createCalcWorker = () => new Worker(new URL('./calc.worker.js', import.meta.url), { type: 'module' });

/** Auswahl der Zellgrösse; "Automatisch" ist die des Eingangs, bei grossen Gebieten gröber. */
export const cellField = (v, { id = 'resolution', hint = '' } = {}) =>
  advanced({ id, type: 'select', label: t('Cell size'), value: v[id], hint, options: [{ value: 'auto', label: t('Automatic (as the input)') }, ...CELL_SIZES.map((res) => ({ value: String(res), label: `${res} m` }))] }, 'auto');

const failureText = (error) =>
  ({
    'few-stable': t('Too little stable terrain with data in both height models. Choose another area or check the polygon.'),
    'few-control': t('Too few cells to compare: in the control areas, both height models need data. Choose other control areas or another reference.'),
    flat: t('The stable terrain is too flat to find a horizontal shift. Choose "Height only" or terrain with slopes in several directions.'),
    'no-points': t('Too few points of these classes in this area.'),
    'too-many-nodes': t('The area is too large for this point spacing: choose a larger spacing or a smaller area.'),
    'too-large': t('The area is too large: zoom in or draw a smaller area.'),
    'too-many-points': t('Too many points in this area: zoom in or draw a smaller area.'),
    topology: t('The polygons could not be combined: check them for self-intersections.'),
  })[error?.code] ?? null;

/**
 * @param {object} ctx gisTools/index.js
 * @param {object} spec
 * @param {string} spec.id
 * @param {string} spec.icon
 * @param {() => string} spec.startLabel
 * @param {() => string} spec.note
 * @param {() => object} spec.values Vorgaben der eigenen Felder
 * @param {Array<{id: string, label: string, filter?: Function, hint?: Function, start?: Function}>|Function} [spec.rasters]
 *   Auswahlfelder für Raster; `filter(entry)`, `start(list, taken)` wählt die Vorgabe
 * @param {Array<{id: string, label: string}>} [spec.clouds] Auswahlfelder für Punktwolken
 * @param {(ctx: object, again: Function) => Promise<*>} [spec.extra] weitere Listen, beim Öffnen und nach jeder Kartenbewegung gelesen (`form.extra`)
 * @param {string[]} [spec.env] Umgebungen (environment.js)
 * @param {number} [spec.maxPoints] mit Punktfilter; höchstens so viele Punkte
 * @param {(form: object) => object[]} spec.fields
 * @param {(form: object) => string|null} [spec.missing] der nächste Schritt, solange etwas fehlt
 * @param {(job: object) => Promise<{rows?: object[], text?: string, kind?: string, report?: object, svg?: string}>} spec.run
 * @param {Record<string, Function>} [spec.actions] weitere Knöpfe: Id → Handlung
 */
export function createFormTool(ctx, spec) {
  const { id: ID } = spec;
  let state = null;
  /** Zuletzt gezeigte Felder: nach ihnen werden neue Werte geprüft. */
  let shown = [];
  const runner = createRunner(() => present());
  const owner = (field) => (field === 'area' ? ID : `${ID}:${field}`);

  const listOf = (kind) => (typeof spec[kind] === 'function' ? spec[kind](state.v) : spec[kind] ?? []);

  /** Auswahlfelder für Raster und Punktwolken; eine von Hand gewählte Quelle bleibt, auch wenn die Karte weiterzieht. */
  function sourceFields(kind, entries, loading, empty) {
    const taken = [];
    return listOf(kind).map(({ id, label, filter = () => true, hint = () => '', start, title = '', none = null }) => {
      const list = entries.filter((entry) => filter(entry, state.v));
      const kept = state.kept[id];
      if (kept && !list.some((entry) => entry.id === kept.id)) {
        // Berechnete Layer verschwinden, wenn man sie löscht; Befliegungen nur aus der Ansicht.
        if (/^(asset:|[^:]+\|)/.test(kept.id)) list.push({ ...kept, label: kept.label.includes(t('outside the map view')) ? kept.label : `${kept.label} · ${t('outside the map view')}` });
        else delete state.kept[id];
      }
      if (!list.some((entry) => entry.id === state.v[id]) || !state.kept[id]) {
        const free = list.filter((entry) => !taken.includes(entry.id));
        if (!(state.v[id] === '' && none && state.touched.has(id))) state.v[id] = state.kept[id]?.id ?? (start ? start(free, taken.map((key) => entries.find((entry) => entry.id === key))) : none ? null : free[0])?.id ?? (none ? '' : null);
      }
      if (state.v[id]) taken.push(state.v[id]);
      state.chosen[id] = list.find((entry) => entry.id === state.v[id]) ?? null;
      return {
        id,
        type: 'select',
        pick: true,
        label,
        title,
        value: state.v[id],
        options: [...(none ? [{ value: '', label: none }] : []), ...list.map((entry) => ({ value: entry.id, label: entry.label }))],
        hint: loading ? t('Looking for data in the map view …') : !list.length ? empty : hint(state.chosen[id], state.v),
      };
    });
  }

  /** Was das Werkzeug beim Bau seiner Felder braucht. */
  const form = {
    get v() {
      return state.v;
    },
    get sources() {
      return state.sources;
    },
    get rows() {
      return state.rows;
    },
    /** Der gewählte Eintrag eines Raster- oder Punktwolkenfelds, oder null. */
    source: (id = 'source') => state.chosen[id] ?? null,
    ctx,
    /** Auswahl eines Polygons (mit "zeichnen"); `base`: Werte ohne Polygon. */
    area: (id, options) => ({
      ...clipField(ctx.annotations, { owner: owner(id), id, value: state.v[id], onGone: (value) => (state.v[id] = value), ...options }),
      ...(options?.title ? { title: options.title } : {}),
      isArea: true,
    }),
    /** Die üblichen Gebiete: Kartenausschnitt, ganzer Eingang, Polygon. */
    clip: (whole = t('Whole input raster')) => form.area('area', { base: [{ value: 'full', label: whole }, { value: 'view', label: t('Map view') }] }),
    /** Punkte aus der Karte: ein ganzer Layer, ein einzelner Punkt oder eben gezeichnete (`none`: Text ohne Punkte). */
    points(id, { label, title = '', none = null, hint = '' }) {
      const marks = ctx.hub?.pointMarks?.() ?? [];
      const drawn = drawnIds(state.v[id]);
      const layers = [...new Map(marks.map((mark) => [mark.layerId, mark])).values()].map((mark) => ({ ...mark, n: marks.filter((entry) => entry.layerId === mark.layerId).length }));
      const options = [
        ...(none ? [{ value: '', label: none }] : [{ value: '', label: t('Draw points in the map …'), hidden: true }]),
        ...(ctx.annotations?.drawShape ? [{ value: DRAW_CLIP, label: t('Draw points in the map …'), strong: true }] : []),
        ...(drawn.length > 1 ? [{ value: state.v[id], label: t('Just drawn ({n} points)', { n: drawn.length }) }] : []),
        ...layers.filter(({ n }) => n > 1).map((mark) => ({ value: `layer:${mark.layerId}`, label: `${mark.layerName} (${t('{n} points', { n: mark.n })})`, group: t('All points of a layer') })),
        ...marks.map((mark) => ({ value: mark.id, label: `${mark.name} · ${mark.layerName}`, group: t('Single points') })),
      ];
      const drawing = form.drawing(id);
      if (!drawing && !options.some((option) => option.value === state.v[id])) state.v[id] = '';
      return { id, type: 'select', label, title, isPoints: true, value: drawing ? DRAW_CLIP : state.v[id], options, hint: drawing ? t('Click the points; double-click or Enter finishes, Esc cancels.') : hint };
    },
    /** Die Punkte eines Punktfelds: [{name, lonLat}]. */
    places(id, value = state?.v[id]) {
      const marks = ctx.hub?.pointMarks?.() ?? [];
      const drawn = drawnIds(value);
      return marks
        .filter((mark) => (drawn.length ? drawn.includes(mark.id.split('|')[1]) : mark.id === value || `layer:${mark.layerId}` === value))
        .map((mark) => ({ name: mark.name, lonLat: mark.coordinates.slice(0, 2) }));
    },
    /** Eine gezeichnete Linie; `base`: Werte ohne Linie. */
    line(id, { label, title = '', base = [], hint = '' }) {
      const lines = ctx.annotations?.lines?.() ?? [];
      const drawing = form.drawing(id);
      const options = [...base, ...(ctx.annotations?.drawShape ? [{ value: DRAW_CLIP, label: t('Draw line …'), strong: true }] : []), ...lines.map((line) => ({ value: line.id, label: line.name, group: t('Drawn lines') }))];
      if (!drawing && !options.some((option) => option.value === state.v[id])) state.v[id] = base[0]?.value ?? '';
      return { id, type: 'select', label, title, isLine: true, value: drawing ? DRAW_CLIP : state.v[id], options, hint: drawing ? t('Click the points; double-click or Enter finishes, Esc cancels.') : hint };
    },
    /** Eigene Daten des Werkzeugs aus `spec.extra`, null solange sie laden. */
    get extra() {
      return state.extra;
    },
    /** Vektor-Layer des Contents Pane; `kinds`: erlaubte Geometrien. */
    layer(id, { label, title = '', kinds = null, hint = '', others = [] }) {
      const hub = ctx.hub;
      const list = (hub?.layers?.() ?? []).filter((layer) => !others.includes(layer.id) && (!kinds || hub.featuresOf(layer.id).some((feature) => kinds.includes(kindOf(feature.geometry)))));
      if (!list.some((layer) => layer.id === state.v[id])) state.v[id] = (list.find((layer) => layer.visible) ?? list[0])?.id ?? '';
      const chosen = hub?.selectedIds?.(state.v[id])?.length ?? 0;
      return {
        id,
        type: 'select',
        label,
        title,
        isLayer: true,
        value: state.v[id],
        options: list.map((layer) => ({ value: layer.id, label: `${hub.nameOf(layer)} (${hub.featuresOf(layer.id).length})` })),
        hint: !list.length ? t('There is no vector layer yet: "Create new Feature" makes one, or add a file with "Add Data".') : chosen ? t('{n} features are selected: only they are used.', { n: chosen }) : hint,
      };
    },
    /** Gibt es das gewählte Polygon? */
    polygon: (id) => drawnAreas(ctx.annotations?.list?.() || []).find((entry) => entry.id === state.v[id]) ?? null,
    drawing: (id) => Boolean(ctx.annotations?.drawing?.(owner(id))),
  };

  function present() {
    if (!state) {
      for (const field of shown.filter((entry) => entry.isArea || entry.isPoints || entry.isLine)) ctx.annotations?.release?.(owner(field.id));
      ctx.annotations?.release?.(ID);
      shown = [];
      ctx.publish(ID, { open: false, icon: spec.icon, startLabel: spec.startLabel() });
      return;
    }
    const heads = [
      ...sourceFields('rasters', state.sources, state.loading, spec.noRaster?.() ?? t('No height raster here: import one (Add Data, STAC search) or move the map to a special flight.')),
      ...sourceFields('clouds', state.clouds, state.loading, t('No point cloud in this view. Move the map to a special flight (Switzerland › swisstopo).')),
    ];
    const own = spec.fields(form);
    const missing = listOf('rasters').concat(listOf('clouds')).some(({ id, none }) => !state.chosen[id] && !none) ? '' : (spec.missing?.(form) ?? null);
    shown = [
      ...heads,
      ...own,
      ...(spec.placeholder ? [{ id: 'name', type: 'text', label: spec.nameLabel?.() ?? t('Output name (temporary layer)'), value: state.v.name, placeholder: spec.placeholder(state.v) }, { ...transparencyField({ transparency: state.v.transparency }) }] : []),
      ...(spec.maxPoints ? pointFilterFields(state.points, spec.maxPoints) : []),
      ...(spec.env ? environmentFields(state.env, { use: spec.env, sources: state.sources }) : []),
    ];
    ctx.publish(ID, {
      open: true,
      note: spec.note(),
      fields: shown,
      busy: runner.busy,
      progress: state.progress,
      message: state.message ?? (missing ? { kind: 'info', text: missing } : null),
      rows: state.rows,
      svg: state.svg,
      list: spec.list?.(form) ?? undefined,
      report: state.report && state.reportOpen ? state.report : null,
      actions: [
        { id: 'close', label: t('Close') },
        ...(state.report ? [{ id: 'report', label: t('Show report'), icon: 'query_stats' }, { id: 'reportPdf', label: t('Report as PDF'), icon: 'picture_as_pdf' }] : state.rows ? [{ id: 'copy', label: t('Copy as CSV'), icon: 'content_copy' }] : []),
        ...(spec.buttons?.(form) ?? []),
        ...(runner.busy ? [{ id: 'cancel', label: t('Cancel') }] : []),
        { id: 'compute', label: spec.runLabel?.() ?? t('Calculate'), primary: true, disabled: runner.busy || missing !== null },
      ],
    });
  }

  async function refresh() {
    const jobs = [];
    if (listOf('rasters').length || spec.usesRasters) jobs.push(refreshToolSources(ctx, () => state, present));
    if (listOf('clouds').length) jobs.push(refreshClouds(ctx, () => state, present, { onImports: true }));
    if (spec.extra) {
      const own = state;
      jobs.push(Promise.resolve(spec.extra(ctx, () => state === own && refresh())).then((extra) => state === own && (own.extra = extra)).catch((error) => console.warn(`[${ID}] lists failed:`, error)));
    }
    await Promise.all(jobs);
    if (state) {
      state.loading = false;
      present();
    }
  }

  /** Alles, was eine Rechnung braucht; die Werte gelten so, wie sie beim Start waren. */
  function jobOf(own, signal) {
    const v = { ...own.v };
    const chosen = { ...own.chosen };
    const env = { ...own.env };
    const progress = (value, text = null) => {
      if (state !== own || signal.aborted) return;
      own.progress = value;
      if (text) own.message = { kind: 'info', text };
      present();
    };
    const check = () => {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    };
    const job = {
      ctx,
      v,
      env,
      signal,
      progress,
      check,
      points: own.points,
      extra: own.extra,
      sources: own.sources,
      source: (id = 'source') => chosen[id] ?? null,
      environment: () => environmentText(env),
      opacity: 1 - (v.transparency ?? 0) / 100,
      /**
       * Das Gebiet der Rechnung: {work, bbox, ring, maskRing, name …}. "Ganzer Eingang" ist
       * bei mehreren Rastern (`of`) ihre Überlappung.
       */
      async area({ id = 'area', of = ['source'], work = null } = {}) {
        let full = null;
        if (v[id] === 'full' || v[id] === undefined) {
          for (const key of of) {
            const next = await fullArea(ctx, chosen[key]);
            if (!full) full = next;
            else {
              const bbox = intersectBbox(full.bbox, next.work.epsg === full.work.epsg ? next.bbox : transformBox(next.bbox, next.work, full.work));
              if (!bbox) throw new Error(t('The two rasters do not overlap.'));
              full = { ...full, bbox };
            }
          }
        }
        const settings = work && !env.epsg ? { ...env, epsg: String(work.epsg) } : env;
        const area = await environmentArea(ctx, v[id] ?? 'full', settings, { sources: own.sources, full });
        check();
        if (!area?.bbox) throw new Error(t('The map view could not be determined.'));
        return area;
      },
      /** Der Ring eines anderen Polygonfelds im Rechensystem `work`, oder null. */
      places: (id) => form.places(id, v[id]),
      /** Features eines Layers, nur die ausgewählten, wenn es welche gibt. */
      features(id) {
        const chosen = new Set(ctx.hub.selectedIds?.(v[id]) ?? []);
        const list = ctx.hub.featuresOf(v[id]).filter((feature) => feature.geometry && !feature.hidden);
        return chosen.size ? list.filter((feature) => chosen.has(feature.id)) : list;
      },
      ring: (id, work) => toolArea(ctx, v[id], { work })?.ring ?? null,
      /** Zellgrösse: gewählt oder die des gröbsten Eingangs, höchstens `most` Zellen. */
      async resolution(area, of, most, id = 'resolution') {
        const native = Math.max(...(await Promise.all(of.map((key) => nativeResOf(ctx, chosen[key])))));
        check();
        const wish = v[id] === 'auto' || v[id] === undefined ? null : numberOrNull(v[id]);
        const res = pickResolution(area.bbox, Math.max(native, wish ?? 0), most);
        if (!res) throw Object.assign(new Error('area'), { code: 'too-large' });
        return { res, native, coarser: res > Math.max(native, wish ?? 0) * 1.001 };
      },
      /** Raster auf demselben Gitter lesen (bilinear), `from` … `to` des Fortschritts. */
      async grids(area, of, res, from, to) {
        const frame = alignGrid(area.bbox, res, area.anchor ?? (await sourceAnchor(ctx, chosen[of[0]], area.work, res)));
        const out = [];
        for (const [i, key] of of.entries()) {
          const share = (value) => progress(from + ((to - from) * (i + value)) / of.length);
          out.push(await loadSourceGrid(ctx, chosen[key], area, { grid: { ...frame }, signal, onProgress: share }));
          check();
          share(1);
        }
        return out;
      },
      /** Im Worker rechnen (calcTasks.js); Puffer in `payload` gehören danach dem Worker. */
      async work(task, payload, from = 0, to = 1, text = null) {
        progress(from, text);
        const onProgress = (value) => progress(from + (to - from) * value);
        let result;
        if (typeof Worker === 'undefined') result = CALC_TASKS[task](payload, onProgress);
        else {
          const link = connectTinWorker(createCalcWorker, { signal, onProgress });
          try {
            result = await link.run(task, payload, { move: true });
          } finally {
            link.close();
          }
        }
        check();
        return result;
      },
      /** Gebiet einer Punktwolke in ihrem eigenen System: {ring, bbox}. */
      async cloudArea(cloud, id = 'area') {
        const drawn = drawnAreas(ctx.annotations?.list?.() || [], undefined, cloud.frame.crs.forward).find((entry) => entry.id === v[id]);
        if (drawn) return { ring: drawn.ring, bbox: ringBbox(drawn.ring), name: drawn.name };
        if (v[id] === 'full') {
          const { min, max } = await readCopcHeader(cloud.href, ctx.fetchImpl);
          check();
          return { ring: null, bbox: [min[0], min[1], max[0], max[1]] };
        }
        const view = ctx.area();
        const bbox = cloud.frame.epsg === 2056 ? view?.lv95 : view && transformBox(view.wgs84, crsSync(4326), cloud.frame.crs);
        if (!bbox) throw new Error(t('The map view could not be determined.'));
        return { ring: null, bbox };
      },
      /** Punkte im Rechteck lesen; zu viele werden gröber gelesen (`thinned`). */
      readCloud: (cloud, bbox, { onPoints, from = 0, to = 1, ...options }) =>
        readCopcBox(cloud.href, bbox, { maxPoints: job.most(), thin: true, signal, fetchImpl: ctx.fetchImpl, onPoints, onProgress: (done, total) => progress(from + ((to - from) * done) / Math.max(1, total)), ...options }),
      /** Klassen- und Punktfilter für Punktwolken. */
      test: (classes) => pointTest((CLASS_FILTERS[classes] ?? CLASS_FILTERS.all).test, own.points),
      most: () => pointLimit(own.points, spec.maxPoints),
    };
    return job;
  }

  function compute() {
    const own = state;
    if (!own || runner.busy) return undefined;
    own.report = null;
    own.reportOpen = false;
    own.svg = null;
    return runJob(
      runner,
      present,
      own,
      async (signal) => {
        const job = jobOf(own, signal);
        let result;
        try {
          result = await spec.run(job);
        } catch (error) {
          const text = failureText(error);
          throw text ? new Error(text) : error;
        }
        job.check();
        own.rows = result.rows ?? null;
        own.svg = result.svg ?? null;
        own.report = result.report ?? null;
        // `quietReport`: der Bericht öffnet sich erst auf Knopfdruck.
        own.reportOpen = Boolean(result.report) && !spec.quietReport;
        own.result = result;
        own.message = result.text ? { kind: result.kind ?? 'ok', text: result.text } : null;
        own.v.name = '';
      },
      spec.reading?.() ?? t('Reading the height raster …'),
    );
  }

  /** Ein Wert nach der Art seines Felds; `undefined`: passt nicht, bleibt wie bisher. */
  function clean(field, value) {
    if (field.type === 'check') return Boolean(value);
    if (field.type === 'number' || field.type === 'range') {
      const number = numberOrNull(value);
      return number === null ? undefined : Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, number));
    }
    if (field.isPoints && drawnIds(value).length) return value;
    if (field.type === 'select' || field.type === 'segmented') return field.options.some((option) => option.value === value) ? value : undefined;
    return String(value ?? '').slice(0, field.maxLength ?? 500);
  }

  const tool = {
    id: ID,
    /** Zeigt Vektor-Layer oder Punkte: nach deren Änderung neu zeichnen. */
    usesLayers: Boolean(spec.usesLayers),
    present,
    refresh: () => (state ? refresh() : undefined),
    get isOpen() {
      return Boolean(state);
    },
    open() {
      state ||= { v: { name: '', transparency: 0, area: 'full', ...spec.values?.() }, env: defaultEnvironment(), points: defaultPointFilter(), sources: [], clouds: [], chosen: {}, kept: {}, touched: new Set(), picked: {}, extra: null, rows: null, message: null, progress: null, report: null, reportOpen: false, svg: null, loading: true, result: null };
      present();
      return refresh();
    },
    close() {
      runner.cancel();
      spec.closed?.();
      state = null;
      present();
    },
    field(id, value) {
      if (!state) return;
      if (setEnvironment(state.env, id, value) || setPointFilter(state.points, id, value)) state.message = null;
      else {
        const field = shown.find((entry) => entry.id === id);
        if (!field) return;
        if (value === DRAW_CLIP && (field.isPoints || field.isLine)) {
          const own = state;
          ctx.annotations.drawShape(owner(id), field.isLine ? 'line' : 'point', {
            onDone(ids) {
              if (state !== own) return;
              if (field.isLine) own.v[id] = ids[0] ?? '';
              else own.v[id] = ids.length > 1 ? `${DRAWN}${ids.join(',')}` : (ctx.hub?.pointMarks?.() ?? []).find((mark) => mark.id.split('|')[1] === ids[0])?.id ?? '';
            },
            onEnd: present,
          });
          return present();
        }
        if (value === DRAW_CLIP && field.isArea) {
          takeClip(ctx.annotations, owner(id), value, (next) => state && (state.v[id] = next), present);
          return present();
        }
        if (field.type === 'checks') state.v[id] = value?.on ? [...new Set([...state.v[id], value.id])] : state.v[id].filter((entry) => entry !== value?.id);
        else {
          const next = clean(field, value);
          if (next === undefined) return present();
          state.v[id] = next;
        }
        state.touched.add(id);
        if (listOf('rasters').concat(listOf('clouds')).some((entry) => entry.id === id)) {
          const entry = [...state.sources, ...state.clouds].find((candidate) => candidate.id === value);
          if (entry) state.kept[id] = entry;
          else delete state.kept[id];
        }
        if (!runner.busy) state.message = null;
        spec.changed?.(form, id);
      }
      present();
    },
    action(id, payload) {
      if (id === 'close') return tool.close();
      if (!state) return undefined;
      if (id === 'compute') return compute();
      if (id === 'cancel') runner.cancel(state);
      else if (id === 'report' || id === 'reportClose') {
        state.reportOpen = id === 'report';
        present();
      } else if (id === 'reportPdf' && state.report) {
        const { report } = state;
        const name = report.title.replace(/[^\p{L}\p{N}.-]+/gu, '_');
        ctx.requestExport({ kind: 'files', title: report.title, baseName: name, bbox: null, files: async () => [{ name: `${name}.pdf`, bytes: await reportPdf(report), type: 'application/pdf' }] });
      } else if (id === 'copy' && (state.report || state.rows)) {
        const text = state.report ? reportCsv(state.report) : state.rows.map(({ label, value }) => `"${label}";"${value}"`).join('\n');
        void globalThis.navigator?.clipboard?.writeText?.(text).then(() => ctx.toast(t('Copied')), () => ctx.toast(t('Could not copy')));
      } else spec.actions?.[id]?.({ form, state, present, payload, tool });
      return undefined;
    },
  };
  return tool;
}
