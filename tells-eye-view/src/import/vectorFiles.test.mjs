// Lokale GeoPackages und Shapefiles: Rundreise über die eigenen Exportschreiber.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeGeoPackage } from '../export/geopackage.js';
import { shapefileFiles } from '../export/shapefile.js';
import { crsFor } from '../data/crsRegistry.js';
import { CRS_LV95 } from '../export/crs.js';
import { inverseFor } from './vectorAsset.js';
import { expandVectorFiles } from './vectorFiles.js';

const lv95 = [[2_645_000, 1_140_000], [2_645_200, 1_140_000], [2_645_200, 1_140_100], [2_645_000, 1_140_000]];
const features = [{ type: 'Feature', kind: 'polygon', geometry: { type: 'Polygon', coordinates: [lv95] }, properties: { Gebaeude: 'Gebäude Ä', Nr: 7 } }];
const file = (name, bytes) => new File([bytes], name);
async function check(result) {
  assert.deepEqual(result.failed, []);
  const [out] = result.files;
  assert.match(out.name, /\.geojson$/);
  const { features: [feature] } = JSON.parse(await out.text());
  const [lon, lat] = feature.geometry.coordinates[0][0];
  const back = (await crsFor(2056)).forward(lon, lat);
  assert.ok(Math.hypot(back[0] - lv95[0][0], back[1] - lv95[0][1]) < 0.02, String(back));
  assert.equal(feature.properties.Gebaeude, 'Gebäude Ä');
  assert.equal(feature.properties.Nr, 7);
}

test('GeoPackage in LV95 → GeoJSON in WGS 84, andere Dateien unverändert', async () => {
  const bytes = writeGeoPackage([{ name: 'Häuser', features }], { epsg: 2056, name: 'CH1903+ / LV95' });
  const other = file('punkte.kml', '<kml/>');
  const result = await expandVectorFiles([file('a.gpkg', bytes), other]);
  await check(result);
  assert.equal(result.files[1], other);
});

test('Shapefile als lose Dateien; .dbf allein ergibt einen Hinweis', async () => {
  const inverse = await inverseFor(2056);
  const geographic = [{ ...features[0], geometry: { type: 'Polygon', coordinates: [lv95.map(([x, y]) => inverse(x, y))] } }];
  const parts = shapefileFiles(geographic, CRS_LV95, 'haus').map(({ name, bytes }) => file(name, bytes));
  await check(await expandVectorFiles(parts));
  const alone = await expandVectorFiles(parts.filter(({ name }) => /\.dbf$/.test(name)));
  assert.equal(alone.failed.length, 1);
});

test('Beschädigtes GeoPackage: lesbare Meldung', async () => {
  const { files, failed } = await expandVectorFiles([file('x.gpkg', new Uint8Array(200))]);
  assert.equal(files.length, 0);
  assert.match(failed[0].error, /GeoPackage/);
});
