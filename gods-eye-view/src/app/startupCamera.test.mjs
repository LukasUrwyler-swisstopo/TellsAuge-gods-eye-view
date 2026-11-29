import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { flyToStartCamera, startView, startupHasSharedView } from '../camera.js';
import { STARTUP_CAMERA } from './startupDefaults.js';
import { flyToStartView } from './missionViews.js';

function fakeViewer(camera = {}) {
  const calls = { views: [], flights: [], cancelled: 0 };
  return {
    calls,
    isDestroyed: () => false,
    scene: { requestRender() {} },
    camera: {
      setView: (view) => calls.views.push(view),
      flyTo: (options) => calls.flights.push(options),
      cancelFlight: () => (calls.cancelled += 1),
      ...camera,
    },
  };
}

const degrees = (cartesian) => {
  const c = Cesium.Cartographic.fromCartesian(cartesian);
  return [
    Cesium.Math.toDegrees(c.longitude),
    Cesium.Math.toDegrees(c.latitude),
    c.height,
  ];
};

test('der Start steht sofort auf dem Bundeshaus, ohne Anflug, mit der Pose aus dem Share-Link', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const viewer = fakeViewer();
  const stop = flyToStartCamera(viewer);
  t.mock.timers.tick(5000);
  assert.equal(viewer.calls.flights.length, 0, 'no approach flight');
  const [view] = viewer.calls.views;
  const [lon, lat, height] = degrees(view.destination);
  assert.ok(Math.abs(lon - 7.4443) < 1e-6 && Math.abs(lat - 46.9423) < 1e-6);
  assert.ok(Math.abs(height - 757) < 0.01);
  assert.ok(Math.abs(Cesium.Math.toDegrees(view.orientation.heading) - 359) < 1e-9);
  assert.ok(Math.abs(Cesium.Math.toDegrees(view.orientation.pitch) + 18) < 1e-9);
  assert.equal(view.orientation.roll, 0);
  // Aufräumen bricht einen laufenden Flug ab.
  stop();
  assert.ok(viewer.calls.cancelled >= 1);
});

test('Share-Link in der Adresse: dann gilt seine Kamera, nicht die Startansicht', () => {
  assert.equal(startupHasSharedView({ pathname: '/', hash: '' }), false);
  assert.equal(startupHasSharedView({ pathname: '/', hash: '#layers=flights' }), false);
  assert.equal(startupHasSharedView({ pathname: '/', hash: '#v=2&lat=46.9423&lon=7.4443&alt=757' }), true);
  assert.equal(startupHasSharedView(null), false);
});

test('Tell’s Auge fliegt zur Startansicht und setzt sie am Ende genau', () => {
  const viewer = fakeViewer();
  assert.equal(flyToStartView(viewer), true);
  const [flight] = viewer.calls.flights;
  flight.complete();
  const [view] = viewer.calls.views;
  const [lon, lat, height] = degrees(view.destination);
  assert.ok(Math.abs(lon - STARTUP_CAMERA.lon) < 1e-6);
  assert.ok(Math.abs(lat - STARTUP_CAMERA.lat) < 1e-6);
  assert.ok(Math.abs(height - STARTUP_CAMERA.alt) < 0.01);
  assert.equal(flyToStartView(null), false);
});

test('Tell’s Auge fliegt nicht nochmals, wenn die Kamera schon auf der Startansicht steht', () => {
  const view = startView();
  const viewer = fakeViewer({
    positionWC: view.destination,
    heading: view.orientation.heading,
    pitch: view.orientation.pitch,
  });
  assert.equal(flyToStartView(viewer), true);
  assert.equal(viewer.calls.flights.length, 0);
  assert.equal(viewer.calls.views.length, 1);
});
