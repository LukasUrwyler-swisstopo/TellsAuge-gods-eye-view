// 3D-Splatting, 3D-Kantenmodell und 3D-BRep: Rechenkerne, Werkzeuge, Draufsicht, Export.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSplats, checkSplats } from './splatModel.js';
import { createSplatTool } from './splatTool.js';
import { createWireTool } from './wireTool.js';
import { createBrepTool } from './brepTool.js';
import { FACE_KINDS, checkBrep, ringsOf } from './brepModel.js';
import { createTinSession } from './tinSession.js';
import { buildTin } from './tin.js';
import { BORDER, checkWire, edgesOfTin, sharpEdges } from './wireModel.js';
import { createAnalysisLayer } from './analysisLayer.js';
import { sceneControls } from './sceneStyle.js';
import { SCENE_KINDS } from './sceneKinds.js';
import { brepCityJson, brepFiles, brepObj, brepTable } from './brepLayer.js';
import { localPositions, placeModel, splatTile } from './splatLayer.js';
import { crsSync } from '../data/crsRegistry.js';
import { LV95_FRAME } from '../data/cloudFrame.js';
import { lv95ToWgs84 } from '../data/lv95.js';
import { pointInRing } from './zonal.js';

const [E0, N0] = [2_628_000, 1_141_000];
const toLonLat = ([x, y]) => lv95ToWgs84(x, y).slice(0, 2);
const RING = [[E0 + 50, N0 + 50], [E0 + 150, N0 + 50], [E0 + 100, N0 + 150]];

/** Haus mit Satteldach (First bei x = 101) auf ebenem Boden, Punkte alle 2 m, dazu ein Rauschpunkt. */
function house() {
  const list = [];
  for (let x = 1; x < 200; x += 2)
    for (let y = 1; y < 200; y += 2) {
      const roof = Math.abs(x - 101) < 20 && Math.abs(y - 100) < 20;
      list.push([E0 + x, N0 + y, 1500 + (roof ? 30 - Math.abs(x - 101) : 0), roof ? 6 : 2, [x % 256, y % 256, 80]]);
    }
  list.push([E0 + 100, N0 + 100, 9000, 7, [0, 0, 0]]);
  return list;
}

function setup(create, options = {}) {
  const views = {};
  const results = [];
  const calls = { read: [], header: 0 };
  const corner = [toLonLat([E0, N0]), toLonLat([E0 + 200, N0 + 200])];
  const ctx = {
    annotations: { list: () => [{ id: 'a1', manual: true, type: 'area', name: 'Dreieck', ring: RING.map(toLonLat) }] },
    index: { ensure: async () => {}, entries: () => [] },
    imports: { list: () => [{ id: 'i1', kind: 'copc', name: 'Wolke.copc.laz' }, { id: 'i2', kind: 'copc', name: 'Weit weg' }], sourceOf: (id) => ({ url: id, bbox: id === 'i1' ? corner.flat() : [20, 20, 20.1, 20.1] }) },
    area: () => ({ lv95: [E0, N0, E0 + 200, N0 + 200], wgs84: corner.flat() }),
    publish: (id, view) => (views[id] = view),
    addAnalysisResult: (entry) => results.push(entry),
  };
  const session = createTinSession();
  const createWorker = () => {
    const worker = {
      terminate() {},
      postMessage({ task, payload }) {
        try {
          worker.onmessage({ data: { type: 'done', result: task === 'splats' ? buildSplats(payload.points, payload.options) : session.run(task, payload) } });
        } catch (error) {
          worker.onmessage({ data: { type: 'error', code: error.code, message: error.message } });
        }
      },
    };
    return worker;
  };
  const read = async (_href, bbox, { onPoints, ...rest }) => {
    calls.read.push({ bbox, ...rest });
    const list = house().filter(([x, y]) => x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3]);
    const column = (k) => Float64Array.from(list, (p) => p[k]);
    onPoints(column(0), column(1), column(2), column(3), list.length, options.rgb ? Uint8Array.from(list.flatMap((p) => p[4])) : null);
    return { points: list.length, depth: 3 };
  };
  const tool = create(ctx, { createWorker, read, readHeader: async () => ((calls.header += 1), { min: [E0, N0, 1500], max: [E0 + 200, N0 + 200, 1600] }), ...options.extra });
  return { ctx, tool, results, calls, view: () => views[tool.id], field: (id) => views[tool.id].fields.find((entry) => entry.id === id) };
}

