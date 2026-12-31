// Data Cube: Werkzeug (Auswahl, Lauf, Zeitscheibe, Bericht), SWISSIMAGE nur wo geflogen, NetCDF.
import test from 'node:test';
import assert from 'node:assert/strict';
import { flownTiles } from './cubeSources.js';
import { createDataCubeTool } from './cubeTool.js';
import { cubes } from './cubeStore.js';
import { writeNetcdf } from './netcdf.js';

const time = (text) => Date.parse(`${text}T10:00:00Z`);
const flight = (date, area, group = 'heights', centre = true) => ({ id: `${date}-${area}-${group}`, group, label: `${date} · ${area}`, time: time(date), yearOnly: false, centre, source: { id: date, kind: 'asset', asset: { area } }, image: group === 'images' ? { kind: 'cog' } : null, nir: false, about: {} });
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

function setup(assets, run) {
  const views = [];
  const results = new Map();
  const tabs = [];
  const shown = [];
  const module = {
    getResults: () => [...results.values()],
    getResultById: (id) => results.get(id) ?? null,
    updateResult: (id, patch) => Object.assign(results.get(id), patch),
    removeResult: (id) => results.delete(id),
    replaceValues(id, values, patch) {
      Object.assign(results.get(id), patch, { grid: { ...results.get(id).grid, values } });
      return true;
    },
  };
  let listener = null;
  const ctx = {
    area: () => ({ wgs84: [8, 46.3, 8.1, 46.4], lv95: [2_640_000, 1_130_000, 2_650_000, 1_140_000], centre: [8.05, 46.35] }),
    dataManager: { layers: new Map([['analysis-results', { module }]]), isEnabled: () => true, subscribe: (fn) => ((listener = fn), () => (listener = null)) },
    annotations: { list: () => [], onChange: () => () => {}, show() {}, release() {} },
    publish: (id, view) => views.push(structuredClone(view)),
    addAnalysisResult(entry) {
      const id = `r${results.size + 1}`;
      results.set(id, { visible: true, ...entry, id });
      return id;
    },
    fetchImpl: async () => { throw new Error('offline'); },
    getCog: async () => ({ pixelSize: 1, levels: [{ pixelSize: 1 }] }),
    requestExport() {}, flyToBbox() {}, toast() {},
  };
  const tool = createDataCubeTool(ctx, { createWorker: () => ({}), workspace: { open: (tab) => tabs.push(tab), activate: (id) => shown.push(id) }, list: async () => assets, run });
  return { tool, ctx, results, tabs, shown, view: () => views.at(-1), field: (id) => views.at(-1).fields.find((entry) => entry.id === id), change: () => listener({ type: 'visibility' }) };
}
const checked = (field) => field.options.filter((option) => option.checked).map((option) => option.value);

test('Auswahl: vorgewählt ist die Kartenmitte; "Eines pro Jahr" nimmt das häufigste Gebiet', async () => {
  const assets = [flight('2024-08-30', 'ALETSCH'), flight('2024-08-20', 'BITSCH'), flight('2023-08-10', 'ALETSCH'), flight('2022-07-13', 'GROSSER_ALETSCH_SUED'), flight('2022-07-13', 'ALETSCH_MOOSFLUE'), flight('2021-07-29', 'OBERAAR', 'heights', false)];
  const { tool, field, change } = setup(assets, null);
  tool.open();
  await wait();
  assert.equal(checked(field('assets')).length, 5);
  tool.action('assetsYear');
  assert.deepEqual(checked(field('assets')), ['2024-08-30-ALETSCH-heights', '2023-08-10-ALETSCH-heights', '2022-07-13-GROSSER_ALETSCH_SUED-heights', '2022-07-13-ALETSCH_MOOSFLUE-heights']);
  assert.equal(field('z').value, 'height');
  // Ein ausgeschalteter Layer verschwindet sofort; Abgewähltes ebenso.
  assets.length = 1;
  tool.action('assetsNone');
  change();
  await wait(260);
  assert.equal(field('assets').options.length, 1);
  tool.close();
});

test('Hinweise bei den Einstellungen und Fliessgeschwindigkeit als Option', async () => {
  const assets = [2021, 2022, 2023].flatMap((year) => [flight(`${year}-08-10`, 'ALETSCH'), flight(`${year}-08-10`, 'ALETSCH', 'images')]);
  let input = null;
  const { tool, field, view } = setup(assets, async (_, options) => ((input = options), Promise.reject(new Error('genug'))));
  tool.open();
  await wait();
  // Ohne stabile Fläche steht dabei, was gilt; Bildwerte sind Hinweise, keine Messungen.
  assert.match(field('stable').hint, /assumed accuracy|angenommene Genauigkeit/);
  assert.equal(field('z').hint, '');
  tool.field('z', 'brightness');
  assert.match(field('z').hint, /not measurements|keine Messungen/);
  tool.field('z', 'height');
  assert.equal(field('flowOn').value, false);
  assert.equal(field('flowSpeed'), undefined);
  tool.field('flowOn', true);
  assert.deepEqual(field('flowSource').options.map(({ value }) => value), ['images', 'heights']);
  assert.ok(field('flowSigma') && field('flowCorr') && field('flowLayers'));
  tool.field('flowSource', 'heights');
  tool.field('flowSpacing', '100');
  tool.field('flowSpeed', 80);
  const warn = console.warn;
  console.warn = () => {};
  await tool.action('compute');
  console.warn = warn;
  assert.deepEqual([input.flow.source, input.flow.spacing, input.flow.speed, input.flow.items.length], ['heights', 100, 80, 3]);
  assert.match(view().message.text, /genug/);
  // Ohne zwei Bilder bleibt nur das Höhenmodell; ohne beides ist die Option gesperrt.
  tool.action('assetsNone');
  assert.equal(field('flowOn').disabled, true);
  tool.close();
  tool.destroy();
});

