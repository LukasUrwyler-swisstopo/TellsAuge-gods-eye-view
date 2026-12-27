import * as Cesium from 'cesium';
import { onLocaleChange, t } from '../i18n/index.js';

/**
 * @file Register "Map-Viewer 1, 2 …" (Ribbon ▸ Register ▸ Map-Viewer
 * hinzufügen), wie mehrere Kartenansichten in ArcGIS Pro.
 *
 * Es gibt einen Globus: Jeder Map-Viewer merkt sich seine Kamera und seine
 * Layer (an/aus samt Parametern wie Transparenz). Beim Wechsel speichert der
 * bisherige seinen Stand, der gewählte stellt seinen her. Ein neuer
 * Map-Viewer übernimmt die Kamera des aktuellen und beginnt wie beim Start
 * ohne eingeschaltete Layer. Da immer nur ein Register sichtbar ist, wirkt
 * das wie getrennte Ansichten; beim Wechsel laden die Layer kurz nach.
 * @module app/mapViewers
 */

const FIRST_ID = 'map-viewer-1';

/** Kamera als Wert (ECEF-Lage und Ausrichtung). */
export function cameraSnapshot(camera) {
  return {
    destination: Cesium.Cartesian3.clone(camera.positionWC),
    orientation: { heading: camera.heading, pitch: camera.pitch, roll: camera.roll },
  };
}

/** Eingeschaltete Layer mit ihren Parametern (null: ohne Parameter). */
export function layerSnapshot(dataManager) {
  return dataManager
    .getAll()
    .filter((layer) => layer.enabled)
    .map((layer) => ({ id: layer.id, params: dataManager.getLayerParams?.(layer.id) ?? null }));
}

/**
 * Layer auf einen gespeicherten Stand bringen: was nicht dazugehört aus,
 * der Rest an, danach die Parameter. Fehler einzelner Layer brechen nicht ab.
 */
export async function restoreLayers(dataManager, layers) {
  const wanted = new Map(layers.map((entry) => [entry.id, entry.params]));
  const off = dataManager.getAll().filter((layer) => layer.enabled && !wanted.has(layer.id));
  await Promise.all(
    off.map((layer) =>
      dataManager.setEnabled(layer.id, false, { origin: 'user' }).catch((error) => {
        console.warn(`[Map-Viewer] ${layer.id} could not be switched off:`, error);
      }),
    ),
  );
  await Promise.all(
    [...wanted].map(async ([id, params]) => {
      try {
        if (!dataManager.layers.has(id)) return;
        if (!dataManager.isEnabled(id)) await dataManager.setEnabled(id, true, { origin: 'user' });
        if (params) dataManager.setLayerParams(id, params, { origin: 'user' });
      } catch (error) {
        console.warn(`[Map-Viewer] ${id} could not be restored:`, error);
      }
    }),
  );
}

export function initMapViewers({ viewer, dataManager, publish, connect, onActivate = () => {} }) {
  let destroyed = false;
  let counter = 1;
  /** @type {Array<{id: string, number: number, snapshot: object|null}>} */
  let viewers = [{ id: FIRST_ID, number: 1, snapshot: null }];
  let activeId = FIRST_ID;
  /** Wechsel nacheinander, nie zwei gleichzeitig. */
  let queue = Promise.resolve();
  let busy = false;

  const title = (entry) => t('Map-Viewer {number}', { number: entry.number });

  function present() {
    if (destroyed) return;
    publish({
      activeId,
      busy,
      viewers: viewers.map((entry) => ({
        id: entry.id,
        number: entry.number,
        title: title(entry),
        active: entry.id === activeId,
        closable: viewers.length > 1,
      })),
    });
  }

  function capture() {
    return { camera: cameraSnapshot(viewer.camera), layers: layerSnapshot(dataManager) };
  }

  async function show(snapshot) {
    viewer.camera.cancelFlight?.();
    viewer.camera.setView(snapshot.camera);
    await restoreLayers(dataManager, snapshot.layers);
    viewer.scene?.requestRender?.();
  }

  /** Den aktuellen Stand sichern und `target` zeigen. */
  function switchTo(targetId) {
    queue = queue.then(async () => {
      if (destroyed || targetId === activeId) return;
      const target = viewers.find((entry) => entry.id === targetId);
      if (!target) return;
      const current = viewers.find((entry) => entry.id === activeId);
      if (current) current.snapshot = capture();
      // Neu: Kamera wie der bisherige, keine Layer (wie beim Start).
      const snapshot = target.snapshot ?? { camera: cameraSnapshot(viewer.camera), layers: [] };
      activeId = targetId;
      busy = true;
      present();
      try {
        await show(snapshot);
      } finally {
        busy = false;
        present();
      }
    });
    return queue;
  }

  function add() {
    counter += 1;
    const entry = { id: `map-viewer-${counter}`, number: counter, snapshot: null };
    viewers = [...viewers, entry];
    onActivate();
    return switchTo(entry.id);
  }

  function activate(id) {
    onActivate();
    return switchTo(id);
  }

  function close(id) {
    if (viewers.length <= 1) return queue;
    const index = viewers.findIndex((entry) => entry.id === id);
    if (index < 0) return queue;
    if (id === activeId) {
      // Erst zum Nachbarn wechseln, dann den geschlossenen entfernen.
      const neighbour = viewers[index + 1] ?? viewers[index - 1];
      void switchTo(neighbour.id);
    }
    queue = queue.then(() => {
      viewers = viewers.filter((entry) => entry.id !== id);
      present();
    });
    return queue;
  }

  const disconnect = connect({
    addMapViewer: () => void add(),
    activateMapViewer: (id) => void activate(id),
    closeMapViewer: (id) => void close(id),
  });
  const offLocale = onLocaleChange(present);
  present();

  return {
    add,
    activate,
    close,
    getActiveId: () => activeId,
    /** Alle Register (Projektdatei); der Stand des aktiven ist die Ansicht selbst. */
    snapshot: (cleanLayers = (layers) => layers) => ({
      activeId,
      counter,
      viewers: viewers.map(({ id, number, snapshot }) => ({ id, number, snapshot: snapshot && id !== activeId ? { ...snapshot, layers: cleanLayers(snapshot.layers) } : null })),
    }),
    /** Die Register eines Projekts, ohne die Ansicht zu ändern; ohne Angabe nur Map-Viewer 1. */
    restore(saved) {
      const list = (Array.isArray(saved?.viewers) ? saved.viewers : []).filter((entry) => typeof entry?.id === 'string' && Number.isInteger(entry.number));
      viewers = list.length
        ? list.map(({ id, number, snapshot }) => ({ id, number, snapshot: snapshot?.camera && Array.isArray(snapshot.layers) ? snapshot : null }))
        : [{ id: FIRST_ID, number: 1, snapshot: null }];
      counter = Math.max(...viewers.map((entry) => entry.number));
      activeId = viewers.find((entry) => entry.id === saved?.activeId)?.id ?? viewers[0].id;
      present();
    },
    getViewers: () => viewers.map(({ id, number }) => ({ id, number })),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      disconnect?.();
      offLocale?.();
      publish(null);
    },
  };
}
