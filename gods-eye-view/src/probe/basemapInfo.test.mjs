import assert from 'node:assert/strict';
import test from 'node:test';
import { describeBasemap, esriIdentifyUrl, esriImageryRows, googleTileFacts } from './basemapInfo.js';

// Antwort von World_Imagery/MapServer/identify (Layer 0) für Bern, gekürzt.
const ESRI_BERN = {
  results: [
    {
      layerId: 0,
      layerName: 'World Imagery',
      attributes: {
        'DATE (YYYYMMDD)': '20240430',
        'RESOLUTION (M)': '0.1',
        'ACCURACY (M)': '0.15',
        DESCRIPTION: 'SWISSIMAGE 10 cm',
        SOURCE_INFO: 'Switzerland2024',
        SOURCE: '©swisstopo, ©Planet',
        MinMapLevel: '12',
        MaxMapLevel: '19',
        ReleaseName: 'Raster Basemaps 2025.R04',
      },
    },
    { layerId: 1, attributes: { DESCRIPTION: 'TerraColor NextGen' } },
  ],
};

const json = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });

test('Google 3D: Lieferanten und Detailstufe aus der angeklickten Kachel', () => {
  const root = { parent: null, geometricError: 1e7 };
  const mid = { parent: root, geometricError: 5000 };
  const tile = { parent: mid, geometricError: 2.4 };
  const hit = {
    content: { tile },
    primitive: {},
    detail: { model: { _gltfCredits: [{ html: 'Google;Airbus' }, { html: '<span>Landsat / Copernicus</span>' }, { html: 'Google' }] } },
  };
  assert.deepEqual(googleTileFacts(hit), {
    providers: ['Google', 'Airbus', 'Landsat / Copernicus'],
    depth: 2,
    geometricError: 2.4,
  });
  assert.equal(googleTileFacts({ primitive: {} }), null);
});

test('Esri World Imagery: Aufnahmedatum, Auflösung und Genauigkeit am Punkt', () => {
  const url = new URL(esriIdentifyUrl(7.4474, 46.948));
  assert.equal(url.origin + url.pathname, 'https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/identify');
  assert.equal(url.searchParams.get('geometry'), '7.4474,46.948');
  assert.equal(url.searchParams.get('layers'), 'all:0');
  const { rows, summary } = esriImageryRows(ESRI_BERN);
  const values = Object.fromEntries(rows.map((row) => [row.label, row.value]));
  assert.equal(values.Image, 'SWISSIMAGE 10 cm');
  assert.equal(values['Capture date'], '30.04.2024');
  assert.equal(values.Resolution, '0.1 m');
  assert.equal(values['Positional accuracy'], '0.15 m');
  assert.equal(values['Shown at zoom levels'], '12–19');
  assert.equal(summary, 'SWISSIMAGE 10 cm · 2024');
  assert.equal(esriImageryRows({ results: [] }), null);
});

test('Basemap Google 3D: Abschnitt ohne Abfrage, mit Kachel und Link', async () => {
  let calls = 0;
  const section = await describeBasemap({
    basemap: { id: 'photoreal', label: 'Google 3D' },
    point: { lon: 7.4474, lat: 46.948, east: 2600670, north: 1199655 },
    tile: { providers: ['Google', 'Airbus'], depth: 19, geometricError: 2.4 },
    fetchImpl: async () => {
      calls += 1;
      return json({});
    },
  });
  assert.equal(calls, 0);
  assert.equal(section.kind, 'basemap');
  assert.equal(section.title, 'Basemap · Google 3D');
  assert.equal(section.subtitle, 'Google, Airbus');
  const values = Object.fromEntries(section.rows.map((row) => [row.label, row.value]));
  assert.equal(values['Data providers of the clicked tile'], 'Google, Airbus');
  assert.equal(values['Level of detail of the tile'], 'level 19 · geometric error 2.4 m');
  assert.match(section.note, /Google Photorealistic 3D Tiles/);
  assert.ok(section.links.some((link) => link.href.includes('google.com/maps/@?api=1&map_action=map&center=46.948000,7.447400')));
});

test('Basemap swisstopo 3D in der Schweiz: STAC-Kacheln und Geländehöhe', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.includes('swissimage-dop10'))
      return json({ features: [
        { id: 'swissimage-dop10_2021_2600-1199', properties: { datetime: '2021-06-01T00:00:00Z' } },
        { id: 'swissimage-dop10_2024_2600-1199', properties: { datetime: '2024-04-30T00:00:00Z' } },
      ] });
    return json({ features: [{ id: 'swissalti3d_2019_2600-1199', properties: { datetime: '2019-01-01T00:00:00Z' } }] });
  };
  const section = await describeBasemap({
    basemap: { id: 'swisstopo', label: 'swisstopo 3D' },
    point: { lon: 7.4474, lat: 46.948, east: 2600670.4, north: 1199655.2 },
    fetchImpl,
    heightAt: async () => 540.31,
  });
  assert.equal(urls.length, 2);
  const values = Object.fromEntries(section.rows.map((row) => [row.label, row.value]));
  assert.equal(values.SWISSIMAGE, 'swissimage-dop10_2024_2600-1199');
  assert.equal(values.swissALTI3D, 'swissalti3d_2019_2600-1199');
  assert.equal(values['Terrain height swissALTI3D'], '540.3 m');
  assert.equal(section.subtitle, 'SWISSIMAGE 2024');
  assert.ok(section.links.some((link) => link.href.includes('center=2600670,1199655')));
});

test('Basemap Esri und swisstopo ausserhalb der Schweiz: Bildmetadaten; Fehler bleiben ein Hinweis', async () => {
  for (const id of ['esri-imagery', 'swisstopo']) {
    const section = await describeBasemap({
      basemap: { id, label: id },
      point: { lon: 2.35, lat: 48.85, east: null, north: null },
      fetchImpl: async () => json(ESRI_BERN),
    });
    assert.ok(section.rows.some((row) => row.label === 'Capture date'), id);
  }
  const failed = await describeBasemap({
    basemap: { id: 'esri-imagery', label: 'Esri Satellite' },
    point: { lon: 2.35, lat: 48.85, east: null, north: null },
    fetchImpl: async () => json({}, false),
  });
  assert.match(failed.note, /could not be read/);
});

test('Basemap OSM: Verweise auf die Objekte an der Stelle', async () => {
  const section = await describeBasemap({
    basemap: { id: 'osm', label: 'OSM' },
    point: { lon: 8.5, lat: 47.3, east: 2680000, north: 1240000 },
    fetchImpl: async () => json({}),
  });
  assert.ok(section.links.some((link) => link.href === 'https://www.openstreetmap.org/query?lat=47.300000&lon=8.500000'));
});
