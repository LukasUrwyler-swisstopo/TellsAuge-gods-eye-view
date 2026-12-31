import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { initExportDialog } from './exportDialog.js';
import { boxOfGeometries, layerMetadata, mergeAbout, periodOf, qmdText, resolveAbout } from './layerMetadata.js';
import { stacAbout } from '../import/stacInfo.js';
import { sourceAbout } from '../gisTools/rasterSources.js';
import { openCog } from '../data/cogReader.js';

/** Jeder exportierte Layer trägt Ausdehnung, Herkunft, Lizenz und Zeitstand. */

const about = async () => ({
  abstract: 'Höhen & Gletscher "Süd"',
  source: 'swisstopo · Zürich © 2025',
  dataDate: { start: '2025-09-06T00:00:00.000Z', time: false },
  organisations: ['swisstopo'],
  licences: ['OGD swisstopo'],
  links: [{ name: 'Datei', url: 'https://example.org/a.tif?x=1&y=2' }, { name: 'lokal', url: 'C:/privat/a.tif' }],
  keywords: ['Neigung'],
  history: ['Neigung · Horn (1981)'],
});
const values = Float32Array.from({ length: 200 }, (_, i) => 1000 + i);
const grid = { originX: 2_600_000, originY: 1_200_000, width: 20, height: 10, res: 0.5, epsg: 2056, values };
const raster = { kind: 'raster', title: 'Neigung Süd', baseName: 'neigung', about, sourceEpsg: 2056, raster: { grid, heights: true, unit: '°', style: { mode: 'single', bands: [0], ramp: 'viridis', min: [1000], max: [1200] } } };
const shape = (id, kind, geometry) => ({ id, name: id, kind, color: 'primary', geometry, properties: { a: 1 } });
const vector = {
  kind: 'vector', title: 'Drawing', baseName: 'zeichnung', sourceEpsg: 4326,
  vector: { features: [
    shape('p', 'point', { type: 'Point', coordinates: [7.5, 46.9] }),
    shape('l', 'line', { type: 'LineString', coordinates: [[7.4, 46.8], [7.6, 47]] }),
    shape('f', 'polygon', { type: 'Polygon', coordinates: [[[7.4, 46.8], [7.5, 46.8], [7.5, 46.9], [7.4, 46.8]]] }),
  ] },
};

