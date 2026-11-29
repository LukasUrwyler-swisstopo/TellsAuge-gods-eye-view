import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DIFF_CLASS_BREAKS, createDsmDiffLayer, diffClass, diffColor, diffLegend } from './dsmDiffLayer.js';
import { lv95ToWgs84 } from '../data/lv95.js';

test('DSM-DIFF-Kacheln kommen als Promise (sonst hält Cesium die Darstellung an)', async () => {
  const added = [];
  const collection = {
    get length() {
      return added.length;
    },
    get: (i) => added[i],
    add: (layer) => added.push(layer),
    contains: (layer) => added.includes(layer),
    remove: (layer) => added.splice(added.indexOf(layer), 1),
    isDestroyed: () => false,
  };
  const layer = createDsmDiffLayer({ host: () => ({ collection, kind: 'globe' }) });
  layer.init({ scene: { requestRender() {} }, imageryLayers: collection });
  layer.setResult({
    grid: { originX: 2600000, originY: 1200100, width: 100, height: 100, res: 1, values: new Float32Array(10000).fill(2) },
    stats: { count: 10000, area: 10000, mean: 2, std: 0, min: 2, max: 2, volumeGain: 20000, volumeLoss: 0, volumeNet: 20000, p98: 2 },
    a: { date: '2026-08-13', flightId: 'kry-a', href: 'a.tif' },
    b: { date: '2025-09-18', flightId: 'kry-b', href: 'b.tif' },
  });
  layer.enable();
  assert.equal(added.length, 1, 'the result is shown as one imagery layer');
  const provider = added[0].imageryProvider;
  // Eine Kachel weit ausserhalb des Resultats: leer, aber als Promise.
  const pending = provider.requestImage(0, 0, 0);
  assert.ok(pending instanceof Promise, 'requestImage returns a Promise');
  assert.ok(await pending);
  layer.disable?.();
});

test('Klassen: |Δh| unter 1 m durchsichtig, dann 1, 2, 3, 5, 7, 10, 20, 50 m', () => {
  assert.deepEqual([...DIFF_CLASS_BREAKS], [1, 2, 3, 5, 7, 10, 20, 50]);
  assert.equal(diffColor(0), null);
  assert.equal(diffColor(0.99), null);
  assert.equal(diffColor(-0.99), null);
  assert.equal(diffColor(Number.NaN), null, 'NoData stays transparent');
  const cases = [
    [1, 0], [1.99, 0], [2, 1], [2.5, 1], [3, 2], [4.9, 2], [5, 3], [7, 4], [9.9, 4], [10, 5], [19, 5], [20, 6], [49.9, 6], [50, 7], [400, 7],
  ];
  for (const [value, k] of cases) {
    assert.equal(diffClass(value), k, `+${value} m`);
    assert.equal(diffClass(-value), k, `-${value} m`);
  }
});

test('Farben: rot für tiefer, grün für höher, dunkler mit grösserem |Δh|', () => {
  for (const value of [1, 2, 3, 5, 7, 10, 20, 50]) {
    const [r1, g1] = diffColor(-value);
    const [r2, g2] = diffColor(value);
    assert.ok(r1 > g1, `-${value} m is red`);
    assert.ok(g2 > r2, `+${value} m is green`);
  }
  const brightness = (value) => diffColor(value).reduce((sum, c) => sum + c, 0);
  for (let k = 1; k < DIFF_CLASS_BREAKS.length; k += 1) {
    assert.ok(brightness(-DIFF_CLASS_BREAKS[k]) < brightness(-DIFF_CLASS_BREAKS[k - 1]));
    assert.ok(brightness(DIFF_CLASS_BREAKS[k]) < brightness(DIFF_CLASS_BREAKS[k - 1]));
  }
});

test('Legende: von dunkelrot über durchsichtig bis dunkelgrün', () => {
  const legend = diffLegend();
  assert.equal(legend.length, 17);
  assert.equal(legend[0].label, '≤ −50 m');
  assert.equal(legend[7].label, '−2…−1 m');
  assert.equal(legend[8].color, 'transparent');
  assert.equal(legend[9].label, '+1…+2 m');
  assert.equal(legend[16].label, '≥ +50 m');
});

