import * as Cesium from 'cesium';
import { formatNumber, onLocaleChange, t, translateKnown } from '../i18n/index.js';
import { openCog } from '../data/cogReader.js';
import { sharedSpecialFlightIndex } from '../layers/swissSpecialFlights/flightIndex.js';
import { fetchAssetInfo } from '../layers/swissSpecialFlights/itemInfo.js';
import { useWorkspaceStore } from '../ui/stores/workspace.js';
import { applicationPinia } from '../ui/vueRuntime.js';
import { createFileSaver } from '../export/fileSaver.js';
import { pointerOwner } from '../data/inputOwnership.js';
import { pointerOwnerName } from '../data/pointerOwnerNames.js';
import { formatDataDate } from '../data/dataDate.js';
import { crsSync, workCrsFor } from '../data/crsRegistry.js';
import { gridBboxWgs84, layerRasters } from '../gisTools/rasterSources.js';
import { sampleHeights } from '../gisTools/sourceSampler.js';
import { IMPORTED_LAYERS_ID } from '../import/importedLayers.js';
import { assetsAlongLine, flightDate, lineArea, lineSamples } from './assets.js';
import { createRasterSampler } from './dsmDiff.js';
import { editLine, showResultLine, startSketch } from './sketch.js';
import {
  TERRAIN_COLOR,
  densify,
  fetchTerrainProfile,
  fetchTerrainYears,
  lineLength,
  profileCrs,
  profileCsv,
  profileSvg,
  profileTableRows,
  sampleCount,
  seriesStatistics,
  seriesStyle,
  sortSeries,
  tableHeads,
  vertexDistances,
} from './profile.js';
import { createProfilePdf, overviewMap } from './profilePdf.js';

/**
 * @file Werkzeug "Höhenprofil" (Ribbon ▸ Geoverarbeitung).
 *
 * Bereich "Werkzeuge" (ProfilePanel.vue): Name, Linie in der Karte zeichnen
 * und bearbeiten (Stützpunkte ziehen), Quellen wählen (Gelände swissALTI3D
 * und die DSM-Raster aller Jahre entlang der Linie, dazu importierte und
 * berechnete Höhenraster; mit diesen auch ausserhalb der Schweiz, dann in
 * UTM und ohne Landeskarte). Das Werkzeug bleibt nach
 * dem Erstellen offen, für das nächste Profil; "Höhenlinie löschen" nimmt
 * die Linien aus der Karte, die Liste darunter zeigt die Profile. Das
 * fertige Profil öffnet ein eigenes Register "Höhenprofil - NAME" neben
 * "Normal" und "Karte" (WorkspaceView.vue) mit Diagramm, Übersichtskarte
 * (LK25) neben den Kennzahlen, PDF
 * (direkt erzeugt, optional mit Kartenausschnitt; profilePdf.js) und CSV; die Linie bleibt mit A und B auf der Karte, bis
 * das Register geschlossen wird.
 * @module geoprocessing/profileTool
 */

/** Bis 6 Oberflächen je eine Farbe, 7–12 dieselben Farben gestrichelt. */
const MAX_DSM = 12;
/** Entwurf (noch nicht gerechnet oder bearbeitet): hellblau statt orange. */
const DRAFT_COLOR = '#4fc3f7';
const safeName = (name) => (name || 'Profil').replace(/[^\w.-]+/g, '_');

/** Stützpunkte im Rechensystem: LV95, ausserhalb der Schweiz UTM. */
function placeLine(points) {
  const work = workCrsFor(lineArea(points).wgs84);
  if (work.epsg === 2056) return { points, epsg: 2056 };
  return {
    epsg: work.epsg,
    points: points.map((point) => {
      const [east, north] = work.forward(point.lon, point.lat);
      return { ...point, east, north };
    }),
  };
}

