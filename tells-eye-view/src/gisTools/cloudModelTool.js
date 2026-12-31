import { crsSync, transformBox } from '../data/crsRegistry.js';
import { formatNumber, t } from '../i18n/index.js';
import { readCopcBox, readCopcHeader } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { clipField, takeClip } from './clipAreas.js';
import { transparencyField } from './environment.js';
import { CLASS_FILTERS, refreshClouds } from './pointCloudTools.js';
import { defaultPointFilter, pointFilterFields, pointLimit, pointTest, setPointFilter } from './pointFilter.js';
import { drawnAreas } from './rasterSources.js';
import { connectTinWorker } from './tinSession.js';
import { ringBbox } from './zonal.js';

/**
 * @file Gemeinsamer Rahmen der Werkzeuge, die aus einer Punktwolke eine
 * 3D-Darstellung machen (3D-Splatting, 3D-Kantenmodell): Punktwolke, Perimeter,
 * Klassen, Name, Punktfilter, Abbruch und Meldungen. Das Werkzeug selbst liefert
 * seine Felder und die Rechnung (`run`).
 * @module gisTools/cloudModelTool
 */

/** Eintrag der Klassenliste, solange im Pop-up eigene Nummern gelten. */
const OWN = 'own';
const number = (value, digits = 2) => formatNumber(value, { maximumFractionDigits: digits });

/**
 * @param {object} ctx gisTools/index.js
 * @param {object} spec
 * @param {string} spec.id
 * @param {string} spec.icon
 * @param {() => string} spec.startLabel
 * @param {() => string} spec.note
 * @param {object} spec.defaults eigene Angaben (`state`)
 * @param {number} spec.maxPoints Punkte, die höchstens gelesen werden
 * @param {(state: object, bbox: number[]|null) => object[]} spec.fields eigene Felder (auch mit `advanced`)
 * @param {(state: object, id: string, value: any) => void} spec.set eigene Angabe übernehmen
 * @param {(job: object) => Promise<{rows: object[], text: string}>} spec.run
 * @param {() => Worker} spec.createWorker
 */
