// Projektionen der 2D-Karte: Katalog, Vorgabe LV95 in der Schweiz und die
// selbst ergänzten Weltprojektionen (Hin- und Rückrechnung).
import test from 'node:test';
import assert from 'node:assert/strict';
import proj4 from 'proj4';
import {
  PROJECTION_GROUPS,
  PROJECTION_PRESETS,
  customProjection,
  ensureProjection,
  extentFromArea,
  parseEpsgCode,
  resolveProjection,
  transformerFor,
  utmZone,
} from './projections.js';
import { wgs84ToLv95 } from '../data/lv95.js';

const A = 6378137;

test('der Katalog: jede Gruppe vorhanden, Ids und Codes eindeutig, alle anmeldbar', () => {
  const ids = PROJECTION_PRESETS.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const group of PROJECTION_GROUPS)
    assert.ok(PROJECTION_PRESETS.some((entry) => entry.group === group.id), group.id);
  for (const entry of PROJECTION_PRESETS) {
    const spec = resolveProjection(entry.id, { center: { lon: 8.2, lat: 46.8 } });
    assert.ok(spec?.code, entry.id);
    const projection = ensureProjection(spec);
    const extent = projection.getExtent();
    assert.ok(extent && extent.every(Number.isFinite) && extent[2] > extent[0] && extent[3] > extent[1], `${entry.id}: extent`);
  }
  // Wie im Menü von RustGIS: die Weltkarten von Web Mercator bis Eckert IV.
  assert.deepEqual(
    PROJECTION_PRESETS.filter((entry) => entry.group === 'world').map((entry) => entry.id),
    ['web-mercator', 'plate-carree', 'miller', 'mollweide', 'lambert-cea', 'robinson', 'equal-earth', 'natural-earth', 'winkel-tripel', 'eckert4'],
  );
});

test('LV95: das Rechenbeispiel von swisstopo und die eigene Näherung der App stimmen auf ~2 m', () => {
  const lv95 = transformerFor(resolveProjection('lv95'));
  // swisstopo, Näherungsformeln: 46°2'38.87" N, 8°43'49.79" E → E 2'700'000, N 1'100'000.
  const lat = 46 + 2 / 60 + 38.87 / 3600;
  const lon = 8 + 43 / 60 + 49.79 / 3600;
  const [east, north] = lv95.forward([lon, lat]);
  assert.ok(Math.abs(east - 2700000) < 3, `E ${east}`);
  assert.ok(Math.abs(north - 1100000) < 3, `N ${north}`);
  const [appEast, appNorth] = wgs84ToLv95(8.2314, 46.3744, 0);
  const [e2, n2] = lv95.forward([8.2314, 46.3744]);
  assert.ok(Math.abs(appEast - e2) < 2.5 && Math.abs(appNorth - n2) < 2.5);
  const [backLon, backLat] = lv95.inverse([east, north]);
  assert.ok(Math.abs(backLon - lon) < 1e-8 && Math.abs(backLat - lat) < 1e-8);
  // LV03 liegt 2'000'000 / 1'000'000 daneben.
  const [e03, n03] = transformerFor(resolveProjection('lv03')).forward([lon, lat]);
  assert.ok(Math.abs(east - e03 - 2000000) < 0.01 && Math.abs(north - n03 - 1000000) < 0.01);
});

test('Natural Earth, Winkel-Tripel und Eckert IV: bekannte Werte und Rückrechnung', () => {
  const ne = transformerFor(resolveProjection('natural-earth'));
  assert.ok(Math.abs(ne.forward([180, 0])[0] - A * Math.PI * 0.8707) < 1e-3);
  const wt = transformerFor(resolveProjection('winkel-tripel'));
  // Am Äquator bei 180°: ½(π + π·2/π) = ½(π + 2).
  assert.ok(Math.abs(wt.forward([180, 0])[0] - (A * (Math.PI + 2)) / 2) < 1e-3);
  const e4 = transformerFor(resolveProjection('eckert4'));
  assert.ok(Math.abs(e4.forward([0, 90])[1] - A * 1.32650042817700232218) < 1e-3);
  for (const [name, t] of [['natearth', ne], ['wintri', wt], ['eck4', e4]])
    for (let lon = -175; lon <= 175; lon += 35)
      for (let lat = -85; lat <= 85; lat += 17) {
        const [backLon, backLat] = t.inverse(t.forward([lon, lat]));
        assert.ok(
          Math.abs(backLon - lon) < 1e-6 && Math.abs(backLat - lat) < 1e-6,
          `${name} ${lon}/${lat} → ${backLon}/${backLat}`,
        );
      }
  // Ausserhalb der Karte: der nächste Randpunkt (endlich, für das Umrechnen
  // der Kacheln); die Rückrechnung landet dann nicht wieder am Punkt.
  for (const t of [ne, wt, e4]) {
    const outsidePoint = [A * 4, A * 0.2];
    const edge = t.inverse(outsidePoint);
    assert.ok(edge.every(Number.isFinite));
    assert.ok(Math.abs(Math.abs(edge[0]) - 180) < 1e-6, `on the edge: ${edge}`);
    assert.ok(Math.abs(t.forward(edge)[0] - outsidePoint[0]) > A);
  }
});