test('Splats: Grösse und Ausrichtung aus den Nachbarn (Ebene, Abgleich mit roher Suche)', () => {
  const n = 3000;
  let seed = 7;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const [x, y, z] = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  for (let i = 0; i < n; i += 1) [x[i], y[i]] = [E0 + random() * 100, N0 + random() * 100];
  for (let i = 0; i < n; i += 1) z[i] = 500 + (x[i] - E0); // 45° nach Osten geneigt
  const k = 8;
  const splats = checkSplats(buildSplats({ x, y, z, rgb: null, cls: new Uint8Array(n) }, { neighbours: k }));
  assert.equal(splats.count, n);
  // Mittlerer Abstand (Median) wie bei der Suche über alle Punkte.
  const near = Array.from({ length: n }, (_, i) => {
    let best = Infinity;
    for (let j = 0; j < n; j += 1) if (j !== i) best = Math.min(best, Math.hypot(x[i] - x[j], y[i] - y[j], z[i] - z[j]));
    return best;
  }).sort((a, b) => a - b);
  assert.ok(splats.spacing > 0.5 * near[n >> 1] && splats.spacing < 4 * near[n >> 1], `${splats.spacing} ${near[n >> 1]}`);
  // Die dritte Achse jeder Scheibe steht senkrecht auf der Ebene.
  let good = 0;
  for (let i = 0; i < n; i += 1) {
    const [a, b, c, d] = [0, 1, 2, 3].map((s) => splats.turn[i * 4 + s] / 32767);
    const normal = [2 * (a * c + b * d), 2 * (b * c - a * d), 1 - 2 * (a * a + b * b)];
    if (Math.abs(Math.abs(normal[0] * -Math.SQRT1_2 + normal[2] * Math.SQRT1_2) - 1) < 1e-3) good += 1;
  }
  assert.ok(good > 0.99 * n, `${good} von ${n}`);
});

test('Lage auf dem Globus: Positionen der Splats stimmen auf den Millimeter', () => {
  const pos = new Float32Array([-90, -80, -10, 90, 80, 25, 3, 4, 5]);
  const model = { origin: [E0, N0, 1500], pos, boxes: new Float32Array([-90, -80, -10, 90, 80, 25]) };
  const place = placeModel(model, LV95_FRAME);
  const local = localPositions(model, place);
  const m = place.matrix;
  for (let i = 0; i < 3; i += 1) {
    const [a, b, c] = local.subarray(i * 3, i * 3 + 3);
    const world = [0, 1, 2].map((r) => m[r] * a + m[4 + r] * b + m[8 + r] * c + m[12 + r]);
    const [lon, lat, h] = LV95_FRAME.toWgs84(E0 + pos[i * 3], N0 + pos[i * 3 + 1], 1500 + pos[i * 3 + 2]);
    const [p, l] = [(lat * Math.PI) / 180, (lon * Math.PI) / 180];
    const N = 6378137 / Math.sqrt(1 - 0.0066943799901413165 * Math.sin(p) ** 2);
    const wanted = [(N + h) * Math.cos(p) * Math.cos(l), (N + h) * Math.cos(p) * Math.sin(l), (N * (1 - 0.0066943799901413165) + h) * Math.sin(p)];
    assert.ok(Math.hypot(...world.map((v, r) => v - wanted[r])) < 0.002, JSON.stringify({ world, wanted }));
  }
});

