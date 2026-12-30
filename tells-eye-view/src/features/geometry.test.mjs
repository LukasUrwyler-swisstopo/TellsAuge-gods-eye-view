// Geometrie-Werkzeuge: Stützpunkte, Loch, Teilen, Reshape, Vereinigen, Lagebezug.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GeometryError, cutHole, distanceBetween, explodeGeometry, insertVertex, intersects, joinLines, keyholeRing, labelPoint, localPlane,
  measureGeometry, mergeGeometries, midpointsOf, moveVertex, problemOf, removeVertex, reshapeGeometry, rotateScale, splitGeometry, verticesOf,
} from './geometry.js';
import { ringArea } from '../gisTools/zonal.js';
import { wgs84ToLv95 } from '../data/lv95.js';

// Aufgabe in Metern um einen Punkt im Wallis, gerechnet in Grad.
const plane = localPlane([7.95, 46.12]);
const g = (type, coordinates) => {
  const walk = (value) => (typeof value[0] === 'number' ? plane.inverse(value) : value.map(walk));
  return { type, coordinates: walk(coordinates) };
};
const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const square = g('Polygon', [box(0, 0, 100, 100)]);
const line = (...points) => points.map((p) => plane.inverse(p));
const near = (actual, expected, tolerance = 0.002) => assert.ok(Math.abs(actual - expected) <= expected * tolerance + 1e-9, `${actual} ≈ ${expected}`);
const area = (geometry) => measureGeometry(geometry).area;

test('Stützpunkte: verschieben, einfügen, entfernen; der Ring bleibt geschlossen', () => {
  assert.equal(verticesOf(square).length, 4);
  assert.equal(midpointsOf(square).length, 4);
  const moved = moveVertex(square, [0, 0], plane.inverse([-50, -50]));
  assert.deepEqual(moved.coordinates[0][0], moved.coordinates[0].at(-1));
  assert.notDeepEqual(moved.coordinates[0][0], square.coordinates[0][0], 'the original is untouched');
  const five = insertVertex(square, midpointsOf(square)[1].path, plane.inverse([130, 50]));
  assert.equal(verticesOf(five).length, 5);
  near(area(five), 11500);
  assert.equal(verticesOf(removeVertex(five, [0, 2])).length, 4);
  const triangle = removeVertex(square, [0, 0]);
  assert.equal(verticesOf(triangle).length, 3);
  assert.deepEqual(triangle.coordinates[0][0], triangle.coordinates[0].at(-1));
  assert.equal(removeVertex(triangle, [0, 1]), null, 'a triangle keeps its corners');
});

test('Loch ausschneiden: innen als Ring, am Rand als Einschnitt; daneben und ganz darüber Fehler', () => {
  const holed = cutHole(square, line([20, 20], [40, 20], [40, 40], [20, 40]));
  assert.equal(holed.type, 'Polygon');
  assert.equal(holed.coordinates.length, 2);
  near(area(holed), 9600);
  const notched = cutHole(square, line([80, 40], [120, 40], [120, 60], [80, 60]));
  assert.equal(notched.coordinates.length, 1);
  near(area(notched), 9600);
  for (const [x, y] of box(0, 0, 100, 100)) assert.ok(notched.coordinates[0].some((p) => p[0] === plane.inverse([x, y])[0] && p[1] === plane.inverse([x, y])[1]), 'untouched corners stay exact');
  assert.throws(() => cutHole(square, line([200, 0], [210, 0], [210, 10])), (e) => e instanceof GeometryError && e.message === 'no-overlap');
  assert.throws(() => cutHole(square, line([-10, -10], [110, -10], [110, 110], [-10, 110])), /empty/);
  // Ein Loch entfernen: sein letztes Dreieck fällt weg.
  const tri = cutHole(square, line([20, 20], [40, 20], [30, 40]));
  assert.equal(removeVertex(tri, [1, 0]).coordinates.length, 1);
});

test('Teilen: Polygon mit und ohne Loch, Linie; eine Linie daneben teilt nicht', () => {
  const halves = splitGeometry(square, line([30, -10], [30, 110]));
  assert.equal(halves.length, 2);
  assert.deepEqual(halves.map((h) => Math.round(area(h) / 10) * 10).sort((a, b) => a - b), [3000, 7000]);
  const holed = cutHole(square, line([60, 40], [80, 40], [80, 60], [60, 60]));
  const untouched = splitGeometry(holed, line([30, -10], [30, 110]));
  assert.equal(untouched.length, 2);
  assert.equal(untouched.filter((h) => h.coordinates.length === 2).length, 1, 'the hole stays in its part');
  near(untouched.reduce((sum, h) => sum + area(h), 0), 9600);
  const through = splitGeometry(holed, line([70, -10], [70, 110]));
  assert.equal(through.length, 2);
  near(through.reduce((sum, h) => sum + area(h), 0), 9600);
  assert.equal(splitGeometry(square, line([-10, 20], [110, 20], [110, 80], [-10, 80])).length, 3);
  assert.throws(() => splitGeometry(square, line([30, -10], [30, 50])), /no-split/);
  assert.throws(() => splitGeometry(square, line([200, 0], [200, 50])), /no-split/);
  assert.equal(splitGeometry(g('LineString', [[0, 0], [100, 0], [100, 100]]), line([50, -10], [50, 10])).length, 2);
});

