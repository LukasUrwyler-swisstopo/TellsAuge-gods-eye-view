// Werkzeuge aus formTool.js, ganz durchgerechnet mit künstlichem Gelände: ohne Browser rechnen
// sie direkt statt im Worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createChangeAreasTool, createCoregisterTool, createMassBalanceTool, createVolumeErrorTool, aspectChart } from '../change/changeTools.js';
import { createEventTool } from '../change/eventTool.js';
import { createQualityTool } from '../change/qualityTool.js';
import { lv95ToWgs84 } from '../data/lv95.js';
import { createFeatureHub } from '../features/featureHub.js';
import { createBufferTool, createClipTool, createDissolveTool, createOverlayTool } from '../features/vectorTools.js';
import { createRecipes } from '../workflow/recipeTool.js';
import { createFlowTool, createRasterCalcTool, createViewshedTool } from './surfaceTools.js';

const [E, N, W, H, RES] = [2_640_000, 1_146_000, 240, 220, 5];
const wgs = (x, y) => lv95ToWgs84(x, y).slice(0, 2);
/** Hügel mit Hängen in alle Richtungen (Formel, damit sich eine Verschiebung genau rechnen lässt). */
const ground = (x, y) => 2000 + 60 * Math.sin((x - E) / 90) + 50 * Math.cos((y - N) / 70) + 25 * Math.sin((x - E + 2 * (y - N)) / 130);
let seed = 1;
const noise = (sigma) => {
  seed = (seed * 16807) % 2147483647;
  const u = seed / 2147483647;
  seed = (seed * 16807) % 2147483647;
  return sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * (seed / 2147483647));
};
function raster(height) {
  const values = new Float32Array(W * H);
  for (let row = 0; row < H; row += 1) for (let col = 0; col < W; col += 1) values[row * W + col] = height(E + (col + 0.5) * RES, N - (row + 0.5) * RES);
  return { originX: E, originY: N, width: W, height: H, res: RES, epsg: 2056, values };
}
const square = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
/** Ablagerung 3 m hoch auf 300 × 200 m = 180 000 m³, Abtrag 2 m auf 100 × 100 m = 20 000 m³. */
const inside = (x, y, [x0, y0, x1, y1]) => x > x0 && x < x1 && y > y0 && y < y1;
const DEPOSIT = [E + 300, N - 700, E + 600, N - 500];
const EROSION = [E + 700, N - 600, E + 800, N - 500];
const change = (x, y) => (inside(x, y, DEPOSIT) ? 3 : inside(x, y, EROSION) ? -2 : 0);

function setup(grids, { marks = [] } = {}) {
  const views = new Map();
  const out = { results: [], diffs: [], exports: [], toasts: [], views };
  const entries = grids.map(([name, grid, year], i) => ({ id: `g${i + 1}`, name, kind: 'grid', visible: true, ramp: 'terrain', unit: 'm', grid, dataDate: { start: `${year}-08-01T00:00:00Z` } }));
  const diffs = [];
  const hub = createFeatureHub();
  const corners = [wgs(E, N - H * RES), wgs(E + W * RES, N)];
  const area = { wgs84: [...corners[0], ...corners[1]], lv95: [E, N - H * RES, E + W * RES, N], centre: wgs(E + 600, N - 550) };
  const ctx = {
    dataManager: {
      layers: new Map([
        ['analysis-results', { module: { getResults: () => entries } }],
        ['ch-dsm-diff', { module: { getResults: () => diffs, getResultById: (id) => diffs.find((entry) => entry.id === id) } }],
      ]),
      isEnabled: () => false,
    },
    annotations: { list: () => marks, lines: () => [], drawing: () => false, show() {}, release() {}, onChange: () => () => {} },
    hub,
    index: { entries: () => [], ensure: async () => {} },
    imports: null,
    fetchImpl: async () => { throw new Error('kein Netz'); },
    area: () => area,
    publish: (id, view) => views.set(id, view),
    toast: (text) => out.toasts.push(text),
    flyToBbox() {},
    getCog: async () => { throw new Error('kein COG'); },
    requestExport: (entry) => out.exports.push(entry),
    toolLabel: (id) => id,
    addAnalysisResult(entry) {
      const id = `x${out.results.length + 1}`;
      out.results.push(entry);
      entries.push({ id, visible: true, ...entry });
      return id;
    },
    addDsmDiff(result, options) {
      const id = `d${diffs.length + 1}`;
      diffs.push({ id, ...options, ...result });
      out.diffs.push({ ...result, ...options });
      return id;
    },
    addFeatureLayer: ({ name, geometry, features, style = {}, fields = [] }) => hub.createLayer({ name, geometry, style, fields, features: features.map((feature) => ({ id: hub.newFeatureId(), ...feature })) }).id,
  };
  return { ctx, out, hub, view: (id) => views.get(id) };
}
const mark = (id, name, box) => ({ id, name, label: name, type: 'area', manual: true, ring: square(...box).slice(0, 4).map(([x, y]) => wgs(x, y)) });

