// Register "Einstellungen": Vorgaben, Prüfung, Speicherung, Anwenden auf die
// Szene und der Controller (ohne Browser, mit Doubles).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  checkSetting,
  createSettingsStore,
  normalizeSettings,
  readStoredSettings,
  startupQuality,
} from './appSettings.js';
import { applySceneSettings, tilesetsOf } from './sceneSettings.js';
import { initAppSettings } from './settingsController.js';
import { coordinateFormat, dmsText, hemisphereDegrees, setCoordinateFormat } from '../coordinates/cursorReadout.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    has: (key) => map.has(key),
    get: (key) => map.get(key),
  };
}

/** Ein Viewer mit den Eigenschaften, die die Einstellungen setzen. */
function viewerDouble() {
  const tileset = { maximumScreenSpaceError: 16, tilesLoaded: true };
  const nested = { length: 1, get: () => tileset };
  const renders = [];
  return {
    tileset,
    renders,
    useBrowserRecommendedResolution: true,
    resolutionScale: 1,
    shadows: false,
    shadowMap: { softShadows: false, darkness: 0.3 },
    scene: {
      verticalExaggeration: 1,
      skyAtmosphere: { show: true },
      fog: { enabled: true },
      globe: { maximumScreenSpaceError: 2, showGroundAtmosphere: true, enableLighting: false, depthTestAgainstTerrain: false },
      primitives: { length: 2, get: (i) => [{ notATileset: true }, nested][i] },
      requestRender: () => renders.push(1),
    },
  };
}

test('Vorgaben: Detailstufe Hoch, Auflösung Scharf, Gelände verdeckt nichts', () => {
  assert.deepEqual(readStoredSettings(memoryStorage()), DEFAULT_SETTINGS);
  assert.equal(DEFAULT_SETTINGS.quality, 'high');
  assert.equal(DEFAULT_SETTINGS.resolution, 'sharp');
  assert.equal(DEFAULT_SETTINGS.depthTest, false);
  const viewer = viewerDouble();
  viewer.scene.globe.depthTestAgainstTerrain = true;
  applySceneSettings(viewer, DEFAULT_SETTINGS);
  assert.equal(viewer.scene.verticalExaggeration, 1);
  assert.equal(viewer.scene.globe.maximumScreenSpaceError, 1.33);
  assert.equal(viewer.tileset.maximumScreenSpaceError, 8);
  assert.equal(viewer.resolutionScale, 1);
  assert.equal(viewer.useBrowserRecommendedResolution, false);
  assert.equal(viewer.scene.fog.enabled, true);
  assert.equal(viewer.scene.skyAtmosphere.show, true);
  assert.equal(viewer.shadows, false);
  assert.equal(viewer.scene.globe.depthTestAgainstTerrain, false);
});

test('Prüfung: Bereiche, Auswahlwerte, Typen; Defektes fällt auf die Vorgabe', () => {
  assert.equal(checkSetting('exaggeration', 7), 3);
  assert.equal(checkSetting('exaggeration', '1.26'), 1.3);
  assert.equal(checkSetting('exaggeration', 'x'), undefined);
  assert.equal(checkSetting('quality', 'ultra'), undefined);
  assert.equal(checkSetting('lighting', 'true'), undefined);
  assert.equal(checkSetting('unknown', 1), undefined);
  assert.deepEqual(normalizeSettings({ quality: 'high', exaggeration: 0.2, intro: 'no' }), {
    ...DEFAULT_SETTINGS,
    quality: 'high',
    exaggeration: 1,
  });
  const broken = memoryStorage({ [SETTINGS_STORAGE_KEY]: '{kaputt' });
  assert.deepEqual(readStoredSettings(broken), DEFAULT_SETTINGS);
});

