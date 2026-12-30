// Import von Vektordaten: Höhen der Stützpunkte bleiben, reine Nullen gelten als 2D.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { entityFeatures, geoJsonFeatures } from './importFeatures.js';

test('GeoJSON: Höhen bleiben, nur Nullen heissen 2D', () => {
  const line = (coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });
  const list = geoJsonFeatures({ type: 'FeatureCollection', features: [line([[7, 46, 500], [8, 47, 0]]), line([[7, 46, 0], [8, 47, 0]]), line([[7, 46], [8, 47]])] });
  assert.deepEqual(list.map(({ geometry }) => geometry.coordinates), [[[7, 46, 500], [8, 47, 0]], [[7, 46], [8, 47]], [[7, 46], [8, 47]]]);
});

test('KML: Höhe aus der Datei, auch wenn der Punkt schon auf dem Gelände steht', () => {
  const at = (height) => Cesium.Cartesian3.fromDegrees(7.4, 46.9, height);
  const line = new Cesium.Entity({ polyline: { positions: [at(558.2), Cesium.Cartesian3.fromDegrees(7.5, 46.9, 560)] } });
  const pin = new Cesium.Entity({ position: at(1234), billboard: {} });
  const flat = new Cesium.Entity({ position: at(900), billboard: {} });
  const list = entityFeatures({ importedEntities: [line, pin, flat] }, new Map([[pin, at(540)], [flat, at(0)]]));
  assert.deepEqual(list[0].geometry.coordinates.map((p) => p[2]), [558.2, 560]);
  assert.equal(list[1].geometry.coordinates[2], 540);
  assert.equal(list[2].geometry.coordinates.length, 2);
});
