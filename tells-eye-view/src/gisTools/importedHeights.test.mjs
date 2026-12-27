// Importierte Höhenraster in allen Werkzeugen: Klassifikation, Quellenliste,
// DSM-Differenz und Abtastung in fremden Koordinatensystemen, STAC-Angaben.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { dataTypeName, isHeightRaster } from '../import/heightRaster.js';
import { browserUrl, plainText, stacContext, stacLinks, stacNote, stacRows } from '../import/stacInfo.js';
import { computeMixedDiff, diffArea, lv95Cog, sourceRes } from '../geoprocessing/mixedDiff.js';
import { profileCsv, profileCrs } from '../geoprocessing/profile.js';
import { gridBoundsWgs84 } from '../geoprocessing/dsmDiffLayer.js';
import { openCog } from '../data/cogReader.js';
import { crsSync } from '../data/crsRegistry.js';
import { writeGeoTiffStreamed } from '../export/geotiff.js';
import { layerRasters, onImportsChange } from './rasterSources.js';
import { sampleHeights } from './sourceSampler.js';

const files = new Map();
const fetchImpl = async (url, { headers } = {}) => {
  const [, start, end] = /bytes=(\d+)-(\d+)/.exec(headers.Range);
  return { ok: true, status: 206, arrayBuffer: async () => files.get(url).slice(Number(start), Number(end) + 1).buffer };
};
/** Ein COG in Grad mit der Höhe `at(lon, lat)`. */
async function degreeCog(url, { west, north, res, size }, at) {
  const blob = await writeGeoTiffStreamed({
    width: size, height: size, originX: west, originY: north, res, epsg: 4326, geographic: true,
    rows: async (row0, count) => Float32Array.from({ length: size * count }, (_, i) => at(west + ((i % size) + 0.5) * res, north - (row0 + Math.floor(i / size) + 0.5) * res)),
  });
  files.set(url, new Uint8Array(await blob.arrayBuffer()));
  return openCog(url, { fetchImpl });
}
const importOf = (cog, name) => ({ kind: 'import', name, source: { cog, crs: crsSync(cog.epsg), bbox: [cog.originX, cog.originY - cog.height * cog.pixelSize, cog.originX + cog.width * cog.pixelSize, cog.originY], fetchImpl } });

test('Höhenraster: Float32 und Int16 immer, UInt16 nur mit Hinweis, nie 8 Bit oder mehrere Bänder', () => {
  const int16 = { samples: 1, bits: 16, sampleFormat: 2 };
  const uint16 = { samples: 1, bits: 16, sampleFormat: 1 };
  assert.equal(isHeightRaster(int16, 'ALPSMLC30_N047E009_DSM'), true);
  assert.equal(isHeightRaster({ samples: 1, bits: 32, sampleFormat: 3 }), true);
  assert.equal(isHeightRaster(uint16, 'S2A_B04 red'), false);
  assert.equal(isHeightRaster(uint16, 'swissALTI3D_2m'), true);
  assert.equal(isHeightRaster(uint16, 'Kanton_DGM_1m'), true);
  assert.equal(isHeightRaster(uint16, 'domain random'), false);
  assert.equal(isHeightRaster(uint16, 'x', 'metre'), true);
  assert.equal(isHeightRaster({ samples: 1, bits: 8, sampleFormat: 1 }, 'dsm hillshade'), false);
  assert.equal(isHeightRaster({ samples: 3, bits: 16, sampleFormat: 2 }, 'dsm'), false);
  assert.equal(dataTypeName(int16), 'Int16');
  assert.equal(dataTypeName({ bits: 32, sampleFormat: 3 }), 'Float32');
});

