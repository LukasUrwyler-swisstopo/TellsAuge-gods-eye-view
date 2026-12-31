import test from 'node:test';
import assert from 'node:assert/strict';
import { DRAW_CLIP, clipField, createClipAreas, nextPolygonName, takeClip } from './clipAreas.js';
import { initPerimeterName } from './perimeterName.js';
import { defaultEnvironment, environmentArea } from './environment.js';
import { loadSourceGrid } from './rasterSources.js';

const square = [[8, 46.4], [8.01, 46.4], [8.01, 46.41], [8, 46.41]];
const view = [{ value: 'view', label: 'Karte' }];

function setup() {
  const calls = { sketch: null, shown: null, active: false, marks: [], prompt: null, actions: null };
  const board = {
    list: () => calls.marks,
    putManual: ({ id, name, geometry, style }) => calls.marks.push({ id, manual: true, type: 'area', name, ring: geometry.coordinates[0], symbol: style }),
  };
  const names = initPerimeterName({ publish: (view) => (calls.prompt = view), connect: (actions) => ((calls.actions = actions), () => {}) });
  let ids = 0;
  const areas = createClipAreas({
    base: { list: () => [{ id: 'l|1', manual: true, type: 'area', name: 'Gemeinden · Fiesch', ring: square }, ...calls.marks], onChange: () => () => {} },
    board,
    newId: () => `feature-${(ids += 1)}`,
    askName: names.ask,
    sketchArea: (options) => {
      calls.sketch = options;
      return { cancel: () => options.onCancel() };
    },
    showPerimeter: (area) => (calls.shown = area),
    onSketch: (active) => (calls.active = active),
  });
  return { areas, calls };
}

test('Clipping: Polygone des Contents Pane und "zeichnen" (hervorgehoben) zur Wahl', () => {
  const { areas, calls } = setup();
  const field = clipField(areas, { owner: 'contours', value: 'view', base: view });
  assert.deepEqual(field.options.map((option) => option.value), ['view', DRAW_CLIP, 'l|1']);
  assert.equal(field.options[1].strong, true);
  assert.equal(field.value, 'view');
  assert.equal(calls.shown, null);
  // Gewählt: Umriss in der Karte; beim Schliessen wieder weg.
  assert.equal(clipField(areas, { owner: 'contours', value: 'l|1', base: view }).value, 'l|1');
  assert.equal(calls.shown.ring.length, 4);
  assert.equal(calls.shown.brief, true, 'nur kurz: danach gilt die Symbologie des Layers');
  areas.release('contours');
  assert.equal(calls.shown, null);
  // Gelöschtes Polygon: zurück auf die Grundoption.
  assert.equal(clipField(areas, { owner: 'contours', value: 'weg', base: view }).value, 'view');
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('Perimeter zeichnen: benennen, danach eine Zeichnung und in allen Werkzeugen wählbar', async () => {
  const { areas, calls } = setup();
  let value = 'view';
  let presented = 0;
  const pick = () => takeClip(areas, 'contours', DRAW_CLIP, (next) => (value = next), () => (presented += 1));
  pick();
  assert.equal(calls.active, true);
  assert.equal(clipField(areas, { owner: 'contours', value, base: view }).value, DRAW_CLIP);
  assert.equal(clipField(areas, { owner: 'pc-dsm', value: 'view', base: view }).value, 'view');
  calls.sketch.onDone(square);
  assert.equal(calls.active, false);
  assert.equal(calls.prompt.suggestion, 'Polygon 1');
  assert.equal(calls.shown.ring.length, 4, 'umrandet, bis er benannt ist');
  assert.equal(value, 'view');
  calls.actions.namePerimeter('  Blatten Süd ');
  await settle();
  assert.equal(calls.prompt, null);
  assert.equal(value, 'feature-1');
  assert.ok(presented > 0);
  assert.equal(calls.marks[0].name, 'Blatten Süd');
  assert.equal(calls.marks[0].symbol.fillPattern, 'none');
  assert.equal(clipField(areas, { owner: 'pc-dsm', value: 'view', base: view }).options.at(-1).label, 'Blatten Süd');
  // Ohne Namen gilt der Vorschlag mit der nächsten Nummer.
  pick();
  calls.sketch.onDone(square);
  assert.equal(calls.prompt.suggestion, 'Polygon 2');
  calls.actions.namePerimeter('');
  await settle();
  assert.equal(calls.marks[1].name, 'Polygon 2');
  // Abgebrochen: die bisherige Wahl bleibt.
  pick();
  areas.release('contours');
  assert.equal(calls.active, false);
  assert.equal(value, 'feature-2');
  // Umgeformt: der Umriss folgt.
  clipField(areas, { owner: 'contours', value, base: view });
  const before = calls.shown.ring[0];
  calls.marks[1].ring = square.map(([lon, lat]) => [lon + 1, lat]);
  clipField(areas, { owner: 'contours', value, base: view });
  assert.notDeepEqual(calls.shown.ring[0], before);
});

test('Vorschlag für den Namen: die nächste freie Nummer', () => {
  const area = (name) => ({ manual: true, type: 'area', name });
  assert.equal(nextPolygonName([]), 'Polygon 1');
  assert.equal(nextPolygonName([area('Polygon 4'), area('Blatten')]), 'Polygon 5');
  assert.equal(nextPolygonName([area(null), area('Blatten'), { manual: true, type: 'route', name: 'Polygon 9' }]), 'Polygon 3');
});

test('ein gewähltes Polygon schneidet zu, nicht sein Rechteck', async () => {
  const triangle = [[8, 46.4], [8.01, 46.4], [8, 46.41]];
  const ctx = { annotations: { list: () => [{ id: 'p', manual: true, type: 'area', name: 'P', ring: triangle }] }, area: () => null };
  const area = await environmentArea(ctx, 'p', defaultEnvironment());
  assert.ok(area.maskRing);
  const [e0, n0, e1, n1] = area.bbox;
  const res = 10;
  const grid = { originX: Math.floor(e0), originY: Math.ceil(n1), width: Math.ceil((e1 - e0) / res), height: Math.ceil((n1 - n0) / res), res, epsg: 2056 };
  const cut = await loadSourceGrid(ctx, { kind: 'grid', grid: { ...grid, values: new Float32Array(grid.width * grid.height).fill(5) } }, area, { grid });
  const share = cut.values.filter((v) => v === 5).length / cut.values.length;
  assert.ok(share > 0.45 && share < 0.55, `Anteil ${share}`);
});
