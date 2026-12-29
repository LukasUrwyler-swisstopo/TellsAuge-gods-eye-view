import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCoordinates, parseNumber } from './coordinateInput.js';
import { cameraPositionParts, cursorText } from './cursorReadout.js';
import { lv95Text, setLv95Format, swissNumber } from './lv95Format.js';
import { presetCityIds, PRESET_CITY_POIS, SWISS_REGION_POIS } from '../data/swissRegions.js';
import { CITY_POIS } from '../cityPois.js';

test('Zahlen wie in der Schweiz geschrieben', () => {
  assert.equal(parseNumber("2'600'000"), 2_600_000);
  assert.equal(parseNumber('2 600 000.5'), 2_600_000.5);
  assert.equal(parseNumber('46,948'), 46.948);
  assert.equal(parseNumber(''), null);
  assert.ok(Number.isNaN(parseNumber('12a')));
});

test('LV95: Projektionszentrum Bern und Höhe LN02', () => {
  const result = parseCoordinates('lv95', { east: "2'600'000", north: "1'200'000" });
  assert.ok(result.ok);
  // WGS84: 7°26'19.08" E, 46°57'03.90" N (die Werte 7°26'22.50" /
  // 46°57'08.66" gelten im Bessel-Datum CH1903, nicht in WGS84).
  assert.ok(Math.abs(result.lon - 7.438633) < 2e-6, result.lon);
  assert.ok(Math.abs(result.lat - 46.951083) < 2e-6, result.lat);
  assert.equal(result.height, null);
  const withHeight = parseCoordinates('lv95', { east: '2600000', north: '1200000', height: '550' });
  // Zuschlag LN02 → ellipsoidisch in Bern rund +49 m.
  assert.ok(withHeight.height > 595 && withHeight.height < 605, withHeight.height);
});

test('LV03 ist LV95 minus 2 000 000 / 1 000 000 m', () => {
  const lv03 = parseCoordinates('lv03', { east: '600000', north: '200000' });
  const lv95 = parseCoordinates('lv95', { east: '2600000', north: '1200000' });
  assert.ok(lv03.ok && lv95.ok);
  assert.equal(lv03.lon, lv95.lon);
  assert.equal(lv03.lat, lv95.lat);
});

test('ungültige Eingaben mit klarer Meldung', () => {
  assert.equal(parseCoordinates('wgs84', { lat: '95', lon: '7' }).field, 'lat');
  assert.equal(parseCoordinates('wgs84', { lat: '46', lon: '' }).message, 'Please enter a value.');
  assert.match(parseCoordinates('lv95', { east: '600000', north: '200000' }).message, /LV03 values/);
  assert.match(parseCoordinates('lv03', { east: '2600000', north: '1200000' }).message, /LV95 values/);
  assert.match(parseCoordinates('lv95', { east: '1200000', north: '2600000' }).message, /swapped/);
  assert.match(parseCoordinates('lv95', { east: '2900000', north: '1200000' }).message, /Outside Switzerland/);
  assert.equal(parseCoordinates('lv95', { east: '2600000', north: '1200000', height: '9000' }).field, 'height');
});

test('Cursor: LV95 + LN02 nur mit swisstopo in der Schweiz, sonst WGS 84', () => {
  const bern = { lon: 7.438633, lat: 46.951083, height: 599 };
  const swiss = cursorText(bern, { swiss: true });
  assert.equal(swiss.system, 'LV95 · EPSG:2056');
  assert.match(swiss.parts[0], /^E 2'(599'999|600'000)\.\d$/);
  assert.match(swiss.parts[2], /^H 5\d\d\.\d m LN02$/);
  assert.equal(cursorText(bern, { swiss: false }).system, 'WGS 84 · EPSG:4326');
  assert.equal(cursorText({ lon: -97.74, lat: 30.27, height: 150 }, { swiss: true }).system, 'WGS 84 · EPSG:4326');
  assert.equal(swissNumber(1234567.891), "1'234'567.9");
});

test('LV95: Nachkommastellen und Trennzeichen nach den Einstellungen', () => {
  const bern = { lon: 7.438633, lat: 46.951083, height: 599 };
  setLv95Format({ status: '3', tools: '0', separator: 'none' });
  assert.match(cursorText(bern, { swiss: true }).parts.join(' '), /^E 2\d{6}\.\d{3} N 1\d{6}\.\d{3} H 5\d\d\.\d{3} m LN02$/);
  assert.equal(lv95Text(2600000.6, { tools: true }), '2600001');
  // Ungültiges fällt auf die Vorgabe.
  setLv95Format({ status: '9', separator: 'x' });
  assert.equal(lv95Text(2600000.55), "2'600'000.5");
  assert.equal(lv95Text(2600000.556, { tools: true }), "2'600'000.56");
  setLv95Format();
});

test('Standort-Presets: die Schweizer Regionen von "Tell’s Auge"', () => {
  assert.deepEqual(
    presetCityIds().map((id) => SWISS_REGION_POIS[id].name),
    ['Bern', 'Wallis', 'Graubünden', 'Tessin', 'Genf', 'Zürich'],
  );
  // Die Städte der Welt sind keine Presets mehr.
  assert.ok(presetCityIds().every((id) => !Object.hasOwn(CITY_POIS, id)));
  for (const id of presetCityIds()) {
    const poi = PRESET_CITY_POIS[id].pois[0];
    // Alle Ziele in der Schweiz, Kamera schräg von oben.
    assert.ok(poi.lat > 45.8 && poi.lat < 47.9 && poi.lon > 5.9 && poi.lon < 10.6, id);
    assert.equal(poi.pitch, -55);
  }
});

test('Statusleiste: Kamera in WGS 84, in der Schweiz zusätzlich LV95 auf den Meter', () => {
  // Bern, alte Sternwarte (Fundamentalpunkt LV95: E 2'600'000, N 1'200'000).
  const bern = cameraPositionParts(7.43863, 46.95108, 600);
  assert.deepEqual(bern.map((part) => part.system), ['WGS 84 · EPSG:4326', 'LV95 · EPSG:2056']);
  assert.equal(bern[0].text, '46.95108° N 7.43863° E');
  assert.match(bern[1].text, /^E 2'600'0\d\d N 1'200'0\d\d$/);
  // Ausserhalb der Schweiz nur WGS 84.
  const austin = cameraPositionParts(-97.74, 30.27, 150);
  assert.deepEqual(austin.map((part) => part.system), ['WGS 84 · EPSG:4326']);
  assert.equal(austin[0].text, '30.27000° N 97.74000° W');
  assert.deepEqual(cameraPositionParts(Number.NaN, 46), []);
});

test('Cursor: in der Schweiz LV95 und WGS 84 nebeneinander, ausserhalb nur WGS 84', () => {
  const bern = { lon: 7.438633, lat: 46.951083, height: 599 };
  const swiss = cursorText(bern, { swiss: true });
  assert.deepEqual(swiss.groups.map((group) => group.system), ['LV95 · EPSG:2056', 'WGS 84 · EPSG:4326']);
  assert.equal(swiss.groups[0].parts.length, 3, 'with LN02 height on the swisstopo terrain');
  const google = cursorText(bern, { swiss: false });
  assert.deepEqual(google.groups.map((group) => group.system), ['LV95 · EPSG:2056', 'WGS 84 · EPSG:4326']);
  assert.equal(google.groups[0].parts.length, 2, 'LV95 without LN02 on other basemaps');
  assert.deepEqual(cursorText({ lon: -97.74, lat: 30.27, height: 150 }, { swiss: true }).groups.map((group) => group.system), ['WGS 84 · EPSG:4326']);
});
