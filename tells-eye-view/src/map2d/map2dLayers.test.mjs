// 2D-Karte, Phase 2: Kachelquellen des Globus, Zeichnungen als Vektoren und
// die gerankten Rasterebenen, denen die Karte folgt.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { cesiumTileSource, drawingFeatures, drawingStyle, providerExtent } from './map2dLayers.js';
import {
  addRankedImageryLayer,
  onRankedImageryChange,
  rankedImageryLayers,
  setDrawRankProvider,
} from '../data/swissImageryOrder.js';

test('Kachelquellen von Cesium: nur im Web-Mercator-Raster, mit derselben Kachel', async () => {
  const asked = [];
  const canvas = document.createElement('canvas');
  const provider = {
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    tileWidth: 256,
    minimumLevel: 0,
    maximumLevel: 18,
    rectangle: Cesium.Rectangle.fromDegrees(7.9, 46.3, 8.2, 46.6),
    requestImage: async (x, y, level) => {
      asked.push([x, y, level]);
      return canvas;
    },
  };
  const source = cesiumTileSource(provider);
  assert.ok(source, 'a Web Mercator provider becomes a source');
  assert.equal(cesiumTileSource({ ...provider, tilingScheme: new Cesium.GeographicTilingScheme() }), null);
  assert.equal(cesiumTileSource(null), null);
  const extent = providerExtent(provider, 'EPSG:3857');
  assert.ok(extent[0] > 870000 && extent[2] < 920000, `${extent}`);
});

test('Zeichnungen als Features: Fläche, Linie, Pin; versteckte und fremde weg', () => {
  const marks = [
    { id: 'a', manual: true, type: 'area', color: 'red', name: '', ring: [[8, 46.4], [8.1, 46.4], [8.05, 46.5]] },
    { id: 'l', manual: true, type: 'route', color: 'green', name: 'Weg', path: [{ lon: 8, lat: 46.4 }, { lon: 8.2, lat: 46.45 }] },
    { id: 'p', manual: true, type: 'pin', color: 'cyan', name: 'Gipfel', anchor: { lon: 8.02, lat: 46.5 } },
    { id: 'h', manual: true, type: 'pin', hidden: true, anchor: { lon: 8, lat: 46 } },
    { id: 'v', manual: false, type: 'pin', anchor: { lon: 8, lat: 46 } },
  ];
  const features = drawingFeatures(marks, 'EPSG:3857');
  assert.deepEqual(features.map((feature) => feature.getId()), ['a', 'l', 'p']);
  assert.equal(features[0].getGeometry().getType(), 'Polygon');
  assert.equal(features[1].getGeometry().getType(), 'LineString');
  assert.equal(features[2].getGeometry().getType(), 'Point');
  assert.equal(features[0].get('color'), '#ff6b6b');
  assert.equal(features[2].get('label'), 'Gipfel');
  // Der Pin trägt seinen Namen, die Fläche nur ihre Farbe.
  assert.equal(drawingStyle(features[2]).getText()?.getText(), 'Gipfel');
  assert.equal(drawingStyle(features[0]).getText(), null);
});

test('gerankte Rasterebenen: Liste mit Layer-Id und Meldung bei Änderungen', () => {
  setDrawRankProvider((id) => ({ a: 120, b: 110 })[id] ?? null);
  try {
    const listeners = {};
    const event = (name) => ({ addEventListener: (fn) => (listeners[name] = fn) });
    const layers = [];
    const collection = {
      get length() {
        return layers.length;
      },
      get: (index) => layers[index],
      add: (layer, index = layers.length) => {
        layers.splice(index, 0, layer);
        listeners.layerAdded?.(layer);
      },
      isDestroyed: () => false,
      layerAdded: event('layerAdded'),
      layerRemoved: event('layerRemoved'),
      layerMoved: event('layerMoved'),
      layerShownOrHidden: event('layerShownOrHidden'),
    };
    let changes = 0;
    const off = onRankedImageryChange(() => (changes += 1));
    addRankedImageryLayer(collection, { name: 'b' }, 1, { layerId: 'b' });
    addRankedImageryLayer(collection, { name: 'a' }, 1, { layerId: 'a' });
    addRankedImageryLayer(collection, { name: 'tool' }, 1e6);
    const found = rankedImageryLayers().filter((entry) => ['a', 'b'].includes(entry.layerId));
    assert.deepEqual(found.map((entry) => [entry.layerId, entry.rank]), [['b', 110], ['a', 120]]);
    assert.ok(changes >= 2, 'every added layer is reported');
    off();
  } finally {
    setDrawRankProvider(null);
  }
});