/** Der Canvas des Browsers, soweit der PNG-Export ihn braucht. */
globalThis.OffscreenCanvas ??= class {
  constructor(width, height) {
    Object.assign(this, { width, height });
  }
  getContext() {
    return { createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: (image) => (this.data = image.data) };
  }
  async convertToBlob() {
    const chunk = (type, data) => {
      const body = Buffer.concat([Buffer.from(type), data]);
      const out = Buffer.alloc(body.length + 8);
      out.writeUInt32BE(data.length, 0);
      body.copy(out, 4);
      out.writeUInt32BE(crc32(body), body.length + 4);
      return out;
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(this.width, 0);
    head.writeUInt32BE(this.height, 4);
    head.set([8, 6, 0, 0, 0], 8);
    const rows = Array.from({ length: this.height }, (_, y) => [Buffer.from([0]), Buffer.from(this.data.slice(y * this.width * 4, (y + 1) * this.width * 4))]).flat();
    return new Blob([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
  }
};

async function exported(descriptor, fields) {
  const files = [];
  let view = null;
  const dialog = initExportDialog({
    publish: (next) => (view = next),
    saver: { canPickFolder: false, download: (name, bytes) => files.push({ name, bytes }) },
    fetchImpl: async () => { throw new Error('offline'); },
  });
  dialog.open(descriptor);
  for (const [id, value] of Object.entries(fields)) dialog.field(id, value);
  dialog.action('export');
  for (let i = 0; i < 400 && !files.length && view?.message?.kind !== 'error'; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(files.length, `no file for ${JSON.stringify(fields)}: ${view?.message?.text}`);
  dialog.destroy();
  for (const file of files) file.bytes = file.bytes instanceof Blob ? new Uint8Array(await file.bytes.arrayBuffer()) : file.bytes;
  // Zum Prüfen in QGIS: META_OUT=<Ordner> schreibt die Dateien.
  if (process.env.META_OUT) {
    const dir = process.env.META_OUT;
    mkdirSync(dir, { recursive: true });
    for (const file of files) writeFileSync(`${dir}/${file.name.replace('.', `_${fields.format}.`)}`, file.bytes);
  }
  return files;
}
const text = (file) => new TextDecoder().decode(file.bytes);

test('every raster format comes with a .qmd holding the exact extent', async () => {
  for (const format of ['cog', 'tif', 'asc', 'xyz', 'png']) {
    const files = await exported(raster, { format });
    const qmd = files.find((file) => file.name === 'neigung.qmd');
    assert.ok(qmd, format);
    const xml = text(qmd);
    assert.match(xml, /<spatial dimensions="2" crs="EPSG:2056" minx="2600000" miny="1199995" maxx="2600010" maxy="1200000"/);
    assert.match(xml, /<start>2025-09-06T00:00:00Z<\/start><end>2025-09-06T23:59:59Z<\/end>/);
    assert.match(xml, /<license>OGD swisstopo<\/license>/);
    assert.match(xml, /Höhen &amp; Gletscher &quot;Süd&quot;/);
    assert.match(xml, /a\.tif\?x=1&amp;y=2/);
    assert.doesNotMatch(xml, /privat/);
    assert.equal(files.some((file) => file.name === `neigung.${format}.aux.xml`), format === 'png' || format === 'xyz');
  }
});

test('GeoTIFF carries the same metadata, umlauts as character references', async () => {
  const [tif] = await exported(raster, { format: 'tif' });
  const ascii = Buffer.from(tif.bytes).toString('latin1');
  assert.match(ascii, /<Item name="LICENSE">OGD swisstopo<\/Item>/);
  assert.match(ascii, /Z&#252;rich &#169; 2025/);
  assert.match(ascii, /<Item name="EXTENT">2600000\.000 1199995\.000 2600010\.000 1200000\.000<\/Item>/);
});

test('a raster function (streamed GeoTIFF) is described as well', async () => {
  const fn = {
    box: [2_600_000, 1_199_995, 2_600_010, 1_200_000], origin: [2_600_000, 1_200_000], res: 0.5, pixelSize: 0.5, nativeRes: 0.5,
    crs: { epsg: 2056, name: 'LV95', geographic: false },
    computeBlock: async ({ width, height }) => new Float32Array(width * height).fill(3),
  };
  const files = await exported({ ...raster, baseName: 'funktion', raster: { ...raster.raster, grid: undefined, function: fn } }, { format: 'cog' });
  assert.deepEqual(files.map((file) => file.name), ['funktion.tif', 'funktion.qmd']);
  assert.match(text(files[1]), /maxx="2600010"/);
});

test('a photo grid (data cube slice) is exported as three 8-bit bands', async () => {
  const rgba = new Uint8ClampedArray(200 * 4);
  for (let i = 0; i < 200; i += 1) rgba.set([10, 120, 240, i < 20 ? 0 : 255], i * 4);
  const [file] = await exported({ ...raster, baseName: 'bild', raster: { ...raster.raster, heights: false, grid: { ...grid, values: new Float32Array(200), rgba }, style: { mode: 'rgb', bands: [0, 1, 2], min: [0, 0, 0], max: [255, 255, 255] } } }, { format: 'cog' });
  const bytes = Buffer.from(file.bytes);
  const cog = await openCog('https://example.org/bild.tif', { fetchImpl: async (_, { headers = {} } = {}) => {
    const [, from, to] = /bytes=(\d+)-(\d*)/.exec(headers.Range ?? headers.range ?? '') ?? [null, 0, ''];
    const part = bytes.subarray(Number(from), to ? Number(to) + 1 : undefined);
    return new Response(part, { status: 206, headers: { 'content-range': `bytes ${from}-${Number(from) + part.length - 1}/${bytes.length}` } });
  } });
  assert.equal(cog.bits, 8);
  assert.equal(cog.samples ?? cog.bands, 3);
});

test('vector formats: .qmd beside the file, inside the ZIP per shapefile', async () => {
  for (const format of ['geojson', 'kml', 'gpx', 'dxf', 'csv']) {
    const files = await exported(vector, { format });
    const xml = text(files.find((file) => file.name === 'zeichnung.qmd'));
    if (format === 'kml' || format === 'gpx') assert.match(xml, /crs="EPSG:4326" minx="7.4" miny="46.8" maxx="7.6" maxy="47"/);
    assert.match(xml, /<spatial /);
  }
  const [zip] = await exported(vector, { format: 'shp', crs: '4326' });
  const names = [...new Set(Buffer.from(zip.bytes).toString('latin1').match(/zeichnung\w*\.(?:shp|qmd)/g))];
  const bases = (extension) => names.filter((name) => name.endsWith(extension)).map((name) => name.slice(0, -4)).sort();
  assert.equal(bases('.shp').length, 3);
  assert.deepEqual(bases('.qmd'), bases('.shp'));
});

test('period, box and inheritance from the sources', async () => {
  assert.deepEqual(periodOf({ start: '2024-01-01T00:00:00Z', year: true }), { start: '2024-01-01T00:00:00Z', end: '2024-12-31T23:59:59Z' });
  assert.equal(periodOf(null), null);
  assert.equal(boxOfGeometries([]), null);
  const merged = mergeAbout({ history: ['b'] }, [
    { dataDate: { start: '2020-05-01T00:00:00Z' }, licences: ['x'], history: ['a'] },
    { dataDate: { start: '2023-06-01T00:00:00Z' }, licences: ['x'], organisations: ['y'] },
  ]);
  assert.deepEqual(merged.licences, ['x']);
  assert.deepEqual(merged.history, ['a', 'b']);
  assert.equal(merged.dataDate.start, '2020-05-01T00:00:00Z');
  assert.match(merged.dataDate.end, /^2023-06-01T23:59:59/);
  assert.deepEqual(await resolveAbout(async () => { throw new Error('offline'); }), {});
  // Ohne Herkunft bleiben Lizenz und Rechte leer statt erfunden.
  const bare = qmdText(layerMetadata({ title: 'A', crs: { epsg: 2056, name: 'LV95' }, box: null, kind: 'vector' }), 'A.shp');
  assert.doesNotMatch(bare, /<license>|<rights>|<spatial /);
});

test('sources: special flights and STAC assets name provider and licence', () => {
  const flight = sourceAbout({ kind: 'asset', asset: { href: 'https://data.geo.admin.ch/x/kry-2025-09-06t12150000.tif', date: '2025-09-06', name: 'x' } });
  assert.deepEqual(flight.organisations, ['swisstopo']);
  assert.equal(flight.dataDate.start.slice(0, 10), '2025-09-06');
  const stac = { provider: { id: 'bern', title: 'Kanton Bern' }, collection: { id: 'c', title: 'Wald' }, itemId: 'i', asset: { key: 'a', href: 'https://example.org/a.zip' }, properties: {}, links: [] };
  const got = stacAbout(stac, { title: 'Wald', license: 'CC-BY-4.0', providers: [{ name: 'AWN', roles: ['producer'] }, { name: 'Host', roles: ['host'] }] });
  assert.deepEqual(got.organisations, ['AWN']);
  assert.deepEqual(got.licences, ['CC-BY-4.0']);
});
