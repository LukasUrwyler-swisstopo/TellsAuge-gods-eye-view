// Stichwortsuche der STAC-Suche: Synonyme, Umlaute, Rang.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boxesOverlap, expandQuery, foldText, rankFields } from './stacKeywords.js';

test('Stichworte: Umlaute gefaltet, Synonyme deutsch/englisch', () => {
  assert.equal(foldText('Höhenmodell Gelände'), 'hohenmodell gelande');
  assert.deepEqual(expandQuery('  '), []);
  // Kurze Wörter nur exakt: "ch" zieht keine Synonyme mit "ch…" an.
  assert.deepEqual(expandQuery('ch')[0].alternatives, ['ch']);
});

test('Stichworte: Rang ordnet Collections (Titel vor Id vor Text, alle Wörter zählen)', () => {
  const collections = [
    { id: 'ch.swisstopo.swissimage-dop10', title: 'SWISSIMAGE 10 cm', text: 'Orthophoto mosaic' },
    { id: 'ch.swisstopo.swissalti3d', title: 'swissALTI3D', text: 'Digital elevation model of Switzerland' },
    { id: 'ch.swisstopo.swisssurface3d-raster', title: 'swissSURFACE3D Raster', text: 'Digital surface model' },
    { id: 'ch.bafu.wald', title: 'Waldmischungsgrad', text: 'forest' },
  ];
  const query = expandQuery('Höhenmodell');
  const ranked = collections.filter((entry) => rankFields(entry, query) > 0).sort((a, b) => rankFields(b, query) - rankFields(a, query)).map((entry) => entry.id);
  assert.deepEqual(ranked.slice(0, 2).sort(), ['ch.swisstopo.swissalti3d', 'ch.swisstopo.swisssurface3d-raster']);
  assert.ok(!ranked.includes('ch.bafu.wald'));
  assert.equal(rankFields(collections[0], expandQuery('luftbild')) > 0, true, 'Luftbild findet SWISSIMAGE');
  // Zwei Wörter: der Treffer auf beide liegt vorn.
  const two = expandQuery('sentinel wald');
  assert.ok(rankFields({ title: 'Sentinel-2 forest cover' }, two) > rankFields({ title: 'Sentinel-2 L2A' }, two));
  // Kurze Begriffe nur als ganzes Wort: OnDemand ist kein DEM, dhm25 schon ein DHM.
  assert.equal(rankFields({ title: 'Astraea Earth OnDemand' }, query), 0);
  assert.ok(rankFields({ title: 'DHM25 Höhenmodell' }, expandQuery('dhm')) > 0);
  assert.equal(boxesOverlap([7, 46, 8, 47], [7.5, 46.5, 9, 48]), true);
  assert.equal(boxesOverlap([7, 46, 8, 47], [170, -45, 175, -40]), false);
});

/** Collections, wie sie die Anbieter wirklich nennen (Abruf vom 29.12.2026). */
const REAL = {
  heights: [
    { id: 'ch.swisstopo.swissalti3d', title: 'swissALTI3D' },
    { id: 'digital_surface_model_at_geocubes', title: 'Digital Surface Model (GeoCubes)' },
    { id: 'https://nz-elevation.s3.ap-southeast-2.amazonaws.com/auckland/dsm_1m/2193/collection.json', title: 'Auckland North LiDAR 1m DSM (2016-2018)' },
    { id: 'als1', title: 'ALS 1 Höhenraster Kärnten' },
    { id: 'dgm1', title: 'DGM1 Bayern' },
    { id: 'bdom20', title: 'bDOM20' },
    { id: 'earthdem', title: 'EarthDEM' },
    { id: 'https://portal.opentopography.org/stac/AW3D30/collection.json', title: 'AW3D30' },
    { id: 'cop-dem-glo-30', title: 'Copernicus DEM GLO-30' },
    { id: 'ch.swisstopo.spezialbefliegungen', title: 'Special flights', text: 'DOP DSM Punktwolke' },
  ],
  ortho: [
    { id: 'ch.swisstopo.swissimage-dop10', title: 'SWISSIMAGE 10 cm' },
    { id: 'dop20', title: 'DOP RGBI 20 Niedersachsen' },
    { id: 'orto', title: 'Ortofoto 2024' },
    { id: 'naip', title: 'NAIP: National Agriculture Imagery Program' },
    { id: 'https://nz-imagery.s3.ap-southeast-2.amazonaws.com/west-coast/rgb/2193/collection.json', title: 'West Coast 0.75m SN9641 (1997)' },
    { id: 'oam', title: 'OpenAerialMap (OAM) STAC Catalog' },
  ],
  other: [
    { id: 'lst', title: 'LST DATASET', text: 'raster dataset' },
    { id: 'ch.vbs.denkmaeler', title: 'Inventar der Kriegsdenkmäler', text: 'Inventar aus dem Jahr 2008, auf dem Gebiet der Schweiz' },
    { id: 'pet-month', title: 'Water Surface Evaporation', text: 'land surface model output' },
    { id: 'sentinel-1-rtc', title: 'Sentinel-1 Radiometrically Terrain Corrected', text: 'corrected with the Copernicus DEM', themes: ['eo'] },
    { id: 'landsat-c2', title: 'Landsat 8 orthorectified scenes', themes: ['eo'] },
    { id: 'DOM', title: 'Dominican Republic (DOM)' },
  ],
};
const all = Object.values(REAL).flat();
const find = (word) => {
  const query = expandQuery(word);
  return all.map((entry) => ({ entry, rank: rankFields(entry, query) })).filter(({ rank }) => rank > 0).sort((a, b) => b.rank - a.rank).map(({ entry }) => entry.id);
};

test('Höhenmodelle: jeder Name findet dieselben Collections in derselben Reihenfolge', () => {
  const expected = find('DEM');
  assert.deepEqual([...expected].sort(), REAL.heights.map(({ id }) => id).sort());
  assert.equal(expected[0], 'ch.swisstopo.swissalti3d');
  assert.equal(expected.at(-1), 'ch.swisstopo.spezialbefliegungen', 'nur in der Beschreibung: zuletzt');
  for (const word of ['DSM', 'DOM', 'DTM', 'DGM', 'DHM', 'dgm1', 'Höhenmodell', 'Hoehenmodelle', 'Oberflächenmodell', 'Geländemodell', 'Terrainmodell', 'digitales Geländemodell', 'digital surface model', 'elevation model', 'Geländem'])
    assert.deepEqual(find(word), expected, word);
  // Terra (Satellit) ist nicht der Anfang von Terrainmodell.
  assert.equal(expandQuery('terra')[0].concept, undefined);
});

test('Orthophotos: jeder Name findet dieselben Collections in derselben Reihenfolge', () => {
  const expected = find('DOP');
  assert.deepEqual([...expected].sort(), [...REAL.ortho.map(({ id }) => id), 'ch.swisstopo.spezialbefliegungen'].sort());
  for (const word of ['Orthophoto', 'Orthophotos', 'Orthofoto', 'Orthofotos', 'Luftbild', 'Luftbilder', 'DOP10', 'ortho', 'aerial photos', 'orthoimagery', 'digitale Orthophotos'])
    assert.deepEqual(find(word), expected, word);
});

test('Begriff mit Ort: beide müssen treffen können', () => {
  const query = expandQuery('DGM Kärnten');
  assert.deepEqual(query.map(({ word }) => word), ['heights', 'karnten']);
  assert.ok(rankFields({ title: 'ALS 1 Höhenraster Kärnten' }, query) >= 20);
});
