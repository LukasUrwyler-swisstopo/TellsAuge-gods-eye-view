import * as Cesium from 'cesium';
import { watch } from 'vue';
import { t } from '../i18n/index.js';
import { claimPointer, releasePointer } from '../data/inputOwnership.js';
import { wgs84ToLv95 } from '../data/lv95.js';
import { footprintContains, paddedFlightBbox } from '../layers/swissSpecialFlights/model.js';
import { flightCoversPoint } from '../layers/swissSpecialFlights/rasterLayer.js';
import { pickSurface, sketchPoint } from './sketch.js';

/**
 * @file Ein Asset durch Klick in die Karte wählen, statt im Dropdown eines
 * Werkzeugs (Globus und 2D-Karte).
 *
 * Der Knopf über dem Dropdown (ui/views/panels/AssetPickButton.vue) nennt sein
 * Ziel `<Werkzeug>:<Feld>`. Solange die Auswahl läuft, gehört der Zeiger ihr
 * (data/inputOwnership.js). Ein Klick fragt die eingeschalteten Ebenen von
 * oben nach unten (`assetsAt(point)`) und wählt das oberste Asset, das im
 * Dropdown steht; zeigt keine Ebene etwas Passendes, das jüngste Asset der
 * Liste mit Daten an der Stelle. Nochmals an dieselbe Stelle: das nächste
 * darunter.
 *
 * Schlüssel der Assets: `<Befliegung>|<Produkt>`, `import:<Id>`, `diff:<Id>`,
 * `analysis:<Id>` – wie die Ids der Dropdowns (gisTools/rasterSources.js, dort
 * Befliegungen mit `asset:` davor).
 * @module geoprocessing/assetPick
 */

export const ASSET_PICK_OWNER = 'asset-pick';
/** Klasse am Wurzelelement: eisblauer Mauszeiger über der Karte (geoprocessing.css). */
const PICKING_CLASS = 'gev-asset-picking';
/** Bis so viele Bildpunkte daneben gilt ein Klick als "dieselbe Stelle". */
const SAME_SPOT_PX = 6;
/** Der zweite Klick eines Doppelklicks zählt nicht. */
const DOUBLE_CLICK_MS = 350;

const keyOf = (id) => String(id).replace(/^asset:/, '');
const flightOf = (key) => (key.includes('|') ? key.split('|')[0] : null);

/**
 * Die Optionen, die zu den Treffern der Karte passen, oberster Treffer zuerst:
 * genau dieses Asset, sonst dieselbe Befliegung mit einem anderen Produkt
 * (Klick auf das DOP wählt im DSM-Dropdown das DSM derselben Befliegung).
 * @param {string[]} hits Schlüssel aus `assetsAt`.
 * @param {Array<{id: string}>} options
 * @returns {string[]} Ids der Optionen
 */
export function matchHits(hits, options) {
  const ids = [];
  for (const hit of hits) {
    const flight = flightOf(hit);
    const option =
      options.find((entry) => keyOf(entry.id) === hit) ??
      (flight ? options.find((entry) => flightOf(keyOf(entry.id)) === flight) : null);
    if (option && !ids.includes(option.id)) ids.push(option.id);
  }
  return ids;
}

/** Das Dropdown eines Ziels aus den veröffentlichten Ansichten, oder null (zu, ausgeblendet). */
export function pickField(display, target) {
  const [tool, field] = String(target || '').split(':');
  if (tool === 'dsm-diff') {
    const view = display.dsmDiff;
    if (!view?.open || !['aId', 'bId'].includes(field)) return null;
    return { options: view.assets, busy: view.stage === 'busy', select: (id) => display.act('setDsmDiff', { [field]: id }) };
  }
  if (tool === 'swipe') {
    const view = display.swipe;
    if (!view?.open || !['left', 'right'].includes(field)) return null;
    return { options: view.options, busy: false, select: (id) => display.act('setSwipe', { [field]: id }) };
  }
  const view = display.gisTools?.[tool];
  const entry = view?.open ? view.fields?.find((item) => item.id === field && item.pick) : null;
  if (!entry) return null;
  return {
    options: (entry.options || []).map(({ value, label }) => ({ id: value, label })),
    busy: Boolean(view.busy),
    select: (id) => display.act('gisToolField', tool, field, id),
  };
}

/**
 * @param {object} options
 * @param {object} options.viewer Cesium-Viewer
 * @param {object} options.dataManager
 * @param {object} options.display Display-Store (Ansichten und Aktionen der Werkzeuge)
 * @param {{ensure?: Function, entries: Function}} options.index Befliegungsverzeichnis
 * @param {() => string[]} options.layerOrder Layer-Ids, oberster zuerst
 * @param {(tool: string) => Promise<void>|undefined} [options.refresh] Liste eines Werkzeugs für den aktuellen Ausschnitt neu lesen
 * @param {() => boolean} [options.is2d] ob die 2D-Karte vorne ist (sie meldet Klicks selbst)
 */
