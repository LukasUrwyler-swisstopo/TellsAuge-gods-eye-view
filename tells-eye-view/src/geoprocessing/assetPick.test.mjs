import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { shallowReactive } from 'vue';
import { initAssetPick, matchHits, pickField } from './assetPick.js';
import { claimPointer, isPointerFree, pointerOwner, releasePointer, resetPointerOwnership } from '../data/inputOwnership.js';
import { createDsmDiffLayer } from './dsmDiffLayer.js';

const POINT = { lon: 7.96, lat: 46.17, east: 2640700, north: 1113300 };
const AT = { x: 100, y: 100 };

function setup({ hits = [], entries = [], options = [], refresh } = {}) {
  resetPointerOwnership();
  let views = null;
  const selected = [];
  const toasts = [];
  const display = shallowReactive({
    dsmDiff: null,
    swipe: null,
    gisTools: { 'zonal-stats': { open: true, busy: false, fields: [{ id: 'source', type: 'select', pick: true, options }, { id: 'area', type: 'select', options: [] }] } },
    act: (...args) => selected.push(args),
  });
  const modules = new Map([
    ['top', { module: { assetsAt: async () => hits } }],
    ['off', { module: { assetsAt: async () => ['kry-aus|dsmRaster'] } }],
    ['plain', { module: {} }],
  ]);
  const pick = initAssetPick({
    viewer: null,
    display,
    dataManager: { layers: modules, isEnabled: (id) => id !== 'off' },
    index: { entries: () => entries },
    layerOrder: () => ['off', 'top', 'plain', 'missing'],
    refresh: (tool) => refresh?.(display, tool),
    publish: (view) => (views = view),
    connect: () => () => {},
    toast: (text) => toasts.push(text),
  });
  return { pick, display, selected, toasts, view: () => views };
}
const later = () => new Promise((resolve) => setTimeout(resolve, 360));

test('Treffer der Karte im Dropdown: genau dieses Asset, sonst dieselbe Befliegung', () => {
  const options = [{ id: 'import:1' }, { id: 'asset:kry-a|dsmRaster' }, { id: 'asset:kry-b|dsmRaster' }];
  assert.deepEqual(matchHits(['kry-b|dop', 'kry-a|dsmRaster', 'import:1', 'kry-x|dop', 'kry-b|hillshade'], options), ['asset:kry-b|dsmRaster', 'asset:kry-a|dsmRaster', 'import:1']);
  // Swipe: das Produkt entscheidet, wenn es zur Wahl steht.
  assert.deepEqual(matchHits(['kry-a|dop'], [{ id: 'kry-a|hillshade' }, { id: 'kry-a|dop' }]), ['kry-a|dop']);
});

test('Ziele: nur gekennzeichnete Felder offener Werkzeuge, DSM-Differenz und Swipe', () => {
  const calls = [];
  const display = {
    act: (...args) => calls.push(args),
    dsmDiff: { open: true, stage: 'busy', assets: [{ id: 'a', label: 'A' }] },
    swipe: { open: true, options: [{ id: 'none', label: '-' }] },
    gisTools: { contours: { open: true, fields: [{ id: 'source', pick: true, options: [{ value: 'x', label: 'X' }] }, { id: 'area', options: [] }] }, hillshade: { open: false } },
  };
  assert.equal(pickField(display, 'contours:area'), null);
  assert.equal(pickField(display, 'hillshade:source'), null);
  assert.equal(pickField(display, 'dsm-diff:resolution'), null);
  assert.equal(pickField(display, 'dsm-diff:aId').busy, true);
  pickField(display, 'dsm-diff:bId').select('a');
  pickField(display, 'swipe:left').select('b');
  pickField(display, 'contours:source').select('x');
  assert.deepEqual(calls, [['setDsmDiff', { bId: 'a' }], ['setSwipe', { left: 'b' }], ['gisToolField', 'contours', 'source', 'x']]);
});

test('Klick wählt das oberste sichtbare Asset, nochmals an dieselbe Stelle das nächste', async () => {
  const options = [{ value: 'asset:kry-a|dsmRaster', label: 'A' }, { value: 'asset:kry-b|dsmRaster', label: 'B' }];
  const { pick, selected, view } = setup({ hits: ['kry-b|dsmRaster', 'kry-a|dsmRaster'], options });
  pick.toggle('zonal-stats:source');
  assert.equal(pointerOwner(), 'asset-pick');
  assert.ok(document.documentElement.classList.contains('gev-asset-picking'));
  await pick.pick(POINT, AT);
  await pick.pick(POINT, AT); // Doppelklick: zählt nicht
  assert.deepEqual(selected.map((call) => call[3]), ['asset:kry-b|dsmRaster']);
  assert.equal(view().message.kind, 'ok');
  await later();
  await pick.pick(POINT, AT);
  await later();
  await pick.pick(POINT, AT);
  await later();
  await pick.pick(POINT, { x: 300, y: 100 });
  assert.deepEqual(selected.map((call) => call[3].slice(6, 11)), ['kry-b', 'kry-a', 'kry-b', 'kry-b']);
  pick.toggle('zonal-stats:source');
  assert.equal(view(), null);
  assert.ok(isPointerFree());
  assert.ok(!document.documentElement.classList.contains('gev-asset-picking'));
  pick.destroy();
});

