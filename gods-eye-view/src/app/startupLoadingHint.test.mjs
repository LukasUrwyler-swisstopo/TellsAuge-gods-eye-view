import test from 'node:test';
import assert from 'node:assert/strict';
import { showStartupLoadingHint } from './startupLoadingHint.js';

/** Ein Cesium-Ereignis: addEventListener gibt das Abmelden zurück. */
function event() {
  const listeners = new Set();
  return {
    addEventListener: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    raise: (...args) => [...listeners].forEach((fn) => fn(...args)),
    get size() {
      return listeners.size;
    },
  };
}

function setup({ tilesLoaded = false } = {}) {
  let clock = 0;
  const timers = [];
  const tileset = { tilesLoaded, tileLoadProgressEvent: event(), allTilesLoaded: event() };
  const shown = [];
  const cleared = [];
  const stop = showStartupLoadingHint({
    viewer: { scene: { requestRender() {} } },
    tileset,
    show: (label, options) => shown.push({ label, ...options }),
    clear: (label) => cleared.push(label),
    now: () => clock,
    setTimer: (fn, ms) => (timers.push({ fn, at: ms, repeat: false }), timers.length - 1),
    clearTimer: (id) => timers[id] && (timers[id].fn = null),
    setRepeat: (fn, ms) => (timers.push({ fn, every: ms, repeat: true }), timers.length - 1),
    clearRepeat: (id) => timers[id] && (timers[id].fn = null),
  });
  const advance = (ms) => {
    clock += ms;
    for (const timer of timers) {
      if (!timer.fn) continue;
      if (timer.repeat) timer.fn();
      else if (clock >= timer.at) {
        const fn = timer.fn;
        timer.fn = null;
        fn();
      }
    }
  };
  return { tileset, shown, cleared, stop, advance };
}

test('Start: blauer Ladehinweis mit den ausstehenden Kacheln, bis der erste Blick geladen ist', () => {
  const s = setup();
  assert.equal(s.shown.length, 1);
  assert.equal(s.shown[0].label, 'Loading the display data …');
  assert.equal(s.shown[0].state, 'loading');
  assert.equal(s.shown[0].persistent, true);
  assert.equal(s.shown[0].detail, 'Google 3D');

  s.advance(300);
  s.tileset.tileLoadProgressEvent.raise(120, 8);
  assert.equal(s.shown.at(-1).detail, 'Google 3D: 128 tiles to go');
  // Zu früh für ein neues Bild: gedrosselt.
  s.advance(50);
  s.tileset.tileLoadProgressEvent.raise(90, 4);
  assert.equal(s.shown.at(-1).detail, 'Google 3D: 128 tiles to go');

  // Fertig, aber noch vor der Mindestzeit: bleibt stehen, dann weg.
  s.tileset.tilesLoaded = true;
  s.tileset.tileLoadProgressEvent.raise(0, 0);
  s.tileset.allTilesLoaded.raise();
  assert.equal(s.cleared.length, 0);
  s.advance(600);
  assert.deepEqual(s.cleared, ['Loading the display data …']);
  assert.equal(s.tileset.tileLoadProgressEvent.size, 0, 'listeners removed');
  s.stop();
  assert.equal(s.cleared.length, 1, 'finishing twice clears once');
});

test('Start: spätestens nach der Frist verschwindet der Hinweis', () => {
  const s = setup();
  s.tileset.tileLoadProgressEvent.raise(500, 0);
  s.advance(90_000);
  assert.equal(s.cleared.length, 1);
});