export function initAssetPick({
  viewer,
  dataManager,
  display,
  index,
  layerOrder,
  refresh = () => undefined,
  is2d = () => false,
  publish,
  connect,
  toast = () => {},
  fetchImpl = (...args) => globalThis.fetch(...args),
}) {
  let state = null;
  let lease = null;
  let handler = null;
  let last = null;
  let lastClick = -Infinity;
  let generation = 0;
  let offField = null;

  const present = () => publish(state && { ...state });

  /** Schlüssel der sichtbaren Assets an der Stelle, oberstes zuerst. */
  async function visibleHits(point) {
    const lists = await Promise.all(
      layerOrder().map(async (id) => {
        const module = dataManager.layers.get(id)?.module;
        if (typeof module?.assetsAt !== 'function' || !dataManager.isEnabled(id)) return [];
        try {
          return await module.assetsAt(point);
        } catch (error) {
          console.warn(`[AssetPick] ${id} failed:`, error);
          return [];
        }
      }),
    );
    return lists.flat();
  }

  /** Befliegungen der Liste mit Daten an der Stelle, auch wenn ihre Ebene aus ist. */
  async function coveringOptions(point, options) {
    const flights = new Map(index.entries().map((entry) => [entry.id, entry]));
    const covered = await Promise.all(
      options.map(async ({ id }) => {
        const [flightId, product] = keyOf(id).split('|');
        const flight = product && flights.get(flightId);
        if (!flight?.[product]) return false;
        if (flight.footprint?.length) {
          if (!footprintContains(flight.footprint, point.lon, point.lat)) return false;
        } else {
          const [west, south, east, north] = paddedFlightBbox(flight);
          if (point.lon < west || point.lon > east || point.lat < south || point.lat > north) return false;
        }
        return product === 'pointcloud' || flightCoversPoint(flight, product, point, fetchImpl);
      }),
    );
    return options.filter((_, i) => covered[i]).map(({ id }) => id);
  }

  /**
   * Das Asset an einem Punkt wählen.
   * @param {{lon: number, lat: number, east: number, north: number}} point
   * @param {{x: number, y: number}} screen Klick im Fenster (gleiche Stelle?)
   */
  async function pick(point, screen) {
    const now = performance.now();
    const doubled = now - lastClick < DOUBLE_CLICK_MS;
    lastClick = now;
    if (!state || state.busy || doubled || !Number.isFinite(point?.east)) return;
    let field = pickField(display, state.target);
    if (!field || field.busy) return;
    const own = ++generation;
    const target = state.target;
    const alive = () => own === generation && state?.target === target;
    state = { ...state, busy: true };
    present();
    let message = { kind: 'warn', text: t('No matching data at this spot.') };
    try {
      const same = last && last.target === target && Math.hypot(last.screen.x - screen.x, last.screen.y - screen.y) <= SAME_SPOT_PX;
      const hits = await visibleHits(point);
      if (!alive()) return;
      let ids = matchHits(hits, field.options);
      if (!ids.length) {
        // Die Karte hat sich seit dem Öffnen bewegt: die Liste neu lesen.
        await refresh(target.split(':')[0]);
        field = alive() ? pickField(display, target) : null;
        if (!field) return;
        ids = matchHits(hits, field.options);
      }
      const seen = same ? last.seen : [];
      let id = ids.find((entry) => !seen.includes(entry));
      if (!id) {
        ids = [...new Set([...ids, ...(await coveringOptions(point, field.options))])];
        if (!alive()) return;
        id = ids.find((entry) => !seen.includes(entry)) ?? ids[0];
      }
      if (id) {
        const label = field.options.find((entry) => entry.id === id)?.label ?? id;
        // Alle an der Stelle durch: wieder von oben.
        last = { target, screen, seen: seen.includes(id) ? [id] : [...seen, id] };
        field.select(id);
        message = { kind: 'ok', text: t('Selected: {name}. Click the same spot again for the next one below.', { name: label }) };
      }
    } catch (error) {
      console.warn('[AssetPick] failed:', error);
      message = { kind: 'error', text: error?.message || String(error) };
    } finally {
      if (alive()) {
        state = { ...state, busy: false, message };
        present();
      }
    }
  }

  function onKey(event) {
    if (event.key === 'Escape') stop();
  }

  function stop() {
    if (!state) return;
    generation += 1;
    state = null;
    last = null;
    offField?.();
    offField = null;
    handler?.destroy();
    handler = null;
    releasePointer(lease);
    lease = null;
    globalThis.window?.removeEventListener('keydown', onKey);
    globalThis.document?.documentElement.classList.remove(PICKING_CLASS);
    present();
  }

  function toggle(target) {
    if (state?.target === target) {
      stop();
      return;
    }
    if (!pickField(display, target)) return;
    if (!state) {
      // Beginnt ein Werkzeug zu zeichnen (Perimeter, Linie), schaltet sich die Auswahl ab.
      lease = claimPointer(ASSET_PICK_OWNER, { onYield: stop });
      if (!lease) {
        toast(t('Another tool is using the pointer: close it first.'));
        return;
      }
      if (viewer?.scene?.canvas) {
        handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
        handler.setInputAction((event) => {
          if (is2d()) return;
          const hit = pickSurface(viewer, event.position);
          if (hit) void pick(sketchPoint(hit), { x: event.position.x, y: event.position.y });
        }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
      }
      globalThis.window?.addEventListener('keydown', onKey);
      globalThis.document?.documentElement.classList.add(PICKING_CLASS);
    }
    generation += 1;
    last = null;
    state = { target, busy: false, message: null };
    // Werkzeug geschlossen oder Feld ausgeblendet: den Zeiger sofort freigeben,
    // damit das nächste Werkzeug ihn bekommt.
    offField?.();
    offField = watch(
      () => Boolean(pickField(display, target)),
      (open) => {
        if (!open) stop();
      },
      { flush: 'sync' },
    );
    present();
  }

  const disconnect = connect({ toggleAssetPick: toggle, stopAssetPick: stop });
  present();

  return {
    toggle,
    stop,
    pick,
    /** Klick in der 2D-Karte (Grad). */
    pickLonLat({ lon, lat }, screen) {
      const [east, north] = wgs84ToLv95(lon, lat);
      return pick({ lon, lat, east, north }, screen);
    },
    destroy() {
      stop();
      disconnect?.();
    },
  };
}
