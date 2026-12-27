// STAC-Suche: nur, was im Umkreis der Karte Daten hat; Stichwort und Zeitraum.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccessChecker, isoDate, swissDate } from './stacApi.js';
import { createCoverage, extentVerdict, perimeterOf, stillValid } from './stacCoverage.js';
import { createStacSearchTool, filterCatalog, periodOf } from './stacSearchTool.js';

const BERN = [7.4, 46.9, 7.5, 47];
const world = [-180, -90, 180, 90];

test('Umkreis: etwa so gross wie die Schweiz, bei weitem Ausschnitt dieser selbst', () => {
  const [w, s, e, n] = perimeterOf(BERN);
  assert.ok(e - w >= 4.5 && e - w <= 6, `${e - w}`);
  assert.ok(n - s >= 2 && n - s <= 3, `${n - s}`);
  assert.deepEqual(perimeterOf([-20, 30, 40, 70]), [-20, 30, 40, 70]);
  assert.deepEqual(perimeterOf(world), world);
  const box = perimeterOf(BERN);
  assert.equal(stillValid(box, [7.6, 46.8, 7.7, 46.9]), true, 'kleines Verschieben');
  assert.equal(stillValid(box, [9.6, 46.8, 9.7, 46.9]), false, 'am Rand');
  assert.equal(stillValid(world, BERN), false, 'nach dem Hineinzoomen');
});

test('Ausdehnung: fern, regional oder weltweit', () => {
  const box = perimeterOf(BERN);
  assert.equal(extentVerdict([[166, -47, 179, -34]], box), 'no');
  assert.equal(extentVerdict([[5.9, 45.8, 10.5, 47.9]], box), 'yes');
  assert.equal(extentVerdict([world], box), 'check');
  assert.equal(extentVerdict([], box), 'check');
});

const COG = 'image/tiff; application=geotiff; profile=cloud-optimized';
const collection = (id, bbox, extra = {}) => ({ id, title: id, extent: { spatial: { bbox: [bbox] }, temporal: { interval: [['2019-01-01T00:00:00Z', null]] } }, ...extra });
const item = (id, bbox, date = '2021-06-01T00:00:00Z', host = 'open.example') => ({ id, bbox, properties: { datetime: date }, assets: { data: { type: COG, href: `https://${host}/${id}.tif` } } });

function fakeStac() {
  const asked = [];
  const json = (body) => ({ ok: true, status: 200, json: async () => structuredClone(body) });
  const fetchImpl = async (input) => {
    const url = new URL(input);
    asked.push(input);
    if (url.host === 'open.example') return { ok: true, status: 206 };
    if (url.host === 'closed.example') throw new TypeError('Failed to fetch');
    if (url.pathname.endsWith('/collections'))
      return json({ collections: [collection('dem-regional', [6, 46, 9, 48]), collection('sentinel-global', world), collection('empty-global', world), collection('locked-global', world), collection('far', [100, 0, 110, 10])] });
    if (url.pathname.endsWith('/search')) {
      const id = url.searchParams.get('collections');
      const [w, , e] = url.searchParams.get('bbox').split(',').map(Number);
      if (id === 'empty-global') return json({ features: [] });
      if (id === 'locked-global') return json({ features: [item('l', BERN, undefined, 'closed.example')] });
      // Daten nur im Umkreis, nicht im Ausschnitt, und nur 2021.
      if (e - w < 1) return json({ features: [] });
      const range = url.searchParams.get('datetime');
      if (range && !/^\.\.|2021/.test(range)) return json({ features: [] });
      return json({ features: [item('weit', [9, 47, 9.1, 47.1], '2021-08-01T00:00:00Z'), item('nah', [7.6, 46.9, 7.7, 47])] });
    }
    return { ok: false, status: 404 };
  };
  return { fetchImpl, asked };
}

test('Prüfung: fern, leer und gesperrt fallen weg; das Ergebnis wird gemerkt', async () => {
  const { fetchImpl, asked } = fakeStac();
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  const provider = { id: 'p', title: 'P', url: 'https://stac.example/v1', access: 'free' };
  const away = { id: 'nz', title: 'NZ', url: 'https://nz.example/v1', access: 'free', area: [166, -47, 179, -34] };
  const make = () => createCoverage({ fetchImpl, access: createAccessChecker({ fetchImpl, storage }), storage });
  const coverage = make();
  await coverage.update(BERN, [provider, away]);
  assert.deepEqual(coverage.collectionsOf(provider).map((entry) => entry.id).sort(), ['dem-regional', 'sentinel-global']);
  assert.equal(coverage.collectionsOf(away).length, 0);
  assert.ok(!asked.some((url) => url.includes('nz.example') || url.includes('collections=far')), 'ferne werden gar nicht gefragt');
  assert.equal(coverage.busy, false);
  const before = asked.filter((url) => url.includes('/search')).length;
  const again = make();
  await again.update(BERN, [provider]);
  assert.equal(again.collectionsOf(provider).length, 2);
  assert.equal(asked.filter((url) => url.includes('/search')).length, before, 'aus dem Speicher');
});