test('Reshape: Ausbuchtung, Einschnitt, Linie, Loch ausserhalb fällt weg', () => {
  near(area(reshapeGeometry(square, line([90, 20], [130, 20], [130, 80], [90, 80]))), 11800);
  near(area(reshapeGeometry(square, line([110, 20], [70, 20], [70, 80], [110, 80]))), 8200);
  // Über den Anfangspunkt des Rings hinweg.
  near(area(reshapeGeometry(square, line([-10, 30], [30, 30], [30, -10]))), 9100);
  const bent = reshapeGeometry(g('LineString', [[0, 0], [100, 0]]), line([20, -5], [20, 30], [80, 30], [80, -5]));
  near(measureGeometry(bent).length, 160);
  const holed = cutHole(square, line([80, 40], [90, 40], [90, 60], [80, 60]));
  const cut = reshapeGeometry(holed, line([110, 10], [70, 10], [70, 90], [110, 90]));
  assert.equal(cut.coordinates.length, 1);
  assert.throws(() => reshapeGeometry(square, line([50, 50], [150, 50])), /no-crossing/);
});

test('Vereinigen, verbinden, auflösen', () => {
  const right = g('Polygon', [box(50, 0, 150, 100)]);
  const far = g('Polygon', [box(300, 0, 310, 10)]);
  near(area(mergeGeometries([square, right])), 15000);
  const multi = mergeGeometries([square, far]);
  assert.equal(multi.type, 'MultiPolygon');
  assert.equal(explodeGeometry(multi).length, 2);
  // Gemeinsame Kante: ein Polygon.
  assert.equal(mergeGeometries([square, g('Polygon', [box(100, 0, 200, 100)])]).type, 'Polygon');
  assert.equal(joinLines([g('LineString', [[0, 0], [10, 0]]), g('LineString', [[20, 0], [10, 0]])]).coordinates.length, 3);
  assert.throws(() => mergeGeometries([square, g('Point', [0, 0])]), /mixed/);
});

test('Lagebezug: schneidet, Abstand in Metern', () => {
  const inner = g('Polygon', [box(20, 20, 30, 30)]);
  assert.ok(intersects(square, inner) && intersects(inner, square));
  const holed = cutHole(square, line([10, 10], [60, 10], [60, 60], [10, 60]));
  assert.ok(!intersects(holed, inner), 'inside the hole is outside the polygon');
  assert.ok(!intersects(square, g('Point', [150, 50])));
  assert.ok(intersects(g('LineString', [[-10, 50], [110, 50]]), square));
  near(distanceBetween(square, g('Point', [150, 50])), 50);
  assert.equal(distanceBetween(square, inner), 0);
});

test('Messen, prüfen, drehen, Beschriftungspunkt, Ring mit Schlitz', () => {
  assert.equal(measureGeometry(square).crs, 'LV95');
  near(measureGeometry(square).length, 400);
  assert.equal(problemOf(square), null);
  assert.equal(problemOf(g('Polygon', [[[0, 0], [100, 100], [100, 0], [0, 100], [0, 0]]])), 'self-intersection');
  assert.equal(problemOf(g('Polygon', [[[0, 0], [50, 0], [100, 0], [0, 0]]])), 'empty');
  near(area(rotateScale(square, 30, 2)), 40000);
  const holed = cutHole(square, line([20, 20], [80, 20], [80, 80], [20, 80]));
  const [x, y] = plane.forward(labelPoint(holed));
  assert.ok(!(x > 20 && x < 80 && y > 20 && y < 80), 'the label is on the polygon, not in its hole');
  const ring = keyholeRing([holed.coordinates]).map(([lon, lat]) => wgs84ToLv95(lon, lat).slice(0, 2));
  near(ringArea(ring), 6400);
});

test('Höhen: bleiben beim Verschieben und Drehen, neue Stützpunkte liegen dazwischen', () => {
  const line = { type: 'LineString', coordinates: [[7, 46, 500], [7.2, 46, 700]] };
  assert.deepEqual(moveVertex(line, [0], [7.1, 46.1]).coordinates, [[7.1, 46.1, 500], [7.2, 46, 700]]);
  const [, middle] = insertVertex(line, [1], [7.05, 46]).coordinates;
  assert.ok(Math.abs(middle[2] - 550) < 1e-6);
  assert.deepEqual(rotateScale(line, 90).coordinates.map((p) => p[2]), [500, 700]);
  const ring = { type: 'Polygon', coordinates: [[[7, 46, 1], [8, 46, 2], [8, 47, 3], [7, 46, 1]]] };
  assert.deepEqual(moveVertex(ring, [0, 0], [6.9, 46]).coordinates[0].at(-1), [6.9, 46, 1]);
  assert.equal(moveVertex({ type: 'LineString', coordinates: [[7, 46], [8, 46]] }, [0], [7, 47]).coordinates[0].length, 2);
});
