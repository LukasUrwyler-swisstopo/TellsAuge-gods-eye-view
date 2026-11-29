import assert from 'node:assert/strict';
import test from 'node:test';
import {
  POINT_CLOUD_LAYER_IDS,
  SWISSTOPO_LAYER_IDS,
  linkPointCloudDarkCanvas,
  linkSwisstopoBasemap,
} from './basemapAutomation.js';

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

test('die Gruppe swisstopo: Standard-Befliegungen, GLAMOS und Rapid Mapping inkl. Quick-DOP', () => {
  assert.deepEqual([...SWISSTOPO_LAYER_IDS].sort(), [
    'ch-glamos-dop',
    'ch-glamos-dsm',
    'ch-glamos-dsm-raster',
    'ch-glamos-pointcloud',
    'ch-landeskarte',
    'ch-rm-dop',
    'ch-rm-dsm',
    'ch-rm-dsm-raster',
    'ch-rm-pointcloud',
    'ch-rm-qdop',
    'ch-swissalti3d-relief',
    'ch-swissimage',
    'ch-swisssurface3d-relief',
  ]);
  // MeteoSchweiz gehört zur Schweiz, nicht zu swisstopo.
  assert.ok(!SWISSTOPO_LAYER_IDS.includes('ch-meteoswiss-radar'));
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

test('swisstopo-Layer wählen swisstopo 3D, der letzte zurück Google 3D', () => {
  const dataManager = fakeDataManager();
  const basemap = fakeBasemap();
  const unlink = linkSwisstopoBasemap({ dataManager, basemap });
  try {
    dataManager.setEnabled('ch-meteoswiss-radar', true);
    assert.equal(basemap.state.swiss, false, 'MeteoSchweiz schaltet nicht um');
    dataManager.setEnabled('ch-swissimage', true);
    assert.equal(basemap.state.swiss, true);
    dataManager.setEnabled('ch-rm-qdop', true);
    dataManager.setEnabled('ch-swissimage', false);
    assert.equal(basemap.state.swiss, true, 'Quick-DOP ist noch an');
    dataManager.setEnabled('ch-rm-qdop', false);
    assert.equal(basemap.state.swiss, false);
  } finally {
    unlink();
  }
});

test('eine Basemap, die von Hand gewählt wurde, bleibt nach den swisstopo-Layern', () => {
  const dataManager = fakeDataManager();
  const basemap = fakeBasemap();
  const unlink = linkSwisstopoBasemap({ dataManager, basemap });
  try {
    dataManager.setEnabled('ch-glamos-dop', true);
    basemap.select('esri-imagery');
    dataManager.setEnabled('ch-glamos-dop', false);
    assert.equal(basemap.state.swiss, false);
    assert.equal(basemap.state.swissAuto, false);
    // swisstopo 3D von Hand: bleibt auch ohne Layer.
    basemap.select('swisstopo');
    dataManager.setEnabled('ch-landeskarte', true);
    dataManager.setEnabled('ch-landeskarte', false);
    assert.equal(basemap.state.swiss, true);
  } finally {
    unlink();
  }
});

test('schon eingeschaltete Layer zählen beim Verbinden mit; gelöst schaltet nichts mehr', () => {
  const dataManager = fakeDataManager(['ch-glamos-pointcloud']);
  const basemap = fakeBasemap();
  const unlinkDark = linkPointCloudDarkCanvas({ dataManager, basemap });
  const unlinkSwiss = linkSwisstopoBasemap({ dataManager, basemap });
  assert.equal(basemap.state.darkCanvas, true);
  assert.equal(basemap.state.swiss, true);
  unlinkDark();
  unlinkSwiss();
  dataManager.setEnabled('ch-glamos-pointcloud', false);
  assert.equal(basemap.state.darkCanvas, true);
  assert.equal(basemap.state.swiss, true);
});
