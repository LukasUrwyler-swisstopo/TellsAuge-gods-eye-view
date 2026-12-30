import * as Cesium from 'cesium';
import { rememberAssetExtent, zoomFlatMapToBox } from '../ui/zoomToLayer.js';
import { formatNumber, onLocaleChange, t } from '../i18n/index.js';
import { SPECIAL_FLIGHT_GROUPS, layerForAsset } from '../layers/swissSpecialFlights/model.js';
import { inSwissPerimeter, wgs84ToLv95 } from '../data/lv95.js';
import { sharedSpecialFlightIndex } from '../layers/swissSpecialFlights/flightIndex.js';
import { worldClock } from '../time/worldClock.js';
import { openLayerGroup } from '../ui/layerPanel/groupState.js';
import { createFileSaver } from '../export/fileSaver.js';
import { useWorkspaceStore } from '../ui/stores/workspace.js';
import { applicationPinia } from '../ui/vueRuntime.js';

/**
 * @file Register "STAC - Item/Asset 1, 2 …": das STAC-Monitoring-Tool
 * (stac-monitor/) im Browser, auf Wunsch mehrmals (je Register eigene Filter,
 * Auswahl und Aufträge; die Brücke hält die geladene Collection für alle). Die
 * Arbeit macht die lokale Python-Brücke (../../../stac/stac_bridge.py) mit den
 * Funktionen aus stac-monitor/api/stac_api.py; Zugangsdaten und Proxy bleiben
 * dort. Hier liegen nur Filter, Auswahl und Anzeige.
 *
 * Ablauf wie im Tkinter-GUI, immer auf PROD und ohne Anmeldung (Lesen ist
 * öffentlich): Die Brücke lädt die ITEM-Liste schon beim Start von Tell’s
 * Auge (parallel zur 3D-Ansicht) → filtern → auswählen → prüfen (HEAD), Links
 * exportieren, herunterladen. "Zoom to Asset" ersetzt den angedockten map.geo.admin-Viewer:
 * die Ebene des Assets einschalten, Zeitachse auf seine Befliegung, Asset in
 * den Vordergrund, Dark Canvas an, Register "Normal", hinzoomen.
 * @module stacMonitor/stacMonitorTool
 */

export const STAC_MONITOR_TAB = 'stac-monitor';
const BRIDGE = '/stac-bridge';
const POLL_MS = 700;
/** So viele Items zeichnet die Liste auf einmal (Auswahl gilt für alle). */
export const RENDER_PAGE = 250;
/** Der STAC-Monitor arbeitet nur auf der Produktion. */
const ENV = 'PROD';
/** Gruppen-Schlüssel im Contents Pane (ui/layerPanel.js, PANEL_GROUPS). */
const PANEL_GROUP_KEYS = Object.freeze({
  kry: 'group:Switzerland/swisstopo/Special flights - swisstopo/Cryosphere / GLAMOS',
  ram: 'group:Switzerland/swisstopo/Special flights - swisstopo/Rapid Mapping',
});

/** So viele Einzelphotos öffnet "Zoom to Asset" auf einmal, je ein Register. */
export const MAX_PHOTOS = 6;

/** Auftragstyp beim Öffnen: Alle (leerer Präfix der Item-IDs). */
export const DEFAULT_TYP = '';
/** Dateiendungen beim Öffnen: nur tif/tiff und copc.laz/laz (Vorgabe von Lukas). */
export const DEFAULT_EXTS = Object.freeze(['.tif', '.tiff', '.copc.laz', '.laz']);

export const EMPTY_FILTERS = Object.freeze({
  year: '',
  area: '',
  search: '',
  exts: [],
  term: '',
  errors: false,
  noThumb: false,
});

class BridgeError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

