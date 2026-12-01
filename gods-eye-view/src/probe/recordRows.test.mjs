import assert from 'node:assert/strict';
import test from 'node:test';
import { formatMetres } from './probeModel.js';
import { findRecord, recordName, recordRows } from './recordRows.js';

test('der Datensatz wird über die Kennung des Klicks gefunden', () => {
  const flights = [
    { id: 'SWR12', icao24: '4b1803', callsign: 'SWR12' },
    { id: 'EZY1', icao24: '4ca9cc', callsign: 'EZY1' },
  ];
  assert.equal(findRecord(flights, '4B1803'), flights[0]);
  const vessels = [{ id: 'MS ZÜRICH', mmsi: '269057000', name: 'MS ZÜRICH' }];
  assert.equal(findRecord(vessels, '269057000'), vessels[0]);
  // Feuer: die Kennung des Klicks ist die id des Datensatzes.
  assert.equal(findRecord([{ id: 'FIRE-00007' }], 'FIRE-00007').id, 'FIRE-00007');
  assert.equal(findRecord(flights, 'zzz'), null);
  assert.equal(findRecord(null, '4b1803'), null);
  assert.equal(findRecord(flights, ''), null);
});

test('ein Flugzeug: lesbare Zeilen mit Einheiten, Route und Lage', () => {
  const record = {
    id: 'SWR12',
    icao24: '4b1803',
    callsign: 'SWR12',
    lat: 47.4,
    lon: 8.55,
    altitudeM: 10668,
    speedMps: 230,
    heading: 271.6,
    verticalRateMps: -5.2,
    onGround: false,
    military: false,
    aircraftClass: 'A320',
    originCountry: 'Switzerland',
    operator: 'Swiss',
    squawk: '1000',
    emergency: false,
    lastContactAtMs: Date.UTC(2026, 11, 1, 9, 30),
    routeOrigin: 'ZRH',
    routeDestination: 'JFK',
  };
  const rows = Object.fromEntries(recordRows(record).map(([label, value]) => [label, value]));
  assert.equal(rows.Callsign, 'SWR12');
  assert.equal(rows['ICAO 24-bit address'], '4b1803');
  // Tausendertrenner wie formatMetres (schmales Leerzeichen).
  assert.equal(rows.Altitude, `${formatMetres(10668, 0)} m`);
  assert.match(rows.Altitude, /^10\D668 m$/);
  assert.equal(rows.Speed, '828 km/h');
  assert.equal(rows.Course, '272°');
  assert.equal(rows['Vertical rate'], '−5.2 m/s');
  assert.equal(rows['Flight route'], 'ZRH → JFK');
  assert.equal(rows['Last contact (UTC)'], '01.12.2026 09:30 UTC');
  assert.equal(rows['Position (WGS 84)'], '47.4000000° / 8.5500000°');
  // Falsch-Werte und interne Felder erscheinen nicht.
  assert.ok(!('Military' in rows) && !('On the ground' in rows) && !('emergency' in rows));
  // Mit Rufzeichen keine eigene ID-Zeile.
  assert.ok(!('ID' in rows));
  assert.equal(recordName(record), 'SWR12');
});

test('Ja-Werte werden als übersetzbar markiert, Unbekanntes bleibt unverändert', () => {
  const rows = recordRows({ id: 'X', onGround: true, military: true, custom: 'abc', nested: { a: 1 } });
  assert.deepEqual(rows[0], ['ID', 'X']);
  assert.deepEqual(rows.find(([label]) => label === 'On the ground'), ['On the ground', 'yes', true]);
  assert.deepEqual(rows.find(([label]) => label === 'custom'), ['custom', 'abc']);
  assert.ok(!rows.some(([label]) => label === 'nested'));
});

test('Attribute eigener Daten (GeoJSON) und das Zeilenlimit', () => {
  const rows = recordRows({ id: 'p1', lat: 46, lon: 7, properties: { Gemeinde: 'Bern', Höhe: 540 } });
  assert.deepEqual(rows.find(([label]) => label === 'Gemeinde'), ['Gemeinde', 'Bern']);
  assert.deepEqual(rows.find(([label]) => label === 'Höhe'), ['Höhe', '540']);
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}`, i]));
  assert.equal(recordRows(many, 16).length, 16);
});