async function run(env, tool, values = {}) {
  await tool.open();
  for (let pass = 0; pass < 2; pass += 1) for (const [id, value] of Object.entries(values)) tool.field(id, value);
  const button = env.view(tool.id).actions.find(({ id }) => id === 'compute');
  assert.equal(button.disabled, false, JSON.stringify(env.view(tool.id).message));
  await tool.action('compute');
  const view = env.view(tool.id);
  assert.notEqual(view.message?.kind, 'error', view.message?.text);
  return view;
}
const older = raster((x, y) => ground(x, y) + noise(0.1));
const newer = raster((x, y) => ground(x, y) + change(x, y) + noise(0.1));
const AROUND = [E + 200, N - 800, E + 900, N - 400];
const near = (value, wanted, tolerance, text) => assert.ok(Math.abs(value - wanted) <= tolerance, `${text ?? ''} ${value} statt ${wanted} ± ${tolerance}`);

test('Co-Registrierung: findet die Verschiebung und legt das Modell auf die Referenz', async () => {
  // Älteres Modell liegt 4 m zu weit westlich, 3 m zu weit nördlich und 0.8 m zu tief.
  const shifted = raster((x, y) => ground(x + 4, y - 3) - 0.8 + noise(0.1));
  const env = setup([['Neu', raster(ground), 2024], ['Alt', shifted, 2020]]);
  const tool = createCoregisterTool(env.ctx);
  const done = await run(env, tool, { aId: 'analysis:g1', bId: 'analysis:g2' });
  // Der Bericht wartet auf den Knopf; das PDF geht auch ohne ihn zu öffnen.
  assert.equal(done.report, null);
  assert.ok(done.actions.some(({ id }) => id === 'reportPdf'));
  tool.action('reportPdf');
  assert.match(env.out.exports[0].baseName, /\S/);
  tool.action('report');
  const view = env.view('coregister');
  const aligned = env.out.results[0].grid.values;
  const rest = [];
  const reference = raster(ground).values;
  for (let i = 0; i < aligned.length; i += 1) if (aligned[i] === aligned[i]) rest.push(aligned[i] - reference[i]);
  near(rest.reduce((a, b) => a + b, 0) / rest.length, 0, 0.05, 'Mittel');
  near(Math.sqrt(rest.reduce((a, b) => a + b * b, 0) / rest.length), 0.1, 0.08, 'RMSE');
  assert.match(view.rows[0].value, /E \+4\.0.* N −3\.0.* H \+0\.8/);
  assert.ok(view.report.charts.length && view.report.figures.length);
  // Die Kurve im Diagramm folgt den Punkten (gleiches Vorzeichen).
  const line = view.report.charts[0].chart.lines;
  const [points, curve] = [line[0].points.filter((p) => p.y === p.y), line[1].points];
  const off = points.map((p) => Math.abs(p.y - curve.find((c) => c.x === p.x).y));
  assert.ok(off.reduce((a, b) => a + b, 0) / off.length < 0.8, `Punkte und Linie weichen ab: ${off.map((v) => v.toFixed(1))}`);
});