test('aus der Ansicht: UTM-Zone und Kegelprojektionen um die Mitte, auch am Äquator', () => {
  assert.equal(utmZone(8.2), 32);
  assert.equal(utmZone(-180), 1);
  assert.equal(utmZone(179.9), 60);
  assert.equal(resolveProjection('utm-view', { center: { lon: 8.2, lat: 46.8 } }).code, 'EPSG:32632');
  assert.equal(resolveProjection('utm-view', { center: { lon: 151.2, lat: -33.9 } }).code, 'EPSG:32756');
  const aea = resolveProjection('albers-view', { center: { lon: 10.3, lat: 0.2 } });
  assert.match(aea.def, /\+lat_1=2 \+lat_2=14/);
  const { forward, inverse } = transformerFor(aea);
  const back = inverse(forward([12, 3]));
  assert.ok(Math.abs(back[0] - 12) < 1e-7 && Math.abs(back[1] - 3) < 1e-7);
  const lcc = resolveProjection('lcc-view', { center: { lon: 8.2, lat: 46.8 } });
  assert.match(lcc.def, /\+proj=lcc \+lat_0=47 \+lon_0=8 \+lat_1=39 \+lat_2=55/);
});

test('Ausdehnung aus einem Gebiet: umschliessend, Punkte ausserhalb übersprungen', () => {
  const forward = proj4('EPSG:4326', 'EPSG:3857').forward;
  const [minX, , maxX] = extentFromArea(forward, [-180, -80, 180, 80]);
  assert.ok(Math.abs(maxX - 20037508.34) < 1 && Math.abs(minX + 20037508.34) < 1);
  assert.equal(extentFromArea(() => [Number.NaN, 0], [0, 0, 1, 1]), null);
});

test('Koordinatensystem…: EPSG-Code lesen und bei epsg.io nachschlagen', async () => {
  assert.equal(parseEpsgCode('2056'), 2056);
  assert.equal(parseEpsgCode(' EPSG:25832 '), 25832);
  assert.equal(parseEpsgCode('epsg 3035'), 3035);
  assert.equal(parseEpsgCode('LV95'), null);
  // Bekannt aus der Liste: ohne Abruf.
  const lv95 = await customProjection(2056, { fetchImpl: () => assert.fail('no fetch') });
  assert.equal(lv95.id, 'lv95');
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    if (url.endsWith('.proj4'))
      return { ok: true, text: async () => '+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs' };
    return {
      ok: true,
      json: async () => ({ name: 'ETRS89 / UTM zone 32N', bbox: { west_longitude: 6, south_latitude: 38.76, east_longitude: 12, north_latitude: 84.33 } }),
    };
  };
  const spec = await customProjection(25832, { fetchImpl });
  assert.deepEqual(asked, ['https://epsg.io/25832.proj4', 'https://epsg.io/25832.json']);
  assert.equal(spec.id, 'epsg:25832');
  assert.equal(spec.label, 'ETRS89 / UTM zone 32N');
  assert.deepEqual([...spec.area], [6, 38.76, 12, 84.33]);
  const projection = ensureProjection(spec);
  assert.ok(projection.getExtent()[0] > 0);
  await assert.rejects(
    customProjection(99999, { fetchImpl: async () => ({ ok: false, status: 404 }) }),
    /EPSG:99999: HTTP 404/,
  );
});
