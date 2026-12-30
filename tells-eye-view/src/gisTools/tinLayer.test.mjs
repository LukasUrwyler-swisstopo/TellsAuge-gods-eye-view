// TIN als Layer: Klassen, Symbology-Regler, Zeichnen, Bearbeitung einsetzen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTin } from './tin.js';
import { applyEdit, createSampler, rasterizeTin, tinStats } from './tinEdit.js';
import { applyTinControl, aspectClass, classBreaks, classIndex, compileTinStyle, defaultTinStyle, mergeTinStyle, niceInterval, tinControls, tinValues } from './tinStyle.js';
import { createTinPainter } from './tinPainter.js';
import { createAnalysisLayer, newResultGroup } from './analysisLayer.js';

const [E0, N0] = [2_600_000, 1_200_000];
/** 100 × 100 m, Knoten alle 5 m; Höhe z(x, y). */
function tinOf(z = (x, y) => 500 + 0.5 * x + 0.1 * y) {
  const list = [];
  for (let y = 0; y <= 100; y += 5) for (let x = 0; x <= 100; x += 5) list.push([x, y, z(x, y)]);
  const points = { x: Float64Array.from(list, (p) => E0 + p[0]), y: Float64Array.from(list, (p) => N0 + p[1]), z: Float64Array.from(list, (p) => p[2]) };
  return buildTin(points, { maxEdge: 50 }).tin;
}
const sorted = (list) => Float64Array.from(list).sort();

test('Klassengrenzen: natürlich, gleich, Quantil, Intervall, Standardabweichung, von Hand', () => {
  const spec = (method, more = {}) => ({ method, classes: 3, interval: 0, breaks: null, ...more });
  const groups = sorted([1, 1.1, 1.2, 5, 5.1, 5.2, 9, 9.1, 9.2]);
  assert.deepEqual(classBreaks(groups, spec('natural')), [1.2, 5.2, 9.2]);
  assert.deepEqual(classBreaks(sorted([0, 1, 2, 30]), spec('equal')), [10, 20, 30]);
  assert.equal(classBreaks(sorted(Array.from({ length: 99 }, (_, i) => i)), spec('quantile'))[0], 33);
  assert.deepEqual(classBreaks(sorted([3, 27]), spec('defined', { interval: 10 })), [10, 20, 27]);
  // Zu feine Breite: höchstens 32 Klassen.
  assert.ok(classBreaks(sorted([0, 1000]), spec('defined', { interval: 1 })).length <= 32);
  assert.ok(classBreaks(sorted(Array.from({ length: 101 }, (_, i) => i)), spec('stddev')).length >= 4);
  assert.deepEqual(classBreaks(sorted([0, 10]), spec('manual', { breaks: [2, 4] })), [2, 4, 10]);
  assert.deepEqual(classBreaks(sorted([7, 7]), spec('natural')), [7]);
  assert.deepEqual([0, 2, 2.1, 99].map((v) => classIndex([2, 4, 10], v)), [0, 0, 1, 2]);
  assert.equal(niceInterval([400, 900], 25), 20);
});

test('Exposition: Gefällsrichtung im Uhrzeigersinn ab Norden', () => {
  // Steigt nach Norden → das Gefälle zeigt nach Süden.
  assert.equal(aspectClass(0, 1), 5);
  assert.equal(aspectClass(-1, 0), 3);
  assert.equal(aspectClass(0, -1), 1);
  assert.equal(aspectClass(0, 0), 0);
});

