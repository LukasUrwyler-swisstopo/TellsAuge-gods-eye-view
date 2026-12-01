import { t } from '../i18n/index.js';
import { setCoordinateFormat } from '../coordinates/cursorReadout.js';
import { flightMarks } from '../layers/swissSpecialFlights/flightMarks.js';
import { sharedSpecialFlightIndex } from '../layers/swissSpecialFlights/flightIndex.js';
import { clearSpecialFlightCaches } from '../layers/swissSpecialFlights/rasterLayer.js';
import { createSettingsStore, startupQuality } from './appSettings.js';
import { applySceneSettings, applyTilesetQuality } from './sceneSettings.js';

/**
 * @file Register "Einstellungen": verbindet die gespeicherten Einstellungen
 * (settings/appSettings.js) mit Szene, Statusleiste, Sanduhren und den Daten
 * der Spezialbefliegungen, und gibt dem Register (SettingsPanel.vue) seine
 * Ansicht. Sprache und API-Schlüssel haben eigene Besitzer (Locale-Store,
 * keySetup.js); das Register zeigt sie nur.
 * @module settings/settingsController
 */

/**
 * @param {object} options
 * @param {object} options.viewer Cesium-Viewer
 * @param {(view: object|null) => void} options.publish Ansicht des Registers
 * @param {(actions: object) => () => void} options.connect Aktionen des Registers
 * @param {(listener: Function) => (() => void)|void} [options.subscribeMapSource]
 *   Wechsel der Kartengrundlage (neue 3D-Tilesets brauchen die Detailstufe).
 * @param {(text: string) => void} [options.toast]
 * @param {Promise<unknown>|null} [options.startupReady] Erfüllt, sobald die
 *   Startansicht geladen ist. Bis dahin laden Gelände und 3D-Kacheln mit
 *   höchstens "Normal" (`startupQuality`), danach mit der gewählten
 *   Detailstufe; spätestens nach `startupTimeoutMs`.
 */
export function initAppSettings({
  viewer,
  publish = () => {},
  connect = () => () => {},
  subscribeMapSource = null,
  toast = () => {},
  store = createSettingsStore(),
  index = sharedSpecialFlightIndex(),
  marks = flightMarks,
  clearCaches = clearSpecialFlightCaches,
  startupReady = null,
  startupTimeoutMs = 90_000,
}) {
  let destroyed = false;
  let busy = null; // 'refresh' während des Neueinlesens
  /** Ausgangswerte der 3D-Tilesets für die Detailstufe. */
  const baselines = new WeakMap();
  /** Start läuft: die Detailstufe ist auf "Normal" begrenzt. */
  let starting = Boolean(startupReady);
  /** Was auf die Szene wirkt; das Register zeigt weiter die gewählte Stufe. */
  const effective = (settings) =>
    starting ? { ...settings, quality: startupQuality(settings.quality) } : settings;

  const present = () => {
    if (destroyed) return;
    publish({
      settings: { ...store.get() },
      flightIndex: index?.summary?.() ?? null,
      busy,
    });
  };

  /** Was nicht die Szene betrifft: Statusleiste und Sanduhren. */
  function applyOthers(settings, keys = null) {
    const want = (key) => !keys || keys.includes(key);
    if (want('coordinateFormat')) setCoordinateFormat(settings.coordinateFormat);
    if (want('hourglass')) marks?.setHourglassesEnabled?.(settings.hourglass);
  }

  // Beim Start alles einmal anwenden.
  applySceneSettings(viewer, effective(store.get()), { baselines });
  applyOthers(store.get());

  /** Startansicht geladen (oder Zeit um): ab jetzt die gewählte Detailstufe. */
  function endStartup() {
    clearTimeout(startupTimer);
    if (!starting || destroyed) return;
    starting = false;
    applySceneSettings(viewer, store.get(), { keys: ['quality'], baselines });
  }
  const startupTimer = starting ? setTimeout(endStartup, startupTimeoutMs) : null;
  if (starting) Promise.resolve(startupReady).then(endStartup, endStartup);

  const offStore = store.subscribe((settings, changed) => {
    // Eine Wahl im Register gilt sofort, auch während des Starts.
    if (changed.includes('quality')) starting = false;
    applySceneSettings(viewer, effective(settings), { keys: changed, baselines });
    applyOthers(settings, changed);
    present();
  });
  // Neue 3D-Tilesets (andere Kartengrundlage) bekommen die Detailstufe auch.
  const tilesetQuality = () => applyTilesetQuality(viewer?.scene, effective(store.get()).quality, baselines);
  const offMap = subscribeMapSource?.(tilesetQuality);
  const offTileset = viewer?.scene?.primitives?.primitiveAdded?.addEventListener?.(tilesetQuality);
  const offIndex = index?.subscribe?.(present);

  async function refreshFlightIndex() {
    if (busy || !index?.refresh) return;
    busy = 'refresh';
    present();
    try {
      await index.refresh();
      const summary = index.summary?.();
      toast(
        summary?.error
          ? t('The flight index could not be read: {error}', { error: summary.error })
          : t('Flight index read again: {count} flights.', { count: summary?.count ?? 0 }),
      );
    } finally {
      busy = null;
      present();
    }
  }

  function clearTileCaches() {
    const count = clearCaches?.() ?? 0;
    viewer?.scene?.requestRender?.();
    toast(t('Cache cleared ({count} entries).', { count }));
    present();
  }

  const disconnect = connect({
    setAppSetting: (key, value) => store.set({ [key]: value }),
    resetAppSettings: () => {
      store.reset();
      toast(t('Settings reset to the defaults.'));
    },
    refreshFlightIndex: () => void refreshFlightIndex(),
    clearTileCaches,
  });
  present();

  return {
    store,
    refreshFlightIndex,
    clearTileCaches,
    view: () => ({ settings: { ...store.get() }, flightIndex: index?.summary?.() ?? null, busy }),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimeout(startupTimer);
      offStore?.();
      if (typeof offMap === 'function') offMap();
      if (typeof offTileset === 'function') offTileset();
      if (typeof offIndex === 'function') offIndex();
      disconnect?.();
      publish(null);
    },
  };
}