test('SWISSIMAGE: nur Kacheln, die im gewählten Jahr geflogen wurden, über alle Seiten der Antwort', async () => {
  const square = (e, n) => ({ type: 'Polygon', coordinates: [[[e, n], [e, n + 1000], [e + 1000, n + 1000], [e + 1000, n], [e, n]]] });
  const asked = [];
  const rows = Array.from({ length: 201 }, (_, i) => ({ properties: { flightyear: i % 2 ? 2020 : 2021, bgdi_flugjahr: 2021 }, geometry: square(2_640_000 + i * 1000, 1_130_000) }));
  const fetchImpl = async (url) => {
    const query = new URL(url).searchParams;
    asked.push([query.get('timeInstant'), query.get('offset')]);
    const from = Number(query.get('offset'));
    return { ok: true, json: async () => ({ results: rows.slice(from, from + 200) }) };
  };
  const tiles = await flownTiles({ fetchImpl }, { made: 2021, state: 2021 }, [2_640_100, 1_130_100, 2_840_900, 1_130_900]);
  assert.deepEqual(asked, [['2021', '0'], ['2021', '200']]);
  assert.equal(tiles.length, 101);
  assert.deepEqual(tiles[1].box, [2_642_000, 1_130_000, 2_643_000, 1_131_000]);
});

test('NetCDF: Kopf, Dimensionen und Werte (CDF-2, big-endian)', async () => {
  const blob = await writeNetcdf({
    dimensions: { time: 2, x: 3 },
    attributes: { Conventions: 'CF-1.8' },
    variables: [
      { name: 'x', type: 'double', dimensions: ['x'], attributes: { units: 'm' }, values: [1, 2, 3] },
      { name: 'h', type: 'float', dimensions: ['time', 'x'], attributes: {}, parts: async function* () { yield Float32Array.of(1, 2, 3); yield Float32Array.of(4, 5, 6.5); } },
    ],
  });
  const view = new DataView(await blob.arrayBuffer());
  assert.equal(view.getUint32(0), 0x43444602);
  assert.equal(view.getFloat32(view.byteLength - 4), 6.5);
  assert.equal(view.getFloat64(view.byteLength - 24 - 8), 3);
});

test('ein Lauf im Werkzeug: Layer, Register, Zeitscheibe, Bericht; ohne Register bleibt der Würfel abrufbar', async () => {
  const assets = [flight('2023-08-10', 'ALETSCH'), flight('2022-07-13', 'ALETSCH'), flight('2021-07-29', 'ALETSCH')];
  const grid = { originX: 2_640_000, originY: 1_140_000, width: 2, height: 2, res: 10, epsg: 2056 };
  const frames = [0, -2, -5].map((dz) => Float32Array.of(2000 + dz, 2000, 2001, Number.NaN));
  const period = (from, to, mean) => ({ from, to, years: to - from, n: 3, area: 300, mean, error: 0.8, rate: mean / (to - from), rateError: 0.4, std: 1, volume: mean * 300, volumeError: 240, up: 0, down: mean * 300, sigArea: 100, sigUp: 0, sigDown: mean * 300, lod: 0.83, min: -5, max: 0 });
  const made = {
    z: { kind: 'height' }, area: { name: '', maskRing: null, bbox: [2_640_000, 1_139_980, 2_640_020, 1_140_000] }, grid, frame: { ...grid, k: 1 }, frames, relief: null, images: null,
    epochs: [...assets].reverse().map((item, i) => ({ time: item.time, year: 2021.5 + i, label: item.label.slice(0, 10), items: [item], cells: 3, used: 3, mean: 2000 - i, std: 1, min: 1990, max: 2001, above: 0, stable: null })),
    intervals: [period(0, 1, -0.7), period(1, 2, -1)], total: period(0, 2, -1.7), since: [0, 0.4, 0.4], stable: null,
    stats: { cells: { all: 3, any: 3 }, bands: [], trend: null }, layers: { change: Float32Array.of(-5, 0, 0, Number.NaN) }, span: 2,
    set: { common: true, threshold: null, sigma: 0.3, correlation: 200, alpha: 0.05, alignMode: 'none', merge: 'date' },
  };
  let input = null;
  const { tool, results, tabs, shown, view, field } = setup(assets, async (_, options) => ((input = options), made));
  tool.open();
  await wait();
  await tool.action('compute');
  assert.equal(input.items.length, 3);
  assert.deepEqual(input.want, ['change', 'trend', 'sigTrend']);
  assert.equal(tabs[0].kind, 'data-cube');
  assert.ok(cubes.has(tabs[0].id));
  assert.equal(results.size, 1);
  // Das erste Abspielen beginnt mit dem ersten Zeitpunkt, nicht mit dem zweiten.
  tool.action('play');
  tool.action('play');
  assert.equal(field('frame').value, 0);
  // Abspielen holt den Map-Viewer nach vorne, Anhalten wechselt nichts.
  assert.deepEqual(shown, [null]);
  tool.field('frame', 2);
  const slice = [...results.values()].at(-1);
  assert.equal(slice.measure, 'cube');
  assert.deepEqual([...slice.grid.values.slice(0, 3)], [-5, 0, 0]);
  tool.field('frame', 1);
  assert.equal(results.size, 2);
  assert.equal(slice.grid.values[0], -2);
  tool.action('report');
  assert.match(view().report.summary, /-1.70|−1.70/);
  assert.equal(view().report.tables.length, 2);
  tool.close();
  tool.open();
  assert.ok(field('frame'), 'der letzte Würfel steht wieder bereit');
  tool.close();
  tool.destroy();
});