test('Regler: Darstellen, Klassen, Farben und Grenzen; Ungültiges ändert nichts', () => {
  const values = tinValues(tinOf());
  let style = defaultTinStyle();
  const set = (param, value) => {
    const next = applyTinControl(style, compileTinStyle(style, values), param, value);
    if (next) style = next;
    return Boolean(next);
  };
  const look = () => compileTinStyle(style, values);
  assert.equal(look().surface.classes.length, 6);
  assert.deepEqual(look().range, [500, 560]);
  assert.ok(set('surface.elevation.classes', '4') && look().surface.classes.length === 4);
  assert.ok(set('surface.elevation.color:1', '#123456') && look().surface.classes[1].color === '#123456');
  assert.ok(set('surface.elevation.break:0', '505'));
  assert.equal(style.surface.elevation.method, 'manual');
  assert.equal(look().surface.uppers[0], 505);
  assert.equal(look().surface.classes[1].color, '#123456');
  assert.ok(set('points.by', 'elevation') && style.points.on);
  assert.ok(set('surface.by', 'aspect') && look().surface.classes.length === 9);
  assert.ok(set('surface.aspect.color:1', '#00ff00') && look().surface.classes[1].color === '#00ff00');
  for (const [param, value] of [['surface.by', 'x'], ['surface.color', 'red'], ['surface.elevation.classes', ''], ['nix.da', 1], ['surface.elevation.ramp', 'x'], ['__proto__.x', 1]]) assert.equal(set(param, value), false, param);
  for (const part of ['points', 'contours', 'edges', 'surface']) assert.ok(tinControls(style, look(), part, []).length >= 4);
  // Gespeichert und wieder gelesen; ältere Stände ergänzt die Vorgabe.
  assert.deepEqual(mergeTinStyle(JSON.parse(JSON.stringify(style))), style);
  assert.equal(mergeTinStyle({ edges: { on: false } }).edges.color, defaultTinStyle().edges.color);
});

/** Kachel, die genau 100 × 100 m zeigt (256 Bildpunkte), Norden oben. */
const SIZE = 256;
const metres = (p) => (p * 100) / SIZE;
const lattice = (() => {
  const step = 8;
  const nodes = SIZE / step + 1;
  const [eastAt, northAt] = [new Float64Array(nodes * nodes), new Float64Array(nodes * nodes)];
  for (let r = 0; r < nodes; r += 1) for (let c = 0; c < nodes; c += 1) [eastAt[r * nodes + c], northAt[r * nodes + c]] = [E0 + metres(c * step + 0.5), N0 + 100 - metres(r * step + 0.5)];
  return { step, nodes, eastAt, northAt };
})();
function fakeContext() {
  const calls = { strokes: [], fills: [], image: null, texts: [], path: [] };
  return {
    calls,
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: (image) => (calls.image = image.data),
    beginPath: () => (calls.path = []),
    moveTo: (x, y) => calls.path.push([x, y]),
    lineTo: (x, y) => calls.path.push([x, y]),
    arc: () => calls.path.push('arc'),
    stroke() {
      calls.strokes.push({ color: this.strokeStyle, points: calls.path });
    },
    fill() {
      calls.fills.push({ color: this.fillStyle, n: calls.path.length / 2 });
    },
    strokeText: () => {},
    fillText: (text, x, y) => calls.texts.push([text, x, y]),
  };
}

