// Lagebezug mit Toleranz: Rand, Inneres, Löcher, gerundete Koordinaten.
import test from 'node:test';
import assert from 'node:assert/strict';
import { localPlane } from './geometry.js';
import { byLocation } from './selection.js';

const plane = localPlane([7.95, 46.12]);
const g = (type, coordinates, round = (v) => v) => {
  const walk = (value) => (typeof value[0] === 'number' ? plane.inverse(value).map(round) : value.map(walk));
  return { type, coordinates: walk(coordinates) };
};
const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const square = g('Polygon', [box(0, 0, 100, 100)]);
const line = (...points) => g('LineString', points);
/** Zutreffende Bezüge als Buchstaben: Intersects, Touches, Within, Contains. */
const relations = (a, b, options) =>
  ['intersects', 'touches', 'within', 'contains'].filter((relation) => byLocation([{ id: 'a', geometry: a }], [{ id: 'b', geometry: b }], relation, options).length).map((name) => name[0].toUpperCase()).join('');

test('Linie folgt der Polygonkante und endet ausserhalb: berührt nur', () => {
  assert.equal(relations(square, line([50, 0], [150, 0])), 'IT');
  assert.equal(relations(line([50, 0], [100, 0], [150, -20]), square), 'IT');
  assert.equal(relations(line([50, 0], [100, 0]), square), 'ITW', 'ganz auf dem Rand');
  assert.equal(relations(line([50, 0], [60, 5], [150, 0]), square), 'I', 'läuft durch das Innere');
  assert.equal(relations(line([50, -0.5], [150, -0.5]), square), '', '50 cm daneben');
});

test('Schräge Kanten und gerundete Koordinaten ändern den Lagebezug nicht', () => {
  for (const digits of [15, 9, 7])
    for (let i = 0; i < 300; i += 1) {
      const angle = i * 0.7;
      const turn = ([x, y]) => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)];
      const at = (type, coordinates) => g(type, coordinates, (v) => Number(v.toFixed(digits)));
      const polygon = at('Polygon', [box(0, 0, 100, 100).map(turn)]);
      assert.equal(relations(polygon, at('LineString', [[3 + (i % 90), 0], [110 + i, 0]].map(turn))), 'IT', `${digits} Stellen, Drehung ${angle}`);
      assert.equal(relations(polygon, at('Polygon', [box(100, 20.3, 170, 70.7).map(turn)])), 'IT');
    }
});

test('Flächen: Nachbarn, Überlappung, Löcher, deckungsgleich', () => {
  const holed = g('Polygon', [box(0, 0, 100, 100), box(20, 20, 60, 60)]);
  const plug = g('Polygon', [box(20, 20, 60, 60)]);
  assert.equal(relations(square, g('Polygon', [box(100, 100, 150, 150)])), 'IT', 'nur die Ecke');
  assert.equal(relations(square, g('Polygon', [box(99, 0, 150, 100)])), 'I');
  assert.equal(relations(square, square), 'IWC');
  assert.equal(relations(plug, holed), 'IT', 'füllt das Loch');
  assert.equal(relations(plug, square), 'IW');
  assert.equal(relations(holed, square), 'IW');
  assert.equal(relations(g('Polygon', [box(30, 30, 50, 50)]), holed), '', 'im Loch');
});

test('Punkte und Linien: Endpunkte sind Rand, geschlossene Linien haben keinen', () => {
  const path = line([0, 0], [100, 0]);
  assert.equal(relations(g('Point', [100, 40]), square), 'ITW');
  assert.equal(relations(g('Point', [50, 0]), path), 'IW');
  assert.equal(relations(g('Point', [0, 0]), path), 'ITW');
  assert.equal(relations(g('Point', [0, 0]), g('LineString', box(0, 0, 10, 10))), 'IW');
  assert.equal(relations(path, line([100, 0], [150, 30])), 'IT', 'Ende an Ende');
  assert.equal(relations(path, line([50, 0], [50, 30])), 'IT', 'Einmündung');
  assert.equal(relations(path, line([50, -30], [50, 30])), 'I', 'Kreuzung');
  assert.equal(relations(path, line([50, 0], [150, 0])), 'I', 'gemeinsames Stück');
  assert.equal(relations(line([20, 0], [80, 0]), path), 'IW');
});

test('Die Toleranz trennt Lücke, gemeinsamen Rand und Überlappung', () => {
  const beside = (gap) => g('Polygon', [box(100 + gap, 0, 150, 100)]);
  assert.equal(relations(square, beside(0.008)), 'IT');
  assert.equal(relations(square, beside(-0.008)), 'IT');
  assert.equal(relations(square, beside(0.02)), '');
  assert.equal(relations(square, beside(-0.02)), 'I');
  assert.equal(relations(square, beside(0.02), { tolerance: 0.05 }), 'IT');
  assert.equal(relations(square, beside(0.008), { tolerance: 0.001 }), '');
});
