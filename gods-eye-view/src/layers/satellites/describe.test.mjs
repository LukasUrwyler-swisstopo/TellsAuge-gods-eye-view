import assert from 'node:assert/strict';
import test from 'node:test';
import { twoline2satrec } from 'satellite.js';
import { describeSatellite, orbitElements } from './describe.js';

// ISS, Elementsatz von CelesTrak (Beispiel).
const LINE1 = '1 25544U 98067A   26335.50000000  .00016717  00000-0  30270-3 0  9993';
const LINE2 = '2 25544  51.6400 208.9163 0006317  69.9862  25.2906 15.49560000 12345';

test('Bahnelemente der ISS aus dem TLE: Neigung, Umlaufzeit, Perigäum/Apogäum', () => {
  const orbit = orbitElements(twoline2satrec(LINE1, LINE2));
  assert.ok(Math.abs(orbit.inclinationDeg - 51.64) < 0.001);
  // 15.4956 Umläufe pro Tag → 92.9 min.
  assert.ok(Math.abs(orbit.periodMin - 1440 / 15.4956) < 0.2, String(orbit.periodMin));
  assert.ok(orbit.perigeeKm > 400 && orbit.perigeeKm < 430, String(orbit.perigeeKm));
  assert.ok(orbit.apogeeKm > orbit.perigeeKm && orbit.apogeeKm < 440, String(orbit.apogeeKm));
  assert.equal(orbitElements(null), null);
});

test('Data-Info eines Satelliten: Kennungen, Lage jetzt und Bahn', () => {
  const satrec = twoline2satrec(LINE1, LINE2);
  const now = Date.UTC(2026, 11, 1, 12, 0);
  const state = {
    now: () => now,
    _catalog: new Map([[25544, { name: 'ISS (ZARYA) ', satrec, group: 'stations', line1: LINE1, line2: LINE2, launchYear: 1998 }]]),
  };
  const calls = [];
  const propagate = (rec, date) => {
    calls.push(date.getTime());
    return { latitude: 46.5, longitude: 7.25, altitude: 418_000, speedMps: 7660 };
  };
  const info = describeSatellite(state, propagate, '25544');
  assert.equal(info.name, 'ISS (ZARYA)');
  assert.deepEqual(calls, [now]);
  const rows = Object.fromEntries(info.rows);
  assert.equal(rows['NORAD ID'], '25544');
  assert.equal(rows['COSPAR ID'], '1998-067A');
  assert.equal(rows['Launch year'], '1998');
  assert.equal(rows['Position (WGS 84)'], '46.5000000° / 7.2500000°');
  assert.equal(rows.Altitude, '418 km');
  assert.equal(rows.Speed, '7.66 km/s');
  assert.equal(rows.Inclination, '51.64°');
  assert.equal(rows['TLE epoch (UTC)'], '01.12.2026 12:00 UTC');
  assert.equal(rows['Query time (UTC)'], '01.12.2026 12:00 UTC');
  assert.match(info.note, /SGP4/);
  assert.equal(describeSatellite(state, propagate, '99999'), null);
  assert.equal(describeSatellite(state, propagate, 'abc'), null);
});