export function initProfileTool({
  viewer,
  dataManager = null,
  publish,
  connect,
  toast = () => {},
  index = sharedSpecialFlightIndex(),
  fetchImpl = (...args) => globalThis.fetch(...args),
  saver = createFileSaver({ id: 'gev-profile' }),
  workspace = useWorkspaceStore(applicationPinia()),
}) {
  const imports = () => dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module ?? null;
  /** Importierte und berechnete Höhenraster, die die Linie schneiden, mit ihrem Anteil. */
  function layerChoices(points) {
    const samples = lineSamples(points);
    const { front, unnamed } = layerRasters({ view: lineArea(points).wgs84, dataManager, imports: imports() });
    return [...front, ...unnamed]
      .filter((source) => !source.difference && (!source.national || source.enabled))
      .map((source) => {
        const box = source.kind === 'grid' ? gridBboxWgs84(source.grid) : source.source.bbox;
        const inside = samples.filter(({ lon, lat }) => lon >= box[0] && lon <= box[2] && lat >= box[1] && lat <= box[3]).length;
        const time = source.dataDate?.start ? Date.parse(source.dataDate.start) : null;
        return { id: source.id, source, label: source.label, name: source.name, coverage: inside / samples.length, time, date: formatDataDate(source.dataDate) || source.name };
      })
      .filter((choice) => choice.coverage > 0);
  }
  let destroyed = false;
  let state = null;
  let sketch = null;
  let edit = null;
  /** Entfernt die angezeigte Entwurfslinie. */
  let removeDraft = null;
  let controller = null;
  let counter = 0;
  const profiles = new Map();
  const infos = new Map();

  function presentProfile(profile) {
    // Grafik, Tabelle und Übersichtskarte (LK25) einmal je Profil (und
    // Sprache) erzeugen, nicht bei jedem Fortschritts-Update des Dialogs.
    profile.view ||= {
      svg: profileSvg(profile, { dark: true, width: 1200, height: 520 }),
      heads: tableHeads(profile),
      rows: profileTableRows(profile),
      overview: profile.epsg === 2056 ? overviewMap(profile.points) : null,
      crs: profileCrs(profile.epsg),
    };
    return {
      id: profile.id,
      name: profile.name,
      length: profile.length,
      ...profile.view,
      a: profile.points[0],
      b: profile.points.at(-1),
      sourceNote: profile.sourceNote,
      // Linie in der Karte sichtbar (Bereich "Werkzeuge": Auge).
      lineVisible: Boolean(profile.removeLine),
      exportStatus: profile.exportStatus || '',
      exportKind: profile.exportKind || 'info',
      busy: Boolean(profile.busy),
    };
  }

  function present() {
    if (destroyed) return;
    publish({
      dialog: state
        ? {
            open: true,
            stage: state.stage,
            name: state.name,
            terrain: state.terrain,
            swiss: state.swiss,
            length: state.points ? lineLength(state.points) : null,
            vertices: state.points?.length ?? 0,
            editing: state.stage === 'editing',
            drawing: state.stage === 'drawing',
            // Entwurf: gezeichnet oder bearbeitet, aber noch nicht gerechnet.
            draft: Boolean(state.points && state.fresh),
            choices: state.choices.map((choice) => ({
              id: choice.id,
              label: choice.label ?? `DSM · ${choice.date} · ${choice.groupLabel} · ${infos.get(choice.flightId)?.Area || choice.flightId}`,
              // Deckt die Linie nur teilweise ab: Anteil (gerundet) oder null.
              partial: choice.coverage === 1 ? null : Math.round((choice.coverage ?? 0) * 100),
              checked: state.selected.has(choice.id),
            })),
            message: state.message,
            messageKind: state.messageKind,
            progress: state.progress,
            canCompute:
              state.stage === 'ready' && ((state.terrain && state.swiss) || state.selected.size > 0),
          }
        : null,
      profiles: [...profiles.values()].map(presentProfile),
    });
  }

  const setMessage = (message, kind = 'info') => {
    state.message = message;
    state.messageKind = kind;
  };

  function hideDraft() {
    removeDraft?.();
    removeDraft = null;
  }

  /** Entwurfslinie zeigen, solange sie nicht gerechnet ist. */
  function showDraft() {
    hideDraft();
    if (!state?.points || !state.fresh || state.stage === 'editing' || state.stage === 'drawing') return;
    removeDraft = showResultLine(viewer, state.points, { color: DRAFT_COLOR, name: state.name });
  }

  /** Laufendes Zeichnen oder Bearbeiten beenden, ohne Folgen. */
  function stopPointer() {
    const running = sketch;
    sketch = null;
    running?.cancel();
    const editing = edit;
    edit = null;
    editing?.cancel();
  }

  function open() {
    if (state) {
      present();
      return;
    }
    state = {
      stage: 'options',
      // Nummer des nächsten Profils (gezählt wird beim Erstellen).
      name: `${t('Profile')} ${counter + 1}`,
      fresh: false,
      terrain: true,
      // Linie in der Schweiz: Gelände, Befliegungen, Landeskarte; sonst nur eigene Raster.
      swiss: true,
      epsg: 2056,
      points: null,
      choices: [],
      selected: new Set(),
      message: t('Give the profile a name, then draw the line on the map.'),
      messageKind: 'info',
      progress: 0,
    };
    present();
  }

  function update(patch = {}) {
    if (!state || state.stage === 'computing') return;
    if (typeof patch.name === 'string') state.name = patch.name.slice(0, 80);
    if (typeof patch.terrain === 'boolean') state.terrain = patch.terrain;
    if (typeof patch.toggle === 'string') {
      if (state.selected.has(patch.toggle)) state.selected.delete(patch.toggle);
      else if (state.selected.size < MAX_DSM) state.selected.add(patch.toggle);
      else setMessage(t('At most {count} DSM-Rasters per profile.', { count: MAX_DSM }), 'warn');
    }
    present();
  }

  async function lineDrawn(drawn, { keepSelection = false } = {}) {
    sketch = null;
    edit = null;
    if (!state) return;
    const { points, epsg } = placeLine(drawn);
    state.swiss = drawn.every((point) => point.swiss);
    state.epsg = epsg;
    if (!state.swiss && !layerChoices(points).length) {
      state.stage = 'options';
      setMessage(t('Outside Switzerland the profile needs an imported elevation raster under the line.'), 'error');
      present();
      return;
    }
    state.points = points;
    state.fresh = true;
    state.stage = 'ready';
    showDraft();
    setMessage(t('Line: {length} m with {count} vertices. Choose the sources.', {
      length: formatNumber(Math.round(lineLength(points))),
      count: points.length,
    }));
    present();
    try {
      await index.ensure();
    } catch {
      /* das Verzeichnis meldet seinen Fehler selbst */
    }
    if (!state?.points) return;
    // Alle DSM-Raster aller Auftragstypen (GLAMOS, Rapid Mapping) und Jahre,
    // die die Linie schneiden – auch die nur teilweise abdeckenden: ihre
    // Kurve beginnt und endet in der Grafik dort, wo sie Daten haben.
    const lineText = state.message;
    setMessage(t('Looking for the DSM-Rasters along the line …'));
    present();
    const { full, partial } = epsg === 2056 ? await assetsAlongLine(index.entries(), points, ['dsmRaster'], { fetchImpl }) : { full: [], partial: [] };
    if (!state || state.points !== points) return;
    const own = layerChoices(points);
    state.choices = [...full, ...partial].sort(
      (left, right) => right.time - left.time || left.id.localeCompare(right.id),
    );
    const flights = state.choices;
    state.choices = [...own, ...flights];
    setMessage(lineText);
    // Vorauswahl: die eigenen Höhenraster (höchstens drei) und die drei jüngsten
    // Befliegungen; nach dem Bearbeiten die bisherige Wahl,
    // soweit diese DSM die Linie noch schneiden.
    const kept = keepSelection ? state.choices.filter((choice) => state.selected.has(choice.id)) : [];
    state.selected = new Set((kept.length ? kept : [...own.slice(0, 3), ...flights.slice(0, 3)]).map((choice) => choice.id));
    for (const choice of state.choices) {
      if (choice.source || infos.has(choice.flightId)) continue;
      infos.set(choice.flightId, null);
      void fetchAssetInfo(choice.flightId, choice.href, { fetchImpl }).then((info) => {
        infos.set(choice.flightId, info);
        present();
      });
    }
    present();
  }

  function drawLine() {
    if (!state) open();
    if (!state || state.stage === 'computing') return;
    stopPointer();
    hideDraft();
    sketch = startSketch({
      viewer,
      owner: 'profile',
      mode: 'line',
      onDone: (points) => void lineDrawn(points),
      onCancel: () => {
        sketch = null;
        if (!state) return;
        state.stage = state.points ? 'ready' : 'options';
        showDraft();
        setMessage(t('Drawing cancelled.'));
        present();
      },
    });
    if (!sketch) {
      toast(
        t('{owner} is using the pointer — close it first.', {
          owner: translateKnown(pointerOwnerName(pointerOwner())),
        }),
      );
      return;
    }
    state.stage = 'drawing';
    setMessage(t('Click the vertices on the map; double-click or Enter finishes, Esc cancels, Backspace removes the last one.'));
    present();
  }

  async function compute() {
    if (!state || state.stage !== 'ready') return;
    const { points, epsg } = state;
    const useTerrain = state.terrain && state.swiss;
    const name = state.name.trim() || `${t('Profile')} ${counter + 1}`;
    state.stage = 'computing';
    state.progress = 0;
    setMessage(t('Calculating the profile …'));
    present();
    controller = new AbortController();
    const { signal } = controller;
    try {
      const length = lineLength(points);
      const count = sampleCount(length);
      let samples = null;
      const series = [];
      // Stand von swissALTI3D entlang der Linie (STAC), parallel zum Profil.
      const yearsPending = useTerrain
        ? fetchTerrainYears(points, { fetchImpl, signal }).catch(() => null)
        : Promise.resolve(null);
      let terrainYears = null;
      if (useTerrain) {
        try {
          const terrain = await fetchTerrainProfile(points, count, { fetchImpl, signal });
          samples = terrain.samples;
          terrainYears = await yearsPending;
          const years = terrainYears
            ? terrainYears.min === terrainYears.max
              ? String(terrainYears.max)
              : `${terrainYears.min}–${terrainYears.max}`
            : '';
          series.push({
            id: 'terrain',
            kind: 'terrain',
            label: years ? t('Terrain swissALTI3D {year}', { year: years }) : t('Terrain swissALTI3D'),
            color: TERRAIN_COLOR,
            values: terrain.values,
            // Einreihen nach dem jüngsten Stand entlang der Linie.
            time: terrainYears ? Date.UTC(terrainYears.max, 0, 1) : null,
          });
        } catch (error) {
          if (error?.name === 'AbortError') throw error;
          setMessage(t('The swisstopo profile service did not answer; the profile shows the DSM-Rasters only.'), 'warn');
        }
      }
      samples ||= densify(points, count);
      // Jüngste zuerst: Farben und Strichart folgen dieser Reihenfolge.
      const chosen = state.choices
        .filter((choice) => state.selected.has(choice.id))
        .sort((a, b) => (b.time ?? -Infinity) - (a.time ?? -Infinity) || 0);
      const crs = crsSync(epsg);
      for (const [i, choice] of chosen.entries()) {
        const onProgress = (share) => {
          state.progress = (i + share) / chosen.length;
          present();
        };
        if (choice.source) {
          const places = samples.map(({ east, north }) => {
            const [lon, lat] = crs.inverse(east, north);
            return { lon, lat };
          });
          const values = await sampleHeights({ fetchImpl }, choice.source, places, { signal, onProgress });
          const when = formatDataDate(choice.source.dataDate);
          series.push({ id: choice.id, kind: 'dsm', own: true, label: `${choice.name}${when ? ` · ${when}` : ''}`, ...seriesStyle(i), values, time: choice.time, date: choice.date });
          continue;
        }
        const cog = await openCog(choice.href, { fetchImpl, signal });
        const sampler = createRasterSampler(cog, 0, { fetchImpl, signal });
        await sampler.prefetchAt(samples, (done, total) => onProgress(done / Math.max(1, total)));
        const area = infos.get(choice.flightId)?.Area;
        series.push({
          id: choice.id,
          kind: 'dsm',
          label: `DSM ${choice.date}${area ? ` · ${area}` : ''}`,
          ...seriesStyle(i),
          values: samples.map((sample) => sampler.sample(sample.east, sample.north)),
          flightId: choice.flightId,
          time: choice.time,
          date: choice.date,
        });
      }
      for (const entry of series) entry.stats = seriesStatistics(samples, entry.values);
      if (!series.some((entry) => entry.stats))
        throw new Error(t('No heights along this line.'));
      const newest = chosen.find((choice) => Number.isFinite(choice.time));
      const own = chosen.filter((choice) => choice.source);
      const id = `profile-${Date.now().toString(36)}`;
      const flights = chosen.filter((choice) => !choice.source).map((choice) => `${choice.flightId} (${flightDate(choice.time)})`);
      const profile = {
        id,
        name,
        created: Date.now(),
        points,
        epsg,
        samples,
        series: sortSeries(series),
        length: samples.at(-1)?.d ?? length,
        vertexDistances: vertexDistances(points),
        sourceNote: [
          series.some((entry) => entry.kind === 'terrain')
            ? t('Terrain: swissALTI3D © swisstopo (profile service api3.geo.admin.ch).')
            : '',
          terrainYears
            ? t('swissALTI3D edition along the line: {years} (newest edition per 1-km tile, STAC ch.swisstopo.swissalti3d).', {
                years: terrainYears.min === terrainYears.max ? terrainYears.max : `${terrainYears.min}–${terrainYears.max}`,
              })
            : '',
          flights.length
            ? t('Surfaces: DSM-Raster of the swisstopo special flights {flights}.', { flights: flights.join(', ') })
            : '',
          own.length
            ? t('Own elevation rasters: {names}; heights in the reference of the file (not converted to LN02).', { names: own.map((choice) => choice.name).join(', ') })
            : '',
          newest
            ? t('Difference: height of the source minus the height of the newest DSM ({date}), at the samples both cover; positive = the source lies higher than on {date}.', { date: newest.date })
            : '',
          epsg === 2056
            ? t('Position CH1903+ / LV95 (EPSG:2056), heights LN02 (EPSG:5728); distance horizontal along the line.')
            : t('Position {crs}; distance horizontal along the line.', { crs: profileCrs(epsg) }),
        ]
          .filter(Boolean)
          .join(' '),
      };
      profile.removeLine = showResultLine(viewer, points, { name });
      profiles.set(id, profile);
      workspace.open({
        id,
        kind: 'profile',
        title: `${t('Elevation profile')} - ${name}`,
        onClose: () => remove(id),
      });
      // Offen bleiben für das nächste Profil: dieselbe Linie (gerechnet) zum
      // Bearbeiten, oder eine neue zeichnen.
      counter += 1;
      state.stage = 'ready';
      state.fresh = false;
      state.name = `${t('Profile')} ${counter + 1}`;
      hideDraft();
      setMessage(t('Profile "{name}" created. Edit the line, draw a new one or remove the lines from the map.', { name }), 'ok');
    } catch (error) {
      if (!state) return;
      state.stage = 'ready';
      showDraft();
      setMessage(
        error?.name === 'AbortError'
          ? t('Cancelled.')
          : t('Profile failed: {detail}', { detail: error?.message || String(error) }),
        error?.name === 'AbortError' ? 'info' : 'error',
      );
    } finally {
      controller = null;
      present();
    }
  }

  function remove(id) {
    const profile = profiles.get(id);
    if (!profile) return;
    profile.removeLine?.();
    profiles.delete(id);
    present();
  }

  /** Linie bearbeiten: Stützpunkte ziehen; danach die Quellen neu prüfen. */
  function startEdit() {
    if (!state?.points || state.stage === 'computing') return;
    stopPointer();
    hideDraft();
    const before = state.points;
    edit = editLine({
      viewer,
      owner: 'profile',
      points: before,
      color: DRAFT_COLOR,
      onChange: (points) => {
        if (!state) return;
        state.points = placeLine(points).points;
        present();
      },
      onDone: (points) => {
        edit = null;
        if (!state) return;
        state.fresh = true;
        void lineDrawn(points, { keepSelection: true });
      },
      onCancel: () => {
        edit = null;
        if (!state) return;
        state.points = before;
        state.stage = 'ready';
        showDraft();
        setMessage(t('Editing cancelled.'));
        present();
      },
    });
    if (!edit) {
      toast(
        t('{owner} is using the pointer — close it first.', {
          owner: translateKnown(pointerOwnerName(pointerOwner())),
        }),
      );
      return;
    }
    state.stage = 'editing';
    setMessage(t('Drag a vertex to move it. Enter or "Finish editing" applies the change, Esc cancels.'));
    present();
  }

  function finishEdit() {
    edit?.finish();
  }

  /**
   * "Höhenlinie löschen": die Linien aus der Karte nehmen (Entwurf und die
   * Linien der Profile); die Register bleiben, die Linie eines Profils lässt
   * sich in der Liste wieder einblenden. Danach eine neue Linie zeichnen.
   */
  function clearLines() {
    stopPointer();
    hideDraft();
    for (const profile of profiles.values()) {
      profile.removeLine?.();
      profile.removeLine = null;
    }
    if (state && state.stage !== 'computing') {
      state.points = null;
      state.fresh = false;
      state.choices = [];
      state.selected = new Set();
      state.stage = 'options';
      setMessage(t('Lines removed from the map. Draw a new line for the next profile.'));
    }
    present();
  }

  /** Linie eines Profils in der Karte zeigen oder ausblenden. */
  function toggleProfileLine(id) {
    const profile = profiles.get(id);
    if (!profile) return;
    if (profile.removeLine) {
      profile.removeLine();
      profile.removeLine = null;
    } else {
      profile.removeLine = showResultLine(viewer, profile.points, { name: profile.name });
    }
    present();
  }

  const savedText = (outcome, name) =>
    outcome.status === 'saved'
      ? t('Saved {count} files in "{folder}".', { count: 1, folder: outcome.folder })
      : outcome.status === 'downloaded'
        ? t('Downloaded {name}.', { name })
        : '';

  function exportCsv(id) {
    const profile = profiles.get(id);
    if (!profile || profile.busy) return;
    const files = [{ name: `${safeName(profile.name)}.csv`, bytes: new TextEncoder().encode(profileCsv(profile)), type: 'text/csv' }];
    void saver
      .writeFiles(files, { overwrite: true })
      .then((outcome) => {
        profile.exportStatus = savedText(outcome, files[0].name);
        profile.exportKind = 'ok';
      })
      .catch((error) => {
        profile.exportStatus = t('Export failed: {detail}', { detail: error?.message || String(error) });
        profile.exportKind = 'error';
      })
      .finally(present);
  }

  /**
   * PDF (A4 quer) direkt erzeugen und speichern; `map`: Übersichtskarte mit
   * der Profillinie links neben der Tabelle.
   */
  async function exportPdf(id, { map = true } = {}) {
    const profile = profiles.get(id);
    if (!profile || profile.busy) return;
    // Den Ordnerdialog noch im Klick öffnen; das PDF braucht danach Zeit.
    const folder = saver.canPickFolder ? saver.ensureFolder() : Promise.resolve(null);
    profile.busy = true;
    profile.exportStatus = t('Creating the PDF …');
    profile.exportKind = 'info';
    present();
    try {
      const dir = await folder;
      if (saver.canPickFolder && !dir) {
        profile.exportStatus = '';
        return;
      }
      const { bytes, mapError } = await createProfilePdf(profile, { includeMap: map, fetchImpl });
      const name = `${safeName(profile.name)}.pdf`;
      const outcome = await saver.writeFiles([{ name, bytes, type: 'application/pdf' }], { overwrite: true });
      profile.exportStatus = savedText(outcome, name);
      profile.exportKind = mapError ? 'warn' : 'ok';
      if (mapError) profile.exportStatus += ` ${t('Map not available ({detail}).', { detail: mapError })}`;
    } catch (error) {
      const cancelled = error?.name === 'AbortError';
      profile.exportStatus = cancelled ? '' : t('Export failed: {detail}', { detail: error?.message || String(error) });
      profile.exportKind = 'error';
    } finally {
      profile.busy = false;
      present();
    }
  }

  function flyTo(id) {
    const profile = profiles.get(id);
    if (!profile) return;
    workspace.activate(null);
    const sphere = Cesium.BoundingSphere.fromPoints(profile.points.map((point) => point.position));
    viewer.camera.flyToBoundingSphere(sphere, {
      duration: 1.5,
      offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-45), sphere.radius * 3),
    });
  }

  function close() {
    stopPointer();
    hideDraft();
    controller?.abort();
    state = null;
    present();
  }

  const disconnect = connect({
    openProfileTool: open,
    closeProfileTool: close,
    setProfileTool: update,
    drawProfileLine: drawLine,
    editProfileLine: startEdit,
    finishProfileEdit: finishEdit,
    clearProfileLines: clearLines,
    toggleProfileLine,
    showProfile: (id) => workspace.activate(id),
    removeProfile: (id) => workspace.close(id),
    computeProfile: () => void compute(),
    cancelProfile: () => controller?.abort(),
    exportProfileCsv: exportCsv,
    exportProfilePdf: (id, options) => void exportPdf(id, options),
    flyToProfile: flyTo,
  });
  const offLocale = onLocaleChange(() => {
    for (const profile of profiles.values()) profile.view = null;
    present();
  });
  present();

  return {
    open,
    close,
    getProfiles: () => [...profiles.values()],
    /** Alle Profile als Werte (Projektdatei). */
    snapshot: () =>
      [...profiles.values()].map(({ removeLine, view: _view, busy: _busy, exportStatus: _status, exportKind: _kind, points, ...profile }) => ({
        ...profile,
        lineVisible: Boolean(removeLine),
        points: points.map(({ position, ...point }) => ({ ...point, position: { x: position.x, y: position.y, z: position.z } })),
      })),
    /** Gespeicherte Profile mit ihren Registern anlegen; die Karte bleibt vorne. */
    restore(list) {
      for (const { lineVisible, ...saved } of list) {
        const profile = { ...saved, points: saved.points.map((point) => ({ ...point, position: Cesium.Cartesian3.clone(point.position) })) };
        profile.removeLine = lineVisible ? showResultLine(viewer, profile.points, { name: profile.name }) : null;
        profiles.set(profile.id, profile);
        workspace.open({ id: profile.id, kind: 'profile', title: `${t('Elevation profile')} - ${profile.name}`, onClose: () => remove(profile.id) }, { show: false });
      }
      counter = Math.max(counter, profiles.size);
      present();
    },
    clear() {
      for (const id of [...profiles.keys()]) workspace.close(id);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      close();
      for (const id of [...profiles.keys()]) remove(id);
      disconnect?.();
      offLocale?.();
      publish(null);
    },
  };
}