test('Volumen mit Unsicherheit: Betrag stimmt und liegt im ±-Bereich', async () => {
  const env = setup([['Neu', newer, 2024], ['Alt', older, 2020]], { marks: [mark('m1', 'Ablagerung', [DEPOSIT[0] - 20, DEPOSIT[1] - 20, DEPOSIT[2] + 20, DEPOSIT[3] + 20])] });
  const view = await run(env, createVolumeErrorTool(env.ctx), { aId: 'analysis:g1', bId: 'analysis:g2', area: 'm1' });
  const [, value, range] = /([\d,’' ]+) ± ([\d,’' ]+)/.exec(view.rows[0].value).map((text) => Number(text.replace(/[^\d]/g, '')));
  near(value, 180_000, Math.max(range, 1500), 'Volumen');
  assert.ok(range > 100 && range < 10_000, `± ${range}`);
  assert.ok(view.report.charts.length === 1);
});

test('Änderungsflächen: genau die zwei veränderten Stellen, mit Volumen', async () => {
  const env = setup([['Neu', newer, 2024], ['Alt', older, 2020]]);
  await run(env, createChangeAreasTool(env.ctx), { aId: 'analysis:g1', bId: 'analysis:g2' });
  const layer = env.hub.layers()[0];
  const features = env.hub.featuresOf(layer.id);
  assert.equal(features.length, 2);
  const volumes = features.map(({ properties }) => Object.entries(properties).find(([key]) => /_m3$/.test(key) && !key.includes('±'))[1]);
  near(volumes[0], 180_000, 2500);
  near(volumes[1], -20_000, 800);
});

test('Massenbilanz: 3 m Verlust sind 2.55 m Wasseräquivalent', async () => {
  const glacier = [E + 300, N - 800, E + 900, N - 300];
  const melted = raster((x, y) => ground(x, y) - (inside(x, y, glacier) ? 3 : 0) + noise(0.1));
  const env = setup([['Neu', melted, 2024], ['Alt', older, 2014]], { marks: [mark('m1', 'Gletscher', glacier)] });
  const view = await run(env, createMassBalanceTool(env.ctx), { aId: 'analysis:g1', bId: 'analysis:g2', area: 'm1' });
  const text = view.rows.map((row) => `${row.label}: ${row.value}`).join('\n');
  assert.match(text, /−0\.2[56]\d* ± /, text);
  assert.ok(view.report.tables.length === 1);
});

test('Rasterrechner: Formel, Prüfung und fehlende Raster', async () => {
  const env = setup([['Neu', newer, 2024], ['Alt', older, 2020]]);
  const tool = createRasterCalcTool(env.ctx);
  await run(env, tool, { A: 'analysis:g1', B: 'analysis:g2', expression: 'if(abs(A - B) > 1, A - B, nodata)' });
  const { values } = env.out.results[0].grid;
  const cells = values.reduce((n, v) => n + (v === v ? 1 : 0), 0);
  near(cells, (300 * 200 + 100 * 100) / 25, 5);
  tool.field('expression', 'A - ');
  assert.equal(env.view('raster-calc').actions.at(-1).disabled, true);
  assert.ok(env.view('raster-calc').fields.find(({ id }) => id === 'expression').warning);
});

test('Sichtbarkeit und Fliesswege: Punkte aus einem Layer', async () => {
  // Trichter: alles fliesst zur Mitte des Südrands.
  const valley = raster((x, y) => 1000 + Math.abs(x - (E + 602.5)) * 0.3 + (y - (N - H * RES)) * 0.1);
  const env = setup([['Tal', valley, 2024]]);
  const layer = env.ctx.addFeatureLayer({ name: 'Punkte', geometry: 'point', features: [{ name: 'Pegel', geometry: { type: 'Point', coordinates: wgs(E + 610, N - 1000) }, properties: {} }] });
  const point = env.hub.pointMarks()[0].id;
  assert.ok(layer && point);
  await run(env, createViewshedTool(env.ctx), { observers: point, radius: 400 });
  const seen = env.out.results[0].grid.values.reduce((n, v) => n + (v === 1 ? 1 : 0), 0) * 25;
  assert.ok(seen > 0.5 * Math.PI * 400 ** 2 * 0.4, `sichtbar ${seen} m²`);
  const view = await run(env, createFlowTool(env.ctx), { outlets: point, least: 2, accumulation: true });
  const basin = env.hub.layers().find((entry) => /Catchment|Einzugsgebiet/.test(entry.name));
  const area = Object.values(env.hub.featuresOf(basin.id)[0].properties)[0];
  near(area, 120, 8, 'ha');
  assert.ok(view.rows.length && env.out.results.length === 2);
});

