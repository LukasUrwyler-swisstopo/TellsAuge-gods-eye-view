import test from 'node:test';
import assert from 'node:assert/strict';
import { ellipsoidalArea } from '../geoprocessing/measureTool.js';
import { changedIn, sectionOpen, sectionsOf, toggleSection } from '../ui/toolSections.js';
import { mapLayoutForm, measureForm } from '../ui/toolForms.js';
import { byAttribute } from '../features/selection.js';
import { compileExpression } from '../features/expression.js';
import { clipField } from './clipAreas.js';
import { contourLines, createContourJoiner } from './contours.js';
import { advanced, defaultEnvironment, environmentArea, fullArea, stepMessage } from './environment.js';
import { arrangeFields } from './fieldGuide.js';
import { countInside } from './pointCloudTools.js';
import { createRunner, runJob } from './rasterTools.js';
import { forEachBlock } from './rasterSources.js';
import { vpcItem } from './vpcTool.js';

/** Hügellandschaft mit Kuppen, Senken und einer Lücke. */
function landscape(width, height) {
  const values = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) values[row * width + col] = 500 + 60 * Math.sin(col / 11) * Math.cos(row / 9) + 25 * Math.sin((col + row) / 5) + col / 7;
  for (let row = 20; row < 26; row += 1) for (let col = 30; col < 41; col += 1) values[row * width + col] = Number.NaN;
  return { width, height, values, originX: 2600000, originY: 1200000, res: 2 };
}
function cut(grid, col0, row0, width, height) {
  const values = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) for (let col = 0; col < width; col += 1) values[row * width + col] = grid.values[(row + row0) * grid.width + col + col0];
  return { ...grid, width, height, values, originX: grid.originX + col0 * grid.res, originY: grid.originY - row0 * grid.res };
}
const lengthOf = (coords) => coords.reduce((sum, p, i) => (i ? sum + Math.hypot(p[0] - coords[i - 1][0], p[1] - coords[i - 1][1]) : 0), 0);
/** Linien unabhängig von Richtung und Anfang: Höhe, Länge, Stützpunkte, geschlossen. */
const facts = (lines) => lines.map(({ level, index, coords }) => `${level}|${index}|${lengthOf(coords).toFixed(3)}|${coords.length}|${String(coords[0]) === String(coords.at(-1))}`).sort();

test('Höhenlinien: blockweise verbunden gleich wie in einem Stück', () => {
  const grid = landscape(130, 97);
  const whole = contourLines(grid, 5);
  const joiner = createContourJoiner();
  const lines = [];
  const step = 24;
  for (let row = 0; row < grid.height - 1; row += step)
    for (let col = 0; col < grid.width - 1; col += step) {
      const block = cut(grid, col, row, Math.min(step + 1, grid.width - col), Math.min(step + 1, grid.height - row));
      lines.push(...joiner.add(contourLines(block, 5, { offset: { row, col } })));
    }
  lines.push(...joiner.finish());
  assert.ok(whole.length > 40);
  assert.deepEqual(facts(lines), facts(whole));
});

test('Umgebungen: ganzes Raster in einem eigenen Rechensystem', async () => {
  const source = { id: 'a', kind: 'grid', grid: { ...landscape(100, 100), epsg: 2056 } };
  const ctx = { area: () => ({ wgs84: [7.4, 46.9, 7.5, 47], lv95: [2600000, 1199800, 2600200, 1200000] }), annotations: { list: () => [] } };
  const full = await fullArea(ctx, source);
  const area = await environmentArea(ctx, 'full', { ...defaultEnvironment(), epsg: '32632' }, { sources: [source], full });
  assert.equal(area.work.epsg, 32632);
  const [x0, y0, x1, y1] = area.bbox;
  // UTM 32N liegt hier bei rund 380 km Ost; gedreht etwas grösser als 200 m.
  assert.ok(x0 > 370_000 && x1 < 390_000 && y0 > 5_190_000 && y1 < 5_210_000);
  assert.ok(x1 - x0 > 200 && x1 - x0 < 215 && y1 - y0 > 200 && y1 - y0 < 215);
});

test('Blöcke ohne Daten: auf Wunsch gemeldet', async () => {
  const values = new Float32Array(100 * 100).fill(Number.NaN);
  values[0] = 5;
  const source = { id: 'b', kind: 'grid', grid: { width: 100, height: 100, values, originX: 2600000, originY: 1200000, res: 1, epsg: 2056 } };
  const ctx = { area: () => null, annotations: { list: () => [] } };
  const area = await environmentArea(ctx, 'full', { ...defaultEnvironment(), validMin: '10' }, { sources: [source], full: await fullArea(ctx, source) });
  let cells = 0;
  await forEachBlock(ctx, source, area, 1, (block) => (cells += block.values.length), { empty: true });
  assert.equal(cells, 10_000);
});

test('Punkte zählen nur innerhalb des Polygons', () => {
  const grid = { values: Float32Array.from([1, 2, Number.NaN, 4]), width: 2, height: 2, originX: 0, originY: 2, res: 1 };
  const counts = [10, 20, 0, 40];
  assert.deepEqual(countInside(grid, counts), { used: 70, cells: 4, empty: 1, filled: 0 });
  // Nur die linke Spalte.
  assert.deepEqual(countInside(grid, counts, [[0, 0], [1, 0], [1, 2], [0, 2]]), { used: 10, cells: 2, empty: 1, filled: 0 });
});

