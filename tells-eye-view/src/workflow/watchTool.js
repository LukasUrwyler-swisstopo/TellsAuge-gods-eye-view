import { t, tn } from '../i18n/index.js';
import { lv95ToWgs84, wgs84ToLv95 } from '../data/lv95.js';
import { assetsCovering } from '../geoprocessing/assets.js';
import { SPECIAL_FLIGHT_GROUP_SHORT } from '../layers/swissSpecialFlights/model.js';
import { clipField, takeClip, DRAW_CLIP } from '../gisTools/clipAreas.js';
import { drawnAreas, toolArea } from '../gisTools/rasterSources.js';
import { createListStore, newId } from './store.js';

/**
 * @file Ribbon ▸ Workflow ▸ Neue Befliegungen: Gebiete beobachten. Beim Start
 * (höchstens alle 12 Stunden) und auf Knopfdruck wird verglichen, was es an
 * Spezialbefliegungen und an landesweiten Produkten (swissALTI3D, swissSURFACE3D,
 * SWISSIMAGE) gibt; Neues meldet eine Mitteilung und eine Zahl am Knopf. Die Liste liegt nur im
 * Browser; angefragt wird allein der STAC-Dienst von swisstopo, mit dem Rechteck.
 * @module workflow/watchTool
 */

export const WATCH_KEY = 'tellsauge.flightWatch.v1';
const CHECK_MS = 12 * 3_600_000;
/** So alt darf das Verzeichnis beim selbständigen Prüfen und beim Merken höchstens sein. */
const AUTO_AGE_MS = 600_000;
/** Erst wenn die Karte steht. */
const START_MS = 25_000;
const SEARCH = 'https://data.geo.admin.ch/api/stac/v1/search';
/** Landesweite Produkte: Blöcke von vielen Kilometern, darum genügen die Kacheln um die Mitte. */
const NATIONAL = Object.freeze({ 'ch.swisstopo.swissalti3d': 'swissALTI3D', 'ch.swisstopo.swisssurface3d-raster': 'swissSURFACE3D Raster', 'ch.swisstopo.swissimage-dop10': 'SWISSIMAGE 10 cm' });
const HALF_M = 1000;
const PRODUCTS = Object.freeze({ dsmRaster: 'DSM', dop: 'DOP', qdop: 'QuickDOP', pointcloud: 'COPC' });
const MAX_WATCHES = 50;

const valid = (entry) => typeof entry.id === 'string' && typeof entry.name === 'string' && Array.isArray(entry.wgs84) && entry.wgs84.length === 4 && entry.wgs84.every(Number.isFinite) && Array.isArray(entry.known);

/** Schlüssel → Beschriftung aller Aufnahmen im Rechteck. */
export async function flightsIn({ index, fetchImpl }, { wgs84, lv95 }, { national = true } = {}) {
  const found = new Map();
  const assets = await assetsCovering(index.entries(), { wgs84, lv95, centre: [(wgs84[0] + wgs84[2]) / 2, (wgs84[1] + wgs84[3]) / 2] }, Object.keys(PRODUCTS), { fetchImpl });
  for (const asset of assets) found.set(`${asset.flightId}|${asset.product}`, { text: [asset.date, SPECIAL_FLIGHT_GROUP_SHORT[asset.group] ?? asset.group, asset.area].filter(Boolean).join(' · '), product: PRODUCTS[asset.product], bbox: asset.bbox ?? null });
  if (!national || !lv95) return found;
  const [x, y] = [(lv95[0] + lv95[2]) / 2, (lv95[1] + lv95[3]) / 2];
  const box = [...lv95ToWgs84(x - HALF_M, y - HALF_M).slice(0, 2), ...lv95ToWgs84(x + HALF_M, y + HALF_M).slice(0, 2)];
  await Promise.all(
    Object.entries(NATIONAL).map(async ([collection, name]) => {
      let url = `${SEARCH}?${new URLSearchParams({ collections: collection, bbox: box.map((v) => v.toFixed(5)).join(','), limit: '100' })}`;
      for (let page = 0; url && page < 5; page += 1) {
        const response = await fetchImpl(url);
        if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
        const body = await response.json();
        for (const item of body.features ?? []) {
          const year = /_((?:19|20)\d\d)(?:_|$)/.exec(item.id)?.[1] ?? String(item.properties?.datetime ?? '').slice(0, 4);
          if (/^\d{4}$/.test(year)) found.set(`${collection}|${year}`, { text: `${year} · ${name}`, product: '', bbox: null });
        }
        url = (body.links ?? []).find((link) => link.rel === 'next')?.href ?? null;
      }
    }),
  );
  return found;
}