test('Kacheln: Zellen unter ±1 m bleiben durchsichtig, ab 1 m farbig', async () => {
  const tileOf = (east, north, z) => {
    const [lon, lat] = lv95ToWgs84(east, north);
    const rad = (lat * Math.PI) / 180;
    const n = 2 ** z;
    return [Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n)];
  };
  const providerFor = (fill) => {
    const added = [];
    const collection = {
      get length() {
        return added.length;
      },
      get: (i) => added[i],
      add: (layer) => added.push(layer),
      contains: (layer) => added.includes(layer),
      remove: (layer) => added.splice(added.indexOf(layer), 1),
      isDestroyed: () => false,
    };
    const layer = createDsmDiffLayer({ host: () => ({ collection, kind: 'globe' }) });
    layer.init({ scene: { requestRender() {} }, imageryLayers: collection });
    layer.setResult({
      grid: { originX: 2600000, originY: 1200100, width: 100, height: 100, res: 1, values: new Float32Array(10000).fill(fill) },
      stats: { count: 10000, area: 10000, mean: fill, std: 0, min: fill, max: fill, volumeGain: 0, volumeLoss: 0, volumeNet: 0, p98: Math.abs(fill) },
      a: { date: '2026-08-13', flightId: 'kry-a', href: 'a.tif' },
      b: { date: '2025-09-18', flightId: 'kry-b', href: 'b.tif' },
    });
    layer.enable();
    assert.equal(layer.getRowControls().legend.length, 17);
    return added[0].imageryProvider;
  };
  const [x, y] = tileOf(2600050, 1200050, 18);
  const quiet = providerFor(0.5);
  const empty = await quiet.requestImage(0, 0, 0);
  assert.equal(await quiet.requestImage(x, y, 18), empty, '0.5 m: nothing painted');
  // Der Test-DOM hat keinen 2D-Canvas: gemalte Pixel hier mitschreiben.
  const original = document.createElement.bind(document);
  let painted = null;
  document.createElement = (tag) =>
    tag === 'canvas'
      ? {
          width: 0,
          height: 0,
          getContext: () => ({
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
            putImageData: (image) => (painted = image.data),
          }),
        }
      : original(tag);
  try {
    const loud = providerFor(-1.5);
    const empty = await loud.requestImage(0, 0, 0);
    assert.notEqual(await loud.requestImage(x, y, 18), empty, '-1.5 m: painted');
    const opaque = [];
    for (let i = 0; i < painted.length; i += 4) if (painted[i + 3]) opaque.push([painted[i], painted[i + 1], painted[i + 2]]);
    assert.ok(opaque.length > 0);
    assert.deepEqual(opaque[0], diffColor(-1.5), 'class 1–2 m, red');
  } finally {
    document.createElement = original;
  }
});

test('Mehrere DSM-DIFF-Ergebnisse: je Name, Auge, Transparenz und Papierkorb', () => {
  const added = [];
  const collection = {
    get length() {
      return added.length;
    },
    get: (i) => added[i],
    add: (layer) => added.push(layer),
    contains: (layer) => added.includes(layer),
    remove: (layer) => added.splice(added.indexOf(layer), 1),
    isDestroyed: () => false,
  };
  const layer = createDsmDiffLayer({ host: () => ({ collection, kind: 'globe' }) });
  layer.init({ scene: { requestRender() {} }, imageryLayers: collection });
  const result = (date) => ({
    grid: { originX: 2600000, originY: 1200100, width: 10, height: 10, res: 1, values: new Float32Array(100).fill(3) },
    stats: { count: 100, area: 100, mean: 3, std: 0, min: 3, max: 3, volumeGain: 300, volumeLoss: 0, volumeNet: 300, p98: 3 },
    a: { date, flightId: `kry-${date}`, href: 'a.tif' },
    b: { date: '2020-08-01', flightId: 'kry-b', href: 'b.tif' },
  });
  let changes = 0;
  layer.subscribe(() => (changes += 1));
  const first = layer.addResult(result('2024-08-01'), { name: 'Aletsch 2024', opacity: 0.5 });
  const second = layer.addResult(result('2025-08-01'), { name: 'Aletsch 2025' });
  layer.enable();
  assert.equal(added.length, 2, 'one imagery layer per result');
  assert.equal(added[0].alpha, 0.5);
  assert.deepEqual(layer.getResults().map((entry) => entry.name), ['Aletsch 2024', 'Aletsch 2025']);

  // Contents Pane: Unterzeilen, das jüngste zuoberst, Transparenz in %.
  const controls = layer.getRowControls();
  assert.deepEqual(controls.sublayers.map((sub) => sub.name), ['Aletsch 2025', 'Aletsch 2024']);
  assert.equal(controls.sublayers[1].slider.value, 50);
  assert.equal(controls.legend.length, 17);
  controls.sublayers[1].onTransparency(80);
  assert.ok(Math.abs(added[0].alpha - 0.2) < 1e-9, 'transparency 80 % = opacity 0.2');
  controls.sublayers[0].onToggle();
  assert.equal(added.length, 1, 'hidden result leaves the globe');
  assert.equal(layer.getResults()[1].visible, false);

  // Parameter (Map-Viewer): je Ergebnis sichtbar und Deckkraft.
  const params = layer.getParams();
  assert.equal(params.results[second].visible, false);
  layer.setParams({ results: { [second]: { visible: true, opacity: 0.9 } } });
  assert.equal(added.length, 2);

  // Papierkorb und Export je Ergebnis.
  assert.equal(layer.getExports().length, 2);
  assert.equal(layer.getExports()[0].file, 'Aletsch_2024.tif');
  layer.removeResult(first);
  assert.deepEqual(layer.getResults().map((entry) => entry.name), ['Aletsch 2025']);
  assert.equal(added.length, 1);
  assert.ok(changes >= 5, 'the tool hears every change');
  layer.destroy();
});