test('Stichwort und Thema filtern Collections, daraus folgen die Anbieter', () => {
  const entry = (id, title, themes) => ({ id, title, themes, text: '' });
  const groups = [
    { provider: { id: 'a', title: 'Satelliten AG' }, collections: [entry('s2', 'Sentinel-2', ['eo'])] },
    { provider: { id: 'be', title: 'Kanton Bern' }, collections: [entry('d', 'Digitales Terrainmodell', ['heights']), entry('o', 'Orthofoto 2020', ['ortho'])] },
    { provider: { id: 'ch', title: 'swisstopo' }, collections: [entry('ch.swisstopo.swissalti3d', 'swissALTI3D', ['heights'])] },
  ];
  const ids = (options) => filterCatalog(groups, options).map(({ provider, list }) => `${provider.id}:${list.map((item_) => item_.id)}`);
  assert.deepEqual(ids({ keyword: 'Höhenmodell' }).sort(), ['be:d', 'ch:ch.swisstopo.swissalti3d']);
  assert.deepEqual(ids({ keyword: 'Bern' }), ['be:d,o'], 'Name des Anbieters: alle seine Collections');
  assert.deepEqual(ids({ keyword: 'Bern Orthofoto' }), ['be:o'], 'beide Wörter');
  assert.deepEqual(ids({ theme: 'eo' }), ['a:s2']);
  assert.deepEqual(ids({ keyword: 'Vulkan' }), []);
});

test('Zeitraum: Schweizer Datum, Jahr, von–bis', () => {
  assert.equal(isoDate('13.03.2023'), '2023-03-13');
  assert.equal(isoDate('1.3.23'), '2023-03-01');
  assert.equal(isoDate('31.02.2023'), '');
  assert.equal(swissDate('2023-03-13'), '13.03.2023');
  assert.deepEqual(periodOf({ period: 'range', from: '13.03.2023', to: '' }), { from: '2023-03-13', to: '' });
  assert.deepEqual(periodOf({ period: 'range', from: '2022', to: '2023' }), { from: '2022-01-01', to: '2023-12-31' });
  assert.deepEqual(periodOf({ period: 'year', year: '2023' }), { from: '2023', to: '2023' });
  assert.deepEqual(periodOf({ period: 'all', year: '2023', from: 'x' }), { from: '', to: '' });
  assert.ok(periodOf({ period: 'range', from: '14.03.2023', to: '13.03.2023' }).error);
  assert.ok(periodOf({ period: 'range', from: 'gestern' }).error);
});

test('Suche: nichts im Ausschnitt → das Nächste im Umkreis, falscher Zeitraum → was es gibt', async (context) => {
  const { fetchImpl } = fakeStac();
  let view = null;
  // Nur die eigene Adresse antwortet; alle anderen Anbieter sind nicht erreichbar.
  const only = (url, init) => (/stac\.example|open\.example|closed\.example/.test(url) ? fetchImpl(url, init) : Promise.reject(new TypeError('offline')));
  context.mock.method(console, 'info', () => {});
  context.mock.method(console, 'warn', () => {});
  const tool = createStacSearchTool({ fetchImpl: only, area: () => ({ wgs84: BERN }), publish: (_, next) => (view = next) });
  const until = async (ready) => {
    for (let i = 0; i < 100 && !ready(); i += 1) await new Promise((done) => setTimeout(done, 50));
    assert.ok(ready(), 'Zeit abgelaufen');
  };
  const field = (id) => view.fields.find((entry) => entry.id === id);
  tool.open();
  try {
    tool.field('customUrl', 'https://stac.example/v1');
    tool.action('loadCustom');
    await until(() => field('collection').options.length === 2);
    assert.deepEqual(field('provider').options.map((entry) => entry.value), ['all', '@draw', 'custom', '@own']);
    tool.field('keyword', 'Sentinel');
    assert.deepEqual(field('collection').options.map((entry) => entry.value), ['custom|sentinel-global']);
    tool.action('search');
    await until(() => !view.busy);
    assert.deepEqual(view.list.items.map((entry) => entry.id), ['nah', 'weit']);
    assert.match(view.list.items[0].subtitle, /01\.06\.2021/);
    tool.field('period', 'range');
    tool.field('from:done', '1.1.2015');
    tool.field('to:done', '31.12.2015');
    assert.equal(field('from').value, '01.01.2015');
    tool.action('search');
    await until(() => !view.busy);
    assert.equal(view.message.kind, 'warn');
    assert.match(view.message.text, /01\.06\.2021.*01\.08\.2021/);
    assert.equal(view.list.items.length, 2);
  } finally {
    tool.close();
  }
});