/** Neue Schlüssel zu lesbaren Zeilen: je Befliegung eine, mit ihren Produkten. */
function describe(keys, found) {
  const rows = new Map();
  for (const key of keys) {
    const { text, product } = found.get(key);
    rows.set(text, [...(rows.get(text) ?? []), product].filter(Boolean));
  }
  return [...rows].sort(([a], [b]) => b.localeCompare(a)).map(([text, products]) => (products.length ? `${text} (${products.join(', ')})` : text));
}

/** @param {object} ctx gisTools/index.js; `storage` und `now` für die Tests. */
export function createWatchTool(ctx, { storage = undefined, now = () => Date.now(), autoStart = true } = {}) {
  const ID = 'flight-watch';
  const store = createListStore(WATCH_KEY, valid, storage);
  let state = null;
  let checking = null;
  const news = () => store.list().reduce((sum, watch) => sum + (watch.fresh?.length ?? 0), 0);

  function list() {
    return {
      title: t('Watched areas'),
      empty: t('None yet.'),
      items: store.list().map((watch) => ({
        id: watch.id,
        title: watch.name,
        subtitle: watch.fresh?.length ? `${t('New')}: ${watch.fresh.join('; ')}` : watch.error ? t('not checked: {error}', { error: watch.error }) : `${t('nothing new')} · ${t('checked {date}', { date: new Date(watch.checked).toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' }) })}`,
        hint: t('Click: zoom to the area'),
        active: Boolean(watch.fresh?.length),
        click: 'zoom',
        buttons: [...(watch.fresh?.length ? [{ id: 'seen', icon: 'check', label: t('Mark as seen') }] : []), { id: 'remove', icon: 'delete', danger: true, label: t('Stop watching {name}', { name: watch.name }) }],
      })),
    };
  }

  function present() {
    const count = news();
    if (!state) {
      ctx.annotations?.release?.(ID);
      ctx.publish(ID, { open: false, icon: 'notifications', startLabel: t('Watch an area'), badge: count, list: store.list().length ? list() : undefined });
      return;
    }
    ctx.publish(ID, {
      open: true,
      badge: count,
      note: t('Tells you when there are new surveys in an area: special flights (GLAMOS, Rapid Mapping) and new years of swissALTI3D, swissSURFACE3D and SWISSIMAGE. It is checked after the start of Tell’s Auge, at most every 12 hours.'),
      fields: [
        clipField(ctx.annotations, { owner: ID, value: state.area, onGone: (value) => (state.area = value), label: t('Area to watch'), drawLabel: t('Draw polygon …'), base: [{ value: 'view', label: t('Map view') }], hint: t('The surrounding rectangle is watched.') }),
        { id: 'name', type: 'text', lazy: true, maxLength: 60, label: t('Name'), value: state.name, placeholder: defaultName() },
        { id: 'national', type: 'check', label: t('Also swissALTI3D, swissSURFACE3D and SWISSIMAGE'), title: t('New years at the centre of the area.'), value: state.national },
      ],
      busy: Boolean(checking),
      message: state.message,
      list: list(),
      actions: [
        { id: 'close', label: t('Close') },
        ...(store.list().length ? [{ id: 'check', label: t('Check now'), icon: 'refresh', disabled: Boolean(checking) }] : []),
        { id: 'compute', label: t('Watch this area'), primary: true, disabled: Boolean(checking) || store.list().length >= MAX_WATCHES },
      ],
    });
  }
  const chosenArea = () => drawnAreas(ctx.annotations?.list?.() || []).find((entry) => entry.id === state?.area) ?? null;
  const defaultName = () => chosenArea()?.name ?? `${t('Area')} ${store.list().length + 1}`;

  /**
   * Das Verzeichnis der Befliegungen neu lesen. Das gemerkte gilt sonst bis zu sieben Tage
   * (flightIndex.js) und würde Neues verschweigen; jünger als `maxAge` genügt es.
   */
  async function indexReady(maxAge) {
    if (now() - (ctx.index.summary?.().builtAt ?? 0) > maxAge) await ctx.index.refresh?.();
    await ctx.index.ensure?.();
    // Ein Fehler darf nicht als "nichts Neues" durchgehen.
    const failure = ctx.index.status?.().error;
    if (failure) throw new Error(failure);
  }

  /** Alle Gebiete vergleichen; meldet Neues. */
  function check({ maxAge = AUTO_AGE_MS } = {}) {
    checking ??= (async () => {
      // Erst danach ist `checking` gesetzt und das Formular zeigt "beschäftigt".
      await null;
      present();
      let fresh = 0;
      const names = [];
      try {
        await indexReady(maxAge);
        const next = [];
        for (const watch of store.list()) {
          try {
            const found = await flightsIn(ctx, watch, { national: watch.national });
            const keys = [...found.keys()].filter((key) => !watch.known.includes(key));
            const texts = keys.length ? describe(keys, found) : [];
            if (texts.length) {
              fresh += texts.length;
              names.push(watch.name);
            }
            next.push({ ...watch, known: [...watch.known, ...keys], fresh: [...texts, ...(watch.fresh ?? [])], checked: now(), error: null });
          } catch (error) {
            console.warn('[Watch] check failed:', error);
            // `checked` bleibt: die nächste Stunde versucht es wieder.
            next.push({ ...watch, error: error?.message || String(error) });
          }
        }
        // Inzwischen entfernte Gebiete bleiben weg.
        const still = new Set(store.list().map(({ id }) => id));
        store.save(next.filter(({ id }) => still.has(id)));
        if (fresh) ctx.toast(tn(fresh, '{count} new survey in "{names}": Workflow › New flights.', '{count} new surveys in "{names}": Workflow › New flights.', { names: names.join('", "') }));
        if (state) state.message = fresh ? { kind: 'ok', text: t('New surveys found, see the list.') } : { kind: 'info', text: t('Nothing new.') };
      } catch (error) {
        console.warn('[Watch] index failed:', error);
        if (state) state.message = { kind: 'error', text: t('The check failed: {error}', { error: error?.message || String(error) }) };
      } finally {
        checking = null;
        present();
      }
      return fresh;
    })();
    return checking;
  }

  async function add() {
    const own = state;
    const area = toolArea(ctx, own.area === 'view' ? 'view' : own.area);
    const wgs84 = area?.wgs84;
    if (!wgs84) {
      own.message = { kind: 'error', text: t('The map view could not be determined.') };
      return present();
    }
    const [sw, ne] = [wgs84ToLv95(wgs84[0], wgs84[1]), wgs84ToLv95(wgs84[2], wgs84[3])];
    const swiss = wgs84[0] > 5.5 && wgs84[2] < 11 && wgs84[1] > 45.5 && wgs84[3] < 48.2;
    const watch = { id: newId(), name: own.name.trim() || defaultName(), wgs84: [...wgs84], lv95: swiss ? [sw[0], sw[1], ne[0], ne[1]] : null, national: own.national && swiss, known: [], fresh: [], checked: now(), error: null };
    if (!swiss) {
      own.message = { kind: 'warn', text: t('The surveys of swisstopo only exist in Switzerland: choose an area there.') };
      return present();
    }
    checking = (async () => {
      await null;
      own.message = { kind: 'info', text: t('Noting what exists already …') };
      present();
      try {
        await indexReady(AUTO_AGE_MS);
        const found = await flightsIn(ctx, watch, { national: watch.national });
        watch.known = [...found.keys()];
        store.save([watch, ...store.list()]);
        const latest = describe(watch.known, found)[0];
        own.message = { kind: 'ok', text: `${t('"{name}" is being watched.', { name: watch.name })} ${latest ? t('Latest survey now: {latest}.', { latest }) : t('There is no survey here yet.')}` };
        own.name = '';
      } catch (error) {
        console.warn('[Watch] add failed:', error);
        own.message = { kind: 'error', text: t('The check failed: {error}', { error: error?.message || String(error) }) };
      } finally {
        checking = null;
        present();
      }
    })();
    return checking;
  }

  const due = () => store.list().length > 0 && store.list().some((watch) => now() - (watch.checked ?? 0) > CHECK_MS);
  const auto = () => !checking && due() && void check();
  const timers = autoStart && typeof window !== 'undefined' ? [setTimeout(auto, START_MS), setInterval(auto, 3_600_000)] : [];

  return {
    id: ID,
    present,
    refresh() {},
    check,
    get isOpen() {
      return Boolean(state);
    },
    open() {
      state ||= { area: 'view', name: '', national: true, message: null };
      present();
    },
    close() {
      state = null;
      present();
    },
    field(id, value) {
      if (!state) return;
      if (id === 'area' || value === DRAW_CLIP) takeClip(ctx.annotations, ID, value, (next) => state && (state.area = next), present);
      else if (id === 'name') state.name = String(value).slice(0, 60);
      else if (id === 'national') state.national = Boolean(value);
      present();
    },
    action(id, payload) {
      if (id === 'close') return this.close();
      const watch = store.list().find((entry) => entry.id === payload);
      if (id === 'zoom' && watch) ctx.flyToBbox(watch.wgs84);
      else if (id === 'seen' && watch) store.save(store.list().map((entry) => (entry === watch ? { ...entry, fresh: [] } : entry)));
      else if (id === 'remove' && watch) store.save(store.list().filter((entry) => entry !== watch));
      else if (id === 'check') return check({ maxAge: 0 });
      else if (id === 'compute' && state && !checking) return add();
      present();
      return undefined;
    },
    destroy() {
      for (const timer of timers) clearTimeout(timer);
    },
  };
}