test('Zeichnen: Farben nach Höhe, Höhenlinien an der richtigen Stelle, Kanten nach Art, Punkte', () => {
  const plane = tinOf((x) => 500 + x);
  const { data } = applyEdit(plane, { kind: 'line', shapes: [[[E0 + 10, N0 + 52], [E0 + 90, N0 + 52]]], height: { mode: 'surface' } });
  const style = mergeTinStyle({ contours: { on: true, interval: 10, every: 5 }, points: { on: true }, surface: { shade: false, elevation: { method: 'manual', breaks: [550] } } });
  const look = compileTinStyle(style, tinValues(data));
  const painter = createTinPainter(data, look);
  const context = fakeContext();
  painter.paint(context, { size: SIZE, lattice, toPixel: (e, n) => [((e - E0) * SIZE) / 100, ((N0 + 100 - n) * SIZE) / 100] });
  const { image, strokes, fills, texts } = context.calls;
  const at = (px, py) => [...image.slice((py * SIZE + px) * 4, (py * SIZE + px) * 4 + 4)];
  assert.deepEqual(at(20, 100), [...look.surface.rgb[0], 255]);
  assert.deepEqual(at(230, 100), [...look.surface.rgb[1], 255]);
  // Höhenlinie 520 steht bei x = 20 m.
  const lines = painter.contours(SIZE, lattice);
  assert.deepEqual(lines.map(({ level }) => level).filter((v) => v > 500 && v < 600).sort((a, b) => a - b), [510, 520, 530, 540, 550, 560, 570, 580, 590]);
  const line = lines.find(({ level }) => level === 520);
  for (let i = 0; i < line.lines.length; i += 2) assert.ok(Math.abs(metres(line.lines[i]) - 20) < 0.02, String(metres(line.lines[i])));
  assert.deepEqual(lines.filter(({ index }) => index).map(({ level }) => level).filter((v) => v > 500 && v < 600), [550]);
  assert.equal(texts[0][0], '550');
  // Harte Kante bei y = 52 m, Rand rundum.
  const hard = strokes.find(({ color }) => color === style.edges.hard).points;
  assert.ok(hard.length >= 32 && hard.every(([, y]) => Math.abs(y - (48 * SIZE) / 100) < 1e-6));
  assert.ok(strokes.some(({ color, points }) => color === style.edges.rim && points.length === 160));
  assert.equal(fills[0].n, tinStats(data).nodes);
});

test('Layer: TIN mit Höhenraster, Symbology, Bearbeitung ersetzt beide, Export als Polygone', async () => {
  const layer = createAnalysisLayer({ host: () => ({ collection: null, kind: 'none' }) });
  layer.enable();
  const tin = tinOf();
  const grid = { originX: E0, originY: N0 + 100, width: 50, height: 50, res: 2, epsg: 2056 };
  const group = newResultGroup('T');
  const raster = layer.addResult({ kind: 'grid', name: 'R', group, grid: { ...grid, values: rasterizeTin(tin, grid) }, fromTin: true });
  const id = layer.addResult({ kind: 'tin', name: 'T', group, tin, epsg: 2056 });
  layer.updateResult(raster, { visible: false });
  assert.equal(layer.tins().length, 1);
  assert.equal(layer.tins()[0].grid.width, 50);
  const [west, , east] = layer.tins()[0].bbox;
  assert.ok(east > west && west > 7 && east < 8);
  assert.equal(layer.updateResult(id, { symbology: ['surface.by', 'slope'] }), true);
  assert.equal(layer.styles()[0].symbology.surface.by, 'slope');
  const before = layer.lineResults().find((entry) => entry.id === id);
  assert.equal(before.features().length, tinStats(tin).faces);
  // Ebene Wasserfläche auf 505 m.
  const ring = [[E0 + 20, N0 + 20], [E0 + 60, N0 + 20], [E0 + 60, N0 + 60], [E0 + 20, N0 + 60]];
  const { data } = applyEdit(tin, { kind: 'replace', shapes: [[ring]], height: { mode: 'constant', value: 505 } });
  assert.equal(layer.replaceTin(id, { tin: data, grid: { ...grid, values: rasterizeTin(data, grid) }, method: 'm' }), true);
  assert.equal(layer.lineResults().find((entry) => entry.id === id).version, before.version + 1);
  assert.equal(layer.getResultById(raster).grid.values[25 * 50 + 20], 505);
  const [info] = await layer.describeAt({ east: E0 + 40, north: N0 + 40 });
  assert.ok(info.rows.some(({ value }) => value.startsWith('505')));
  assert.equal(await layer.describeAt({ east: E0 + 400, north: N0 + 40 }).then((list) => list.length), 0);
  const file = await layer.getExports().find(({ title }) => title === 'T').files();
  const json = JSON.parse(new TextDecoder().decode(file[0].bytes));
  assert.equal(json.features.length, tinStats(data).faces);
  assert.equal(json.features[0].geometry.coordinates[0].length, 4);
  assert.ok(Math.abs(createSampler(data).at(E0 + 30, N0 + 30) - 505) < 1e-9);
  assert.equal(layer.factsOf(id).box[0], E0);
});
