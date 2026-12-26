import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ellipsoidalToLn02,
  inSwissPerimeter,
  ln02OffsetAtWgs84,
  ln02ToEllipsoidalOffset,
  lv95Ln02ToWgs84,
  lv95ToWgs84,
  wgs84ToLv95,
} from './lv95.js';

// Sollwerte aus dem swisstopo-Dienst REFRAME (ln02tobessel, danach
// lv95towgs84), abgefragt am 11.11.2026: [E, N, H_LN02, h_WGS84 - H_LN02].
const REFRAME = [
  [2683200, 1248000, 408, 47.22], // Zürich HB
  [2600000, 1200000, 550, 48.947], // Bern
  [2500000, 1100000, 400, 50.014], // Genf
  [2672000, 1160000, 500, 52.033], // Rhonegletscher, tief
  [2672000, 1160000, 3500, 52.525], // derselbe Ort, hoch
  [2786000, 1156000, 1700, 51.673], // Samedan
  [2720000, 1100000, 300, 49.318], // Lugano
  [2617500, 1091500, 4400, 55.407], // Monte Rosa
];

test('LN02 -> ellipsoidische Höhe stimmt mit REFRAME auf wenige Zentimeter', () => {
  for (const [east, north, height, expected] of REFRAME) {
    const offset = ln02ToEllipsoidalOffset(east, north, height);
    assert.ok(
      Math.abs(offset - expected) < 0.06,
      `${east}/${north}/${height}: ${offset.toFixed(3)} statt ${expected}`,
    );
  }
});

test('der Zuschlag wächst mit der Höhe (orthometrische Korrektur)', () => {
  const low = ln02ToEllipsoidalOffset(2672000, 1160000, 500);
  const high = ln02ToEllipsoidalOffset(2672000, 1160000, 3500);
  assert.ok(high - low > 0.3 && high - low < 0.7);
});

test('ausserhalb des Rasters bleibt der Zuschlag endlich (Randwert)', () => {
  const far = ln02ToEllipsoidalOffset(2300000, 900000, 0);
  assert.ok(Number.isFinite(far) && far > 30 && far < 70);
});

test('lv95Ln02ToWgs84 liefert Lage und ellipsoidische Höhe', () => {
  const [lon, lat, height] = lv95Ln02ToWgs84(2683200, 1248000, 408);
  // Lage laut REFRAME: 8.540338370 / 47.377582081 (hier ohne FINELTRA).
  assert.ok(Math.abs(lon - 8.54033837) < 2e-6);
  assert.ok(Math.abs(lat - 47.37758208) < 2e-6);
  assert.ok(Math.abs(height - 455.22) < 0.06);
});

test('der Zuschlag an einem WGS84-Ort entspricht dem in LV95', () => {
  const [lon, lat] = lv95ToWgs84(2600000, 1200000);
  assert.ok(
    Math.abs(
      ln02OffsetAtWgs84(lon, lat, 550) -
        ln02ToEllipsoidalOffset(2600000, 1200000, 550),
    ) < 0.005,
  );
});

test('ellipsoidische Höhe -> LN02 kehrt den Zuschlag um', () => {
  for (const [east, north, height] of REFRAME) {
    const ellipsoidal = height + ln02ToEllipsoidalOffset(east, north, height);
    assert.ok(Math.abs(ellipsoidalToLn02(east, north, ellipsoidal) - height) < 0.001);
  }
});

test('der Perimeter der Schweiz', () => {
  assert.equal(inSwissPerimeter(2600000, 1200000), true); // Bern
  assert.equal(inSwissPerimeter(2830000, 1160000), true); // Müstair
  assert.equal(inSwissPerimeter(2400000, 1200000), false); // Frankreich
  assert.equal(inSwissPerimeter(2600000, 1400000), false); // Deutschland
});

// Sollwerte REFRAME `lv95towgs84` (Höhe = Höhe über Bessel), 11.11.2026.
const REFRAME_LV95_WGS84 = [
  [2672000, 1160000, 0, 8.378098295397724, 46.587394197496636, 49.66263585072011],
  [2672000, 1160000, 3000, 8.37809880593973, 46.58739479586854, 3049.6626348644495],
  [2683200, 1248000, 408, 8.540338369897968, 47.37758208056133, 455.479960443452],
];

test('LV95 -> WGS84 mit Höhe trifft REFRAME (Lage < 2 mm, Höhe < 2 mm)', () => {
  for (const [east, north, height, lonRef, latRef, hRef] of REFRAME_LV95_WGS84) {
    const [lon, lat, h] = lv95ToWgs84(east, north, height);
    const dLat = (lat - latRef) * 111_200;
    const dLon = (lon - lonRef) * 111_200 * Math.cos((latRef * Math.PI) / 180);
    assert.ok(Math.hypot(dLat, dLon) < 0.002, `Lage ${east}/${north}/${height}`);
    assert.ok(Math.abs(h - hRef) < 0.002, `Höhe ${east}/${north}/${height}`);
  }
});

test('WGS84 -> LV95 mit Höhe ist die Umkehrung (auch in 3000 m)', () => {
  for (const [east, north, height, lon, lat, h] of REFRAME_LV95_WGS84) {
    const [e, n, bessel] = wgs84ToLv95(lon, lat, h);
    assert.ok(Math.hypot(e - east, n - north) < 0.002, `${east}/${north}`);
    assert.ok(Math.abs(bessel - height) < 0.002);
  }
  // Ohne Höhe lägen 3000 m hohe Punkte rund 8 cm daneben.
  const [, , , lon, lat] = REFRAME_LV95_WGS84[1];
  const [e0, n0] = wgs84ToLv95(lon, lat, 0);
  assert.ok(Math.hypot(e0 - 2672000, n0 - 1160000) > 0.05);
});

test('Punktwolken-Punkt: LV95/LN02 -> WGS84 -> zurück auf den Millimeter', () => {
  for (const [east, north, height] of [
    [2673300.66, 1159574.06, 2473.22],
    [2617500.12, 1091500.34, 4400.5],
    [2683200, 1248000, 408],
  ]) {
    const [lon, lat, h] = lv95Ln02ToWgs84(east, north, height);
    const [e, n] = wgs84ToLv95(lon, lat, h);
    const z = ellipsoidalToLn02(e, n, h);
    assert.ok(Math.hypot(e - east, n - north) < 0.001, `Lage ${east}/${north}`);
    assert.ok(Math.abs(z - height) < 0.001, `Höhe ${height}`);
  }
});

test('LV95 <-> WGS84 geht ohne Verlust hin und zurück', () => {
  const [lon, lat] = lv95ToWgs84(2671500, 1158500);
  const [east, north] = wgs84ToLv95(lon, lat);
  assert.ok(Math.hypot(east - 2671500, north - 1158500) < 0.01);
});
