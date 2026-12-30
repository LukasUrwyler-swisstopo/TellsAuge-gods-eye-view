// Bergsturz-Werkzeug von der Eingabe bis zu Ergebnis-Layern, Animation und Bericht.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCpuSolver } from './shallowWater.js';
import { cropFrame, runSlide } from './slideRun.js';
import { createSlideTool } from './slideTool.js';
import { simulationReportPdf } from './simulationReport.js';
import { lv95ToWgs84 } from '../data/lv95.js';

const [E0, N0] = [2_600_000, 1_200_000];
const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const toLonLat = ([x, y]) => lv95ToWgs84(x, y).slice(0, 2);

/** Worker im selben Faden, mit dem Rechenkern der CPU. */
function fakeWorker() {
  const worker = {
    onmessage: null,
    terminate() {},
    postMessage({ type, model, run }) {
      if (type !== 'start') return;
      const send = (data) => worker.onmessage?.({ data });
      send({ type: 'engine', engine: 'cpu' });
      void runSlide(createCpuSolver(model), model, run, {
        onFrame: (state) => send({ type: 'frame', time: state.time, stored: state.stored, outflow: state.outflow, top: state.top, mean: state.mean, ...cropFrame(state, model.width, model.height) }),
        onProgress: (progress) => send({ type: 'progress', ...progress }),
      }).then((result) => send({ type: 'done', ...result }), (error) => send({ type: 'error', message: error.message }));
    },
  };
  return worker;
}

test('Bergsturz: Abbruchgebiet, Rechnung, Ergebnisse, Animation und Bericht', async () => {
  // Hang 60 %, der nach 300 m in eine Ebene ausläuft.
  const [width, height, res] = [140, 60, 5];
  const values = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) for (let col = 0; col < width; col += 1) values[row * width + col] = 1000 + Math.max(0, 300 - (col + 0.5) * res) * 0.6 + 0.02 * Math.abs(row - 30) * res;
  const terrain = { originX: E0, originY: N0, width, height, res, values, epsg: 2056 };
  const results = new Map();
  const analysis = {
    getResults: () => [{ id: 'dtm', name: 'Gelände', kind: 'grid', grid: terrain, ramp: 'terrain' }],
    getResultById: (id) => results.get(id) ?? null,
    updateResult: (id, patch) => Object.assign(results.get(id) ?? {}, patch),
    replaceValues: () => true,
  };
  const areas = [
    { id: 'a1', manual: true, type: 'area', name: 'Abbruch', ring: box(E0 + 40, N0 - 190, E0 + 110, N0 - 110).map(toLonLat) },
    { id: 'p1', manual: true, type: 'area', name: 'Perimeter', ring: box(E0 + 10, N0 - 290, E0 + 690, N0 - 10).map(toLonLat) },
  ];
  const views = {};
  const released = [];
  const lv95 = [E0, N0 - height * res, E0 + width * res, N0];
  const ctx = {
    viewer: { scene: {} },
    dataManager: { layers: new Map([['analysis-results', { module: analysis }]]) },
    annotations: { list: () => areas, release: (owner) => released.push(owner) },
    index: { ensure: async () => {}, entries: () => [] },
    imports: null,
    area: () => ({ lv95, wgs84: [...toLonLat([lv95[0], lv95[1]]), ...toLonLat([lv95[2], lv95[3]])] }),
    publish: (id, view) => (views[id] = view),
    toast: () => {},
    requestExport: (request) => (ctx.exported = request),
    addAnalysisResult(entry) {
      const id = `r${results.size + 1}`;
      results.set(id, { visible: true, ...entry });
      return id;
    },
  };
  const scene = { shown: false, duration: 60, time: null, show(on) { this.shown = on; }, setTime(time) { this.time = time; }, flyTo() {}, destroy() { this.gone = true; } };
  let sceneInput = null;
  const tool = createSlideTool(ctx, { createWorker: fakeWorker, createScene: (input) => ((sceneInput = input), scene) });
  const view = () => views['rockslide-sim'];
  const fieldOf = (id) => view().fields.find((field) => field.id === id);

  tool.open();
  await tool.refresh();
  tool.field('release', 'a1');
  tool.field('perimeter', 'p1');
  tool.field('thickness', 6);
  tool.field('resolution', '5');
  assert.match(String(fieldOf('volume')?.value ?? ''), /\d/, 'Volumen folgt der Dicke');
  assert.ok(!view().actions.find((action) => action.id === 'compute').disabled, view().message?.text);
  tool.action('compute');
  for (let i = 0; i < 4000 && view().busy; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(view().message.kind, 'ok', view().message.text);

  // Verlauf und vier Ergebnisse; auf dem Globus läuft zuerst die Animation.
  assert.equal(results.size, 5);
  assert.ok(sceneInput.frames.length > 3);
  assert.equal(scene.shown, true);
  assert.ok(released.includes('rockslide-sim'), 'der Umriss liegt nicht über der Animation');
  tool.action('report');
  const { report } = view();
  const row = (label) => [...report.base, ...report.figures.flatMap((group) => group.rows)].find((entry) => entry.label === label)?.value;
  assert.match(row('Balance error'), /^[-−]?0(\.0\d?)? %$/);
  assert.match(row('Heights'), /original cells/);
  // Der freie Fall über die ganze Höhe wäre die obere Grenze.
  const speed = Number.parseFloat(row('Greatest velocity (slower on 99 % of the area)'));
  assert.ok(speed > 5 && speed < Math.sqrt(2 * 9.81 * 180), String(speed));
  const pdf = await simulationReportPdf(report, { renderMap: async () => { throw new Error('offline'); } });
  assert.equal(String.fromCharCode(...pdf.slice(0, 5)), '%PDF-');
  tool.action('reportPdf');
  assert.equal(ctx.exported.kind, 'files');

  // "Animation entfernen" nimmt sie aus der Karte, Abspielen zeigt sie wieder.
  const removable = () => view().actions.some((action) => action.id === 'unshow');
  assert.ok(removable());
  tool.action('unshow');
  assert.ok(!scene.shown && !removable());
  tool.field('time', 5);
  assert.ok(scene.shown && removable());
  // Karten und Diagramm tragen Titel.
  assert.equal(report.captions.chart, 'Fig. 1 Velocity of the mass over time');
  assert.ok(report.maps.every((entry) => /^Fig\. \d/.test(entry.caption)));

  // Schliessen lässt die grösste Mächtigkeit stehen und beendet die Szene.
  tool.close();
  assert.equal(scene.shown, false);
  tool.destroy?.();
});