test('Kantenmodell: jede Kante einmal, Knick und Rand', () => {
  const list = house().filter((p) => p[3] !== 7);
  const { tin } = buildTin({ x: Float64Array.from(list, (p) => p[0]), y: Float64Array.from(list, (p) => p[1]), z: Float64Array.from(list, (p) => p[2]) }, {});
  const model = checkWire(edgesOfTin(tin));
  const key = new Set();
  for (let e = 0; e < model.bend.length; e += 1) key.add([model.ends[e * 2], model.ends[e * 2 + 1]].sort((a, b) => a - b).join());
  assert.equal(key.size, model.bend.length);
  // Euler: Kanten = Knoten + Flächen − 1.
  const faces = tin.inside.reduce((sum, value) => sum + value, 0);
  assert.equal(model.bend.length, model.pos.length / 3 + faces - 1);
  assert.equal(sharpEdges(model, 0), model.bend.length);
  // Der First knickt 90° (zwei Seiten zu 45°); nur wenige Kanten sind scharf.
  const sharp = sharpEdges(model, 60);
  const border = sharpEdges(model, BORDER);
  assert.ok(border > 0 && sharp > border && sharp < 0.1 * model.bend.length, `${border} ${sharp}`);
  const ridge = Array.from({ length: sharp }, (_, e) => [0, 1].map((s) => model.pos[model.ends[e * 2 + s] * 3 + 2] + model.origin[2])).filter(([a, b]) => a > 1528 && b > 1528);
  assert.ok(ridge.length >= 10, String(ridge.length));
  assert.throws(() => checkWire({ ...model, ends: model.ends.map(() => 1e9) }));
});

test('3D-Splatting: Layerauswahl, Perimeter, RGB, Einstellungen, Draufsicht und PLY', async () => {
  const { tool, results, calls, view, field } = setup(createSplatTool, { rgb: true });
  tool.open();
  await tool.refresh();
  // Nur Punktwolken, die den Kartenausschnitt schneiden.
  assert.deepEqual(field('cloud').options.map((option) => option.value), ['import:i1']);
  assert.deepEqual(field('area').options.slice(0, 2).map((option) => option.value), ['view', 'full']);
  assert.ok(field('area').options.some((option) => option.value === 'a1'));
  tool.field('area', 'a1');
  tool.field('style:size', 120);
  tool.field('style:relief', 60);
  tool.field('outliers', false);
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  const [entry] = results;
  assert.deepEqual([entry.kind, entry.epsg, entry.symbology.colors, entry.symbology.size, entry.symbology.relief], ['splat', 2056, 'photo', 1.2, 0.6]);
  assert.equal(calls.read[0].color, true);
  // Streng am Polygon zugeschnitten, ohne Rauschen.
  const { model } = entry;
  for (let i = 0; i < model.count; i += 1) assert.ok(pointInRing(model.pos[i * 3] + model.origin[0], model.pos[i * 3 + 1] + model.origin[1], RING));
  assert.ok(!model.cls.includes(7) && model.count > 1000);

  const full = { visible: true, opacity: 1, invert: false, ...entry, symbology: SCENE_KINDS.splat.style(null, entry.symbology) };
  const crs = crsSync(2056);
  const [lon, lat] = toLonLat([E0 + 100, N0 + 80]);
  const level = 17;
  const tile = [((lon + 180) / 360) * 2 ** level, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** level].map(Math.floor);
  const rgba = splatTile(full, crs.forward, ...tile, level, 256);
  assert.ok(rgba && rgba.some((value, i) => i % 4 === 3 && value > 0));
  assert.equal(splatTile(full, crs.forward, 0, 0, level, 256), null);

  const files = await SCENE_KINDS.splat.exportOf({ ...full, name: 'Haus' }, crs, async () => ({})).files('haus');
  assert.deepEqual(files.map((file) => file.name), ['haus.ply', 'haus.qmd']);
  const head = new TextDecoder().decode(files[0].bytes.subarray(0, 60));
  assert.match(head, /^ply\nformat binary_little_endian 1\.0\n/);
});

test('3D-Splatting: höchstens so viele Scheiben wie gewählt; ohne RGB aus dem Bild, sonst nach Höhe', async () => {
  const image = { extra: { fromSwissimage: async (model) => ({ rgb: new Uint8Array(model.count * 4).fill(200), share: 1 }) } };
  const first = setup(createSplatTool, image);
  first.tool.open();
  await first.tool.refresh();
  await first.tool.action('compute');
  assert.equal(first.view().message.kind, 'ok', first.view().message.text);
  assert.deepEqual([first.results[0].symbology.colors, first.results[0].credit], ['photo', '© swisstopo']);

  const second = setup(createSplatTool, { extra: { fromSwissimage: async () => { throw new Error('offline'); } } });
  second.tool.open();
  await second.tool.refresh();
  await second.tool.action('compute');
  assert.equal(second.results[0].symbology.colors, 'height');
  second.tool.field('colors', 'rgb');
  await second.tool.action('compute');
  assert.equal(second.view().message.kind, 'error');
});

