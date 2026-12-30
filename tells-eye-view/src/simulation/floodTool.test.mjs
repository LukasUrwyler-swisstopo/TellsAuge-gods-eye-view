// Hochwassersimulation: Modellaufbereitung (Perimeter, Quellen, Durchlässe),
// Intensität und das Werkzeug von der Eingabe bis zu den Ergebnis-Layern.
import test from 'node:test';
import assert from 'node:assert/strict';
import { INSIDE, OUTSIDE, WALL, createCpuSolver } from './shallowWater.js';
import { runFlood } from './floodRun.js';
import { buildFloodModel, cellAt, floodResults, intensityClass, openCulvert, scaleTop } from './floodModel.js';
import { createFloodTool, floodGrid, frameDepth, hydrographOf, rainRateOf } from './floodTool.js';
import { flowSeries } from './floodView.js';
import { depthClasses } from './floodReport.js';
import { chartSvg, simulationReportPdf } from './simulationReport.js';
import { lv95ToWgs84 } from '../data/lv95.js';

const E0 = 2_600_000;
const N0 = 1_200_000;
const grid = (width, height, res, ground) => {
  const values = new Float32Array(width * height);
  for (let r = 0; r < height; r += 1) for (let c = 0; c < width; c += 1) values[r * width + c] = ground(c, r);
  return { originX: E0, originY: N0, width, height, res, values };
};
const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

test('Modell: Perimeter, Rand, Zellen ohne Höhe und Menge der Quellen', () => {
  const g = grid(12, 12, 2, (c, r) => (c === 5 && r === 5 ? Number.NaN : 500 + r));
  const ring = box(E0 + 4, N0 - 20, E0 + 20, N0 - 4);
  const at = (c, r) => ({ x: E0 + (c + 0.5) * 2, y: N0 - (r + 0.5) * 2 });
  const out = buildFloodModel({ grid: g, ring, closed: false, strickler: 25, wetFrom: 0.02, sources: [{ ...at(3, 3), flow: 5 }, { ...at(0, 0), flow: 1 }] });
  assert.equal(out.cells, 8 * 8 - 1);
  assert.equal(out.holes, 1);
  assert.equal(out.area, out.cells * 4);
  assert.equal(out.model.kind[5 * 12 + 5], WALL);
  assert.equal(out.model.kind[0], OUTSIDE);
  assert.equal(out.model.kind[2 * 12 + 2], INSIDE);
  assert.ok(Math.abs(out.model.manning - 0.04) < 1e-12);
  // 5 m³/s kommen ganz an, die Quelle ausserhalb wird gemeldet.
  assert.ok(out.spots[0] > 1);
  assert.equal(out.spots[1], 0);
  const total = out.model.source.reduce((sum, v) => sum + v, 0) * 4;
  assert.ok(Math.abs(total - 5) < 1e-5, String(total));
  // Nicht auf Zellen, die viel höher liegen (Mauer, Gebäude).
  out.model.source.forEach((v, i) => v && assert.ok(g.values[i] <= 503.5));
  const closed = buildFloodModel({ grid: g, ring, closed: true, strickler: 25, wetFrom: 0.02, sources: [] });
  assert.equal(closed.model.kind[0], WALL);
});

test('Durchlass: ein Damm wird auf das Bachbett abgesenkt, nur in der Breite der Öffnung', () => {
  const g = grid(21, 11, 1, (c) => (c >= 9 && c <= 11 ? 510 : 500 - c * 0.1));
  const y = N0 - 5.5;
  const lowered = openCulvert(g, [[E0 + 5.5, y], [E0 + 15.5, y]], 3);
  assert.equal(lowered, 9);
  assert.ok(Math.abs(g.values[5 * 21 + 10] - 499) < 1e-3);
  assert.equal(g.values[2 * 21 + 10], 510);
  assert.equal(cellAt(g, E0 - 1, y), -1);
  // Ein Ende ohne Höhe: nichts ändern.
  assert.equal(openCulvert(g, [[E0 - 5, y], [E0 + 15.5, y]], 3), 0);
});