test('Quellen: Höhen zuerst, andere Werte benannt und getrennt; neue Importe werden gemeldet', () => {
  const source = (product, bands, bits, bbox = [8, 46, 9, 47]) => ({ product, bands, bbox, cog: { bits }, dataDate: { start: '2016-12-07T00:00:00.000Z' } });
  const all = { a: source('image', 1, 16), b: source('dsmRaster', 1, 16), c: source('image', 3, 8), d: source('image', 1, 8), e: source('dsmRaster', 1, 32, [20, 0, 21, 1]) };
  const rows = Object.keys(all).map((id) => ({ id, name: id, kind: 'cog', visible: true }));
  let listener = null;
  const imports = { list: () => rows, sourceOf: (id) => all[id], subscribe: (fn) => ((listener = fn), () => (listener = null)) };
  const { front, unnamed, back } = layerRasters({ view: [8.1, 46.1, 8.2, 46.2], imports });
  assert.deepEqual([front, unnamed, back].map((list) => list.map(({ id }) => id)), [['import:b'], ['import:a'], ['import:e']]);
  let calls = 0;
  const off = onImportsChange(imports, () => (calls += 1));
  listener();
  assert.equal(calls, 0, 'nur Darstellung geändert');
  // Umbenannt wie im Contents Pane: die Liste zeigt genau diesen Namen.
  rows[1].name = 'Mein DSM';
  listener();
  assert.equal(calls, 1);
  assert.equal(layerRasters({ view: [8.1, 46.1, 8.2, 46.2], imports }).front[0].label, 'Mein DSM');
  rows.pop();
  listener();
  assert.equal(calls, 2);
  off();
  assert.equal(listener, null);
});

test('DSM-Differenz und Abtastung: zwei Raster in Grad, in der Schweiz LV95, sonst UTM', async () => {
  for (const [west, north, epsg] of [[8, 46.5, 2056], [86.9, 28.0, 32645]]) {
    const plane = (lon, lat) => 1000 + (lon - west) * 5000 - (north - lat) * 3000;
    const a = importOf(await degreeCog(`mem://a${epsg}`, { west, north, res: 1 / 3600, size: 120 }, (lon, lat) => plane(lon, lat) + 7), 'a');
    const b = importOf(await degreeCog(`mem://b${epsg}`, { west: west + 0.005, north: north - 0.005, res: 1 / 1800, size: 60 }, plane), 'b');
    const [one, two] = [{ source: a }, { source: b }];
    assert.equal(lv95Cog(a), null);
    const { work, bbox, native } = diffArea(one, two);
    assert.equal(work.epsg, epsg);
    assert.equal(native, sourceRes(b), 'die gröbere Zellgrösse');
    assert.ok(native > 40 && native < 65, `rund 2 Bogensekunden in Metern: ${native}`);
    const result = await computeMixedDiff({ fetchImpl }, { a: one, b: two, work, bbox, res: native });
    assert.equal(result.epsg, epsg);
    assert.ok(result.stats.count > 500);
    assert.ok(Math.abs(result.stats.mean - 7) < 0.02, `Mittel ${result.stats.mean}`);
    assert.ok(result.stats.max - result.stats.min < 0.1, 'keine Kanteneffekte');
    const box = gridBoundsWgs84(result);
    assert.ok(box[0] > west - 0.01 && box[3] < north + 0.01, 'Rechteck in Grad stimmt');
    const at = { lon: west + 0.012345, lat: north - 0.013456 };
    const [inside, outside] = await sampleHeights({ fetchImpl }, a, [at, { lon: west - 1, lat: north }]);
    assert.ok(Math.abs(inside - plane(at.lon, at.lat) - 7) < 0.01);
    assert.ok(Number.isNaN(outside));
    const [fromGrid] = await sampleHeights({ fetchImpl }, { kind: 'grid', grid: result }, [at]);
    assert.ok(Math.abs(fromGrid - 7) < 0.05);
  }
});

test('Profil ausserhalb der Schweiz: System und Höhenbezug in der CSV', () => {
  const profile = { epsg: 32645, samples: [{ d: 0, east: 1, north: 2 }], series: [{ label: 'ALOS; DSM', own: true, values: [5000] }] };
  assert.match(profileCrs(32645), /EPSG:32645/);
  assert.match(profileCsv(profile), /E_EPSG32645;N_EPSG32645;ALOS, DSM \[m\]/);
  assert.match(profileCsv({ ...profile, epsg: 2056, series: [{ label: 'DSM', values: [1] }] }), /E_LV95;N_LV95;DSM \[m LN02\]/);
});

