import assert from 'node:assert/strict';
import test from 'node:test';
import * as automation from './basemapAutomation.js';

const { POINT_CLOUD_LAYER_IDS, linkPointCloudDarkCanvas } = automation;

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
  const state = { darkCanvas: false, darkAuto: false, swiss: false, swissAuto: false };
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
    select(id) {
      state.swissAuto = false;
      state.swiss = id === 'swisstopo';
    },
    requestAutoSwiss() {
      if (state.swiss) return;
      state.swiss = true;
      state.swissAuto = true;
    },
    releaseAutoSwiss() {
      if (!state.swissAuto) return;
      state.swissAuto = false;
      state.swiss = false;
    },
  };
}

test('die Punktwolken-Ebenen sind die DSM-PointCloud von GLAMOS und Rapid Mapping', () => {
  assert.deepEqual([...POINT_CLOUD_LAYER_IDS].sort(), [
    'ch-glamos-pointcloud',
    'ch-rm-pointcloud',
  ]);
});

test('Dark Canvas geht mit der ersten Punktwolke an und mit der letzten aus', () => {
  const dataManager = fakeDataManager();
  const basemap = fakeBasemap();
  const unlink = linkPointCloudDarkCanvas({ dataManager, basemap });
  try {
    dataManager.setEnabled('flights', true);
    assert.equal(basemap.state.darkCanvas, false, 'andere Ebenen zählen nicht');
    dataManager.setEnabled('ch-glamos-pointcloud', true);
    assert.equal(basemap.state.darkCanvas, true);
    dataManager.setEnabled('ch-rm-pointcloud', true);
    dataManager.setEnabled('ch-glamos-pointcloud', false);
    assert.equal(basemap.state.darkCanvas, true, 'eine Punktwolke ist noch an');
    dataManager.setEnabled('ch-rm-pointcloud', false);
    assert.equal(basemap.state.darkCanvas, false);
  } finally {
    unlink();
  }
});

test('ein von Hand eingeschaltetes Dark Canvas bleibt nach den Punktwolken an', () => {
  const dataManager = fakeDataManager();
  const basemap = fakeBasemap();
  const unlink = linkPointCloudDarkCanvas({ dataManager, basemap });
  try {
    basemap.setDarkCanvas(true);
    dataManager.setEnabled('ch-rm-pointcloud', true);
    dataManager.setEnabled('ch-rm-pointcloud', false);
    assert.equal(basemap.state.darkCanvas, true);
  } finally {
    unlink();
  }
});

test('swisstopo-Layer schalten die Basemap nicht um (nur die Alpen-Regel wählt swisstopo 3D)', () => {
  // In Bern bleibt Google 3D mit dem Bundeshaus, auch mit swisstopo-Layern.
  assert.equal(automation.linkSwisstopoBasemap, undefined);
  assert.equal(automation.SWISSTOPO_LAYER_IDS, undefined);
  const dataManager = fakeDataManager();
  const basemap = fakeBasemap();
  const unlink = linkPointCloudDarkCanvas({ dataManager, basemap });
  try {
    for (const id of ['ch-swissimage', 'ch-glamos-dop', 'ch-rm-qdop', 'ch-glamos-pointcloud'])
      dataManager.setEnabled(id, true);
    assert.equal(basemap.state.swiss, false);
    assert.equal(basemap.state.darkCanvas, true, 'die Punktwolke schaltet nur Dark Canvas');
  } finally {
    unlink();
  }
});

test('schon eingeschaltete Layer zählen beim Verbinden mit; gelöst schaltet nichts mehr', () => {
  const dataManager = fakeDataManager(['ch-glamos-pointcloud']);
  const basemap = fakeBasemap();
  const unlinkDark = linkPointCloudDarkCanvas({ dataManager, basemap });
  assert.equal(basemap.state.darkCanvas, true);
  unlinkDark();
  dataManager.setEnabled('ch-glamos-pointcloud', false);
  assert.equal(basemap.state.darkCanvas, true);
});
