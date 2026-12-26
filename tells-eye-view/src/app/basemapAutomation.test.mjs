import assert from 'node:assert/strict';
import test from 'node:test';
import * as automation from './basemapAutomation.js';

const { createZoomDarkCanvas } = automation;

/** Layer-Manager als Attrappe: setEnabled meldet "visibility" wie der echte. */
function fakeDataManager(initial = []) {
  const enabled = new Set(initial);
  const listeners = new Set();
  return {
    isEnabled: (id) => enabled.has(id),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setEnabled(id, on) {
      if (on) enabled.add(id);
      else enabled.delete(id);
      for (const listener of listeners)
        listener({ type: 'visibility', layerId: id, enabled: on });
    },
  };
}

/** Basemap als Attrappe mit denselben Regeln wie maps/basemapControl.js. */
function fakeBasemap() {
  const state = { darkCanvas: false, darkAuto: false, swiss: false };
  return {
    state,
    setDarkCanvas(on) {
      state.darkAuto = false;
      state.darkCanvas = on;
    },
    requestAutoDarkCanvas() {
      if (state.darkCanvas) return;
      state.darkCanvas = true;
      state.darkAuto = true;
    },
    releaseAutoDarkCanvas() {
      if (!state.darkAuto) return;
      state.darkAuto = false;
      state.darkCanvas = false;
    },
  };
}

test('Ebenen aus dem Contents Pane schalten Dark Canvas nicht, auch Punktwolken nicht', () => {
  const dataManager = fakeDataManager();
  const basemap = fakeBasemap();
  const zoom = createZoomDarkCanvas({ dataManager, basemap });
  try {
    for (const id of ['ch-glamos-pointcloud', 'ch-rm-pointcloud', 'ch-glamos-dop', 'ch-swissimage'])
      dataManager.setEnabled(id, true);
    assert.equal(basemap.state.darkCanvas, false);
    assert.equal(basemap.state.swiss, false, 'swisstopo-Layer schalten die Basemap nicht um');
  } finally {
    zoom.destroy();
  }
});

test('Zoom to Asset: Dark Canvas an, für jedes Asset; aus mit der letzten so gezeigten Ebene', () => {
  const dataManager = fakeDataManager();
  const basemap = fakeBasemap();
  const zoom = createZoomDarkCanvas({ dataManager, basemap });
  try {
    dataManager.setEnabled('ch-glamos-dop', true);
    assert.equal(zoom.shown('ch-glamos-dop'), true);
    assert.equal(basemap.state.darkCanvas, true, 'auch ein Raster (DOP)');
    dataManager.setEnabled('ch-rm-pointcloud', true);
    zoom.shown('ch-rm-pointcloud');
    // Eine von Hand eingeschaltete Ebene zählt nicht mit.
    dataManager.setEnabled('ch-glamos-dsm', true);
    dataManager.setEnabled('ch-glamos-dop', false);
    assert.equal(basemap.state.darkCanvas, true, 'die Punktwolke ist noch an');
    dataManager.setEnabled('ch-rm-pointcloud', false);
    assert.equal(basemap.state.darkCanvas, false);
  } finally {
    zoom.destroy();
  }
});

test('Zoom to Asset auf eine Ebene, die nicht angeht: nichts geschieht', () => {
  const dataManager = fakeDataManager();
  const basemap = fakeBasemap();
  const zoom = createZoomDarkCanvas({ dataManager, basemap });
  try {
    assert.equal(zoom.shown('ch-glamos-pointcloud'), false);
    assert.equal(basemap.state.darkCanvas, false);
  } finally {
    zoom.destroy();
  }
});

test('ein von Hand eingeschaltetes Dark Canvas bleibt; von Hand aus bleibt aus bis zum nächsten Zoom', () => {
  const dataManager = fakeDataManager(['ch-rm-pointcloud', 'ch-glamos-dop']);
  const basemap = fakeBasemap();
  const zoom = createZoomDarkCanvas({ dataManager, basemap });
  try {
    basemap.setDarkCanvas(true);
    zoom.shown('ch-rm-pointcloud');
    dataManager.setEnabled('ch-rm-pointcloud', false);
    assert.equal(basemap.state.darkCanvas, true, 'von Hand bleibt von Hand');
    basemap.setDarkCanvas(false);
    zoom.shown('ch-glamos-dop');
    assert.equal(basemap.state.darkCanvas, true, 'der nächste Klick schaltet wieder');
  } finally {
    zoom.destroy();
  }
});

test('nach destroy schaltet nichts mehr; ohne Basemap ist alles still', () => {
  const dataManager = fakeDataManager(['ch-glamos-pointcloud']);
  const basemap = fakeBasemap();
  const zoom = createZoomDarkCanvas({ dataManager, basemap });
  zoom.shown('ch-glamos-pointcloud');
  zoom.destroy();
  dataManager.setEnabled('ch-glamos-pointcloud', false);
  assert.equal(basemap.state.darkCanvas, true, 'gelöst: kein Ausschalten mehr');
  dataManager.setEnabled('ch-glamos-pointcloud', true);
  assert.equal(zoom.shown('ch-glamos-pointcloud'), false);
  const silent = createZoomDarkCanvas({ dataManager, basemap: null });
  assert.equal(silent.shown('ch-glamos-pointcloud'), false);
  silent.destroy();
  assert.equal(automation.linkPointCloudDarkCanvas, undefined, 'die Punktwolken-Automatik ist weg');
});
