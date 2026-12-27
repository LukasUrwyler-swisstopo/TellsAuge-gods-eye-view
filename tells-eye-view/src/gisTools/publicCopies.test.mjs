import test from 'node:test';
import assert from 'node:assert/strict';
import { itemSummary, layerAsset } from './stacApi.js';
import { publicCopy, readableUrl, withPublicCopies } from './publicCopies.js';

const internal = (path) => ({ id: 'x', bbox: [6.4, 46.5, 6.5, 46.6], properties: { datetime: '2022-08-13T12:00:00Z' }, assets: { red: { href: `file:///altair/sdc_storage/${path}/red.tif`, type: 'image/tiff; application=geotiff; profile=cloud-optimized', roles: ['data'] } } });

test('Rapid Mapping: das RGB-Mosaik des Flugs bei swisstopo wird als Layer angeboten', () => {
  const summary = itemSummary(internal('RapidMapping/20220813_0959_12501_0_2'));
  const asset = layerAsset(summary.raw);
  assert.equal(asset.kind, 'cog');
  assert.equal(asset.href, 'https://data.geo.admin.ch/ch.swisstopo.spezialbefliegungen/ram-2022-08-13t08050000/ram-2022-08-13t08050000-rgb-mosaic.tif');
  assert.deepEqual(summary.keys.sort(), ['nrg', 'visual']);
});

test('SWISSIMAGE: die Kachel bei swisstopo', () => {
  const item = withPublicCopies(internal('swissimagedop10/2020_2565-1169_0.1_2056'));
  assert.equal(item.assets.visual.href, 'https://data.geo.admin.ch/ch.swisstopo.swissimage-dop10/swissimage-dop10_2020_2565-1169/swissimage-dop10_2020_2565-1169_0.1_2056.tif');
});

test('ohne bekanntes Original bleibt das Item unverändert', () => {
  const other = internal('GE1/szene');
  assert.equal(withPublicCopies(other), other);
  assert.equal(layerAsset(other), null);
  assert.equal(publicCopy('file:///altair/sdc_storage/RapidMapping/20300101_0959_1/red.tif'), null);
});

test('nur Server ohne CORS laufen über den lokalen Server', () => {
  const origin = 'http://127.0.0.1:4173';
  assert.equal(readableUrl('https://sdc-storage.unepgrid.s3.unige.ch/rest/a.tif', origin), `${origin}/stac-asset/sdc/rest/a.tif`);
  assert.equal(readableUrl('https://data.geo.admin.ch/a.tif', origin), 'https://data.geo.admin.ch/a.tif');
  assert.equal(readableUrl('local-file://1/a.tif', origin), 'local-file://1/a.tif');
});
