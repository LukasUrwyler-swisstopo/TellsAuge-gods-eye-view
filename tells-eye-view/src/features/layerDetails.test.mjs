import test from 'node:test';
import assert from 'node:assert/strict';
import { crsSections, extentSections, heightRows, layerDetailTabs } from './layerDetails.js';

const BERN = [7.4, 46.9, 7.5, 47];
const values = (section) => Object.fromEntries(section.rows.map(({ label, value }) => [label, value]));

test('Ausdehnung im eigenen System, in LV95 und in WGS 84', () => {
  const own = extentSections({ bbox: BERN, box: [2_600_000, 1_199_000, 2_601_000, 1_200_000], epsg: 2056 });
  assert.equal(own.length, 2);
  assert.match(own[0].title, /EPSG:2056/);
  assert.match(Object.values(values(own[0])).join(' '), /600.?000[.,]00 m/);
  assert.match(own[1].title, /EPSG:4326/);
  assert.equal(extentSections({ bbox: null }).length, 0);
  assert.equal(extentSections({ bbox: [100, 10, 101, 11], epsg: 4326 }).length, 1, 'ausserhalb der Schweiz kein LV95');
});

test('Koordinatensystem mit Projektion, Höhensystem und PROJ-Text', () => {
  const sections = crsSections({ epsg: 2056, heights: 'LN02' });
  assert.ok(sections.some(({ code }) => code?.includes('+proj=somerc')));
  assert.ok(sections.some(({ rows }) => rows?.some(({ value }) => value === 'EPSG:5728')));
  assert.ok(sections.some(({ rows }) => rows?.some(({ value }) => value === 'Swiss Oblique Mercator')));
});

test('Register eines Vektor-Layers: Felder mit Belegung und Wertebereich', () => {
  const point = (properties) => ({ geometry: { type: 'Point', coordinates: [7.45, 46.95] }, properties });
  const tabs = layerDetailTabs({ source: [], epsg: 4326, bbox: BERN, vector: { features: [point({ h: 1, n: 'a' }), point({ h: 5, n: '' })], shown: 2, fields: [{ name: 'h', type: 'Zahl' }, { name: 'n', type: 'Text' }] } });
  assert.deepEqual(tabs.map(({ id }) => id), ['source', 'extent', 'crs', 'fields', 'metadata']);
  const [h, n] = tabs.find(({ id }) => id === 'fields').table;
  assert.equal(h.filled, '2');
  assert.equal(h.range, '1 … 5');
  assert.equal(n.filled, '1');
});

test('Ein gerechnetes Raster zeigt Grösse, Zellen und Statistik', () => {
  const tabs = layerDetailTabs({ source: [], epsg: 2056, bbox: BERN, grid: { width: 200, height: 100, res: 0.5 }, unit: 'm', statistics: [{ label: 'Mean', value: '1' }] });
  const raster = tabs.find(({ id }) => id === 'raster');
  assert.equal(raster.sections.length, 2);
  assert.ok(raster.sections[0].rows.some(({ value }) => value === '200 × 100'));
});

test('Höhensystem: EPSG-Code zum Namen, unbekannte bleiben, wie angegeben', () => {
  const code = (text) => heightRows(text).find((entry) => /^EPSG/.test(entry?.value ?? ''))?.value ?? null;
  assert.equal(code('LN02'), 'EPSG:5728');
  assert.equal(code('LHN95 height'), 'EPSG:5729');
  assert.equal(code('LN02 (EPSG:5728)'), 'EPSG:5728');
  assert.equal(code('Irgendwas'), null);
  assert.equal(code(''), null);
});
