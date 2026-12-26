// Stichwortsuche der STAC-Suche: Synonyme, Umlaute, Rang.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boxesOverlap, expandQuery, foldText, rankFields } from './stacKeywords.js';

test('Stichworte: Umlaute gefaltet, Synonyme deutsch/englisch', () => {
  assert.equal(foldText('Höhenmodell Gelände'), 'hohenmodell gelande');
  const [height] = expandQuery('Höhenmodell');
  for (const term of ['dem', 'dsm', 'dtm', 'alti3d', 'elevation']) assert.ok(height.alternatives.includes(term), term);
  const [ortho] = expandQuery('orthofoto');
  assert.ok(ortho.alternatives.includes('swissimage'));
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
  const terrain = expandQuery('Terrainmodell');
  assert.ok(rankFields({ title: 'Digitales Terrainmodell LIDAR 50cm' }, terrain) > rankFields({ title: 'Digitales Höhenmodell LIDAR (Rohdaten), Punktwolke' }, terrain));
  assert.equal(boxesOverlap([7, 46, 8, 47], [7.5, 46.5, 9, 48]), true);
  assert.equal(boxesOverlap([7, 46, 8, 47], [170, -45, 175, -40]), false);
});