test('Speichern: nur Abweichungen; Zurücksetzen löscht den Eintrag; Änderungen gemeldet', () => {
  const storage = memoryStorage();
  const store = createSettingsStore({ storage });
  const heard = [];
  store.subscribe((settings, changed) => heard.push(changed));
  assert.deepEqual(store.set({ exaggeration: 2, quality: 'bogus', intro: false }), ['exaggeration', 'intro']);
  assert.deepEqual(JSON.parse(storage.get(SETTINGS_STORAGE_KEY)), { exaggeration: 2, intro: false });
  assert.deepEqual(store.set({ exaggeration: 2 }), [], 'gleicher Wert: keine Meldung');
  assert.equal(createSettingsStore({ storage }).get().exaggeration, 2, 'beim nächsten Start wieder da');
  store.reset();
  assert.equal(storage.has(SETTINGS_STORAGE_KEY), false);
  assert.deepEqual(heard, [['exaggeration', 'intro'], ['intro', 'exaggeration']], 'Zurücksetzen in der Reihenfolge der Vorgaben');
  assert.throws(() => {
    store.get().quality = 'high';
  }, TypeError);
});

test('Szene: Überhöhung, Detailstufe (ohne Aufsummieren), Auflösung, Atmosphäre, Licht, Tiefentest', () => {
  const viewer = viewerDouble();
  assert.deepEqual(tilesetsOf(viewer.scene), [viewer.tileset], 'auch in verschachtelten Sammlungen');
  const baselines = new WeakMap();
  const settings = {
    ...DEFAULT_SETTINGS,
    exaggeration: 2.5,
    quality: 'high',
    resolution: 'sharp',
    atmosphere: false,
    lighting: true,
    depthTest: true,
  };
  applySceneSettings(viewer, settings, { baselines });
  applySceneSettings(viewer, settings, { baselines });
  assert.equal(viewer.scene.verticalExaggeration, 2.5);
  assert.equal(viewer.scene.globe.maximumScreenSpaceError, 1.33);
  assert.equal(viewer.tileset.maximumScreenSpaceError, 8, '16 × 0.5, auch zweimal angewendet');
  assert.equal(viewer.useBrowserRecommendedResolution, false);
  assert.equal(viewer.scene.skyAtmosphere.show, false);
  assert.equal(viewer.scene.fog.enabled, false);
  assert.equal(viewer.scene.globe.showGroundAtmosphere, false);
  assert.equal(viewer.scene.globe.enableLighting, true);
  assert.equal(viewer.shadows, true);
  assert.equal(viewer.shadowMap.softShadows, true);
  assert.equal(viewer.scene.globe.depthTestAgainstTerrain, true);
  applySceneSettings(viewer, { ...settings, quality: 'low', resolution: 'fast' }, { keys: ['quality', 'resolution'], baselines });
  assert.equal(viewer.tileset.maximumScreenSpaceError, 32);
  assert.equal(viewer.resolutionScale, 0.75);
  assert.equal(viewer.useBrowserRecommendedResolution, true);
  assert.equal(viewer.scene.verticalExaggeration, 2.5, 'nur die genannten Schlüssel');
});

test('Detailstufe beim Start: höchstens Normal', () => {
  assert.equal(startupQuality('high'), 'normal');
  assert.equal(startupQuality('normal'), 'normal');
  assert.equal(startupQuality('low'), 'low');
  assert.equal(startupQuality('bogus'), 'normal');
});

/** Controller mit Attrappen für Verzeichnis und Sanduhren. */
function startupController(viewer, extra = {}) {
  return initAppSettings({
    viewer,
    store: createSettingsStore({ storage: memoryStorage() }),
    index: { summary: () => null, subscribe: () => () => {} },
    marks: { setHourglassesEnabled() {} },
    ...extra,
  });
}

test('Start: bis die Startansicht steht, lädt die Szene mit "Normal", danach mit der gewählten Stufe', async () => {
  const viewer = viewerDouble();
  let ready = () => {};
  const views = [];
  const controller = startupController(viewer, {
    publish: (view) => views.push(view),
    startupReady: new Promise((resolve) => (ready = resolve)),
  });
  try {
    assert.equal(viewer.tileset.maximumScreenSpaceError, 16, 'Normal: Ausgangswert des Tilesets');
    assert.equal(viewer.scene.globe.maximumScreenSpaceError, 2);
    assert.equal(views.at(-1).settings.quality, 'high', 'das Register zeigt die gewählte Stufe');
    ready();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(viewer.tileset.maximumScreenSpaceError, 8, 'Hoch: 16 × 0.5');
    assert.equal(viewer.scene.globe.maximumScreenSpaceError, 1.33);
  } finally {
    controller.destroy();
  }
});

