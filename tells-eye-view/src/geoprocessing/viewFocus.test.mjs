import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { viewExtent } from './assets.js';
import { boxVisible, rankAssets } from './viewFocus.js';

const square = (x, y, size = 0.05) => [[x, y, x + size, y, x + size, y + size, x, y + size, x, y]];
const asset = (id, area, year, x, y) => ({ id, area, time: Date.UTC(year, 7, 1), bbox: [x, y, x + 0.05, y + 0.05], footprint: square(x, y) });

test('Auswahllisten: das Gebiet in der Bildmitte zuerst, darin das Neuste', () => {
  const list = [
    asset('ob-26', 'OBERAAR', 2026, 8.2, 46.52),
    asset('al-25', 'ALETSCH', 2025, 8.05, 46.45),
    asset('al-12', 'ALETSCH', 2012, 8.03, 46.44),
    asset('al-26', 'ALETSCH_2nd', 2026, 8.0, 46.4),
  ];
  const area = { centre: [8.07, 46.47], wgs84: [7.9, 46.3, 8.4, 46.6] };
  assert.deepEqual(rankAssets(list, area).map((item) => item.id), ['al-26', 'al-25', 'al-12', 'ob-26']);
  // Zwei Gebiete unter der Bildmitte: das mit dem neusten Stand, nicht das kleinere.
  const both = [asset('moos-21', 'ALETSCH_MOOSFLUE', 2021, 8.045, 46.445), asset('al-25', 'ALETSCH', 2025, 8.03, 46.43), asset('al-26-daneben', 'ALETSCH', 2026, 8.2, 46.5)];
  assert.deepEqual(rankAssets(both, area).map((item) => item.id), ['al-26-daneben', 'al-25', 'moos-21']);
  assert.deepEqual(rankAssets(list, null), list, 'ohne Ausschnitt unverändert');
});

test('Nur was im Bild liegt: der Umriss des Sichtbaren, nicht sein Rechteck', () => {
  // Schräge Kamera: Dreieck; oben links liegt im Rechteck, aber nicht im Bild.
  const area = { wgs84: [8, 46, 9, 47], ring: [8, 46, 9, 46, 9, 47, 8, 46] };
  assert.equal(boxVisible([8.1, 46.8, 8.2, 46.9], area), false);
  assert.equal(boxVisible([8.7, 46.2, 8.8, 46.3], area), true);
  assert.equal(boxVisible([8.7, 46.2, 8.8, 46.3], { wgs84: [0, 0, 1, 1] }), false);
});

test('Ausschnitt auf der Höhe des Geländes statt auf Meereshöhe', () => {
  // Kamera senkrecht 400 m über Gelände auf 1500 m; der Globus trifft das Gelände.
  const terrain = new Cesium.Ellipsoid(Cesium.Ellipsoid.WGS84.radii.x + 1500, Cesium.Ellipsoid.WGS84.radii.y + 1500, Cesium.Ellipsoid.WGS84.radii.z + 1500);
  const position = Cesium.Cartesian3.fromDegrees(7.82, 46.42, 1900);
  const frame = Cesium.Transforms.eastNorthUpToFixedFrame(position);
  const getPickRay = ({ x, y }) => new Cesium.Ray(position, Cesium.Cartesian3.normalize(Cesium.Matrix4.multiplyByPointAsVector(frame, new Cesium.Cartesian3((x - 50) / 100, (50 - y) / 100, -1), new Cesium.Cartesian3()), new Cesium.Cartesian3()));
  const hitOn = (ellipsoid, ray) => {
    const hit = Cesium.IntersectionTests.rayEllipsoid(ray, ellipsoid);
    return hit && Cesium.Ray.getPoint(ray, hit.start);
  };
  const asked = [];
  const viewer = (show) => ({
    camera: { getPickRay, pickEllipsoid: (point, ellipsoid) => hitOn(ellipsoid, getPickRay(point)), computeViewRectangle: (ellipsoid) => (asked.push(ellipsoid), Cesium.Rectangle.fromDegrees(7, 46, 8, 47)) },
    scene: { canvas: { clientWidth: 100, clientHeight: 100 }, globe: { show, ellipsoid: Cesium.Ellipsoid.WGS84, pick: (ray) => hitOn(terrain, ray) }, pickPositionSupported: true, pickPosition: (point) => hitOn(terrain, getPickRay(point)) },
  });
  for (const show of [true, false]) {
    const { lv95 } = viewExtent(viewer(show));
    // 400 m über Boden, halber Öffnungswinkel tan = 0.5: 400 m breit (auf Meereshöhe wären es 1900 m).
    assert.ok(Math.abs(lv95[2] - lv95[0] - 400) < 15, String(lv95[2] - lv95[0]));
    assert.ok(Math.abs(asked.at(-1).radii.x - terrain.radii.x) < 2);
  }
  // Nur ein Rechteck der Kamera, ohne Bild: wie bisher.
  assert.deepEqual(viewExtent({ camera: { computeViewRectangle: () => Cesium.Rectangle.fromDegrees(7, 46, 8, 47) }, scene: {} }).wgs84.map((v) => Math.round(v)), [7, 46, 8, 47]);
});
