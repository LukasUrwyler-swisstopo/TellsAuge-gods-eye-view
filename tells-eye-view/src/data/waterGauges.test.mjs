import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWaterGauges, parseDischarge, parseRain, radarMean, stationsInside } from './waterGauges.js';

const NOW = Date.UTC(2026, 11, 29, 18, 20);
const row = (id, flow, time, name = 'Ort', water = 'Rh%C3%B4ne') => ({
  station: { value: `https://environment.ld.admin.ch/foen/hydro/station/${id}` },
  water: { value: `https://environment.ld.admin.ch/foen/hydro/waterbody/${water}` },
  name: { value: name },
  time: { value: time },
  flow: { value: String(flow) },
  wkt: { value: 'POINT(7.448 46.933)' },
});

test('Abfluss: jüngster Wert, l/s-Stationen umgerechnet, Altes und Rückstau weg', () => {
  const fresh = '2026-12-29T19:00:00+01:00';
  const out = parseDischarge({ results: { bindings: [
    row('2135', 74.331, '2026-12-29T18:50:00+01:00'), row('2135', 75, fresh), row('2414', 126.193, fresh, 'Mosnang, Rietholz '),
    row('9001', -4.97, fresh), row('9002', 3, '2026-12-21T04:00:00+01:00'),
  ] } }, NOW);
  assert.deepEqual(out.map(({ id, flow }) => [id, flow]), [['bafu:2135', 75], ['bafu:2414', 0.126193]]);
  assert.equal(out[0].water, 'Rhône');
  assert.equal(out[1].name, 'Mosnang, Rietholz');
  assert.deepEqual([out[0].lon, out[0].lat], [7.448, 46.933]);
  assert.deepEqual(parseDischarge(null), []);
});

test('Regen: 10-Minuten-Summe als mm/h, Stationen ohne Wert fehlen', () => {
  const stations = 'station_abbr;station_name;station_coordinates_wgs84_lat;station_coordinates_wgs84_lon\nBER;Bern / Zollikofen;46.990744;7.464061\nTAE;Aadorf;47.479;8.904\nALT;Altdorf;46.887;8.621\n';
  const values = 'Station/Location;Date;tre200s0;rre150z0\nBER;202612291810;1.0;1.30\nTAE;202612291810;1.0;-\nALT;202612290810;1.0;2.00\nXXX;202612291810;1;1\n';
  const out = parseRain(stations, values, NOW);
  assert.deepEqual(out, [{ id: 'smn:BER', name: 'Bern / Zollikofen', lon: 7.464061, lat: 46.990744, rain: 7.8, time: Date.UTC(2026, 11, 29, 18, 10) }]);
});

test('Radar: Mittel der berührten Zellen ohne Lücken', () => {
  const grid = { width: 3, height: 2, cellSize: 1000, eastMin: 0, northMax: 2000 };
  const values = [1, 3, Number.NaN, 0, 0, 9];
  assert.equal(radarMean(values, [500, 1200, 2500, 1800], grid), 2);
  assert.equal(radarMean(values, [2100, 1100, 2200, 1200], grid), null);
  assert.equal(radarMean(values, [9000, 9000, 9100, 9100], grid), null);
});

test('nur Stationen im Gebiet, nach Entfernung zur Mitte', () => {
  const stations = [['fern', 9.5, 46.9], ['nah', 7.46, 46.95], ['drin', 7.5, 47.0], ['mittel', 7.6, 47.0]].map(([id, lon, lat]) => ({ id, lon, lat }));
  const out = stationsInside(stations, (lon) => lon >= 7.5 && lon < 8, [7.45, 46.95]);
  assert.deepEqual(out.map(({ id }) => id), ['drin', 'mittel']);
});

test('Abrufe werden fünf Minuten gemerkt, Fehler nicht', async () => {
  let now = NOW;
  let calls = 0;
  let ok = false;
  const gauges = createWaterGauges({ clock: () => now, fetchImpl: async (_url, init) => {
    calls += 1;
    assert.match(String(init.body), /query=/);
    return { ok, status: ok ? 200 : 503, json: async () => ({ results: { bindings: [] } }) };
  } });
  await assert.rejects(gauges.discharge(), /503/);
  ok = true;
  await gauges.discharge();
  await gauges.discharge();
  assert.equal(calls, 2);
  now += 6 * 60_000;
  await gauges.discharge();
  assert.equal(calls, 3);
});