test('Start: eine Wahl im Register gilt sofort; ohne Startansicht gilt die Stufe nach der Frist', async () => {
  const viewer = viewerDouble();
  const store = createSettingsStore({ storage: memoryStorage() });
  const pending = new Promise(() => {});
  const controller = startupController(viewer, { store, startupReady: pending, startupTimeoutMs: 20 });
  try {
    store.set({ quality: 'low' });
    assert.equal(viewer.tileset.maximumScreenSpaceError, 32);
    store.set({ quality: 'high' });
    assert.equal(viewer.tileset.maximumScreenSpaceError, 8, 'nach einer Wahl keine Begrenzung mehr');
  } finally {
    controller.destroy();
  }
  const slow = viewerDouble();
  const late = startupController(slow, { startupReady: pending, startupTimeoutMs: 20 });
  try {
    assert.equal(slow.tileset.maximumScreenSpaceError, 16);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(slow.tileset.maximumScreenSpaceError, 8);
  } finally {
    late.destroy();
  }
});

test('Koordinaten: WGS 84 als Dezimalgrad oder Grad/Minuten/Sekunden', () => {
  assert.equal(dmsText(46.94654), '46° 56′ 47.5″');
  assert.equal(dmsText(7.5), '7° 30′ 00.0″');
  assert.equal(hemisphereDegrees(-0.5, 'N', 'S', 5, 'dms'), '0° 30′ 00.0″ S');
  setCoordinateFormat('dms');
  assert.equal(coordinateFormat(), 'dms');
  assert.equal(hemisphereDegrees(46.94654, 'N', 'S'), '46° 56′ 47.5″ N');
  setCoordinateFormat('bogus');
  assert.equal(hemisphereDegrees(46.94654, 'N', 'S'), '46.94654° N');
});

test('Controller: Ansicht, Aktionen, Sanduhren, Koordinaten, Verzeichnis und Cache', async () => {
  const viewer = viewerDouble();
  const views = [];
  const toasts = [];
  let actions = null;
  let hourglasses = true;
  let refreshed = 0;
  let cleared = 0;
  const index = {
    summary: () => ({ count: 412, builtAt: Date.UTC(2026, 11, 1), loading: false, pagesDone: 0, error: null }),
    refresh: async () => {
      refreshed += 1;
    },
    subscribe: () => () => {},
  };
  const controller = initAppSettings({
    viewer,
    store: createSettingsStore({ storage: memoryStorage() }),
    index,
    marks: { setHourglassesEnabled: (on) => (hourglasses = on) },
    clearCaches: () => {
      cleared += 1;
      return 7;
    },
    publish: (view) => views.push(view),
    connect: (next) => {
      actions = next;
      return () => (actions = null);
    },
    toast: (text) => toasts.push(text),
  });
  assert.equal(views.at(-1).settings.quality, 'high');
  assert.equal(views.at(-1).flightIndex.count, 412);
  actions.setAppSetting('exaggeration', 1.8);
  assert.equal(viewer.scene.verticalExaggeration, 1.8);
  assert.equal(views.at(-1).settings.exaggeration, 1.8);
  actions.setAppSetting('hourglass', false);
  assert.equal(hourglasses, false);
  actions.setAppSetting('coordinateFormat', 'dms');
  assert.equal(coordinateFormat(), 'dms');
  await controller.refreshFlightIndex();
  assert.equal(refreshed, 1);
  assert.match(toasts.at(-1), /412/);
  actions.clearTileCaches();
  assert.equal(cleared, 1);
  assert.match(toasts.at(-1), /7/);
  actions.resetAppSettings();
  assert.equal(viewer.scene.verticalExaggeration, 1);
  assert.equal(hourglasses, true);
  assert.equal(coordinateFormat(), 'dd');
  controller.destroy();
  assert.equal(views.at(-1), null);
  assert.equal(actions, null);
});