test('Vektor: Puffer, Zuschneiden, Verschneiden, Auflösen mit Attributen', async () => {
  const env = setup([]);
  const poly = (name, box, properties) => ({ name, geometry: { type: 'Polygon', coordinates: [square(...box).map(([x, y]) => wgs(x, y))] }, properties });
  const [x, y] = [E, N - 1000];
  const forest = env.ctx.addFeatureLayer({ name: 'Wald', geometry: 'polygon', features: [poly('a', [x, y, x + 100, y + 100], { Art: 'Fichte', Nr: 1 }), poly('b', [x + 100, y, x + 200, y + 100], { Art: 'Fichte', Nr: 2 })] });
  const zone = env.ctx.addFeatureLayer({ name: 'Zone', geometry: 'polygon', features: [poly('z', [x + 50, y, x + 150, y + 50], { Art: 'rot' })] });
  const result = (name) => env.hub.featuresOf(env.hub.layers().find((entry) => entry.name === name).id);
  const areaOf = (feature) => Object.entries(feature.properties).find(([key]) => /_m2$/.test(key))[1];
  await run(env, createOverlayTool(env.ctx), { layerA: forest, layerB: zone, name: 'V' });
  const cut = result('V');
  assert.equal(cut.length, 2);
  for (const feature of cut) near(areaOf(feature), 2500, 1);
  assert.deepEqual([cut[0].properties.Art, cut[0].properties.Art_2], ['Fichte', 'rot']);
  await run(env, createClipTool(env.ctx), { layerA: forest, layerB: zone, keep: 'outside', name: 'C' });
  assert.equal(result('C').length, 2);
  await run(env, createDissolveTool(env.ctx), { inputLayer: forest, field: 'Art', name: 'D' });
  assert.equal(result('D').length, 1);
  assert.equal(result('D')[0].properties.Art, 'Fichte');
  await run(env, createBufferTool(env.ctx), { inputLayer: zone, distance: 10, name: 'B' });
  assert.equal(result('B')[0].properties.Art, 'rot');
  // Nur die Auswahl zählt.
  env.hub.select?.(forest, [env.hub.featuresOf(forest)[0].id]);
  if (env.hub.selectedIds(forest).length === 1) {
    await run(env, createBufferTool(env.ctx), { inputLayer: forest, distance: 5, name: 'B1' });
    assert.equal(result('B1').length, 1);
  }
});

test('Ereignisdossier: Profil, Volumen, Änderungsflächen, auch ohne Bilder', async () => {
  const env = setup([['Neu', newer, 2024], ['Alt', older, 2020]], { marks: [mark('m1', 'Ereignis', AROUND)] });
  const view = await run(env, createEventTool(env.ctx), { aId: 'analysis:g1', bId: 'analysis:g2', area: 'm1', title: 'Testrutsch' });
  assert.match(view.report.title, /Testrutsch/);
  assert.equal(view.report.charts.length, 2);
  assert.equal(view.report.tables[0].rows.length, 2);
  assert.equal(env.out.diffs.length, 1);
  assert.equal(env.hub.layers().length, 2);
});

