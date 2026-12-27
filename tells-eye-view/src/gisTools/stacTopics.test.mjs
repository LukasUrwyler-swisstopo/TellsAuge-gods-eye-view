// STAC-Suche: Collections nach Sachthema, darin das Nächste zur Kartenmitte zuerst.
import test from 'node:test';
import assert from 'node:assert/strict';
import { groupByTopic, topicOf } from './stacTopics.js';

test('Sachthema aus dem Titel, nicht aus der Adresse des Katalogs', () => {
  const topic = (title, extra = {}) => topicOf({ id: 'https://geofiles.be.ch/geoportal/pub/stac/de/X/collection.json', title, ...extra }).id;
  assert.equal(topic('Bathymetrie Brienzersee'), 'bathymetry');
  assert.equal(topic('Digitales Höhenmodell LIDAR (Rohdaten), Punktwolke'), 'pointcloud');
  assert.equal(topic('Digitales Terrainmodell LIDAR 50cm (historisiert)'), 'dtm');
  assert.equal(topic('Digitales Höhenmodell swissALTI3D'), 'dtm');
  assert.equal(topic('Digitales Oberflächenmodell LIDAR 50cm (historisiert)'), 'dsm');
  assert.equal(topic('DTM LiDAR Ableitung Exposition, Neigung, Relief 1m'), 'relief');
  assert.equal(topic('Fruchtfolgeflächen des Kantons Bern'), 'agriculture');
  assert.equal(topic('Bauinventar'), 'settlement');
  assert.equal(topic('Xyz'), 'other');
  assert.equal(topic('Xyz', { text: 'Gletscher der Schweiz' }), 'ice');
  assert.equal(topicOf({ id: 'ch.swisstopo.swisssurface3d-raster', title: 'swissSURFACE3D Raster' }).id, 'dsm');
  assert.equal(topicOf({ id: 'ch.swisstopo.swisssurface3d', title: 'swissSURFACE3D' }).id, 'pointcloud');
});

test('Je Thema zuoberst, was am nächsten zur Kartenmitte liegt', () => {
  const entry = (title, box) => ({ entry: { id: title, title, boxes: box ? [box] : [] } });
  const list = [entry('Bathymetrie Bielersee', [7.1, 47, 7.3, 47.2]), entry('Terrainmodell A', [5, 45, 6, 46]), entry('Bathymetrie Brienzersee', [7.8, 46.7, 8.1, 46.8]), entry('Bathymetrie ohne Lage'), entry('Bathymetrie Thunersee', [7.6, 46.6, 7.9, 46.8])];
  const groups = groupByTopic(list, [7.9, 46.4, 8.3, 46.6]);
  assert.deepEqual(groups.map(({ topic }) => topic.id), ['bathymetry', 'dtm']);
  assert.deepEqual(groups[0].list.map((item) => item.entry.title), ['Bathymetrie Brienzersee', 'Bathymetrie Thunersee', 'Bathymetrie Bielersee', 'Bathymetrie ohne Lage']);
});
