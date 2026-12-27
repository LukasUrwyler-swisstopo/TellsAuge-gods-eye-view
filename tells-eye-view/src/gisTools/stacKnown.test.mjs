import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionFits, collectionThemes, learnFromItems } from './stacApi.js';
import { withKnown } from './stacKnown.js';
import { filterCatalog } from './stacSearchTool.js';

const flights = () => withKnown({ id: 'ch.swisstopo.spezialbefliegungen', title: 'Special flights', themes: [], kinds: null, text: 'Special flights carried out on several mandates.' });
const provider = { id: 'swisstopo', title: 'swisstopo' };

test('Spezialbefliegungen: unter Orthophoto, Höhen, Punktwolken und dem Stichwort Rapid Mapping', () => {
  const groups = [{ provider, collections: [flights()] }];
  for (const query of [{ theme: 'ortho', format: 'cog' }, { theme: 'heights', format: 'cog' }, { theme: 'pointcloud', format: 'copc' }, { keyword: 'Rapid Mapping' }, { keyword: 'Spezialbefliegungen' }])
    assert.equal(filterCatalog(groups, query).length, 1, JSON.stringify(query));
  assert.equal(filterCatalog(groups, { theme: 'eo' }).length, 0);
});

test('andere Collections bleiben, wie der Katalog sie nennt', () => {
  const entry = { id: 'x', title: 'X', themes: [] };
  assert.equal(withKnown(entry), entry);
});

test('Thema und Suchtext aus den Items, ohne die Zutaten der Beschreibung', () => {
  const learned = learnFromItems([{ assets: { 'a-rgb-mosaic.tif': { title: 'DOP-RGB-MOSAIC', description: 'TerrainModel: swissALTI3D, Commentary: Rapid Mapping Trockenheit 2022' }, 'thumbnail.jpg': { title: 'Terrain thumbnail' } } }]);
  assert.deepEqual(learned.themes, ['ortho']);
  assert.match(learned.text, /Rapid Mapping Trockenheit/);
});

test('"Raster" ist kein ASTER-Satellit', () => {
  assert.deepEqual(collectionThemes({ title: 'Swiss Map Raster 25' }), []);
  assert.deepEqual(collectionThemes({ title: 'ASTER L1T' }), ['eo']);
});

test('nur teilweise gelesen: das Thema lässt ein Format offen, sonst entscheiden die Items', () => {
  const entry = { kinds: ['cog'], themes: ['ortho', 'pointcloud'] };
  assert.equal(collectionFits(entry, 'copc'), false);
  assert.equal(collectionFits({ ...entry, partial: true }, 'copc'), true);
  assert.equal(collectionFits({ ...entry, partial: true }, 'kml'), false);
});

test('eine Punktwolke mit "Höhenmodell" im Namen ist kein Höhen-Raster', () => {
  const bern = { id: 'LBROHPW', title: 'Digitales Höhenmodell LIDAR (Rohdaten), Punktwolke', description: 'LIDAR-Rohdaten, klassierte Punktwolke (LAS)' };
  const themes = collectionThemes(bern);
  assert.deepEqual(themes, ['pointcloud']);
  assert.equal(collectionFits({ themes }, 'cog'), false);
  // Das Terrainmodell aus LIDAR bleibt eines, Dateinamen mit beidem ebenso.
  assert.ok(collectionThemes({ id: 'LDTM50CM', title: 'Digitales Terrainmodell LIDAR 50cm' }).includes('heights'));
  assert.ok(collectionThemes({ title: 'DSM COG · Punktwolke COPC' }).includes('heights'));
  // Gelesen und nichts Zeigbares gefunden (nur ein Weblink): kein COG.
  assert.equal(collectionFits({ kinds: [], themes: ['heights'] }, 'cog'), false);
});

test('der Artikel "dem" macht aus einer Collection kein Höhenmodell', () => {
  const themes = (entry) => collectionThemes(entry).includes('heights');
  assert.equal(themes({ id: 'BGUTSCH', title: 'Betreuungsangebote im Gutscheinsystem', description: 'Angebote, die nach dem Gesetz in der Höhe von …' }), false);
  assert.equal(themes({ id: 'cop-dem-glo-30', title: 'Copernicus' }), true);
  assert.equal(themes({ id: 'x', title: 'ALOS World 3D', description: 'global DEM at 30 m' }), true);
  assert.equal(themes({ id: 'LDOM50CM', title: 'Digitales Oberflächenmodell', description: 'Digitales Höhenmodell aus LIDAR' }), true);
});
