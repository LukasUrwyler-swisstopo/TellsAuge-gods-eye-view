import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionInfo, gsdFromText, gsdText, infoFromItems, infoText } from './collectionInfo.js';
import { collectionFits, hasFormat } from './stacApi.js';
import { topicOf } from './stacTopics.js';

test('GSD: aus dem Katalog, aus den Assets, sonst aus dem Text – und so gekennzeichnet', () => {
  assert.deepEqual(collectionInfo({ summaries: { gsd: [2, 0.5] } }).gsd, [0.5, 2]);
  assert.deepEqual(collectionInfo({ summaries: { gsd: { minimum: 10, maximum: 60 } } }).gsd, [10, 60]);
  const assets = collectionInfo({ item_assets: { B02: { gsd: 10 }, B01: { gsd: 60 }, dem: { 'raster:bands': [{ spatial_resolution: 30 }] }, thumbnail: { gsd: 320 } } });
  assert.deepEqual([assets.gsd, assets.gsdFrom], [[10, 30, 60], 'catalogue']);
  const text = collectionInfo({ title: 'Digitales Oberflächenmodell LIDAR 50cm (historisiert)' });
  assert.deepEqual([text.gsd, text.gsdFrom], [[0.5], 'text']);
  assert.match(infoText({ title: 'X', info: text }), /0\.5 m \(/);
  assert.equal(collectionInfo({ description: 'nothing' }).gsdFrom, null);
});

test('GSD im Text: nur Zahlen neben einem Wort für Auflösung', () => {
  assert.deepEqual(gsdFromText('', 'coverage at a resolution of 30 meters'), [30]);
  assert.deepEqual(gsdFromText('', 'mit einer Auflösung von 0,5 m'), [0.5]);
  assert.deepEqual(gsdFromText('', 'imagery in thirteen bands at 10m-60m resolution'), [60]);
  assert.deepEqual(gsdFromText('', 'Trees above 3 m height, accuracy 10 cm'), []);
  assert.deepEqual(gsdFromText('Wind speed at a height of 100 metres above the ground', ''), []);
  assert.deepEqual(gsdFromText('Swiss Map Raster 25', 'scale 1:25 000'), []);
});

test('Items ergänzen, was der Katalog nicht nennt; Grad werden zu Metern', () => {
  const base = collectionInfo({ title: 'DEM 25m' });
  const item = { properties: { 'proj:epsg': 2056 }, assets: { a: { gsd: 0.5 }, thumbnail: { gsd: 100 } } };
  const info = infoFromItems(base, [item]);
  assert.deepEqual([info.gsd, info.gsdFrom, info.epsg], [[0.5], 'items', [2056]]);
  assert.deepEqual(infoFromItems(null, [{ properties: { 'proj:code': 'EPSG:4326', 'proj:transform': [1 / 3600, 0, 7, 0, -1 / 3600, 47] }, assets: {} }]).gsd, [30.9]);
  assert.deepEqual(infoFromItems(null, [{ properties: { 'proj:epsg': 32632 }, assets: { b: { 'proj:transform': [10, 0, 0, 0, -10, 0] } } }]).gsd, [10]);
  // Der Katalog hat Vorrang.
  assert.deepEqual(infoFromItems(collectionInfo({ summaries: { gsd: [2] } }), [item]).gsd, [2]);
});

test('Hinweis: eine Zeile je Angabe, nichts Leeres, Id am Schluss vor der Beschreibung', () => {
  const doc = { id: 'c', title: 'C', description: '**Fett** [Link](https://x.ch)', summaries: { 'proj:epsg': [2056] }, providers: [{ name: 'swisstopo', roles: ['producer'] }, { name: 'AWS', roles: ['host'] }], license: 'CC-BY-4.0' };
  const text = infoText({ id: 'c', title: 'C', boxes: [[5.9, 45.8, 10.5, 47.8]], info: collectionInfo(doc) }, { provider: 'P', years: '2019–2026', formats: ['COG'] });
  assert.match(text, /EPSG:2056/);
  assert.match(text, /swisstopo/);
  assert.doesNotMatch(text, /AWS|\*|https/);
  assert.match(text, /Id: c\n\nFett Link$/);
  assert.equal(text.split('\n').some((line) => /: $/.test(line)), false);
  assert.equal(gsdText([10, 20, 60]), '10 m / 20 m / 60 m');
  // Ohne jede Angabe steht es da, statt dass die Zeile fehlt.
  assert.match(infoText({ id: 'y', title: 'Y' }), /GSD/);
});

test('Sachthema: globale Höhenmodelle und Luftfeuchtigkeit gehören nicht zum Wald', () => {
  const text = 'without vegetation, forest and buildings';
  assert.equal(topicOf({ id: 'https://x/COP30_collection.json', title: 'COP30', text }).id, 'dsm');
  assert.equal(topicOf({ id: 'g', title: 'GEDTM30', text }).id, 'dtm');
  assert.equal(topicOf({ id: 'ch.bafu.vegetationshoehenstufen-luftfeuchtigkeit', title: 'Relative air humidity in July', text }).id, 'climate');
  assert.equal(topicOf({ id: 'v', title: 'Vegetation height model Lidar NFI', text }).id, 'vegetation');
});

test('gelistet wird nur, was als Layer geht; die Asset-Wahl passt zum Item', () => {
  const cog = { href: 'https://x/elevation.tif', type: 'image/tiff; application=geotiff; profile=cloud-optimized' };
  const page = { href: 'https://x/daten.html', type: 'text/html' };
  assert.equal(hasFormat({ assets: { elevation: cog } }, 'all'), true);
  assert.equal(hasFormat({ assets: { page, zip: { href: 'https://x/a.zip', type: 'application/zip' } } }, 'all'), false);
  assert.equal(hasFormat({ assets: { intern: { ...cog, href: 'file:///altair/x.tif' } } }, 'all'), false);
  // Collections: nichts Zeigbares gelesen = weg; noch nicht oder nur teilweise gelesen = bleibt.
  assert.equal(collectionFits({ kinds: [] }, 'all'), false);
  assert.equal(collectionFits({ kinds: [], partial: true }, 'all'), true);
  assert.equal(collectionFits({ kinds: null }, 'all'), true);
});
