import test from 'node:test';
import assert from 'node:assert/strict';
import { approximateWidth } from '../export/pdfWriter.js';
import { createProfilePdf } from './profilePdf.js';
import { assetsAlongLine } from './assets.js';
import {
  SERIES_DASH,
  altiYears,
  fetchTerrainYears,
  profileSvg,
  profileTableRows,
  referenceSeries,
  seriesStatistics,
  seriesStyle,
  sortSeries,
  tableHeads,
} from './profile.js';

const samples = [
  { d: 0, east: 2801000, north: 1192400 },
  { d: 50, east: 2801050, north: 1192400 },
  { d: 100, east: 2801100, north: 1192400 },
];

function series(id, kind, time, values, index = 0) {
  return {
    id,
    kind,
    label: kind === 'terrain' ? 'Terrain swissALTI3D 2023' : `DSM ${new Date(time).toISOString().slice(0, 10)}`,
    ...(kind === 'terrain' ? { color: '#6b5636', dash: '' } : seriesStyle(index)),
    values,
    time,
    date: time ? new Date(time).toISOString().slice(0, 10) : undefined,
    stats: seriesStatistics(samples, values),
  };
}

function profileOf(list) {
  return {
    id: 'p',
    name: 'Silvretta',
    points: [samples[0], samples.at(-1)],
    samples,
    vertexDistances: [0, 100],
    length: 100,
    created: Date.UTC(2026, 10, 28),
    series: sortSeries(list),
    sourceNote: 'Test',
  };
}

test('swissALTI3D-Stand: je Kachel die neueste Ausgabe, über die Linie als Spanne', () => {
  assert.deepEqual(
    altiYears(['swissalti3d_2019_2801-1192', 'swissalti3d_2023_2801-1192', 'swissalti3d_2019_2802-1192', 'other']),
    { min: 2019, max: 2023, tiles: 2 },
  );
  assert.equal(altiYears([]), null);
});

test('swissALTI3D-Stand: STAC-Suche mit der Linie (WGS84) und Folgeseiten per POST', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), method: init.method });
    const first = calls.length === 1;
    return {
      ok: true,
      json: async () => ({
        features: [{ id: first ? 'swissalti3d_2019_2801-1192' : 'swissalti3d_2023_2801-1192' }],
        links: first ? [{ rel: 'next', href: 'https://stac/search?page=2', method: 'POST', body: { token: 'next:2' } }] : [],
      }),
    };
  };
  const years = await fetchTerrainYears([samples[0], samples.at(-1)], { fetchImpl });
  assert.deepEqual(years, { min: 2023, max: 2023, tiles: 1 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body.collections, ['ch.swisstopo.swissalti3d']);
  assert.equal(calls[0].body.intersects.type, 'LineString');
  const [lon, lat] = calls[0].body.intersects.coordinates[0];
  assert.ok(lon > 9.9 && lon < 10.1 && lat > 46.8 && lat < 46.9, 'Silvretta in WGS84');
  assert.equal(calls[1].url, 'https://stac/search?page=2');
  assert.equal(calls[1].body.token, 'next:2');
});

test('Reihenfolge nach Jahr, Gelände mit seinem Stand; Differenz zum jüngsten DSM (Quelle minus Bezug)', () => {
  const profile = profileOf([
    series('terrain', 'terrain', Date.UTC(2023, 0, 1), [2700, 2710, 2720]),
    series('a', 'dsm', Date.UTC(2025, 8, 19), [2703, 2712, 2721], 1),
    series('b', 'dsm', Date.UTC(2026, 7, 13), [2701, 2710, Number.NaN], 0),
    series('c', 'dsm', Date.UTC(2019, 7, 1), [2711, 2720, 2730], 2),
  ]);
  assert.deepEqual(profile.series.map((entry) => entry.id), ['b', 'a', 'terrain', 'c']);
  assert.equal(referenceSeries(profile).id, 'b');
  const heads = tableHeads(profile);
  assert.equal(heads.length, 8);
  assert.match(heads[0], /2026-08-13/);
  const rows = profileTableRows(profile);
  assert.equal(rows[0].cells[0], 'Reference');
  // 2026 hat bei B keine Daten (Kurve endet vorher): "–" statt des letzten Werts.
  assert.equal(rows[0].cells[2], '2,701.0 m');
  assert.equal(rows[0].cells[3], '–');
  // 2025 lag höher als 2026: (2703−2701 + 2712−2710)/2 = +2 m; die Lücke zählt nicht.
  assert.equal(rows[1].cells[0], '+2.00 m');
  assert.equal(rows[1].cells[1], '+2.0 / +2.0 m');
  // Gelände 2023: (−1 + 0)/2.
  assert.equal(rows[2].cells[0], '−0.50 m');
  // 2019 lag 10 m höher.
  assert.equal(rows[3].cells[0], '+10.00 m');
  // Nur Gelände: keine Differenzspalten.
  const terrainOnly = profileOf([series('terrain', 'terrain', null, [1, 2, 3])]);
  assert.equal(tableHeads(terrainOnly).length, 6);
  assert.equal(profileTableRows(terrainOnly)[0].cells.length, 6);
});