test('STAC-Angaben: Links ins STAC Browser und zur Datei, Text ohne HTML, keine fremden Protokolle', () => {
  const item = {
    id: 'ALPSMLC30_N047E009_DSM', collection: 'alos-dem',
    properties: { datetime: '2016-12-07T00:00:00Z', platform: null, 'eo:cloud_cover': null, gsd: 30 },
    links: [{ rel: 'self', href: 'https://pc.example/api/stac/v1/collections/alos-dem/items/ALPSMLC30_N047E009_DSM' }, { rel: 'collection', href: 'javascript:alert(1)' }],
    assets: { data: { href: 'https://blob/x.tif', title: 'Data', 'raster:bands': [{ unit: 'metre' }] }, thumb: { href: 'https://pc/preview.png', roles: ['thumbnail'] } },
  };
  const stac = stacContext({ provider: { id: 'planetary-computer', title: 'Planetary Computer', url: 'https://pc.example/api/stac/v1/', sign: 'pc' }, collection: { id: 'alos-dem', title: 'ALOS World 3D-30m' }, item, asset: { key: 'data', href: 'https://blob/x.tif' } });
  assert.equal(stac.collectionUrl, 'https://pc.example/api/stac/v1/collections/alos-dem');
  const doc = { title: 'ALOS World 3D-30m', description: '<b>Global</b> [DSM](https://x) **30 m**', license: 'proprietary', providers: [{ name: 'JAXA', roles: ['producer'] }, { name: 'Microsoft', roles: ['host'] }], links: [{ rel: 'license', href: 'https://jaxa/terms' }] };
  const rows = Object.fromEntries(stacRows(stac, doc).map(({ label, value }) => [label, value]));
  assert.equal(stacNote(doc), 'Global DSM 30 m');
  assert.equal(rows.Producer, 'JAXA');
  assert.equal(rows['Ground resolution'], '30 m');
  assert.equal(rows['Cloud cover'], undefined, 'ohne Angabe keine Zeile');
  const links = Object.fromEntries(stacLinks(stac, doc).map(({ label, href }) => [label, href]));
  assert.equal(links['STAC Browser: item'], 'https://radiantearth.github.io/stac-browser/#/external/pc.example/api/stac/v1/collections/alos-dem/items/ALPSMLC30_N047E009_DSM');
  assert.equal(links.File, undefined, 'signierte Datei öffnet sich nicht ohne Schlüssel');
  assert.equal(links['Preview image'], 'https://pc/preview.png');
  assert.equal(links.Licence, 'https://jaxa/terms');
  assert.equal(browserUrl('javascript:alert(1)'), null);
  assert.equal(plainText('a '.repeat(400), 20).endsWith('…'), true);
});

test('Exposition, Neigung und Relief sind keine Höhen; die Automatik nimmt das Höhenmodell', async () => {
  const { rasterMeasure } = await import('../import/heightRaster.js');
  const { defaultStyle } = await import('../import/styledRaster.js');
  const { rampRgb } = await import('../data/colorRamps.js');
  const { assetLabel, layerAsset } = await import('./stacApi.js');
  const cog = (key, title) => ({ [key]: { type: 'image/tiff; application=geotiff; profile=cloud-optimized', href: `https://x/${key}.tif`, title: `Cloud-optimierte GeoTiff-Datei - ${title}` } });
  // Kanton Bern, Geoprodukt SWISSALT.
  const assets = { ...cog('SAASPECT', 'Exposition in Grad'), ...cog('SAHOEH50', 'Höhenmodell 50cm swissALTI3D'), ...cog('SARELI50', 'Höhenmodell 50cm swissALTI3D, Relief'), ...cog('SASLOPED', 'Hangneigung in Grad'), ...cog('SASLOPEP', 'Hangneigung in Prozent') };
  assert.deepEqual(Object.values(assets).map((asset) => rasterMeasure(asset.title)), ['aspect', null, 'hillshade', 'slope', 'slope-percent']);
  assert.equal(layerAsset({ assets }).key, 'SAHOEH50');
  assert.equal(layerAsset({ assets }, 'SAASPECT').key, 'SAASPECT');
  assert.equal(assetLabel({ key: 'SAHOEH50', ...assets.SAHOEH50 }), 'Höhenmodell 50cm swissALTI3D');
  assert.equal(assetLabel({ key: 'data' }), 'data');
  const style = defaultStyle({ bits: 32, samples: 1, sampleFormat: 3 }, { measure: 'aspect' });
  assert.deepEqual([style.ramp, style.stretch, style.custom], ['aspect', 'custom', [[0, 360]]]);
  assert.deepEqual(rampRgb('aspect', 0), rampRgb('aspect', 1), 'Nord ist 0° und 360°');
  for (const name of ['ALPSMLC30_N047E009_DSM', 'swissalti3d_2019', 'dtm']) assert.equal(rasterMeasure(name), null);
});
