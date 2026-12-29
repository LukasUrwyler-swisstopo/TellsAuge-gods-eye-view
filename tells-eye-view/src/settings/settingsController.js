import { t } from '../i18n/index.js';
import { setCoordinateFormat } from '../coordinates/cursorReadout.js';
import { setLv95Format } from '../coordinates/lv95Format.js';
import { flightMarks } from '../layers/swissSpecialFlights/flightMarks.js';
import { sharedSpecialFlightIndex } from '../layers/swissSpecialFlights/flightIndex.js';
import { clearSpecialFlightCaches } from '../layers/swissSpecialFlights/rasterLayer.js';
import { applyAppearance, createSettingsStore } from './appSettings.js';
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
}) {
  let destroyed = false;
  let busy = null; // 'refresh' während des Neueinlesens
  /** Ausgangswerte der 3D-Tilesets für die Detailstufe. */
  const baselines = new WeakMap();

  const present = () => {
    if (destroyed) return;
    publish({
      settings: { ...store.get() },
      flightIndex: index?.summary?.() ?? null,
      busy,
    });
  };

  /** Was nicht die Szene betrifft: Statusleiste, Hell/Dunkel und Sanduhren. */
  function applyOthers(settings, keys = null) {
    const want = (key) => !keys || keys.includes(key);
    if (want('coordinateFormat')) setCoordinateFormat(settings.coordinateFormat);
    if (want('lv95Digits') || want('lv95ToolDigits') || want('lv95Separator'))
      setLv95Format({ status: settings.lv95Digits, tools: settings.lv95ToolDigits, separator: settings.lv95Separator });
    if (want('appearance')) applyAppearance(settings.appearance);
    if (want('hourglass')) marks?.setHourglassesEnabled?.(settings.hourglass);
  }

  // Beim Start alles einmal anwenden, auch die gewählte Detailstufe und
  // Auflösung: die Startansicht lädt hinter der Ladeanzeige gleich in der
  // besten Darstellung (Vorgabe von Lukas, 2026-12-02).
  applySceneSettings(viewer, store.get(), { baselines });
  applyOthers(store.get());

  const offStore = store.subscribe((settings, changed) => {
    applySceneSettings(viewer, settings, { keys: changed, baselines });
    applyOthers(settings, changed);
    present();
  });
  // Neue 3D-Tilesets (andere Kartengrundlage) bekommen die Detailstufe auch.
  const tilesetQuality = () => applyTilesetQuality(viewer?.scene, store.get().quality, baselines);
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
      offStore?.();
      if (typeof offMap === 'function') offMap();
      if (typeof offTileset === 'function') offTileset();
      if (typeof offIndex === 'function') offIndex();
      disconnect?.();
      publish(null);
    },
  };
}
