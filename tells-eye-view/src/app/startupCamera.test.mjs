import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  flyToStartCamera,
  startupCameraPose,
  startupHasSharedView,
} from '../camera.js';
import { STARTUP_CAMERA } from './startupDefaults.js';
import { showStartView } from './missionViews.js';
import { poseInAlps } from '../maps/alpsZone.js';
import { inSwissAutoZone } from '../maps/swissTerrainModel.js';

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

test('der Start steht sofort auf dem Aletschgletscher, ohne Anflug, mit der Pose aus dem Share-Link', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const viewer = fakeViewer();
  const stop = flyToStartCamera(viewer);
  t.mock.timers.tick(5000);
  assert.equal(viewer.calls.flights.length, 0, 'no approach flight');
  const [view] = viewer.calls.views;
  const [lon, lat, height] = degrees(view.destination);
  assert.ok(Math.abs(lon - 8.2314) < 1e-6 && Math.abs(lat - 46.3744) < 1e-6);
  assert.ok(Math.abs(height - 14343) < 0.01);
  assert.ok(Math.abs(Cesium.Math.toDegrees(view.orientation.heading) - 302) < 1e-9);
  assert.ok(Math.abs(Cesium.Math.toDegrees(view.orientation.pitch) + 30) < 1e-9);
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

test('Tell’s Auge setzt die Startansicht ohne Anflug (hinter der Ladeanzeige)', () => {
  const viewer = fakeViewer();
  assert.equal(showStartView(viewer), true);
  assert.equal(viewer.calls.flights.length, 0, 'kein Flug');
  assert.ok(viewer.calls.cancelled >= 1, 'ein laufender Flug wird abgebrochen');
  const [view] = viewer.calls.views;
  const [lon, lat, height] = degrees(view.destination);
  assert.ok(Math.abs(lon - STARTUP_CAMERA.lon) < 1e-6);
  assert.ok(Math.abs(lat - STARTUP_CAMERA.lat) < 1e-6);
  assert.ok(Math.abs(height - STARTUP_CAMERA.alt) < 0.01);
  assert.equal(showStartView(null), false);
});

test('Pose beim Laden: Hash eines geteilten Blicks, sonst die Startansicht', () => {
  assert.equal(startupCameraPose({ pathname: '/', hash: '' }), STARTUP_CAMERA);
  assert.equal(startupCameraPose(null), STARTUP_CAMERA);
  assert.deepEqual(startupCameraPose({ pathname: '/', hash: '#v=2&lat=46.9423&lon=7.4443&alt=757' }), {
    lat: 46.9423,
    lon: 7.4443,
    alt: 757,
  });
});

test('die Startansicht liegt in den Alpen und in der Schweizer Zone: Start auf swisstopo 3D', () => {
  const pose = STARTUP_CAMERA;
  assert.equal(poseInAlps(pose), true);
  assert.equal(inSwissAutoZone(pose.lon, pose.lat, pose.alt, false), true);
  // Bern (Mittelland) und ein Blick aus 200 km Höhe: Google 3D bleibt.
  assert.equal(poseInAlps({ lat: 46.9423, lon: 7.4443, alt: 757 }), false);
  assert.equal(poseInAlps({ ...pose, alt: 200_000 }), false);
  assert.equal(poseInAlps({ lat: 46.5, lon: 8 }), false, 'ohne Höhe keine Aussage');
  assert.equal(poseInAlps(null), false);
});
