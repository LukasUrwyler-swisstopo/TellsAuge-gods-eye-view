// STAC-Vektordaten: Shapefile im ZIP lesen (Gegenprobe zum eigenen Schreiber), Auswahl des Assets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CRS_LV95 } from '../export/crs.js';
import { shapefileFiles } from '../export/shapefile.js';
import { zipStored } from '../export/zip.js';
import { assetKind, layerAsset } from '../gisTools/stacApi.js';
import { epsgOfPrj, shapeRecords } from './shapefileReader.js';
import { shapefileZipToGeoJson, vectorAssetFiles } from './vectorAsset.js';

const box = (x, y, d) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]];
const shape = (kind, geometry, properties = {}) => ({ kind, name: 'Ä', color: '#ff0000', geometry, properties });
const SHAPES = [
  shape('polygon', { type: 'Polygon', coordinates: [box(7.4, 46.9, 0.02), box(7.405, 46.905, 0.005).reverse()] }, { Art: 'Wald – Süd', Wert: 3.25 }),
  shape('polygon', { type: 'MultiPolygon', coordinates: [[box(8, 47, 0.01)], [box(8.1, 47, 0.01)]] }, { Art: null, Wert: -2 }),
];
const zipOf = async (shapes) => zipStored(shapefileFiles(shapes, CRS_LV95, 'test'));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} ~ ${b}`);

test('Shapefile-ZIP: Löcher, Mehrfachpolygone, Attribute und LV95', async () => {
  const [layer] = await shapefileZipToGeoJson(await zipOf(SHAPES));
  const [a, b] = layer.geojson.features;
  assert.equal(a.geometry.type, 'Polygon');
  assert.equal(a.geometry.coordinates.length, 2, 'mit Loch');
  near(Math.min(...a.geometry.coordinates[0].map((p) => p[0])), 7.4);
  near(Math.max(...a.geometry.coordinates[0].map((p) => p[1])), 46.92);
  assert.equal(b.geometry.type, 'MultiPolygon');
  assert.equal(b.geometry.coordinates.length, 2);
  assert.equal(a.properties.Art, 'Wald – Süd');
  assert.equal(a.properties.Wert, 3.25);
  assert.equal(b.properties.Art, null);
  assert.equal(layer.clipped, false);
});

test('Grosse Datei: nur die Objekte im Ausschnitt, sonst ein Hinweis', async () => {
  const zip = await zipOf(SHAPES);
  const [layer] = await shapefileZipToGeoJson(zip, { maxObjects: 2, view: [7.3, 46.8, 7.5, 47] });
  assert.deepEqual([layer.geojson.features.length, layer.total, layer.clipped], [1, 2, true]);
  assert.equal(layer.geojson.features[0].properties.Wert, 3.25, 'Attribute bleiben beim Objekt');
  await assert.rejects(shapefileZipToGeoJson(zip, { maxObjects: 2, view: [0, 0, 1, 1] }), /No objects/);
  await assert.rejects(shapefileZipToGeoJson(zip, { maxObjects: 2 }), /Too many/);
  await assert.rejects(shapefileZipToGeoJson(new Uint8Array(50)), /could not be read/);
});

test('Punkte und Linien, Datei für den Import', async () => {
  const zip = await zipOf([shape('point', { type: 'Point', coordinates: [7.44, 46.95] }), shape('line', { type: 'LineString', coordinates: [[7, 46], [7.1, 46.1]] })]);
  const { files, clipped } = await vectorAssetFiles({ asset: { href: 'https://x/a.zip', kind: 'shapefile' }, name: 'a', fetchImpl: async () => new Response(zip) });
  assert.equal(clipped, null);
  const types = await Promise.all(files.map(async (file) => [file.name.endsWith('.geojson'), JSON.parse(await file.text()).features[0].geometry.type]));
  assert.deepEqual(types.sort(), [[true, 'LineString'], [true, 'Point']]);
  await assert.rejects(vectorAssetFiles({ asset: { href: 'https://x/a.zip', kind: 'shapefile' }, name: 'a', fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }), /does not allow/);
});

test('Bezugssystem aus der .prj', () => {
  assert.equal(epsgOfPrj(CRS_LV95.prj), 2056);
  assert.equal(epsgOfPrj('PROJCS["WGS_1984_UTM_Zone_32N",GEOGCS["GCS_WGS_1984"'), 32632);
  assert.equal(epsgOfPrj('GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984"'), 4326);
  assert.equal(epsgOfPrj('PROJCS["Etwas",AUTHORITY["EPSG","31287"]]'), 31287);
  assert.equal(epsgOfPrj('PROJCS["Etwas"'), null);
  assert.throws(() => shapeRecords(new Uint8Array(200)));
});

test('Asset-Wahl: Raster vor Vektor; ohne beides die Downloadseite', () => {
  const shp = { type: 'application/vnd.esri.shapefile+zip', href: 'https://x/a.zip', roles: ['data'] };
  const cog = { type: 'image/tiff; application=geotiff; profile=cloud-optimized', href: 'https://x/a.tif' };
  assert.equal(assetKind(shp), 'shapefile');
  assert.equal(assetKind({ type: 'image/tiff', href: 'https://x/a.tif' }), 'cog');
  assert.equal(assetKind({ type: 'application/geopackage+sqlite3', href: 'https://x/a.gpkg.zip' }), null);
  assert.equal(layerAsset({ assets: { data: shp, zz: cog } }).kind, 'cog');
  assert.equal(layerAsset({ assets: { data: shp } }).kind, 'shapefile');
  const page = { type: 'text/html', href: 'https://x/download.html', roles: ['data'] };
});

test('Shapefile mit Z: Höhen je Stützpunkt, auch bei Löchern und Punkten', async () => {
  const high = (ring, z) => ring.map((p, i) => [...p, z + (i % (ring.length - 1))]);
  const zip = await zipOf([
    shape('polygon', { type: 'Polygon', coordinates: [high(box(7.4, 46.9, 0.02), 500), high(box(7.405, 46.905, 0.005).reverse(), 700)] }),
    shape('line', { type: 'LineString', coordinates: [[7, 46, 1500.25], [7.1, 46.1, 1600.5]] }),
    shape('point', { type: 'Point', coordinates: [7.44, 46.95, 558.2] }),
  ]);
  const layers = await shapefileZipToGeoJson(zip);
  const of = (type) => layers.flatMap(({ geojson }) => geojson.features).find(({ geometry }) => geometry.type === type).geometry.coordinates;
  assert.deepEqual(of('Polygon').map((ring) => [ring.length, Math.min(...ring.map((p) => p[2])), Math.max(...ring.map((p) => p[2]))]), [[5, 500, 503], [5, 700, 703]]);
  const corner = of('Polygon')[0].find((p) => p[2] === 502);
  near(corner[0], 7.42);
  near(corner[1], 46.92);
  assert.deepEqual(of('LineString').map((p) => p[2]), [1500.25, 1600.5]);
  assert.equal(of('Point')[2], 558.2);
});