/** Die Brücke über den Vite-Proxy rufen; Fehler als BridgeError. */
export async function callBridge(fetchImpl, path, body, { signal } = {}) {
  let response;
  try {
    response = await fetchImpl(`${BRIDGE}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'X-GEV-Request': '1',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new BridgeError(t('The app server does not answer.'), 'offline');
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    /* keine JSON-Antwort */
  }
  if (!response.ok || data?.ok === false) {
    const code = data?.error || `http-${response.status}`;
    const message =
      code === 'bridge-not-running'
        ? t('The STAC bridge is not running. Start Tell’s Auge with TellsAuge.bat; it starts the bridge.')
        : code === 'bridge-unreachable'
          ? t('The STAC bridge does not answer. Restart Tell’s Auge.')
          : data?.hint || data?.error || `HTTP ${response.status}`;
    throw new BridgeError(message, code);
  }
  return data;
}

/** WGS84-Ausdehnung [W, S, O, N] eines Items (bbox, sonst Geometrie). */
export function itemBounds(item) {
  const bbox = item?.bbox;
  if (Array.isArray(bbox) && bbox.length >= 4)
    return bbox.length >= 6 ? [bbox[0], bbox[1], bbox[3], bbox[4]] : bbox.slice(0, 4);
  const points = [];
  const walk = (value) => {
    if (Array.isArray(value) && typeof value[0] === 'number') points.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
  };
  walk(item?.geometry?.coordinates);
  if (!points.length) return null;
  const lons = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

/** Gesamtzustand der geprüften Assets eines Items: ok, err oder leer. */
export function itemCheckKind(item) {
  let ok = 0;
  for (const asset of item.assets) {
    if (asset.kind === 'err' || asset.kind === 'warn') return 'err';
    if (asset.kind === 'ok') ok += 1;
  }
  return ok && ok === item.assets.length ? 'ok' : '';
}

/**
 * Spalte "Typ": Format und Endung, z.B. "COG / .tif" oder "COPC / .laz".
 * Massgebend ist der STAC-Medientyp (`profile=cloud-optimized`,
 * `application/vnd.laszip+copc`); fehlt er, der Dateiname.
 */
export function assetTypeLabel(asset) {
  const ext = String(asset?.ext || '');
  const media = String(asset?.mediaType || '').toLowerCase();
  const key = String(asset?.key || '').toLowerCase();
  if (media.includes('profile=cloud-optimized')) return `COG / ${ext}`;
  if (media.includes('copc') || key.endsWith('.copc.laz')) return `COPC / ${ext}`;
  if (media.includes('geotiff')) return `GeoTIFF / ${ext}`;
  if (!media && asset?.cog) return `COG / ${ext}`;
  return ext;
}

/**
 * Einzelfotos (EBO/EBN, Vorschaubilder) als JPG: im STAC nur mit einem
 * Punkt, ohne Bildausschnitt und Blickrichtung – nicht lagerichtig auf der
 * Karte darstellbar. "Zoom to Asset" öffnet sie darum in einem eigenen
 * Register "Einzelphoto - EBO/EBN" (StacPhotoView.vue).
 * @param {string} selection Auswahl-Id "ITEM::ASSET".
 */
export function isPhotoSelection(selection) {
  const key = String(selection || '');
  return /\.jpe?g$/i.test(key.slice(key.indexOf('::') + 2));
}

/** Art eines Fotos aus dem Dateinamen: "EBO" (oblique), "EBN" (nadir) oder "". */
export function photoKind(assetKey) {
  const match = /-(ebo|ebn)-photo\.jpe?g$/i.exec(String(assetKey || ''));
  return match ? match[1].toUpperCase() : '';
}

/**
 * Felder einer STAC-Asset-Beschreibung ("Area: BLATTEN, CameraSystem: …,
 * Commentary: …"). Ein Feld beginnt mit ", Name: "; Kommas in einem Wert
 * ohne folgenden Doppelpunkt bleiben im Wert.
 * @returns {Record<string, string>}
 */
export function parseAssetDescription(text) {
  const source = String(text || '');
  const pattern = /(?:^|,\s*)([A-Z][A-Za-z ]{0,40}):\s/g;
  const marks = [];
  for (let match = pattern.exec(source); match; match = pattern.exec(source))
    marks.push({ key: match[1].trim(), start: match.index, value: match.index + match[0].length });
  const fields = {};
  marks.forEach((mark, i) => {
    fields[mark.key] = source.slice(mark.value, marks[i + 1]?.start ?? source.length).trim();
  });
  return fields;
}

/**
 * Titel des Foto-Registers: "Einzelphoto - EBO", "Einzelphoto - EBN" oder
 * "Vorschaubild", mit der Aufnahmezeit (UTC), damit mehrere Register
 * unterscheidbar sind: "Einzelphoto - EBO 08:09:36".
 */
export function photoTabTitle(assetKey, datetime = null) {
  const kind = photoKind(assetKey);
  const base = kind
    ? `${t('Single photo')} - ${kind}`
    : /^thumbnail\./i.test(String(assetKey || '')) ? t('Thumbnail') : t('Single photo');
  const ms = Date.parse(datetime);
  return Number.isFinite(ms) ? `${base} ${new Date(ms).toISOString().slice(11, 19)}` : base;
}

/**
 * Was "Zoom to Asset" mit der Auswahl tut: bis zu MAX_PHOTOS Einzelphotos
 * öffnen, genau ein anderes Asset zeigen, sonst ein Hinweis neben dem Knopf.
 * @returns {{kind: 'photos'|'asset'|'note', note?: string}}
 */
export function zoomPlan(selection) {
  const list = [...selection];
  const photos = list.filter(isPhotoSelection).length;
  if (list.length && photos === list.length)
    return photos <= MAX_PHOTOS
      ? { kind: 'photos' }
      : { kind: 'note', note: t('At most {count} single photos at a time.', { count: MAX_PHOTOS }) };
  if (list.length === 1) return { kind: 'asset' };
  return { kind: 'note', note: list.length ? t('Please select only one asset.') : t('Please select an asset.') };
}

/** Die Asset-Ids eines Items in der Auswahl: alle, einige, keine. */
export function selectionState(item, selected) {
  const ids = item.assets.map((asset) => `${item.id}::${asset.key}`);
  const count = ids.filter((id) => selected.has(id)).length;
  return count === 0 ? 'none' : count === ids.length ? 'all' : 'some';
}

export function initStacMonitor({
  viewer,
  dataManager = null,
  /** Dark Canvas für gezeigte Assets (app/basemapAutomation.js, `shown`). */
  darkCanvas = null,
  publish,
  connect,
  toast = () => {},
  fetchImpl = (...args) => globalThis.fetch(...args),
  saver = createFileSaver({ id: 'gev-stac-monitor' }),
  workspace = useWorkspaceStore(applicationPinia()),
  index = sharedSpecialFlightIndex(),
  clock = worldClock,
}) {
  let destroyed = false;
  const call = (path, body) => callBridge(fetchImpl, path, body);
  /** Offene STAC-Monitore je Register-Id (STAC-Monitor 1, 2 …). */
  const monitors = new Map();
  /** Zuletzt benutzter Monitor: Aktionen ohne Register-Id gehen an ihn. */
  let currentId = null;

  /**
   * Alle Monitore veröffentlichen: `instances` je Register-Id, `monitors` als
   * nummerierte Liste (Bereich "Werkzeuge"), dazu oben der Zustand des
   * zuletzt benutzten Monitors (frühere Form, ein Monitor).
   */
  function publishAll() {
    if (destroyed) return;
    const list = [...monitors.values()];
    if (!list.length) {
      publish(null);
      return;
    }
    const current = monitors.get(currentId) ?? list.at(-1);
    publish({
      ...(current.view() ?? {}),
      currentId: current.tabId,
      instances: Object.fromEntries(list.map((monitor) => [monitor.tabId, monitor.view()])),
      monitors: list.map((monitor) => ({
        id: monitor.tabId,
        number: monitor.number,
        title: monitor.title(),
        busy: Boolean(monitor.view()?.busy),
        itemsLoaded: Boolean(monitor.view()?.itemsLoaded),
      })),
    });
  }

  /** Ein STAC-Monitor (ein Register) mit eigenem Filter, Auswahl und Auftrag. */
  function createMonitor(tabId, number) {
    let state = null;
    let filterTimer = null;
    let logTimer = null;
    let itemsRequest = 0;
    let lastView = null;
    const title = () => t('STAC - Item/Asset {number}', { number });

    function fresh() {
      return {
        status: null,
        connecting: true,
        env: ENV,
        // Vorgabe: Auftragstyp Alle, nur Raster (tif/tiff) und Punktwolken (copc.laz/laz).
        typ: DEFAULT_TYP,
        filters: { ...EMPTY_FILTERS, search: DEFAULT_TYP, exts: [...DEFAULT_EXTS] },
        items: [],
        itemCount: 0,
        assetCount: 0,
        collectionCount: 0,
        faulty: false,
        checkedOnce: false,
        selected: new Set(),
        // Items sind immer aufgeklappt; hier stehen die von Hand zugeklappten.
        collapsed: new Set(),
        shown: RENDER_PAGE,
        job: null,
        folder: '',
        preview: null,
        detail: null,
        message: '',
        messageKind: 'info',
        stats: '',
        log: [],
        logSeq: 0,
        logOpen: false,
      };
    }

    function present() {
      if (destroyed) return;
      if (!state) {
        lastView = null;
        publishAll();
        return;
      }
      const s = state;
      const ram = s.typ === 'ram' || s.filters.search.toLowerCase().startsWith('ram');
      const photoCount = [...s.selected].every(isPhotoSelection) ? s.selected.size : 0;
      lastView = {
        tabId,
        number,
        title: title(),
        ...s,
        selectedCount: s.selected.size,
        // Nur Fotos (JPG) gewählt: "Zoom to Asset" öffnet je eines als Register.
        photoCount,
        // Hinweis neben "Zoom to Asset" (mehrere Assets, zu viele Fotos).
        zoomNote: s.zoomNote || '',
        ram,
        busy: Boolean(s.job && !s.job.finished),
        ready: Boolean(s.status?.ok),
        itemsLoaded: s.collectionCount > 0,
        visibleItems: s.items.slice(0, s.shown),
        more: Math.max(0, s.items.length - s.shown),
        allExpanded: s.items.length > 0 && !s.items.some((item) => s.collapsed.has(item.id)),
        loadingHint: loadingHint(s),
      };
      publishAll();
    }

    /** Blauer Hinweis unter dem Ribbon, solange geladen wird. */
    function loadingHint(s) {
      if (s.job?.kind !== 'load' || s.job.finished) return null;
      return {
        label: t('ITEMs and ASSETs are loading …'),
        detail: s.loadedSoFar ? t('{count} items so far', { count: formatNumber(s.loadedSoFar) }) : '',
      };
    }

    const say = (message, kind = 'info') => {
      if (!state) return;
      state.message = message;
      state.messageKind = kind;
      present();
    };

    const fail = (error) => {
      if (error?.name === 'AbortError') return;
      say(error?.message || String(error), 'error');
    };

    // ── Brücke: Status, Log ──
    async function refreshStatus() {
      try {
        const status = await call('/api/status');
        if (!state) return;
        state.status = status;
        state.env = ENV;
        state.folder ||= status.defaultFolder || '';
        if (status.error) say(status.error, 'error');
      } catch (error) {
        if (state) state.status = null;
        fail(error);
      } finally {
        if (state) state.connecting = false;
        present();
      }
    }

    async function pollLog() {
      if (!state || !state.status?.ok) return;
      try {
        const data = await call(`/api/log?seq=${state.logSeq}`);
        if (!state) return;
        if (data.lines?.length) {
          state.log = [...state.log, ...data.lines].slice(-400);
          // "Paginierung … bisher N Items geladen" (stac_api.get_collection_items)
          for (const line of data.lines) {
            const match = /bisher (\d+) Items/.exec(line);
            if (match) state.loadedSoFar = Number(match[1]);
          }
          present();
        }
        state.logSeq = data.seq ?? state.logSeq;
      } catch {
        /* das Log ist Beigabe */
      }
    }

    function startLogPolling() {
      clearInterval(logTimer);
      logTimer = setInterval(() => void pollLog(), 2000);
    }

    // ── Items ──
    async function refreshItems({ keepCollapsed = true } = {}) {
      if (!state?.status?.ok) return;
      const request = ++itemsRequest;
      try {
        const data = await call('/api/items', { filters: state.filters });
        if (!state || request !== itemsRequest) return;
        state.items = data.items || [];
        state.itemCount = data.itemCount || 0;
        state.assetCount = data.assetCount || 0;
        state.collectionCount = data.collectionCount || 0;
        state.faulty = Boolean(data.faulty);
        state.shown = RENDER_PAGE;
        // Neu geladen: wieder alles aufgeklappt.
        if (!keepCollapsed) state.collapsed = new Set();
        state.stats = state.collectionCount
          ? t('{items} item(s) | {assets} asset(s) (whole collection: {total} items)', {
              items: state.itemCount,
              assets: state.assetCount,
              total: state.collectionCount,
            })
          : '';
        present();
      } catch (error) {
        fail(error);
      }
    }

    function scheduleItems() {
      clearTimeout(filterTimer);
      filterTimer = setTimeout(() => void refreshItems(), 250);
    }

    // ── Aufträge (Laden, Prüfen, Download) ──
    async function runJob(kind, path, body, handlers) {
      if (!state || (state.job && !state.job.finished)) return;
      let id;
      try {
        id = (await call(path, body)).job;
      } catch (error) {
        fail(error);
        return;
      }
      await followJob(id, kind, handlers);
    }

    /** Einen Auftrag der Brücke bis zum Ende verfolgen, auch einen schon laufenden. */
    async function followJob(id, kind, { onResults, onDone } = {}) {
      if (!state) return;
      state.job = { id, kind, done: 0, total: 0, finished: false, current: null };
      present();
      let cursor = 0;
      while (state?.job?.id === id) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (!state || state.job?.id !== id) return;
        let snap;
        try {
          snap = await call(`/api/job?id=${encodeURIComponent(id)}&cursor=${cursor}`);
        } catch (error) {
          fail(error);
          state.job = null;
          present();
          return;
        }
        cursor = snap.cursor;
        if (snap.results?.length) onResults?.(snap.results);
        state.job = { id, kind, done: snap.done, total: snap.total, finished: snap.finished, current: snap.current };
        void pollLog();
        if (snap.finished) {
          state.job = null;
          if (snap.error) say(snap.error, 'error');
          else if (snap.cancelled) say(t('Cancelled.'));
          else {
            await onDone?.(snap);
            if (snap.summary) say(snap.summary, 'ok');
          }
          present();
          return;
        }
        present();
      }
    }

    function patchAssets(results) {
      const byId = new Map(results.map((result) => [result.id, result]));
      for (const item of state.items)
        for (const asset of item.assets) {
          const result = byId.get(`${item.id}::${asset.key}`);
          if (!result) continue;
          if (result.status !== undefined) Object.assign(asset, { status: result.status, kind: result.kind, size: result.size, modified: result.modified });
          if (result.state) asset.download = result.state;
        }
    }

    // ── Aktionen ──
    async function open() {
      if (!state) {
        state = fresh();
        present();
        void refreshStatus().then(() => {
          // Inzwischen geschlossen: kein Log-Polling mehr starten.
          if (!state) return;
          startLogPolling();
          void pollLog();
          syncItems();
        });
      }
      currentId = tabId;
      workspace.open({
        id: tabId,
        kind: 'stac-monitor',
        title: title(),
        onClose: () => closeMonitor(tabId),
      });
      publishAll();
    }

    function toggle() {
      if (workspace.active === tabId) workspace.activate(null);
      else void open();
    }

    /**
     * Die Brücke lädt die Collection schon beim Start (stac_bridge.py): läuft
     * das noch, mitlesen; ist sie da, zeigen; nie geladen oder fehlgeschlagen:
     * jetzt laden. Einen Knopf "ITEM-Liste laden" braucht es darum nicht.
     */
    function syncItems() {
      const status = state?.status;
      if (!status?.ok) return;
      if (status.loadJob) startLoad(() => followJob(status.loadJob, 'load', afterLoad));
      else if (status.itemsLoaded) void refreshItems({ keepCollapsed: false });
      else loadItems();
    }

    /** Laden fertig: die Items der ganzen Collection zeigen. */
    const afterLoad = {
      onDone: async () => {
        state.status = { ...state.status, itemsLoaded: 1 };
        await refreshItems({ keepCollapsed: false });
      },
    };

    function startLoad(run) {
      if (!state || (state.job && !state.job.finished)) return;
      state.items = [];
      state.loadedSoFar = 0;
      state.selected = new Set();
      state.checkedOnce = false;
      state.filters = { ...state.filters, errors: false, noThumb: false };
      say(t('Loading the item list …'));
      void run();
    }

    /** Ganze Collection (neu) laden; die Brücke lädt nie zweimal zugleich. */
    function loadItems() {
      // Keine Anmeldung nötig: die STAC-API ist zum Lesen öffentlich.
      if (!state?.status?.ok) {
        say(t('The STAC bridge does not answer. Restart Tell’s Auge.'), 'warn');
        return;
      }
      startLoad(() => runJob('load', '/api/load', {}, afterLoad));
    }

    function setFilter(patch = {}) {
      if (!state) return;
      const next = { ...state.filters };
      for (const key of ['year', 'area', 'search', 'term'])
        if (typeof patch[key] === 'string') next[key] = patch[key];
      if (typeof patch.ext === 'string') {
        const exts = new Set(next.exts);
        const preset = state.status?.extPresets?.find(([label]) => label === patch.ext)?.[1] || [];
        const on = preset.every((ext) => exts.has(ext));
        for (const ext of preset) on ? exts.delete(ext) : exts.add(ext);
        next.exts = [...exts];
      }
      // Die Umschalter (wie im GUI) setzen die Auswahl zurück.
      let toggled = false;
      for (const key of ['errors', 'noThumb'])
        if (patch.toggle === key) {
          next[key] = !next[key];
          toggled = true;
        }
      if (typeof patch.typ === 'string') {
        // Auftragstyp füllt die Suche vor, wenn sie leer ist oder ein Typ war.
        const known = (state.status?.auftragstypen || []).map(([, prefix]) => prefix);
        state.typ = patch.typ;
        if (!next.search || known.includes(next.search)) next.search = patch.typ;
        if (patch.typ !== 'ram') next.noThumb = false;
      }
      state.filters = next;
      if (toggled) state.selected = new Set();
      present();
      if (toggled) void refreshItems();
      else scheduleItems();
    }

    function select(patch = {}) {
      if (!state) return;
      const selected = new Set(state.selected);
      if (patch.all !== undefined) {
        if (patch.all) for (const item of state.items) for (const asset of item.assets) selected.add(`${item.id}::${asset.key}`);
        else selected.clear();
      } else if (patch.item) {
        const item = state.items.find((entry) => entry.id === patch.item);
        if (item) {
          const on = selectionState(item, selected) !== 'all';
          for (const asset of item.assets) {
            const id = `${item.id}::${asset.key}`;
            on ? selected.add(id) : selected.delete(id);
          }
        }
      } else if (patch.asset) {
        selected.has(patch.asset) ? selected.delete(patch.asset) : selected.add(patch.asset);
      }
      state.selected = selected;
      state.zoomNote = '';
      present();
    }

    function expand(patch = {}) {
      if (!state) return;
      const collapsed = new Set(state.collapsed);
      if (patch.all !== undefined) {
        if (patch.all) collapsed.clear();
        else for (const item of state.items) collapsed.add(item.id);
      } else if (patch.item) {
        collapsed.has(patch.item) ? collapsed.delete(patch.item) : collapsed.add(patch.item);
      }
      state.collapsed = collapsed;
      present();
    }

    function showMore() {
      if (!state) return;
      state.shown += RENDER_PAGE;
      present();
    }

    function checkAssets() {
      if (!state?.items.length) return;
      say(t('Checking all listed assets (HTTP HEAD) …'));
      for (const item of state.items) for (const asset of item.assets) Object.assign(asset, { status: '⟳', kind: 'pending' });
      void runJob('check', '/api/check', { filters: state.filters }, {
        onResults: (results) => patchAssets(results),
        onDone: async (snap) => {
          state.checkedOnce = true;
          state.stats = snap.summary;
          await refreshItems();
        },
      });
    }

    async function exportLinks(kind) {
      if (!state) return;
      if (!state.selected.size) {
        say(t('Select assets first.'), 'warn');
        return;
      }
      try {
        const data = await call('/api/export', {
          kind,
          filters: state.filters,
          selection: [...state.selected],
        });
        state.preview = { kind, content: data.content, filename: data.filename, message: data.message, status: '' };
        present();
      } catch (error) {
        fail(error);
      }
    }

    async function savePreview() {
      const preview = state?.preview;
      if (!preview) return;
      const type = preview.filename.endsWith('.json') ? 'application/geo+json' : 'text/plain';
      try {
        const outcome = await saver.writeFiles(
          [{ name: preview.filename, bytes: new TextEncoder().encode(preview.content), type }],
          { overwrite: true },
        );
        if (!state?.preview) return;
        state.preview.status =
          outcome.status === 'saved'
            ? t('Saved {count} files in "{folder}".', { count: 1, folder: outcome.folder })
            : outcome.status === 'downloaded'
              ? t('Downloaded {name}.', { name: preview.filename })
              : '';
        present();
      } catch (error) {
        if (state?.preview) state.preview.status = t('Export failed: {detail}', { detail: error?.message || String(error) });
        present();
      }
    }

    async function chooseFolder() {
      if (!state) return;
      try {
        say(t('Choose the folder in the dialog on the desktop …'));
        const data = await call('/api/choose-folder', { initial: state.folder });
        if (data.folder) state.folder = data.folder;
        say(data.folder ? t('Folder: {folder}', { folder: data.folder }) : t('No folder chosen.'));
      } catch (error) {
        fail(error);
      }
    }

    function setFolder(folder) {
      if (!state) return;
      state.folder = String(folder || '');
      present();
    }

    function downloadAssets() {
      if (!state) return;
      if (!state.selected.size) {
        say(t('Select assets first.'), 'warn');
        return;
      }
      if (!state.folder.trim()) {
        say(t('Choose a folder first.'), 'warn');
        return;
      }
      say(t('Downloading {count} assets to {folder} (one subfolder per item) …', { count: state.selected.size, folder: state.folder }));
      void runJob('download', '/api/download', {
        filters: state.filters,
        selection: [...state.selected],
        folder: state.folder,
      }, { onResults: (results) => patchAssets(results) });
    }

    async function cancelJob() {
      const id = state?.job?.id;
      if (!id) return;
      try {
        await call('/api/cancel', { id });
      } catch (error) {
        fail(error);
      }
    }

    async function showDetail(id) {
      if (!state) return;
      try {
        const data = await call(`/api/item?id=${encodeURIComponent(id)}`);
        state.detail = { id, json: JSON.stringify(data.item, null, 2) };
        present();
      } catch (error) {
        fail(error);
      }
    }

    function closeOverlay() {
      if (!state) return;
      state.preview = null;
      state.detail = null;
      present();
    }

    // ── Zoom to Asset ──
    async function zoomToAsset() {
      if (!state) return;
      const plan = zoomPlan(state.selected);
      state.zoomNote = plan.note || '';
      if (plan.kind === 'note') {
        present();
        return;
      }
      if (plan.kind === 'photos') {
        await openPhotos([...state.selected]);
        return;
      }
      const [selection] = state.selected;
      const split = selection.indexOf('::');
      const itemId = selection.slice(0, split);
      const assetKey = selection.slice(split + 2);
      let item;
      try {
        [item] = (await call('/api/globe', { filters: state.filters, selection: [selection] })).items || [];
      } catch (error) {
        fail(error);
        return;
      }
      if (!item) {
        say(t('The asset is no longer in the list.'), 'warn');
        return;
      }
      const time = Date.parse(item.properties?.datetime);
      const descriptor = layerForAsset(itemId, assetKey);
      const module = descriptor && dataManager?.layers?.get(descriptor.id)?.module;
      // Register "Normal": die Karte zeigen.
      workspace.activate(null);
      if (module) {
        // Die Gruppe im Contents Pane aufklappen, damit die Ebene sichtbar ist.
        for (const key of [
          'group:Switzerland',
          'group:Switzerland/swisstopo',
          'group:Switzerland/swisstopo/Special flights - swisstopo',
          PANEL_GROUP_KEYS[descriptor.group],
        ])
          openLayerGroup(key);
        try {
          await dataManager.setEnabled(descriptor.id, true, { origin: 'user' });
          // Das Asset steht im Viewer: Dark Canvas an (nur über diesen Knopf).
          darkCanvas?.shown?.(descriptor.id);
        } catch (error) {
          fail(error);
        }
        // Zeitachse auf die Befliegung: die Ebene zeigt deren Jahr.
        if (Number.isFinite(time)) clock.seek(time);
        try {
          await index.ensure();
        } catch {
          /* das Verzeichnis meldet seinen Fehler selbst */
        }
        // Mehrere Befliegungen am selben Ort: diese in den Vordergrund.
        if (typeof module.runProbeAction === 'function')
          for (let attempt = 0; attempt < 20; attempt += 1) {
            if (module.runProbeAction('front', itemId)) break;
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
      }
      const bounds = itemBounds(item);
      if (bounds) {
        const [west, south, east, north] = bounds;
        rememberAssetExtent([west, south, east, north]);
        const padX = Math.max(0.002, (east - west) * 0.1);
        const padY = Math.max(0.002, (north - south) * 0.1);
        // In der 2D-Projektion fährt die Karte hin (die Globus-Kamera ruht dort).
        if (!zoomFlatMapToBox([west, south, east, north]))
          viewer.camera.flyTo({
            destination: Cesium.Rectangle.fromDegrees(west - padX, south - padY, east + padX, north + padY),
            duration: 1.5,
          });
      }
      const date = Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : '';
      const text = module
        ? t('{asset} ({date}) is shown in the foreground of the layer {layer}.', {
            asset: assetKey,
            date,
            layer: `${descriptor.panelName} · ${SPECIAL_FLIGHT_GROUPS[descriptor.group]}`,
          })
        : t('{asset} has no layer of its own; zoomed to its flight.', { asset: assetKey });
      say(text, module ? 'ok' : 'info');
      toast(text);
    }

    /**
     * Fotos (JPG) zeigen, ohne Georeferenz: je Foto ein Register "Einzelphoto -
     * EBO/EBN HH:MM:SS" (höchstens MAX_PHOTOS auf einmal); dasselbe Foto
     * nochmals ersetzt sein Register. Die Daten stehen im Register selbst, es
     * bleibt auch nach dem Schliessen des STAC-Monitors bestehen.
     */
    async function openPhotos(selections) {
      let items;
      try {
        items = (await call('/api/globe', { filters: state.filters, selection: selections })).items || [];
      } catch (error) {
        fail(error);
        return;
      }
      if (!state) return;
      const byId = new Map(items.map((item) => [item.id, item]));
      let missing = 0;
      for (const selection of selections) {
        const split = selection.indexOf('::');
        const itemId = selection.slice(0, split);
        const assetKey = selection.slice(split + 2);
        const item = byId.get(itemId);
        const asset = item?.assets?.[assetKey];
        if (!asset?.href) {
          missing += 1;
          continue;
        }
        const listed = state.items.find((entry) => entry.id === itemId)?.assets?.find((entry) => entry.key === assetKey);
        const fields = parseAssetDescription(asset.description);
        const [lon, lat] = item.geometry?.type === 'Point' ? item.geometry.coordinates : [Number.NaN, Number.NaN];
        let point = null;
        if (Number.isFinite(lon) && Number.isFinite(lat)) {
          const [east, north] = wgs84ToLv95(lon, lat);
          point = inSwissPerimeter(east, north) ? { lon, lat, east, north } : { lon, lat };
        }
        const time = item.properties?.datetime || null;
        workspace.open({
          id: `stac-photo-${selection.replace(/[^\w-]+/g, '_')}`,
          kind: 'stac-photo',
          title: photoTabTitle(assetKey, time),
          photo: {
            kind: photoKind(assetKey),
            itemId,
            fileName: assetKey,
            href: asset.href,
            time,
            area: fields.Area || listed?.area || '',
            camera: fields.CameraSystem || '',
            comment: fields.Commentary || '',
            point,
          },
        });
      }
      if (missing) {
        state.zoomNote = t('The asset is no longer in the list.');
        present();
      }
    }

    function close() {
      clearTimeout(filterTimer);
      clearInterval(logTimer);
      logTimer = null;
      // Ein laufender Auftrag läuft in der Brücke weiter; ein neues Öffnen
      // zeigt die geladenen Items wieder.
      state = null;
      present();
    }


    return {
      tabId,
      number,
      title,
      view: () => lastView,
      open,
      toggle,
      loadItems,
      setFilter,
      select,
      expand,
      showMore,
      checkAssets,
      exportLinks: (kind) => void exportLinks(kind),
      savePreview: () => void savePreview(),
      chooseFolder: () => void chooseFolder(),
      setFolder,
      downloadAssets,
      cancelJob: () => void cancelJob(),
      showDetail: (id) => void showDetail(id),
      closeOverlay,
      zoomToAsset: () => void zoomToAsset(),
      toggleLog: () => {
        if (!state) return;
        state.logOpen = !state.logOpen;
        present();
      },
      // Sprache gewechselt: Texte neu.
      refresh: present,
      close,
    };
  }

  /** Kleinste freie Nummer: nach dem Schliessen aller wieder ab 1. */
  function nextNumber() {
    const used = new Set([...monitors.values()].map((monitor) => monitor.number));
    let number = 1;
    while (used.has(number)) number += 1;
    return number;
  }

  /** "STAC-Monitor neu öffnen": ein weiteres Register. */
  function newMonitor() {
    const number = nextNumber();
    // Der erste behält die bisherige Register-Id.
    const tabId = number === 1 ? STAC_MONITOR_TAB : `${STAC_MONITOR_TAB}-${number}`;
    const monitor = createMonitor(tabId, number);
    monitors.set(tabId, monitor);
    currentId = tabId;
    return monitor.open();
  }

  /** Register geschlossen (workspace onClose): den Monitor aufräumen. */
  function closeMonitor(tabId) {
    const monitor = monitors.get(tabId);
    if (!monitor) return;
    monitors.delete(tabId);
    monitor.close();
    if (currentId === tabId) currentId = [...monitors.keys()].at(-1) ?? null;
    publishAll();
  }

  /** Den letzten zeigen, sonst einen neuen öffnen. */
  function open() {
    const last = monitors.get(currentId) ?? [...monitors.values()].at(-1);
    return last ? last.open() : newMonitor();
  }

  /** Ribbon: aktiver Monitor → zurück zur Karte, sonst open(). */
  function toggleAny() {
    if (monitors.has(workspace.active)) {
      workspace.activate(null);
      return;
    }
    void open();
  }

  /** Aktionen: erstes Argument eine Register-Id, sonst der zuletzt benutzte. */
  const route = (args) => {
    if (typeof args[0] === 'string' && monitors.has(args[0])) {
      currentId = args[0];
      return [monitors.get(args[0]), args.slice(1)];
    }
    return [monitors.get(currentId) ?? [...monitors.values()].at(-1) ?? null, args];
  };
  const on =
    (name) =>
    (...args) => {
      const [monitor, rest] = route(args);
      return monitor?.[name]?.(...rest);
    };

  function close() {
    for (const tabId of [...monitors.keys()]) closeMonitor(tabId);
  }

  const disconnect = connect({
    openStacMonitor: toggleAny,
    newStacMonitor: () => void newMonitor(),
    showStacMonitor: (tabId) => {
      if (!monitors.has(tabId)) return;
      currentId = tabId;
      workspace.activate(tabId);
      publishAll();
    },
    closeStacMonitor: (tabId) => workspace.close(tabId),
    closeAllStacMonitors: () => {
      for (const tabId of [...monitors.keys()]) workspace.close(tabId);
    },
    stacLoadItems: on('loadItems'),
    stacSetFilter: on('setFilter'),
    stacSelect: on('select'),
    stacExpand: on('expand'),
    stacShowMore: on('showMore'),
    stacCheckAssets: on('checkAssets'),
    stacExport: on('exportLinks'),
    stacSavePreview: on('savePreview'),
    stacChooseFolder: on('chooseFolder'),
    stacSetFolder: on('setFolder'),
    stacDownload: on('downloadAssets'),
    stacCancel: on('cancelJob'),
    stacShowDetail: on('showDetail'),
    stacCloseOverlay: on('closeOverlay'),
    stacZoomToAsset: on('zoomToAsset'),
    stacToggleLog: on('toggleLog'),
  });
  const offLocale = onLocaleChange(() => {
    for (const monitor of monitors.values()) monitor.refresh?.();
    publishAll();
  });
  publish(null);

  return {
    open,
    close,
    newMonitor,
    getMonitors: () => [...monitors.values()].map(({ tabId, number }) => ({ tabId, number })),
    destroy() {
      if (destroyed) return;
      close();
      destroyed = true;
      disconnect?.();
      offLocale?.();
    },
  };
}