test('Rezept: zwei Schritte aufnehmen und mit anderem Eingang wiederholen, das Zwischenergebnis verknüpft', async () => {
  const third = raster((x, y) => ground(x, y) + 2 * change(x, y) + noise(0.1));
  const env = setup([['Neu', newer, 2024], ['Alt', older, 2020], ['Neuste', third, 2025]], { marks: [mark('m1', 'Ablagerung', [DEPOSIT[0] - 20, DEPOSIT[1] - 20, DEPOSIT[2] + 20, DEPOSIT[3] + 20])] });
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  const factories = { coregister: createCoregisterTool, 'volume-error': createVolumeErrorTool };
  const recipes = createRecipes(env.ctx, { factories, storage });
  await recipes.tool.open();
  recipes.tool.action('record');
  const co = createCoregisterTool(recipes.contextFor('coregister'));
  const volume = createVolumeErrorTool(recipes.contextFor('volume-error'));
  const step = async (tool, values) => {
    await tool.open();
    for (let pass = 0; pass < 2; pass += 1) for (const [id, value] of Object.entries(values)) tool.field(id, value);
    await recipes.around(tool.id, 'compute', () => tool.action('compute'));
    await new Promise((resolve) => setImmediate(resolve));
  };
  await step(co, { aId: 'analysis:g1', bId: 'analysis:g2', diffLayer: false });
  const aligned = `analysis:x${env.out.results.length}`;
  await step(volume, { aId: 'analysis:g1', bId: aligned, area: 'm1' });
  assert.equal(env.view('recipe').list.items.length, 2);
  recipes.tool.field('name', 'Jährlich');
  await recipes.tool.action('save');
  const [saved] = recipes.snapshot();
  assert.equal(saved.steps.length, 2);
  assert.deepEqual(saved.steps[1].links, { bId: { step: 0, output: 0 } });
  assert.equal(saved.slots.length, 3, 'neues Modell, altes Modell, Polygon');
  const slot = saved.slots.find((entry) => entry.value === 'analysis:g1');
  recipes.tool.field(slot.key, 'analysis:g3');
  recipes.tool.field('prefix', '2025');
  assert.equal(env.view('recipe').actions.at(-1).disabled, false, JSON.stringify(env.view('recipe').message));
  await recipes.tool.action('run');
  const view = env.view('recipe');
  assert.equal(view.message.kind, 'ok', view.message.text);
  assert.match(env.out.results.at(-1).name, /^2025 · /);
  assert.ok(JSON.parse(store.get('tellsauge.recipes.v1')).length === 1);
});

test('aspectChart: ohne Punkte keine Fehler', () => {
  assert.ok(aspectChart({ samples: { aspect: [], ratio: [] }, dx: 1, dy: 1 }).chart);
});