test('Clipping: ein gelöschtes Polygon wählt auch im Werkzeug wieder den Kartenausschnitt', () => {
  let areaId = 'weg';
  const areas = { list: () => [], ring: () => null };
  const field = clipField(areas, { owner: 'x', value: areaId, onGone: (value) => (areaId = value), base: [{ value: 'view', label: 'Karte' }] });
  assert.equal(field.value, 'view');
  assert.equal(areaId, 'view');
});

test('Lauf: Abbrechen und Schliessen schreiben nicht in das neue Formular', async () => {
  let state = { progress: null, message: null };
  const runner = createRunner(() => {});
  let release;
  const first = state;
  const done = runJob(runner, () => {}, first, () => new Promise((resolve) => (release = resolve)));
  assert.equal(runner.busy, true);
  runner.cancel(first);
  assert.equal(runner.busy, false);
  assert.equal(first.message, null);
  state = { progress: null, message: null };
  release();
  await done;
  assert.deepEqual(state, { progress: null, message: null });
  assert.equal(stepMessage(state, true, 'Als Nächstes').text, 'Als Nächstes');
  assert.equal(stepMessage(state, false, 'Als Nächstes'), null);
});

test('VPC: Datum der Befliegung, Zeitraum und vollständiges WKT2', () => {
  const header = { min: [2600000, 1200000, 500], max: [2600100, 1200100, 600], points: 5 };
  const day = vpcItem({ id: 'a', href: 'https://x/a.copc.laz', dataDate: { start: '2023-08-22T00:00:00Z' }, header });
  assert.equal(day.properties.datetime, '2023-08-22T00:00:00.000Z');
  assert.equal(day.properties.start_datetime, undefined);
  const year = vpcItem({ id: 'b', href: 'https://x/b.copc.laz', dataDate: { start: '2023-01-01', year: true }, header });
  assert.equal(year.properties.end_datetime, '2023-12-31T23:59:59.000Z');
  assert.match(day.properties['proj:wkt2'], /CONVERSION\[.*ID\["EPSG",2056\]\]$/);
});

test('Messen im Ausland: Fläche auf dem Ellipsoid (Referenz: PROJ, pyproj.Geod)', () => {
  const at = (list) => list.map(([lon, lat]) => ({ lon, lat }));
  const near = (value, wanted, share) => assert.ok(Math.abs(value / wanted - 1) < share, `${value} statt ${wanted}`);
  // 1° × 1° am Äquator und ein Dreieck in Island.
  near(ellipsoidalArea(at([[0, 0], [1, 0], [1, 1], [0, 1]])), 12308778361.469452, 1e-6);
  near(ellipsoidalArea(at([[-19, 64], [-18.9, 64], [-18.95, 64.05]])), 13634651.020645142, 1e-5);
  // Über die Datumsgrenze gleich gross wie daneben.
  near(ellipsoidalArea(at([[179.5, 0], [-179.5, 0], [-179.5, 1], [179.5, 1]])), 12308778361.469452, 1e-6);
});

test('Formular: Abschnitte auf- und zuklappen, erweiterte Einstellungen zuerst zu', () => {
  const fields = arrangeFields('contours', [
    { id: 'source', type: 'select' },
    { id: 'interval', type: 'select' },
    { id: 'name', type: 'text' },
    advanced({ id: 'more:base', type: 'text', value: '10' }, ''),
    advanced({ id: 'more:tolerance', type: 'text', value: '' }, ''),
  ], { sections: true });
  const sections = sectionsOf(fields);
  assert.deepEqual(sections.map(({ key }) => key), ['input', 'settings', 'result', 'advanced']);
  assert.deepEqual(sections.map((section) => sectionOpen('contours', section)), [true, true, true, false]);
  assert.equal(changedIn(sections[3]), 1);
  toggleSection('contours', sections[3]);
  assert.equal(sectionOpen('contours', sections[3]), true);
  assert.equal(sectionOpen('hillshade', sections[3]), false);
  toggleSection('contours', sections[3]);
});

test('Formulare von Messen und Karte erstellen', () => {
  assert.equal(measureForm(null).open, false);
  assert.equal(mapLayoutForm(null).open, false);
  const form = mapLayoutForm({ dialog: { open: true, stage: 'form', title: '', paper: 'A4', orientation: 'landscape', scale: 'auto', scales: [{ id: 'auto', label: 'Auto' }] }, maps: [{ id: 'm1', label: 'Karte 1', subtitle: '' }] }, 'm1');
  assert.deepEqual(form.fields.map(({ id }) => id), ['title', 'paper', 'orientation', 'scale']);
  assert.equal(form.list.items[0].active, true);
  assert.equal(form.actions.at(-1).primary, true);
});

test('Attribute: Datum in Schweizer Schreibweise, leerer Wert, Runden', () => {
  const features = ['2026-12-24', '2026-12-26'].map((d, i) => ({ id: i, properties: { d } }));
  assert.deepEqual(byAttribute(features, 'd', '>', '25.12.2026').map(({ id }) => id), [1]);
  assert.deepEqual(byAttribute(features, 'd', '=', '24.12.2026').map(({ id }) => id), [0]);
  assert.deepEqual(byAttribute(features, 'd', '>', ''), []);
  const run = (text) => compileExpression(text, ['x'])({ properties: { x: 1e-7 } });
  assert.equal(run('round([x], 2)'), 0);
  assert.equal(run('round(-2.5)'), -3);
  assert.equal(run('round(1.005, 2)'), 1.01);
  assert.equal(run('round(1250, -2)'), 1300);
});
