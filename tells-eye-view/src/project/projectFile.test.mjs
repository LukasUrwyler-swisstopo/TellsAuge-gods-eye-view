// Projektdatei: packen und lesen, defekte Dateien ablehnen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PROJECT_MAGIC, PROJECT_VERSION, packProject, unpackProject } from './projectFile.js';
import { packLines, unpackLines } from './projectState.js';
import { createDrawOrder } from '../ui/layerPanel/drawOrder.js';
import { savedContext } from '../import/stacInfo.js';

const code = (expected) => (error) => error.code === expected;

test('Projektdatei: Raster, lokale Dateien und Sonderwerte kommen unverändert zurück', async () => {
  const values = Float32Array.from({ length: 1000 }, (_, i) => (i % 7 ? i / 3 : NaN));
  const file = new File([new Uint8Array([1, 2, 3, 250])], 'höhen.tif', { type: 'image/tiff' });
  const state = { grid: { width: 10, height: 100, values }, same: values, empty: new Float64Array(0), file, list: [1, NaN, null, -Infinity], text: 'Zürich – «Test»', nested: [{ a: [{ b: true }] }], skip: () => 1 };
  const back = await unpackProject(await packProject(state));
  assert.deepEqual(back.grid.values, values);
  assert.deepEqual(back.same, values);
  assert.equal(back.empty.length, 0);
  assert.equal(back.file.name, 'höhen.tif');
  assert.deepEqual([...new Uint8Array(await back.file.arrayBuffer())], [1, 2, 3, 250]);
  assert.deepEqual(back.list, [1, NaN, null, -Infinity]);
  assert.equal(back.text, state.text);
  assert.deepEqual(back.nested, state.nested);
  assert.ok(!('skip' in back));
});

test('Projektdatei: fremde, abgeschnittene und neuere Dateien werden abgelehnt', async () => {
  const blob = await packProject({ values: new Float32Array(100).fill(3), file: new File(['abc'], 'a.txt') });
  await assert.rejects(unpackProject(new Blob(['{"type":"FeatureCollection"}   …'])), code('format'));
  await assert.rejects(unpackProject(new Blob([])), code('format'));
  await assert.rejects(unpackProject(blob.slice(0, blob.size - 1)), code('format'));
  await assert.rejects(unpackProject(blob.slice(0, 60)), code('format'));
  const json = new TextEncoder().encode(JSON.stringify({ app: 'tells-auge', version: PROJECT_VERSION + 1, blocks: [], state: {} }));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, json.length, true);
  await assert.rejects(unpackProject(new Blob([PROJECT_MAGIC, length, json])), code('version'));
});

test('Projekt: Höhenlinien, Darstellungsreihenfolge und STAC-Angaben', () => {
  const lines = [{ level: 500, index: true, coords: [[1, 2], [3, 4.5]] }, { level: 510, index: false, coords: [[5, 6]] }];
  assert.deepEqual(unpackLines(packLines(lines)), lines);
  const entries = ['a', 'b', 'c'].map((id) => ({ id, path: ['G'] }));
  const order = createDrawOrder({ entries, storage: null });
  order.move('c', { before: 'a' });
  const other = createDrawOrder({ entries, storage: null });
  other.restore(order.snapshot());
  assert.deepEqual(other.flat(), ['c', 'a', 'b']);
  other.restore(null);
  assert.deepEqual(other.flat(), ['a', 'b', 'c']);
  // Links aus einer fremden Datei: nur http(s).
  const stac = savedContext({ provider: { id: 'x', url: 'javascript:alert(1)' }, collection: { id: 'c' }, asset: { key: 'k', href: 'https://example.org/a.tif' }, itemUrl: 'data:text/html,x' });
  assert.equal(stac.provider.url, null);
  assert.equal(stac.itemUrl, null);
  assert.equal(stac.asset.href, 'https://example.org/a.tif');
});
