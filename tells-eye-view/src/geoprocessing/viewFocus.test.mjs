import test from 'node:test';
import assert from 'node:assert/strict';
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
