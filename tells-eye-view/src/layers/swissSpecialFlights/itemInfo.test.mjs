import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assetInfoRows,
  fetchAssetInfo,
  parseAssetDescription,
} from './itemInfo.js';
import { paintOrder } from './rasterLayer.js';

// Beschreibung des DOP-Assets von kry-2022-09-12t09420000 (STAC, wörtlich).
const DESCRIPTION =
  'Area: SILVRETTA_2nd, TerrainModel: Digital Surface Model (DSM photogrammetric autocorrelation), SourceReferenceSystem: (EPSG:2056) CH1903+ / LV95_LN02, CameraSystem: Leica ADS100, Acquisition time: 2022-09-12T09:42:00.00,2022-09-12T09:48:00.00,2022-09-12T09:53:00.00, LineId: 20220912_0942_12501,20220912_0948_12501,20220912_0953_12501, Commentary: Digital OrthoPhoto - Mosaic RGB 8BIT';

test('die Asset-Beschreibung wird in ihre Attribute zerlegt, auch mit Kommas in Werten', () => {
  const info = parseAssetDescription(DESCRIPTION);
  assert.equal(info.Area, 'SILVRETTA_2nd');
  assert.equal(info.CameraSystem, 'Leica ADS100');
  assert.equal(info.SourceReferenceSystem, '(EPSG:2056) CH1903+ / LV95_LN02');
  assert.equal(info.Commentary, 'Digital OrthoPhoto - Mosaic RGB 8BIT');
  assert.equal(
    info['Acquisition time'],
    '2022-09-12T09:42:00.00,2022-09-12T09:48:00.00,2022-09-12T09:53:00.00',
  );
  assert.deepEqual(parseAssetDescription(null), {});
});

test('Data-Info-Zeilen: Gebiet vorne, Kamera, Bezugssystem der Quelle und Kommentar', () => {
  const rows = assetInfoRows(parseAssetDescription(DESCRIPTION));
  assert.deepEqual(rows.lead, [{ label: 'Area', value: 'SILVRETTA_2nd' }]);
  assert.deepEqual(rows.camera.map((row) => row.value), ['Leica ADS100']);
  assert.deepEqual(
    rows.tail.map((row) => row.label),
    ['Source reference system', 'Commentary'],
  );
  assert.deepEqual(assetInfoRows(null), { lead: [], camera: [], tail: [] });
});

test('das STAC-Item wird einmal geladen; das Asset nach seiner Adresse gewählt', async () => {
  let requests = 0;
  const href = 'https://data.geo.admin.ch/x/kry-test-rgb-mosaic.tif';
  const fetchImpl = async (url) => {
    requests += 1;
    assert.match(url, /items\/kry-test-1$/);
    return {
      ok: true,
      json: async () => ({
        assets: {
          'kry-test-dsm-hillshade.tif': {
            href: 'https://data.geo.admin.ch/x/kry-test-dsm-hillshade.tif',
            description: 'Area: X, Commentary: Hillshade',
          },
          'kry-test-rgb-mosaic.tif': { href, description: DESCRIPTION },
        },
      }),
    };
  };
  const first = await fetchAssetInfo('kry-test-1', href, { fetchImpl });
  const second = await fetchAssetInfo('kry-test-1', href, { fetchImpl });
  assert.equal(first.Commentary, 'Digital OrthoPhoto - Mosaic RGB 8BIT');
  assert.equal(second.Area, 'SILVRETTA_2nd');
  assert.equal(requests, 1);
});

test('ein nicht abrufbares Item gibt null und wird später erneut versucht', async (t) => {
  t.mock.method(console, 'warn', () => {});
  let requests = 0;
  const fetchImpl = async () => {
    requests += 1;
    return { ok: false, status: 503, json: async () => ({}) };
  };
  assert.equal(await fetchAssetInfo('kry-test-2', 'x', { fetchImpl }), null);
  assert.equal(await fetchAssetInfo('kry-test-2', 'x', { fetchImpl }), null);
  assert.equal(requests, 2);
});

test('Malreihenfolge: die gewählte Befliegung zuletzt (oben), sonst unverändert', () => {
  const flights = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(paintOrder(flights).map((f) => f.id), ['a', 'b', 'c']);
  assert.deepEqual(paintOrder(flights, 'a').map((f) => f.id), ['b', 'c', 'a']);
  // Nicht (mehr) im Jahr: die jüngste bleibt oben.
  assert.deepEqual(paintOrder(flights, 'x').map((f) => f.id), ['a', 'b', 'c']);
});
