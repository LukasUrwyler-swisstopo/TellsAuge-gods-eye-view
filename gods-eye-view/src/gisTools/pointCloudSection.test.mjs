// Querprofil einer Punktwolke: Korridor, Distanz, Achsen, Export.
import test from 'node:test';
import assert from 'node:assert/strict';
import { corridorTouches, createSectionCollector, sectionCsv, sectionLayout, sectionSvg } from './pointCloudSection.js';

const path = [[0, 0], [100, 0], [100, 50]];

test('Korridor: Distanz entlang der Linie, Enden und Breite begrenzen', () => {
  const collector = createSectionCollector(path, 1, (c) => c !== 7);
  //           im 1. Ast  zu weit  vor Anfang  2. Ast  nach Ende  Rauschen
  collector.add([10, 10, -0.5, 100.5, 100, 20], [0.5, 3, 0, 20, 50.5, 0], [5, 5, 5, 8, 9, 5], [2, 2, 2, 6, 2, 7], 6);
  const { points, found, length } = collector.finish();
  assert.equal(length, 150);
  assert.equal(found, 2);
  assert.deepEqual(points.map((p) => p.slice(0, 3)), [[10, 5, 2], [120, 8, 6]]);
  assert.match(sectionCsv(points), /^distance_m,.*\n10\.00,5\.00,2,10\.00,0\.50\n120\.00,8\.00,6,/);
});

test('Über dem Limit bleibt die Punktzahl begrenzt, gezählt werden alle', () => {
  const collector = createSectionCollector(path, 1, undefined, 10);
  const n = 100;
  collector.add(Float64Array.from({ length: n }, (_, i) => i), new Float64Array(n), new Float64Array(n), new Uint8Array(n), n);
  const { points, found } = collector.finish();
  assert.equal(points.length, 10);
  assert.equal(found, 100);
});

test('Nur Oktree-Knoten am Korridor werden gelesen', () => {
  assert.equal(corridorTouches(path, 1, 40, -5, 50, 5), true);
  assert.equal(corridorTouches(path, 1, 10, 30, 20, 40), false);
});

test('Überhöhung 1×: gleicher Massstab in beiden Achsen, alles im Bild', () => {
  for (const section of [{ length: 500, min: 400, max: 420 }, { length: 10, min: 0, max: 300 }]) {
    const layout = sectionLayout(section, '1');
    assert.ok(Math.abs(layout.perX - layout.perZ) < 1e-9);
    assert.ok(layout.z0 <= section.min && layout.z1 >= section.max);
    assert.ok(layout.left >= 0 && layout.right <= layout.width);
  }
  assert.match(sectionSvg(sectionLayout({ length: 500, min: 400, max: 420 }), null, [100]), /^<svg .*stroke-dasharray.*<\/svg>$/);
});