test('3D-Kantenmodell: ganze Punktwolke, Polygon, Knick, Export als Linien', async () => {
  const { tool, results, calls, view, field } = setup(createWireTool);
  tool.open();
  await tool.refresh();
  tool.field('area', 'full');
  tool.field('spacing', '2');
  tool.field('tolerance', '0.1');
  tool.field('bend', '30');
  tool.field('style:color', '#aa0000');
  tool.field('style:hidden', 0);
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  assert.ok(calls.header >= 1);
  const [entry] = results;
  assert.deepEqual([entry.kind, entry.symbology.bend, entry.symbology.color, entry.symbology.hidden], ['wire', 30, '#aa0000', 0]);
  // Die Z-Toleranz lässt den ebenen Boden mit wenigen Kanten stehen.
  assert.ok(entry.model.bend.length < 6000, String(entry.model.bend.length));
  const full = { ...entry, symbology: SCENE_KINDS.wire.style(null, entry.symbology) };
  const lines = SCENE_KINDS.wire.exportOf(full, crsSync(2056)).vector.features();
  assert.equal(lines.length, SCENE_KINDS.wire.size(full));
  assert.equal(lines[0].geometry.coordinates[0].length, 3);

  tool.field('area', 'a1');
  assert.equal(field('area').value, 'a1');
  await tool.action('compute');
  const { model } = results[1];
  for (let i = 0; i < model.pos.length; i += 3) {
    const [x, y] = [model.pos[i] + model.origin[0], model.pos[i + 1] + model.origin[1]];
    assert.ok(y >= N0 + 49.9 && y <= N0 + 150.1 && x >= E0 + 49.9 && x <= E0 + 150.1);
  }
});

/** Flächen eines BRep-Modells mit ihrer Ebene: Normale, Inhalt, grösster Abstand der Ecken. */
function planes(model) {
  return Array.from(model.kinds, (kind, face) => {
    const normal = model.normals.slice(face * 3, face * 3 + 3);
    const corners = ringsOf(model, face).flat().map((i) => model.pos.slice(i * 3, i * 3 + 3));
    const heights = corners.map((p) => p[0] * normal[0] + p[1] * normal[1] + p[2] * normal[2]);
    return { kind, normal, area: model.areas[face], spread: Math.max(...heights) - Math.min(...heights) };
  });
}

test('3D-BRep: Haus aus ebenen Flächen, geschlossen, Volumen und Inhalt', async () => {
  const { tool, results, view } = setup(createBrepTool);
  tool.open();
  await tool.refresh();
  tool.field('area', 'full');
  tool.field('spacing', '2');
  tool.field('base', '1490');
  tool.field('style:colors', 'slope');
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  const [{ kind, model, symbology }] = results;
  assert.deepEqual([kind, symbology.colors], ['brep', 'slope']);
  checkBrep(model);
  const faces = planes(model);
  const own = faces.filter((face) => face.kind === FACE_KINDS.surface);
  // Boden, zwei Dachflächen, vier Fassaden.
  assert.equal(own.length, 7, own.map((face) => `${face.area.toFixed(0)} [${[...face.normal].map((v) => v.toFixed(2))}]`).join(' | '));
  assert.equal(own.filter((face) => Math.abs(face.normal[2] - Math.SQRT1_2) < 0.03).length, 2, 'Dach mit 45°');
  // Automatische Toleranz bei 2 m Abstand: 0.6 m, also höchstens ±0.6 m neben der Ebene.
  for (const face of faces) assert.ok(face.spread < 1.2, `eben: ${face.spread}`);
  // Euler: Körper mit einem Loch im Boden (Haus steht darin).
  const holes = model.ringAt.length - 1 - model.kinds.length;
  assert.equal(model.pos.length / 3 - model.ends.length / 2 + model.kinds.length - holes, 2);
  assert.equal(model.stats.closed, true);
  assert.ok(Math.abs(model.stats.plan - 198 * 198) < 5, String(model.stats.plan));
  // Sockel 10 m, dazu das Haus (36–40 m × 38–42 m, im Mittel gut 20 m hoch).
  const body = model.stats.volume - 198 * 198 * 10;
  assert.ok(body > 28_000 && body < 34_000, String(body));
});