test('Grafik ohne Legende, dünne Linien, ab der 7. Oberfläche gestrichelt', () => {
  assert.equal(seriesStyle(0).dash, '');
  assert.equal(seriesStyle(6).dash, SERIES_DASH);
  assert.equal(seriesStyle(6).color, seriesStyle(0).color);
  const list = Array.from({ length: 12 }, (_, i) =>
    series(`d${i}`, 'dsm', Date.UTC(2026 - i, 7, 1), [2700 + i, 2710 + i, 2720 + i], i),
  );
  const profile = profileOf([series('terrain', 'terrain', Date.UTC(2023, 0, 1), [2690, 2700, 2710]), ...list]);
  const svg = profileSvg(profile, { dark: true });
  assert.ok(!svg.includes('DSM 2026-08-01'), 'no legend in the chart');
  assert.equal((svg.match(/stroke-dasharray="7 4"/g) || []).length, 6);
  assert.match(svg, /stroke-width="0.8"/);
});

test('Profil-PDF mit Gelände und 12 DSM: gültig, mit Differenzspalten', async () => {
  const list = Array.from({ length: 12 }, (_, i) =>
    series(`d${i}`, 'dsm', Date.UTC(2026 - i, 7, 1), [2700 + i, 2710 + i, 2720 + i], i),
  );
  const profile = profileOf([series('terrain', 'terrain', Date.UTC(2023, 0, 1), [2690, 2700, 2710]), ...list]);
  const { bytes } = await createProfilePdf(profile, {
    includeMap: false,
    measure: approximateWidth,
    rasterize: async () => ({ bytes: new Uint8Array([1]), width: 1, height: 1 }),
  });
  const text = Buffer.from(bytes).toString('latin1');
  assert.ok(text.includes('Difference min / max'));
  assert.ok(text.includes('(Reference) Tj'));
  assert.ok(text.includes('DSM 2015-08-01'), 'all 12 DSM rows are listed');
});

test('Höhenprofil: nur DSM-Raster aller Aufträge, die die ganze Linie abdecken', async () => {
  // Grobe Umrechnung für den Test: 1° ≈ 100 km.
  const point = (lon, lat) => ({ lon, lat, east: lon * 100_000, north: lat * 100_000 });
  const square = (w, s, e, n) => [[w, s, e, s, e, n, w, n, w, s]];
  const entry = (id, footprint, bbox) => ({
    id,
    group: id.slice(0, 3),
    time: Date.UTC(2025, 4, 30),
    bbox,
    area: 'BLATTEN',
    footprint,
    dsmRaster: `https://x/${id}-dsm-raster.tif`,
  });
  const entries = [
    entry('kry-2025-09-19t09470000', square(7.80, 46.40, 7.90, 46.46), [7.80, 46.40, 7.90, 46.46]),
    entry('ram-2025-05-30t08090000', square(7.82, 46.41, 7.88, 46.45), [7.82, 46.41, 7.88, 46.45]),
    // Kleiner: die Linie läuft hinaus.
    entry('ram-2025-05-19t12570000', square(7.83, 46.41, 7.85, 46.45), [7.83, 46.41, 7.85, 46.45]),
    // Ohne Footprint: Ausdehnung aus dem COG-Kopf.
    entry('ram-2024-01-01t00000000', null, [7.80, 46.40, 7.90, 46.46]),
    // Weit weg.
    entry('kry-2020-01-01t00000000', square(8.5, 47, 8.6, 47.1), [8.5, 47, 8.6, 47.1]),
  ];
  const open = async () => ({ originX: 7.81 * 100_000, originY: 46.455 * 100_000, width: 7_000, height: 4_000, pixelSize: 1 });
  const line = [point(7.835, 46.43), point(7.86, 46.435)];
  const { full, partial } = await assetsAlongLine(entries, line, ['dsmRaster'], { open });
  assert.deepEqual(full.map((asset) => asset.flightId).sort(), ['kry-2025-09-19t09470000', 'ram-2024-01-01t00000000', 'ram-2025-05-30t08090000']);
  assert.deepEqual(partial.map((asset) => asset.flightId), ['ram-2025-05-19t12570000']);
  // Anteil der Linie: ganz = 1, teilweise dazwischen (hier rund 60 %).
  assert.ok(full.every((asset) => asset.coverage === 1));
  assert.ok(partial[0].coverage > 0.5 && partial[0].coverage < 0.7, String(partial[0].coverage));
});