export function createCloudModelTool(ctx, { id: ID, icon, startLabel, note, defaults, maxPoints, fields, set, run, createWorker, read = readCopcBox, readHeader = readCopcHeader }) {
  let state = null;
  /** {controller, link} der laufenden Rechnung. */
  let job = null;
  /** Ausdehnung ganzer Punktwolken aus dem Kopf der Datei: Adresse → [x0, y0, x1, y1]. */
  const extents = new Map();
  const cloudOf = () => state.clouds.find((entry) => entry.id === state.cloudId) ?? null;

  /** Perimeter im Bezugssystem der Datei: {ring, bbox}, oder null; `ring` nur bei einem Polygon. */
  function areaOf(cloud) {
    const { frame } = cloud;
    const drawn = drawnAreas(ctx.annotations?.list?.() || [], undefined, frame.crs.forward).find((entry) => entry.id === state.areaId);
    if (drawn) return { ring: drawn.ring, bbox: ringBbox(drawn.ring) };
    const view = ctx.area();
    const bbox = state.areaId === 'full' ? extents.get(cloud.href) : frame.epsg === 2056 ? view?.lv95 : view && transformBox(view.wgs84, crsSync(4326), frame.crs);
    return bbox ? { ring: null, bbox } : null;
  }
  async function wholeExtent() {
    const cloud = state && cloudOf();
    if (!cloud || state.areaId !== 'full' || extents.has(cloud.href)) return;
    const { min, max } = await readHeader(cloud.href, ctx.fetchImpl);
    extents.set(cloud.href, [min[0], min[1], max[0], max[1]]);
    present();
  }
  const loadExtent = () => void wholeExtent().catch((error) => console.warn(`[${ID}] extent failed:`, error));

  function present() {
    if (!state) {
      ctx.annotations?.release?.(ID);
      ctx.publish(ID, { open: false, icon, startLabel: startLabel() });
      return;
    }
    const cloud = cloudOf();
    const own = fields(state, (cloud && areaOf(cloud)?.bbox) ?? null);
    const classList = state.points.classList.trim();
    ctx.publish(ID, {
      open: true,
      note: note(),
      fields: [
        {
          id: 'cloud',
          type: 'select',
          pick: true,
          label: t('Point cloud'),
          value: state.cloudId,
          options: state.clouds.map((entry) => ({ value: entry.id, label: entry.label })),
          hint: state.loading ? t('Looking for point clouds in the map view …') : !state.clouds.length ? t('No point cloud in this view. Move the map to a special flight (Switzerland › swisstopo).') : '',
        },
        clipField(ctx.annotations, { owner: ID, value: state.areaId, onGone: (value) => (state.areaId = value), base: [{ value: 'view', label: t('Map view') }, { value: 'full', label: t('Whole point cloud') }] }),
        {
          id: 'classes',
          type: 'select',
          label: t('Classes'),
          title: t('Which points of the point cloud count. Terrain only: without trees and houses. All: the surface as seen from the air.'),
          value: classList ? OWN : state.classes,
          options: [...(classList ? [{ value: OWN, label: t('Own value: {value}', { value: classList }) }] : []), ...Object.entries(CLASS_FILTERS).map(([value, entry]) => ({ value, label: t(entry.label) }))],
        },
        ...own.filter((field) => !field.advanced),
        { id: 'name', type: 'text', label: t('Output name (temporary layer)'), value: state.name, placeholder: startLabel() },
        // Erweitert (Abschnitt "Erweiterte Einstellungen").
        ...own.filter((field) => field.advanced),
        ...pointFilterFields(state.points, maxPoints),
        transparencyField(state),
      ],
      busy: Boolean(job),
      progress: state.progress,
      message: state.message,
      rows: state.rows,
      actions: [
        { id: 'close', label: t('Close') },
        ...(job ? [{ id: 'cancel', label: t('Cancel') }] : []),
        { id: 'compute', label: t('Calculate'), primary: true, disabled: Boolean(job) || !cloud },
      ],
    });
  }

  async function refresh() {
    if (await refreshClouds(ctx, () => state, present)) loadExtent();
  }

  function cancel() {
    job?.controller.abort();
    job?.link?.close();
    job = null;
  }

  function failureText(error, limit) {
    if (error?.code === 'no-points') return t('Too few points of these classes in this area.');
    if (error?.code === 'too-many-nodes' || error?.code === 'too-large') return t('The area is too large for this point spacing: choose a larger spacing or a smaller area.');
    if (error?.code === 'too-many-points')
      return t('{points} million points in this area are too many (at most {max} million): zoom in, draw a smaller area or choose a larger cell size.', { points: number((error.points || 0) / 1e6, 1), max: number(limit / 1e6) });
    return error?.message || String(error);
  }

  async function compute() {
    if (!state || job) return;
    const own = { controller: new AbortController(), link: null };
    job = own;
    const { signal } = own.controller;
    const most = pointLimit(state.points, maxPoints);
    state.rows = null;
    state.message = { kind: 'info', text: t('Reading the point cloud …') };
    state.progress = 0;
    present();
    const progress = (value, text = null) => {
      if (job !== own || !state) return;
      state.progress = value;
      if (text) state.message = { kind: 'info', text };
      present();
    };
    try {
      const cloud = cloudOf();
      // Fehlt die Ausdehnung, meldet es die Prüfung gleich danach.
      await wholeExtent().catch((error) => console.warn(`[${ID}] extent failed:`, error));
      if (signal.aborted) return;
      const area = cloud && areaOf(cloud);
      if (!area) throw new Error(state.areaId === 'full' ? t('The extent of the point cloud could not be read.') : t('The map view could not be determined.'));
      const { rows, text } = await run({
        state,
        cloud,
        area,
        signal,
        progress,
        test: pointTest((CLASS_FILTERS[state.classes] ?? CLASS_FILTERS.all).test, state.points),
        most,
        /** Punkte lesen; `share`: Anteil am ganzen Fortschritt. */
        read: (bbox, options, share) => read(cloud.href, bbox, { maxPoints: most, thin: true, signal, fetchImpl: ctx.fetchImpl, onProgress: (done, total) => progress((share * done) / Math.max(1, total)), ...options }),
        /** Im Worker rechnen, von `from` bis `to` des Fortschritts. */
        work(task, payload, from, to) {
          own.link = connectTinWorker(createWorker, { signal, onProgress: (value) => progress(from + (to - from) * value) });
          return own.link.run(task, payload, { move: true }).finally(() => own.link.close());
        },
      });
      if (signal.aborted || !state) return;
      state.rows = rows;
      state.message = { kind: 'ok', text };
      state.name = '';
    } catch (error) {
      if (error?.name !== 'AbortError' && state && job === own) state.message = { kind: 'error', text: failureText(error, most) };
    } finally {
      if (job === own) {
        job = null;
        if (state) {
          state.progress = null;
          present();
        }
      }
    }
  }

  return {
    id: ID,
    refresh: () => (state ? refresh() : undefined),
    open() {
      state ||= { ...defaults, classes: 'no-noise', areaId: 'view', name: '', transparency: 0, clouds: [], cloudId: null, pickedCloud: null, points: defaultPointFilter(), progress: null, message: null, rows: null, loading: false };
      present();
      void refresh();
    },
    close() {
      cancel();
      state = null;
      present();
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (setPointFilter(state.points, id, value)) state.message = null;
      else if (id === 'cloud') {
        state.cloudId = value;
        state.pickedCloud = value;
        loadExtent();
      } else if (id === 'area') {
        takeClip(ctx.annotations, ID, value, (next) => state && (state.areaId = next), present);
        loadExtent();
      } else if (id === 'classes') {
        // Auswahl und eigene Nummern schliessen sich aus.
        if (value !== OWN) {
          state.points.classList = '';
          state.classes = value;
        }
      } else if (id === 'name') state.name = String(value).slice(0, 120);
      else if (id === 'transparency') state.transparency = Math.max(0, Math.min(95, Number(value) || 0));
      else set(state, id, value);
      present();
    },
    action(id) {
      if (id === 'compute') return compute();
      if (id === 'cancel') {
        cancel();
        state.progress = null;
        state.message = null;
        present();
      } else if (id === 'close') this.close();
      return undefined;
    },
    present,
  };
}

/** Kurzname einer Punktwolke für den Ergebnisnamen: Import oder "Gebiet Jahr". */
export const cloudTitle = (cloud) => cloud.name ?? cloud.label.split(' · ').slice(0, 2).reverse().join(' ');