test('Intensität nach BWW/BRP/BUWAL 1997 und Kennzahlen', () => {
  assert.deepEqual([[0.4, 0.1], [0.5, 0.5], [0.6, 0.1], [0.3, 1], [2.1, 0], [0.4, 2.5]].map(([h, q]) => intensityClass(h, q)), [1, 1, 2, 2, 3, 3]);
  const out = floodResults({ maxDepth: Float32Array.of(0.3, 1, 3, 0), maxSpeed: Float32Array.of(1, 1, 1, 0), maxFlow: Float32Array.of(0.3, 1, 3, 0), arrival: Float32Array.of(60, 120, 0, -1) }, 2);
  assert.deepEqual(out.areas, [0, 4, 4, 4]);
  assert.equal(out.flooded, 12);
  assert.equal(out.minutes[1], 2);
  assert.ok(Number.isNaN(out.depth[3]));
  assert.equal(scaleTop(Float32Array.of(Number.NaN, 0.2)), 0.5);
  assert.equal(scaleTop(Float32Array.from({ length: 100 }, () => 2.4)), 3);
});

test('Gitter, Zeitbild, Regen, Ganglinie und Diagramm', () => {
  const g = floodGrid([E0 + 0.4, N0 - 9.7, E0 + 9.6, N0 - 0.3], 1);
  assert.deepEqual([g.originX, g.originY, g.width, g.height], [E0 - 2, N0 + 2, 14, 14]);
  assert.deepEqual([...frameDepth(Uint16Array.of(19, 20, 1500), 0.02)], [Number.NaN, Math.fround(0.02), 1.5]);
  // 36 mm/h = 1e-5 m/s; bei der Dreiecksform ist die Spitze doppelt so hoch wie das Mittel.
  assert.ok(Math.abs(rainRateOf({ rain: 36, rainShape: 'constant', runoff: 100 }) - 1e-5) < 1e-15);
  assert.ok(Math.abs(rainRateOf({ rain: 36, rainShape: 'triangle', runoff: 50 }) - 1e-5) < 1e-15);
  assert.throws(() => hydrographOf({ inflowShape: 'custom', inflowPoints: 'x' }, 'inflow'));
  const series = flowSeries([{ time: 60, rate: 5, outflow: 0, stored: 300 }, { time: 120, rate: 5, outflow: 120, stored: 480 }]);
  assert.deepEqual(series.map((entry) => entry.outflow), [0, 2]);
  assert.match(chartSvg({ series, unit: 'm³/s', axis: 'h', clock: String, lines: [{ key: 'inflow', label: 'Zufluss', color: [0, 0, 0] }, { key: 'outflow', label: 'Abfluss', color: [9, 9, 9], dash: true }] }), /^<svg/);
});

/** Worker im selben Faden, mit dem Rechenkern der CPU. */
function fakeWorker() {
  let stop = false;
  const worker = {
    onmessage: null,
    terminate() {},
    postMessage(data) {
      if (data.type === 'stop') {
        stop = true;
        return;
      }
      const send = (message) => worker.onmessage?.({ data: message });
      const solver = createCpuSolver(data.model);
      send({ type: 'engine', engine: 'cpu' });
      void runFlood(solver, data.run, {
        onFrame: ({ depth, ...frame }) => send({ type: 'frame', ...frame, depth: Uint16Array.from(depth, (v) => Math.round(v * 1000)) }),
        onProgress: (progress) => send({ type: 'progress', ...progress }),
        pause: async () => {
          await new Promise((resolve) => setImmediate(resolve));
          return stop;
        },
      }).then((result) => send({ type: 'done', ...result }));
    },
  };
  return worker;
}

