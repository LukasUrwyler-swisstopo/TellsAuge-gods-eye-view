import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(
  new URL('../app/startupChrome.js', import.meta.url),
  'utf8',
)
  .replace(/^import .*;\n/gm, '')
  .replace('export function', 'function');

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture({ land = null, waitForView = null, onHidden = null } = {}) {
  const timers = new Map();
  const events = [];
  let restored;
  let nextTimer = 0;
  const controller = new AbortController();
  const context = {
    console,
    setTimeout(fn, delay) {
      const id = ++nextTimer;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    initFirstRunExperience() {
      events.push('welcome');
      return { ready: Promise.resolve(), destroy: () => events.push('welcome:destroy') };
    },
    async initKeySetup() {
      return { destroy: () => events.push('settings:destroy') };
    },
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  const stop = context.startApplicationChrome({
    initializeSettings: context.initKeySetup,
    loadingScreen: {
      classList: { add: (value) => events.push(value) },
    },
    styleManager: {
      initialRestorePromise: new Promise((resolve) => {
        restored = resolve;
      }),
    },
    dataManager: {},
    signal: controller.signal,
    land,
    waitForView,
    onHidden,
  });
  return {
    events,
    stop,
    restored,
    controller,
    fire(delay) {
      for (const [id, task] of timers) {
        if (task.delay === delay) {
          timers.delete(id);
          task.fn();
        }
      }
    },
    timers,
  };
}
async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

test('the start view is applied behind the cover, which hides after restoration and the minimum delay', async () => {
  const f = fixture();
  f.fire(1000);
  await flush();
  assert.deepEqual(f.events, []);
  f.restored();
  await flush();
  assert.deepEqual(f.events, ['welcome', 'hidden']);
  await f.stop();
  assert.deepEqual(f.events.slice(-2), ['welcome:destroy', 'settings:destroy']);
  assert.equal(f.timers.size, 0);
});

test('the intro lands while the start view is still loading; the cover hides once it has landed', async () => {
  const intro = deferred();
  const view = deferred();
  let loaded = null;
  let seen = false;
  const f = fixture({
    land: (promise) => {
      loaded = promise;
      return intro.promise;
    },
    waitForView: () => view.promise,
  });
  f.restored();
  f.fire(1000);
  await flush();
  assert.ok(loaded, 'the flight starts before everything has loaded');
  void loaded.then(() => (seen = true));
  assert.deepEqual(f.events, ['welcome']);
  intro.resolve(true);
  await flush();
  assert.deepEqual(f.events, ['welcome', 'hidden'], 'the characters cover the map');
  assert.equal(seen, false);
  view.resolve(true);
  await flush();
  assert.equal(seen, true);
  await f.stop();
  assert.equal(f.timers.size, 0);
});

test('an intro that did not land leaves the cover until the view has loaded', async () => {
  const view = deferred();
  const f = fixture({ land: async () => false, waitForView: () => view.promise });
  f.restored();
  f.fire(1000);
  await flush();
  assert.deepEqual(f.events, ['welcome']);
  view.resolve(true);
  await flush();
  assert.deepEqual(f.events, ['welcome', 'hidden']);
  await f.stop();
});

test('the cover hides after the maximum wait even if the view never loads', async () => {
  const f = fixture({ waitForView: () => new Promise(() => {}) });
  f.restored();
  f.fire(1000);
  await flush();
  assert.deepEqual(f.events, ['welcome']);
  f.fire(60000);
  await flush();
  assert.deepEqual(f.events, ['welcome', 'hidden']);
  await f.stop();
});

test('shutdown while restore is pending never reveals late welcome UI', async () => {
  const f = fixture();
  f.controller.abort();
  await f.stop();
  f.restored();
  await flush();
  f.fire(1000);
  assert.deepEqual(f.events, ['settings:destroy']);
  assert.equal(f.timers.size, 0);
});

test('shutdown while waiting for the start view never hides the cover late', async () => {
  const view = deferred();
  const f = fixture({ waitForView: () => view.promise });
  f.restored();
  f.fire(1000);
  await flush();
  f.controller.abort();
  await f.stop();
  view.resolve(true);
  await flush();
  assert.deepEqual(f.events, ['welcome', 'welcome:destroy', 'settings:destroy']);
  assert.equal(f.timers.size, 0);
});

test('onHidden follows once the cover has faded out, never after shutdown', async () => {
  let hiddenCalls = 0;
  const f = fixture({ onHidden: () => (hiddenCalls += 1) });
  f.restored();
  f.fire(1000);
  await flush();
  assert.deepEqual(f.events, ['welcome', 'hidden']);
  assert.equal(hiddenCalls, 0, 'not while the cover is still fading');
  f.fire(1000);
  assert.equal(hiddenCalls, 1);
  await f.stop();

  let late = 0;
  const g = fixture({ onHidden: () => (late += 1) });
  g.restored();
  g.fire(1000);
  await flush();
  await g.stop();
  assert.equal(g.timers.size, 0, 'the fade timer is cleared');
  assert.equal(late, 0);
});
