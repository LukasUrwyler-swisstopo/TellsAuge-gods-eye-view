import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onTileLoadProgress } from './tileLoadProgress.js';
import { showLoaderTileCount } from './loaderTileCount.js';
import { showLoaderStacCount, stacLoadText } from './loaderStacCount.js';

/** Ein Cesium-Event wie Event.addEventListener: gibt das Abmelden zurück. */
function event() {
  const listeners = new Set();
  return {
    addEventListener(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    raise: (...args) => [...listeners].forEach((fn) => fn(...args)),
    get size() {
      return listeners.size;
    },
  };
}

test('Google 3D meldet über loadProgress, der Globus über tileLoadProgressEvent', () => {
  const tileset = { loadProgress: event() };
  const globe = { tileLoadProgressEvent: event() };
  const seen = [];
  const offTileset = onTileLoadProgress(tileset, (n) => seen.push(['3d', n]));
  const offGlobe = onTileLoadProgress(globe, (n) => seen.push(['globe', n]));
  tileset.loadProgress.raise(40, 3);
  globe.tileLoadProgressEvent.raise(12);
  assert.deepEqual(seen, [['3d', 43], ['globe', 12]]);
  offTileset();
  offGlobe();
  assert.equal(tileset.loadProgress.size, 0);
  assert.equal(globe.tileLoadProgressEvent.size, 0);
  assert.equal(typeof onTileLoadProgress(null, () => {}), 'function');
});

test('die Zeile im Titelfeld zählt, bis die Ladeanzeige ausgeblendet ist', () => {
  const classes = new Set();
  const screen = { classList: { contains: (name) => classes.has(name) } };
  const element = { textContent: '', closest: () => screen };
  const tileset = { loadProgress: event() };
  let tick = null;
  let cleared = false;
  showLoaderTileCount({
    element,
    source: tileset,
    name: 'Google 3D',
    setRepeat: (fn) => ((tick = fn), 1),
    clearRepeat: () => (cleared = true),
  });
  tick();
  assert.equal(element.textContent, '', 'vor der ersten Meldung leer');
  tileset.loadProgress.raise(120, 8);
  tick();
  assert.equal(element.textContent, 'Google 3D – tiles loading: 128');
  tileset.loadProgress.raise(0, 0);
  tick();
  assert.equal(element.textContent, 'Google 3D – tiles loading: 0');
  classes.add('hidden');
  tick();
  assert.ok(cleared, 'Takt beendet');
  assert.equal(tileset.loadProgress.size, 0, 'abgemeldet');
});

test('STAC-Zeile: Zwischenstand, dann Endstand, ohne Brücke leer', () => {
  assert.equal(stacLoadText(null), '');
  assert.equal(stacLoadText({ ok: true, loadJob: 'a1', loadedSoFar: 3000 }), 'STAC – items loading: 3,000');
  assert.equal(stacLoadText({ ok: true, loadJob: null, itemsLoaded: 4200 }), 'STAC – items loaded: 4,200');
  assert.equal(stacLoadText({ ok: true, loadJob: null, itemsLoaded: 0, loadError: 'HTTP 500' }), 'STAC – item list not loaded');
});

test('STAC-Zeile fragt die Brücke, bis die Liste geladen ist', async () => {
  const answers = [
    { ok: false, status: 503 },
    { ok: true, body: { ok: true, loadJob: 'a1', loadedSoFar: 1000 } },
    { ok: true, body: { ok: true, loadJob: null, itemsLoaded: 2500 } },
  ];
  const element = { textContent: '', closest: () => ({ classList: { contains: () => false } }) };
  const texts = [];
  let next = null;
  const fetchImpl = async (url, init) => {
    assert.equal(url, '/stac-bridge/api/status');
    assert.equal(init.headers['X-GEV-Request'], '1');
    const answer = answers.shift();
    return { ok: answer.ok, json: async () => answer.body };
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  showLoaderStacCount({ element, fetchImpl, setTimer: (fn) => ((next = fn), 1), clearTimer: () => {} });
  for (let i = 0; i < 3; i += 1) {
    await settle();
    texts.push(element.textContent);
    if (i < 2) {
      assert.ok(next, 'fragt weiter');
      const run = next;
      next = null;
      run();
    }
  }
  assert.deepEqual(texts, ['', 'STAC – items loading: 1,000', 'STAC – items loaded: 2,500']);
  assert.equal(next, null, 'nach dem Endstand keine weitere Abfrage');
});

test('ohne Zeile oder Quelle geschieht nichts', () => {
  const stop = showLoaderTileCount({ element: null, source: {}, name: 'x', setRepeat: () => assert.fail() });
  assert.equal(typeof stop, 'function');
  stop();
});