test('Ohne sichtbare Ebene: Befliegung der Liste, deren Footprint die Stelle enthält; sonst ein Hinweis', async () => {
  const square = (lon) => [[lon, 46.1, lon + 0.1, 46.1, lon + 0.1, 46.2, lon, 46.2, lon, 46.1]];
  const entries = [
    { id: 'kry-fern', pointcloud: 'x', footprint: square(8.5), bbox: [8.5, 46.1, 8.6, 46.2] },
    { id: 'kry-hier', pointcloud: 'y', footprint: square(7.9), bbox: [7.9, 46.1, 8, 46.2] },
  ];
  const { pick, selected, view } = setup({ entries, options: entries.map(({ id }) => ({ value: `${id}|pointcloud`, label: id })) });
  pick.toggle('zonal-stats:source');
  await pick.pick(POINT, AT);
  assert.deepEqual(selected.map((call) => call[3]), ['kry-hier|pointcloud']);
  await later();
  await pick.pick({ ...POINT, lon: 9.5 }, { x: 500, y: 5 });
  assert.equal(selected.length, 1);
  assert.equal(view().message.kind, 'warn');
  pick.destroy();
});

test('Karte verschoben: die Liste wird neu gelesen und dann gewählt', async () => {
  const { pick, selected } = setup({
    hits: ['kry-neu|dsmRaster'],
    refresh: async (display, tool) => {
      const view = display.gisTools[tool];
      display.gisTools = { [tool]: { ...view, fields: [{ ...view.fields[0], options: [{ value: 'asset:kry-neu|dsmRaster', label: 'Neu' }] }] } };
    },
  });
  pick.toggle('zonal-stats:source');
  await pick.pick(POINT, AT);
  assert.deepEqual(selected.map((call) => call[3]), ['asset:kry-neu|dsmRaster']);
  pick.destroy();
});

test('Werkzeug geschlossen: der Zeiger ist sofort frei; belegt ein anderes ihn, kommt ein Hinweis', () => {
  const { pick, display, toasts, view } = setup();
  pick.toggle('zonal-stats:source');
  display.gisTools = { 'zonal-stats': { open: false } };
  assert.ok(isPointerFree());
  assert.equal(view(), null);
  display.swipe = { open: true, options: [] };
  const lease = claimPointer('draw');
  pick.toggle('swipe:left');
  assert.equal(view(), null);
  assert.equal(toasts.length, 1);
  releasePointer(lease);
  pick.destroy();
});

test('DSM-DIFF an der Stelle: sichtbare Ergebnisse mit Daten, jüngstes zuoberst', () => {
  const layer = createDsmDiffLayer({ host: () => null });
  const grid = (value) => ({ originX: 2640000, originY: 1114000, width: 2, height: 2, res: 1000, values: new Float32Array(4).fill(value) });
  const record = { date: '2025', flightId: 'x' };
  for (const value of [1, 2, NaN]) layer.addResult({ grid: grid(value), stats: {}, a: record, b: record });
  assert.deepEqual(layer.assetsAt(POINT), [], 'Layer aus');
  layer.enable();
  assert.deepEqual(layer.assetsAt(POINT), ['diff:dsm-diff-2', 'diff:dsm-diff-1']);
  layer.updateResult('dsm-diff-2', { visible: false });
  assert.deepEqual(layer.assetsAt(POINT), ['diff:dsm-diff-1']);
});

test('Zeichnen beginnt (Clip, Perimeter): die Auswahl in der Karte schaltet sich ab', () => {
  const { pick, view, toasts } = setup({ options: [{ value: 'import:1', label: 'A' }] });
  pick.toggle('zonal-stats:source');
  assert.equal(pointerOwner(), 'asset-pick');
  const lease = claimPointer('stac-search');
  assert.ok(lease, 'das Zeichnen bekommt den Zeiger');
  assert.equal(view(), null, 'Knopf nicht mehr aktiv');
  // Umgekehrt nicht: ein laufendes Zeichnen wird nicht abgebrochen.
  pick.toggle('zonal-stats:source');
  assert.equal(pointerOwner(), 'stac-search');
  assert.equal(toasts.length, 1);
  releasePointer(lease);
  assert.ok(isPointerFree());
  pick.destroy();
});