test('3D-BRep: Boden genau auf Höhe der Grundfläche, offene Hülle, Grundfläche zu hoch', async () => {
  const { tool, results, view } = setup(createBrepTool);
  tool.open();
  await tool.refresh();
  tool.field('area', 'full');
  tool.field('spacing', '2');
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  checkBrep(results[0].model);
  assert.ok(results[0].model.stats.volume > 28_000 && results[0].model.stats.volume < 34_000, String(results[0].model.stats.volume));

  tool.field('closed', false);
  await tool.action('compute');
  checkBrep(results[1].model);
  assert.equal(results[1].model.stats.volume, null);
  assert.ok(results[1].model.kinds.every((kind) => kind === FACE_KINDS.surface));

  tool.field('closed', true);
  tool.field('base', '1510');
  await tool.action('compute');
  assert.equal(view().message.kind, 'error');
  assert.equal(results.length, 2);
});

test('3D-BRep: nur im Polygon, Export als CityJSON, OBJ und Tabelle der Flächen', async () => {
  const { tool, results } = setup(createBrepTool);
  tool.open();
  await tool.refresh();
  tool.field('area', 'a1');
  tool.field('spacing', '2');
  tool.field('base', '1490');
  await tool.action('compute');
  const [entry] = results;
  const { model } = entry;
  checkBrep(model);
  // Dreieck mit 5000 m² Grundriss, streng zugeschnitten.
  assert.ok(Math.abs(model.stats.plan - 5000) < 5, String(model.stats.plan));
  for (let i = 0; i < model.pos.length; i += 3) assert.ok(model.pos[i + 1] + model.origin[1] >= N0 + 49.99);

  const files = Object.fromEntries(brepFiles(entry, 2056, 'haus').map((file) => [file.name.split('.').at(-1), file]));
  assert.ok(files.json && files.obj && files.csv, Object.keys(files).join());
  const city = JSON.parse(brepCityJson(entry, 2056));
  assert.deepEqual([city.type, city.version, city.metadata.referenceSystem], ['CityJSON', '2.0', 'https://www.opengis.net/def/crs/EPSG/0/2056']);
  const [object] = Object.values(city.CityObjects);
  const [geometry] = object.geometry;
  assert.equal(geometry.type, 'Solid');
  assert.equal(geometry.boundaries[0].length, model.kinds.length);
  // Jede gerichtete Kante kommt genau einmal vor und einmal in Gegenrichtung.
  const seen = new Set();
  for (const face of geometry.boundaries[0])
    for (const ring of face)
      ring.forEach((a, i) => {
        const key = `${a},${ring[(i + 1) % ring.length]}`;
        assert.ok(!seen.has(key), key);
        seen.add(key);
      });
  for (const key of seen) assert.ok(seen.has(key.split(',').reverse().join()), key);
  const rows = brepTable(entry).trim().split('\n');
  assert.equal(rows.length, model.kinds.length + 1);
  assert.equal(brepObj(entry, 2056).match(/^f /gm).length, model.tri.length / 3);
});

test('Ergebnis-Layer: jede 3D-Art behält ihre Art, ihren Export und ihre Darstellung', async () => {
  for (const [create, kind] of [[createSplatTool, 'splat'], [createWireTool, 'wire'], [createBrepTool, 'brep']]) {
    const { tool, results } = setup(create);
    tool.open();
    await tool.refresh();
    tool.field('area', 'full');
    tool.field(kind === 'splat' ? 'colors' : 'spacing', kind === 'splat' ? 'height' : '2');
    await tool.action('compute');
    const layer = createAnalysisLayer({ host: () => ({ collection: null, kind: 'none' }) });
    const id = layer.addResult(results[0]);
    layer.enable({});
    const entry = layer.styles().find((item) => item.id === id);
    assert.equal(entry.kind, kind);
    assert.ok(sceneControls(entry, []).length, kind);
  }
  assert.deepEqual(Object.keys(SCENE_KINDS).sort(), ['brep', 'splat', 'wire']);
});
