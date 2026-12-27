import * as Cesium from 'cesium';
import { t } from '../i18n/index.js';
import { viewExtent } from '../geoprocessing/assets.js';
import { findPlace } from '../data/swissPlaces.js';
import { SWISS_EXTENT, announceMapZoom, lastAssetExtent, onAssetExtent, zoomToExtent } from './zoomToLayer.js';

/**
 * @file Ribbon ▸ Ansicht: vorherige und nächste Ansicht (wie "Previous Extent"
 * und "Next Extent" in ArcGIS Pro), zurück zum letzten Asset und Zoom auf die
 * Schweiz. Jeder Halt der Kamera (Globus oder 2D-Karte) kommt in den Verlauf,
 * sofern er sich deutlich vom letzten unterscheidet. Dazu die Orte: vorgegebene
 * (data/swissPlaces.js) und eigene, gespeichert im Browser.
 * @module ui/viewHistory
 */

const LIMIT = 100;
/** Erst wenn die Karte so lange ruht (ms), gilt die Ansicht als Halt. */
const SETTLE = 500;
const FLIGHT_S = 0.8;
const PLACES_KEY = 'gev-places';
const MAX_PLACES = 60;

/** Eigene Orte aus dem Browser: `{id, name, view}`; Unbrauchbares fällt weg. */
export function readPlaces(storage = globalThis.localStorage) {
  try {
    const list = JSON.parse(storage?.getItem(PLACES_KEY) ?? '[]');
    const ok = ({ id, name, view }) => id && name && (view?.mode === '2d' ? view.extent?.length === 4 && view.extent.every(Number.isFinite) : ['x', 'y', 'z'].every((axis) => Number.isFinite(view?.position?.[axis])));
    return (Array.isArray(list) ? list : []).filter((entry) => entry && ok(entry)).slice(0, MAX_PLACES);
  } catch {
    return [];
  }
}

/** Reiner Verlauf: `push`, `back`, `forward`; `same(a, b)` vergleicht zwei Ansichten. */
export function createHistory({ limit = LIMIT, same = (a, b) => a === b } = {}) {
  let list = [];
  let index = -1;
  return {
    push(entry) {
      if (index >= 0 && same(list[index], entry)) return false;
      list = [...list.slice(0, index + 1), entry].slice(-limit);
      index = list.length - 1;
      return true;
    },
    back: () => (index > 0 ? list[(index -= 1)] : null),
    forward: () => (index < list.length - 1 ? list[(index += 1)] : null),
    get canBack() {
      return index > 0;
    },
    get canForward() {
      return index < list.length - 1;
    },
  };
}

const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;

/** Ob zwei Ansichten praktisch dieselbe sind (unter 2 % der Bildbreite verschoben). */
export function sameView(a, b) {
  if (!a || !b || a.mode !== b.mode) return false;
  if (a.mode === '2d') {
    const size = Math.max(a.extent[2] - a.extent[0], a.extent[3] - a.extent[1]);
    return a.extent.every((value, i) => near(value, b.extent[i], size * 0.02));
  }
  const distance = Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z);
  const turn = Math.abs(Math.atan2(Math.sin(a.heading - b.heading), Math.cos(a.heading - b.heading)));
  // Senkrecht von oben ist die Richtung instabil: dort zählt nur die Lage.
  return distance <= Math.max(1, a.height * 0.02) && near(a.pitch, b.pitch, 0.02) && (a.pitch < -1.5 || turn <= 0.02);
}

export function initViewHistory({ viewer, map2d = null, publish, connect, toast = () => {} }) {
  const history = createHistory({ same: sameView });
  let timer = null;
  let destroyed = false;
  /** Bis dahin gehört jeder Halt zum eigenen Sprung, nicht in den Verlauf. */
  let ownUntil = 0;
  let places = readPlaces();
  let placesOpen = false;

  function current() {
    if (map2d?.active) {
      const extent = map2d.viewExtent?.()?.wgs84;
      return extent ? { mode: '2d', extent, map: map2d.viewState?.() ?? null } : null;
    }
    const { camera } = viewer;
    if (!camera?.positionWC || viewer.trackedEntity) return null;
    return {
      mode: 'globe',
      position: Cesium.Cartesian3.clone(camera.positionWC),
      heading: camera.heading,
      pitch: camera.pitch,
      roll: camera.roll,
      height: camera.positionCartographic?.height ?? 0,
      extent: viewExtent(viewer)?.wgs84 ?? null,
    };
  }
  function present() {
    if (destroyed) return;
    publish({ canBack: history.canBack, canForward: history.canForward, hasAsset: Boolean(lastAssetExtent()), places: places.map(({ id, name }) => ({ id, name })), placesOpen });
  }
  function settled() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const view = destroyed ? null : current();
      if (view && performance.now() > ownUntil && history.push(view)) present();
    }, SETTLE);
  }

  function show(view) {
    if (!view) return;
    announceMapZoom();
    clearTimeout(timer);
    ownUntil = performance.now() + FLIGHT_S * 1000 + 2 * SETTLE;
    if (map2d?.active) {
      // Mitte und Massstab, sonst wählte die 2D-Karte die nächste gröbere Kachelstufe.
      const shown = Boolean(view.map && map2d.showViewState?.(view.map));
      if (!shown && view.extent) map2d.fitWgs84(view.extent, 0);
      else if (!shown) toast(t('This view exists only on the globe.'));
    } else if (view.mode === 'globe')
      viewer.camera.flyTo({ destination: view.position, orientation: { heading: view.heading, pitch: view.pitch, roll: view.roll }, duration: FLIGHT_S });
    else viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(...view.extent), duration: FLIGHT_S });
    viewer.scene?.requestRender?.();
    present();
  }

  function storePlaces(next) {
    places = next;
    try {
      globalThis.localStorage?.setItem(PLACES_KEY, JSON.stringify(places));
    } catch {
      toast(t('The bookmark could not be stored in the browser; it is kept until Tell’s Auge is closed.'));
    }
    present();
  }
  function savePlace(text) {
    const name = String(text || '').trim().slice(0, 60);
    const view = name && current();
    if (!view) return false;
    // Derselbe Name ersetzt den Ort.
    storePlaces([...places.filter((entry) => entry.name !== name), { id: `own-${Date.now()}`, name, view }].slice(-MAX_PLACES));
    return true;
  }
  function goToPlace(id) {
    const own = places.find((entry) => entry.id === id);
    if (own) show(own.view);
    else zoomToExtent([...(findPlace(id)?.box ?? SWISS_EXTENT)]);
    // Der Halt danach gehört in den Verlauf, auch bei eigenen Orten.
    ownUntil = 0;
  }

  const offMove = viewer.camera?.moveEnd?.addEventListener?.(settled);
  const off2d = map2d?.onMoveEnd?.(settled);
  const offAsset = onAssetExtent(present);
  const disconnect = connect({
    previousView: () => show(history.back()),
    nextView: () => show(history.forward()),
    zoomToLastAsset: () => {
      const box = lastAssetExtent();
      if (box) zoomToExtent(box);
    },
    togglePlaces: (open = !placesOpen) => {
      placesOpen = Boolean(open);
      present();
    },
    goToPlace,
    savePlace,
    removePlace: (id) => storePlaces(places.filter((entry) => entry.id !== id)),
    zoomToSwitzerland: () => zoomToExtent([...SWISS_EXTENT]),
  });
  settled();
  present();

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimeout(timer);
      offMove?.();
      off2d?.();
      offAsset();
      disconnect?.();
    },
  };
}
