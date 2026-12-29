import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LAYER_SOURCE_KEYS,
  cctvCredit,
  creditParts,
  layerOfEntityId,
  layerSources,
  objectLinks,
  propertyRows,
} from './layerSources.js';
import { DATA_CREDITS } from '../data/dataCredits.js';
import { describeBikeshareSource } from '../layers/bikeshare/describe.js';

const PANEL_LAYERS = [
  'satellites', 'flights', 'military', 'local-adsb', 'ais-live-vessels', 'traffic',
  'transit', 'bikeshare', 'cctv', 'recent-imagery', 'street-level', 'alpr-cameras',
  'military-installations', 'drone-airspace', 'local-datacenters',
  'telegeography-submarine-cables', 'local-dams', 'sea-marks', 'ski-pistes',
  'rocket-launches', 'earthquakes', 'local-firms', 'fire-perimeters',
  'gnss-integrity', 's2-ghostmaps', 'wildlife-sightings', 'air-quality', 'wind',
  'weather-radar', 'weather-satellite', 'weather-lightning', 'weather-cyclones',
  'directions', 'osm-places', 'radio', 'ch-swissimage', 'ch-landeskarte',
  'ch-swissalti3d-relief', 'ch-swisssurface3d-relief', 'ch-swissalti3d-raster', 'ch-swisssurface3d-raster', 'ch-meteoswiss-radar',
  'ch-glamos-dsm', 'ch-glamos-dsm-raster', 'ch-glamos-pointcloud', 'ch-glamos-dop', 'ch-rm-dsm', 'ch-rm-dsm-raster',
  'ch-rm-pointcloud', 'ch-rm-dop',
];

test('jeder Layer des Contents Pane hat eine Quellenangabe', () => {
  for (const id of PANEL_LAYERS) {
    const { texts } = layerSources(id);
    assert.ok(texts.length && texts.every(Boolean), `keine Quelle: ${id}`);
  }
  // Ausser CCTV (je Kamera) hat jeder einen Link auf Daten oder Anbieter.
  for (const id of PANEL_LAYERS.filter((layer) => layer !== 'cctv'))
    assert.ok(layerSources(id).links.length, `kein Link: ${id}`);
});

test('die Quellenschlüssel gibt es alle in den Quellenangaben der App', () => {
  const known = new Set([...DATA_CREDITS.map((credit) => credit.key), 'openstreetmap', 'acartia', 'tomtom', 'osm-places']);
  for (const [layer, keys] of Object.entries(LAYER_SOURCE_KEYS))
    for (const key of keys) assert.ok(known.has(key), `${layer}: ${key}`);
});

test('Quellenangaben werden zu Text und Links', () => {
  const parts = creditParts('Daten: <a href="https://example.org/x" target="_blank">Beispiel &amp; Co</a> (CC BY)');
  assert.equal(parts.text, 'Daten: Beispiel & Co (CC BY)');
  assert.deepEqual(parts.links, [{ label: 'Beispiel & Co', href: 'https://example.org/x' }]);
});

test('angeklickte Objekte: Layer aus der Kennung, Links auf ihre Daten', () => {
  assert.equal(layerOfEntityId('earthquake:us7000abcd'), 'earthquakes');
  assert.equal(layerOfEntityId('launch:1234'), 'rocket-launches');
  assert.equal(layerOfEntityId('etwas'), null);
  assert.match(objectLinks('flights', '4b1803')[0].href, /opensky-network\.org\/api\/states\/all\?icao24=4b1803$/);
  assert.match(objectLinks('military', 'AE1234')[0].href, /api\.adsb\.lol\/v2\/hex\/ae1234$/);
  assert.match(objectLinks('satellites', '25544')[0].href, /CATNR=25544/);
  assert.match(
    objectLinks('earthquakes', 'earthquake:us7000abcd', { usgsId: 'us7000abcd' })[0].href,
    /eventpage\/us7000abcd$/,
  );
  assert.deepEqual(objectLinks('earthquakes', 'earthquake:event-3', {}), []);
  assert.match(objectLinks('alpr-cameras', 'alpr:123')[0].href, /openstreetmap\.org\/node\/123$/);
  assert.match(cctvCredit('austin-open-data').links[0].href, /austintexas/);
  assert.ok(cctvCredit('eismoinfo-public').text.includes('Lithuania'));
});

test('Objekt-Attribute: bekannte lesbar, übrige unverändert', () => {
  const rows = propertyRows('earthquakes', {
    usgsId: 'ak1',
    mag: 2.46,
    place: 'Alaska',
    time: Date.UTC(2026, 10, 12, 8, 5),
    depth: 103.42,
    extra: 'x',
  });
  assert.deepEqual(rows, [
    ['Magnitude', '2.5'],
    ['Place', 'Alaska'],
    ['Time (UTC)', '12.11.2026 08:05 UTC'],
    ['Depth', '103.4 km'],
    ['USGS event ID', 'ak1'],
    ['extra', 'x'],
  ]);
  assert.deepEqual(propertyRows('flights', { a: 1 }), [['a', '1']]);
});

test('Bikesharing nennt die Feeds der geladenen Städte', () => {
  const source = describeBikeshareSource({ _activeCityIds: new Set(['austin-capmetro', 'gibt-es-nicht']) });
  assert.equal(source.links.length, 1);
  assert.match(source.links[0].label, /Austin, TX \(CapMetro\)/);
  assert.match(source.links[0].href, /austin\.publicbikesystem\.net/);
  assert.equal(describeBikeshareSource({ _activeCityIds: new Set() }), null);
});