test('DSM-Qualität: Kennzahlen, Punkte und Urteil, das DSM bleibt', async () => {
  // Das DSM ist 0.12 m zu hoch und 0.5 m zu weit östlich, Rauschen 0.03 m.
  const dem = raster((x, y) => ground(x - 0.5, y) + 0.12 + noise(0.03));
  const before = dem.values.slice();
  const flat = [E + 200, N - 400, E + 400, N - 200];
  const env = setup([['DSM', dem, 2025], ['Referenz', raster(ground), 2023]], { marks: [mark('m1', 'Platz A', flat), mark('m2', 'Platz B', [E + 600, N - 600, E + 800, N - 400])] });
  const asked = [];
  // Fixpunktdienst: ein guter Stein, ein Bolzen in der Mauer (0.8 m über Boden), ein Punkt neben dem DSM.
  const spot = [E + 331, N - 420];
  const feature = (id, layer, [e, n], h, mark) => ({ id, layerBodId: `ch.swisstopo.fixpunkte-${layer}`, geometry: { coordinates: [e, n] }, properties: layer === 'hfp1' ? { punktname: id, e95: e, n95: n, h02: h, kennzeichnung: mark } : { koordinate: `${e} / ${n}`, hoehe_geom_m: h, punktzeichen: mark, label: id } });
  env.ctx.fetchImpl = async (url) => {
    asked.push(url);
    return { ok: true, json: async () => ({ results: [feature('S1', 'lfp2', spot, ground(...spot), 'Stein'), feature('B1', 'hfp1', [E + 500, N - 500], ground(E + 500, N - 500) + 0.8, 'Bolzen l+t, horizontal'), feature('T1', 'lfp2', [E + 520, N - 500], null, 'Turm')] }) };
  };
  const tool = createQualityTool(env.ctx);
  const values = { aId: 'analysis:g1', bId: 'analysis:g2', control: 'zones', pointSlope: 60 };
  await tool.open();
  for (const [id, value] of Object.entries(values)) tool.field(id, value);
  // Noch keine Kontrollfläche: der nächste Schritt steht da.
  assert.equal(env.view('dsm-quality').actions.find(({ id }) => id === 'compute').disabled, true);
  tool.action('allZones');
  await tool.action('loadPoints', { name: 'gnss.csv', text: `Nr;E;N;H\nG1;${E + 250};${N - 300};${ground(E + 250, N - 300)}\nG2;${E + 700};${N - 500};${ground(E + 700, N - 500)}\n` });
  assert.equal(env.view('dsm-quality').message.kind, 'ok');
  const view = await run(env, tool, { tolerance: '2' });
  assert.deepEqual(dem.values, before);
  const value = (label) => view.rows.find((row) => row.label === label)?.value;
  assert.equal(value('Verdict (2.00 m)'), 'met');
  near(Number(value('Offset in position').replace(' m', '')), 0.5, 0.1, 'Lage');
  assert.equal(value('Suitable control points'), '3 of 4');
  assert.equal(asked.length, 1);
  const report = view.report;
  assert.equal(report.tables.find(({ caption }) => /Control areas/.test(caption)).rows.length, 2);
  assert.equal(report.charts.length, 1);
  const layer = env.hub.layers()[0];
  const points = env.hub.featuresOf(layer.id);
  assert.equal(points.length, 4);
  assert.equal(points.filter(({ properties }) => properties.Suitable === 'no').length, 1);
  near(points.find(({ name }) => name === 'G1').properties.dh_m, 0.12, 0.6, 'dh');

  // Strenge Toleranz: nicht erfüllt, mit Warnung. Danach nur Punkte, ohne Referenz.
  const strict = await run(env, tool, { tolerance: '0.05' });
  assert.equal(strict.message.kind, 'warn');
  assert.equal(strict.rows[0].value, 'not met');
  const only = await run(env, tool, { bId: '', tolerance: '', pointLayer: false });
  assert.equal(only.report.charts.length, 0);
  assert.match(only.report.summary, /3 suitable control points/);

  // Dienst gestört: ohne Referenz ein klarer Fehler, mit eigenen Punkten ein Hinweis.
  env.ctx.fetchImpl = async () => ({ ok: false, status: 503 });
  const warn = console.warn;
  console.warn = () => {};
  const offline = await run(env, tool, {});
  console.warn = warn;
  assert.equal(offline.message.kind, 'warn');
  assert.match(offline.message.text, /could not be loaded/);
});

test('DSM-Qualität: automatisch, Ausreisser getrennt, ellipsoidische GNSS-Höhen fallen auf', async () => {
  const slide = [E + 300, N - 700, E + 500, N - 500];
  const dem = raster((x, y) => ground(x, y) - 0.1 + noise(0.1) - (inside(x, y, slide) ? 6 : 0));
  const env = setup([['DSM', dem, 2025], ['Referenz', raster(ground), 2023]]);
  const tool = createQualityTool(env.ctx);
  await tool.open();
  await tool.action('loadPoints', { name: 'roh.csv', text: `G1;${E + 700};${N - 300};${ground(E + 700, N - 300) + 50}` });
  tool.field('pointSets', { id: 'official', on: false });
  const view = await run(env, tool, { aId: 'analysis:g1', bId: 'analysis:g2', pointSlope: 60, diffLayer: true, maxSlope: 80 });
  assert.match(view.rows.find(({ label }) => label === 'Offset in height (median)').value, /^−0\.1\d? m$|^−0\.10 m$/);
  assert.match(view.message.text, /ellipsoidal/);
  const figures = view.report.figures.flatMap(({ rows }) => rows);
  near(Number.parseFloat(figures.find(({ label }) => /Changed terrain/.test(label)).value), (100 * 40_000) / (W * H * RES * RES), 0.2, 'Anteil');
  assert.equal(env.out.results.length, 1);
  assert.equal(env.out.results[0].grid.values.length, W * H);
  // Falsche Datei: verständlicher Fehler, das Werkzeug läuft weiter.
  await tool.action('loadPoints', { name: 'x.csv', text: 'G1;640123.45;140678.90;1812.34' });
  assert.match(env.view('dsm-quality').message.text, /LV03/);
});
