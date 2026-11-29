import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SWISS_AUTO_ZONE,
  inSwissAutoZone,
  pointInsideSwissData,
  tileInsideSwissData,
  tileTouchesSwissData,
} from './swissTerrainModel.js';

/** Rechteck [West, Süd, Ost, Nord] einer Kachel im Schema EPSG:4326 (2x1). */
function tile(x, yFromSouth, level) {
  const size = 180 / 2 ** level;
  return [
    -180 + x * size,
    -90 + yFromSouth * size,
    -180 + (x + 1) * size,
    -90 + (yFromSouth + 1) * size,
  ];
}

test('nur Kacheln ganz im Datenbereich kommen von swisstopo', () => {
  // Stufe 7 (1.4°): die Kachel über der Zentralschweiz liegt ganz innen.
  assert.equal(tileInsideSwissData(...tile(133, 97, 7)), true);
  // Stufe 5 (5.6°): zu gross, ragt über den Rand.
  assert.equal(tileInsideSwissData(...tile(33, 24, 5)), false);
  assert.equal(tileTouchesSwissData(...tile(33, 24, 5)), true);
  // München liegt ausserhalb: weder innen noch berührt (Stufe 10).
  const munich = tile(Math.floor((11.57 + 180) / (180 / 1024)), Math.floor((48.14 + 90) / (180 / 1024)), 10);
  assert.equal(tileInsideSwissData(...munich), false);
  assert.equal(tileTouchesSwissData(...munich), false);
});

test('Orte am Rand des Datenbereichs gelten nicht als sicher bedient', () => {
  assert.equal(pointInsideSwissData(8.54, 47.38), true); // Zürich
  assert.equal(pointInsideSwissData(6.87, 45.92), true); // Chamonix
  assert.equal(pointInsideSwissData(5.75, 46.5), false); // im Rand
  assert.equal(pointInsideSwissData(11.57, 48.14), false); // München
});

test('die Zone gilt über der Schweiz ab der Höhe, in der sie ins Bild passt', () => {
  assert.equal(inSwissAutoZone(8.2, 46.8, 480_000, false), true);
  assert.equal(inSwissAutoZone(8.2, 46.8, 800_000, false), false);
  assert.equal(inSwissAutoZone(11.57, 48.14, 10_000, false), false); // München
  assert.equal(inSwissAutoZone(NaN, 46.8, 1000, false), false);
});

test('Ein- und Austritt sind versetzt (kein Flattern am Rand)', () => {
  const between = (SWISS_AUTO_ZONE.enterHeight + SWISS_AUTO_ZONE.exitHeight) / 2;
  assert.equal(inSwissAutoZone(8.2, 46.8, between, false), false);
  assert.equal(inSwissAutoZone(8.2, 46.8, between, true), true);
  // Knapp ausserhalb der Landesgrenze: drinnen bleibt drinnen.
  const lon = SWISS_AUTO_ZONE.east + 0.2;
  assert.equal(inSwissAutoZone(lon, 46.8, 5000, false), false);
  assert.equal(inSwissAutoZone(lon, 46.8, 5000, true), true);
});
