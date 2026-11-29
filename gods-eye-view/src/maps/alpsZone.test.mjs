import assert from 'node:assert/strict';
import test from 'node:test';
import { alpsInView, pointInAlps } from './alpsZone.js';

test('Alpen-Perimeter: Alpen innen, Mittelland und Jura aussen', () => {
  const inside = {
    Zermatt: [7.75, 46.02],
    Aletschgletscher: [8.03, 46.45],
    Interlaken: [7.86, 46.69],
    Engelberg: [8.4, 46.82],
    Davos: [9.84, 46.8],
  };
  const outside = {
    Bern: [7.45, 46.95],
    Zürich: [8.54, 47.37],
    Luzern: [8.31, 47.05],
    Lausanne: [6.63, 46.52],
    'La Chaux-de-Fonds': [6.83, 47.1],
    Basel: [7.59, 47.56],
  };
  for (const [name, [lon, lat]] of Object.entries(inside)) assert.equal(pointInAlps(lon, lat), true, name);
  for (const [name, [lon, lat]] of Object.entries(outside)) assert.equal(pointInAlps(lon, lat), false, name);
});

test('alpsInView: ohne Bildfläche oder zu hoch über dem Boden nie', () => {
  assert.equal(alpsInView(null), false);
  assert.equal(alpsInView({ camera: { positionCartographic: { height: 2000 } }, scene: {} }), false);
  const high = { camera: { positionCartographic: { height: 500_000 } }, scene: { canvas: { width: 800, height: 600 } } };
  assert.equal(alpsInView(high), false);
});
