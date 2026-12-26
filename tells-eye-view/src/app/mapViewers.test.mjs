import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { initMapViewers, restoreLayers } from './mapViewers.js';

/** Layer-Verwalter mit an/aus und Parametern, wie data/lifecycle.js. */
function fakeDataManager(initial = {}) {
  const state = new Map(Object.entries(initial));
  const params = new Map();
  return {
    layers: new Map([...state.keys()].map((id) => [id, { module: {} }])),
    getAll: () => [...state].map(([id, enabled]) => ({ id, enabled })),
    isEnabled: (id) => Boolean(state.get(id)),
    setEnabled: async (id, on) => {
      state.set(id, on);
      return true;
    },
    getLayerParams: (id) => params.get(id) ?? null,
    setLayerParams: (id, next) => params.set(id, next),
    params,
    state,
  };
}

function fakeViewer() {
  const camera = {
    positionWC: new Cesium.Cartesian3(1, 2, 3),
    heading: 0.1,
    pitch: -0.5,
    roll: 0,
    views: [],
    setView(view) {
      this.views.push(view);
      this.positionWC = Cesium.Cartesian3.clone(view.destination);
      Object.assign(this, view.orientation);
    },
    cancelFlight() {},
  };
  return { camera, scene: { requestRender() {} } };
}

test('Map-Viewer: Layer auf einen Stand bringen (aus, an, Parameter)', async () => {
  const dm = fakeDataManager({ a: true, b: false, c: true });
  await restoreLayers(dm, [
    { id: 'b', params: { opacity: 0.4 } },
    { id: 'c', params: null },
  ]);
  assert.deepEqual(Object.fromEntries(dm.state), { a: false, b: true, c: true });
  assert.deepEqual(dm.params.get('b'), { opacity: 0.4 });
});

test('Map-Viewer: ein neuer beginnt ohne Layer an derselben Stelle; der Wechsel stellt den Stand wieder her', async () => {
  const dm = fakeDataManager({ dop: true, dsm: false });
  dm.params.set('dop', { opacity: 0.7 });
  const viewer = fakeViewer();
  let view = null;
  let actions = null;
  let activations = 0;
  const viewers = initMapViewers({
    viewer,
    dataManager: dm,
    publish: (next) => (view = next),
    connect: (next) => ((actions = next), () => {}),
    onActivate: () => (activations += 1),
  });
  assert.deepEqual(view.viewers.map((entry) => entry.title), ['Map-Viewer 1']);
  assert.equal(view.viewers[0].closable, false);

  await viewers.add();
  assert.equal(view.activeId, 'map-viewer-2');
  assert.deepEqual(view.viewers.map((entry) => entry.title), ['Map-Viewer 1', 'Map-Viewer 2']);
  assert.equal(dm.state.get('dop'), false, 'the new viewer starts without layers');
  assert.ok(Cesium.Cartesian3.equals(viewer.camera.positionWC, new Cesium.Cartesian3(1, 2, 3)), 'same position');

  // Im zweiten etwas anderes zeigen, dann zurück zum ersten.
  await dm.setEnabled('dsm', true);
  viewer.camera.positionWC = new Cesium.Cartesian3(9, 9, 9);
  await viewers.activate('map-viewer-1');
  assert.deepEqual(Object.fromEntries(dm.state), { dop: true, dsm: false });
  assert.deepEqual(dm.params.get('dop'), { opacity: 0.7 });
  assert.ok(Cesium.Cartesian3.equals(viewer.camera.positionWC, new Cesium.Cartesian3(1, 2, 3)));

  await viewers.activate('map-viewer-2');
  assert.deepEqual(Object.fromEntries(dm.state), { dop: false, dsm: true });
  assert.ok(Cesium.Cartesian3.equals(viewer.camera.positionWC, new Cesium.Cartesian3(9, 9, 9)));
  assert.ok(activations >= 3, 'the map comes to the front');

  // Den aktiven schliessen: zurück zum Nachbarn, der letzte bleibt.
  actions.closeMapViewer('map-viewer-2');
  await viewers.close('map-viewer-2');
  assert.equal(view.activeId, 'map-viewer-1');
  assert.deepEqual(view.viewers.map((entry) => entry.id), ['map-viewer-1']);
  await viewers.close('map-viewer-1');
  assert.equal(view.viewers.length, 1, 'the last map viewer stays');
  viewers.destroy();
});