/** Messwerte: Abfluss im Perimeter und daneben, Regen ebenso; dort regnet es. */
const NOW = Date.UTC(2026, 11, 29, 18, 10);
const place = (x, y) => (([lon, lat]) => ({ lon, lat, time: NOW }))(lv95ToWgs84(x, y));
const fakeGauges = () => ({
  discharge: async () => [{ id: 'bafu:2', name: 'Nebenan', water: 'Emme', flow: 2, ...place(E0 + 900, N0) }, { id: 'bafu:1', name: 'Ort', water: 'Aare', flow: 0.25, ...place(E0 + 12, N0 - 20.5) }],
  rain: async () => [{ id: 'smn:A', name: 'Trocken', rain: 0, ...place(E0 + 20, N0 - 20) }, { id: 'smn:B', name: 'Nebenan', rain: 3, ...place(E0 + 500, N0) }],
  radar: async () => ({ id: 'radar', rain: 7.5, time: NOW }),
});

function setup() {
  // Rinne, die nach Osten fällt (2 %), 60 × 30 m.
  const terrain = { ...grid(70, 40, 1, (c, r) => 500 - 0.02 * c + 0.05 * Math.abs(r - 20)), epsg: 2056 };
  const results = new Map();
  const analysis = {
    getResults: () => [{ id: 'dsm', name: 'Gelände', kind: 'grid', grid: terrain, ramp: 'terrain' }, { id: 'tiefe', name: 'Tiefe', kind: 'grid', grid: terrain, ramp: 'water' }],
    getResultById: (id) => results.get(id) ?? null,
    updateResult: (id, patch) => Object.assign(results.get(id) ?? {}, patch),
    replaceValues: (id, values) => (results.has(id) ? Boolean((results.get(id).grid = { ...results.get(id).grid, values })) : false),
  };
  const toLonLat = ([x, y]) => lv95ToWgs84(x, y).slice(0, 2);
  const area = { id: 'a1', manual: true, type: 'area', name: 'Perimeter', ring: box(E0 + 5, N0 - 35, E0 + 65, N0 - 5).map(toLonLat) };
  const views = {};
  const lv95 = [E0, N0 - 40, E0 + 70, N0];
  const ctx = {
    dataManager: { layers: new Map([['analysis-results', { module: analysis }]]) },
    annotations: { list: () => [area] },
    index: { ensure: async () => {}, entries: () => [] },
    imports: null,
    area: () => ({ lv95, wgs84: [...toLonLat([lv95[0], lv95[1]]), ...toLonLat([lv95[2], lv95[3]])] }),
    publish: (id, view) => (views[id] = view),
    toast: () => {},
    requestExport: (request) => (ctx.exported = request),
    showFloodMarks: (marks) => (ctx.marks = marks),
    flashPoint: (point) => (ctx.flash = point),
    flashBox: (box) => (ctx.flashedBox = box),
    addAnalysisResult(entry) {
      const id = `r${results.size + 1}`;
      results.set(id, { visible: true, ...entry });
      return id;
    },
  };
  const tool = createFloodTool(ctx, { createWorker: fakeWorker, gauges: fakeGauges() });
  const view = () => views['flood-sim'];
  const settled = async () => {
    for (let i = 0; i < 4000 && view().busy; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(view().busy, false);
  };
  return { ctx, tool, results, view, settled, toLonLat };
}
const fieldOf = (view, id) => view.fields.find((field) => field.id === id);

test('Werkzeug: Höhenmodell, Polygon, Quelle, Rechnung, Ergebnisse, Zeitregler', async () => {
  const { ctx, tool, results, view, settled, toLonLat } = setup();
  tool.open();
  await tool.refresh();
  await new Promise((resolve) => setTimeout(resolve, 10));
  // Nur Höhen stehen zur Wahl, nicht das Raster der Wassertiefe.
  assert.deepEqual(fieldOf(view(), 'source').options.map((option) => option.label), ['Gelände']);
  assert.equal(fieldOf(view(), 'area').value, 'a1');
  assert.ok(view().actions.find((action) => action.id === 'compute').disabled, 'ohne Quelle nicht startbar');

  // Ausserhalb: abgelehnt; im Polygon: übernommen, das Setzen ist zu Ende.
  tool.action('pick-source');
  assert.equal(view().picking, true);
  const [lon0, lat0] = toLonLat([E0 + 1, N0 - 1]);
  tool.pickAt({ lon: lon0, lat: lat0 });
  assert.equal(view().message.kind, 'warn');
  const [lon, lat] = toLonLat([E0 + 12, N0 - 20.5]);
  tool.pickAt({ lon, lat });
  assert.equal(view().picking, false);
  assert.equal(ctx.marks.points.length, 1);
  tool.field('flow:0', 500);
  tool.field('inflowMinutes', 3);
  tool.field('duration', 5);
  tool.field('frames', 10);
  tool.action('compute');
  await settled();
  assert.equal(view().message.kind, 'ok', view().message.text);
  assert.equal(results.size, 5);
  const list = [...results.values()];
  assert.deepEqual(list.filter((entry) => entry.visible).map((entry) => entry.ramp), ['water']);
  const top = list.find((entry) => entry.visible);
  assert.equal(top.grid.epsg, 2056);
  assert.match(top.method, /Toro 2001/);
  // 500 l/s während 3 min = 90 m³; die Bilanz geht auf.
  // Die Kennzahlen stehen im Bericht, nicht mehr im Werkzeug.
  assert.equal(view().rows, undefined);
  const { report } = view();
  const row = (label) => [...report.base, ...report.figures.flatMap((group) => group.rows)].find((entry) => entry.label === label)?.value;
  assert.match(row('Water supplied'), /^90/);
  assert.match(row('Balance error'), /^[-−]?0(\.0\d?)? %$/);
  // Das Wasser folgt der Rinne nach Osten und verlässt den Perimeter.
  const g = top.grid;
  assert.ok(g.values[cellAt(g, E0 + 50, N0 - 20.5)] > 0.02);
  assert.ok(Number.isNaN(g.values[cellAt(g, E0 + 30, N0 - 7)]));
  assert.ok(!/^0 m³/.test(row('Flowed out over the edge')));

  assert.match(report.svg, /^<svg/);
  assert.match(row('Heights'), /original cells/);
  assert.equal(report.maps.length, 1, 'ohne Canvas nur die Lage des Perimeters');
  tool.action('reportClose');
  assert.equal(view().report, null);
  assert.ok(view().actions.some((action) => action.id === 'report'));
  tool.action('report');
  assert.equal(view().report, report);
  tool.action('reportPdf');
  assert.equal(ctx.exported.kind, 'files');
  const pdf = await simulationReportPdf(report, { renderMap: async () => { throw new Error('offline'); } });
  assert.equal(String.fromCharCode(...pdf.slice(0, 5)), '%PDF-');
  assert.ok(pdf.length > 5000);

  // Zeitregler: zeigt den Verlauf statt der grössten Tiefe.
  assert.equal(fieldOf(view(), 'frame').max, 9);
  tool.field('frame', 2);
  const visible = [...results.values()].filter((entry) => entry.visible);
  assert.equal(visible.length, 1);
  assert.notEqual(visible[0], top);
  assert.equal(fieldOf(view(), 'frame').output, '0:02');

  // Animation aus der Karte nehmen; die Ergebnisse bleiben, der Regler zeigt sie wieder.
  tool.action('unshow');
  assert.equal([...results.values()].filter((entry) => entry.visible).length, 0);
  assert.ok(results.size >= 5);
  assert.ok(!view().actions.some((action) => action.id === 'unshow'));
  tool.field('frame', 2);
  assert.ok(view().actions.some((action) => action.id === 'unshow'));

  // Schliessen und wieder öffnen: die Angaben bleiben.
  tool.close();
  assert.equal(ctx.marks.points.length, 0);
  tool.open();
  assert.equal(fieldOf(view(), 'flow:0').value, 500);
  assert.equal(fieldOf(view(), 'duration').value, 5);
  tool.destroy();
});

test('Werkzeug: Regen, anhalten behält das Bisherige; falsche Ganglinie wird gemeldet', async () => {
  const { tool, view, settled, results } = setup();
  tool.open();
  await tool.refresh();
  tool.field('water', 'rain');
  tool.field('rainShape', 'custom');
  tool.field('rainPoints', 'falsch');
  tool.action('compute');
  await settled();
  assert.equal(view().message.kind, 'error');
  tool.field('rainShape', 'constant');
  tool.field('rain', 600);
  tool.field('rainMinutes', 600);
  tool.field('duration', 600);
  tool.field('frames', 120);
  tool.field('threshold', 0.1);
  tool.action('compute');
  while (![...results.values()].length) await new Promise((resolve) => setTimeout(resolve, 5));
  tool.action('cancel');
  await settled();
  assert.equal(view().message.kind, 'warn');
  assert.equal(results.size, 5);
  tool.destroy();
});

test('Tiefenklassen: Fläche und Volumen', () => {
  const rows = depthClasses(Float32Array.of(Number.NaN, 0.25, 0.3, 1.5, 3), 2);
  assert.deepEqual(rows.map((row) => row.area), [4, 4, 0, 4, 4]);
  assert.equal(rows[3].volume, 6);
});

test('Messwerte: übernehmen, vervielfachen und von Hand ändern', async () => {
  const { ctx, tool, view, settled } = setup();
  tool.open();
  await tool.refresh();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const gauge = fieldOf(view(), 'gaugeFlow');
  assert.deepEqual(gauge.options.map((option) => option.value), ['', 'bafu:1'], 'nur Stationen im Perimeter');
  // Unter dem Zeiger im Dropdown: die Station blinkt in der Karte.
  tool.action(gauge.hover, 'bafu:1');
  assert.equal(ctx.flash.label, 'Aare – Ort');
  assert.ok(ctx.flash.lon > 7 && ctx.flash.lat > 46);
  tool.action(gauge.hover, null);
  assert.equal(ctx.flash, null);
  // Station im Perimeter: die Quelle steht gleich dort, mit dem gemessenen Abfluss in l/s.
  tool.field('gaugeFlow', 'bafu:1');
  assert.equal(ctx.marks.points.length, 1);
  assert.equal(fieldOf(view(), 'flow:0').value, 250);
  assert.match(fieldOf(view(), 'flow:0').hint, /Aare – Ort/);
  tool.field('boost', 3);
  assert.equal(fieldOf(view(), 'flow:0').value, 750);
  tool.field('flow:0', 900);
  assert.equal(fieldOf(view(), 'flow:0').value, 900);

  tool.field('water', 'both');
  await new Promise((resolve) => setTimeout(resolve, 10));
  const rain = fieldOf(view(), 'gaugeRain');
  assert.deepEqual(rain.options.map((option) => option.value), ['', 'radar', 'smn:A']);
  tool.action(rain.hover, 'radar');
  assert.equal(ctx.flash, null);
  assert.equal(ctx.flashedBox.length, 4, 'das Radar gilt für den ganzen Perimeter');
  tool.field('gaugeRain', 'radar');
  assert.equal(fieldOf(view(), 'rain').value, 22.5, '7.5 mm/h mal 3');
  // Kein Regen gemessen: der Wert bleibt, mit Hinweis.
  tool.field('gaugeRain', 'smn:A');
  assert.equal(fieldOf(view(), 'rain').value, 22.5);
  assert.equal(view().message.kind, 'info');
  tool.field('inflowMinutes', 1);
  tool.field('rainMinutes', 1);
  tool.field('duration', 2);
  tool.action('compute');
  await settled();
  assert.match(view().report.base.find((entry) => entry.label === 'Water source').value, /measured: 0\.25 m³\/s/);
  assert.ok(view().report.method.some((text) => /unchecked raw data/.test(text)));
  tool.destroy();
});

test('Perimeter umgeformt: die Stationen im neuen Umriss, sonst ein Hinweis', async () => {
  const { ctx, tool, view, toLonLat } = setup();
  tool.open();
  await tool.refresh();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fieldOf(view(), 'gaugeFlow').options.length, 2);
  const [area] = ctx.annotations.list();
  area.ring = box(E0 + 30, N0 - 35, E0 + 65, N0 - 5).map(toLonLat);
  tool.present();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(fieldOf(view(), 'gaugeFlow').options.map((option) => option.label), ['No station in the perimeter']);
  tool.destroy();
});
