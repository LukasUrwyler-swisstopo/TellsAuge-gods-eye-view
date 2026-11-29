import test from 'node:test';
import assert from 'node:assert/strict';
import { rainPalette, stackShare } from './loaderIntro.js';
import { cameraMoved, waitForStartView } from './startViewReady.js';

test('Intro: Stapel am Anfang leer, am Ende überall voll, dazwischen wellig', () => {
  for (let c = 0; c < 200; c += 1) {
    assert.equal(stackShare(0, c), 0);
    assert.equal(stackShare(1, c), 1);
  }
  const middle = Array.from({ length: 200 }, (_, c) => stackShare(0.5, c));
  assert.ok(Math.max(...middle) - Math.min(...middle) > 0.05, 'jagged top edge');
  assert.ok(stackShare(0.3, 10) <= stackShare(0.6, 10), 'only grows');
});

test('Startansicht geladen: erst wenn die Kamera steht und Google 3D alles geladen hat, seit der Ruhezeit', async () => {
  let clock = 0;
  let tick = null;
  const listeners = [];
  const tileset = {
    tilesLoaded: false,
    tileLoadProgressEvent: { addEventListener: (fn) => (listeners.push(fn), () => listeners.splice(listeners.indexOf(fn), 1)) },
  };
  const camera = { positionWC: { x: 0, y: 0, z: 0 }, heading: 0, pitch: -0.5 };
  const viewer = { camera, scene: { globe: { show: false }, requestRender() {} } };
  const progress = [];
  let resolved = null;
  void waitForStartView({
    viewer,
    tileset,
    onProgress: (pending) => progress.push(pending),
    quietMs: 1200,
    now: () => clock,
    setRepeat: (fn) => ((tick = fn), 1),
    clearRepeat: () => (tick = null),
  }).then((value) => (resolved = value));
  const step = async (ms) => {
    clock += ms;
    tick?.();
    await Promise.resolve();
  };
  // Anflug: die Kamera bewegt sich.
  camera.positionWC = { x: 100, y: 0, z: 0 };
  await step(250);
  tileset.tilesLoaded = true;
  camera.positionWC = { x: 200, y: 0, z: 0 };
  await step(250);
  assert.equal(resolved, null, 'still flying');
  // Steht, aber es laden noch Kacheln.
  listeners[0](12, 3);
  await step(250);
  await step(1500);
  assert.equal(resolved, null, 'tiles pending');
  assert.deepEqual(progress, [15]);
  listeners[0](0, 0);
  await step(250);
  await step(1000);
  assert.equal(resolved, null, 'quiet time not yet over');
  await step(250);
  assert.equal(resolved, true);
  assert.equal(tick, null, 'polling stopped');
  assert.equal(listeners.length, 0, 'listener removed');
  assert.equal(cameraMoved([0, 0, 0, 0, 0], [0.1, 0, 0, 0, 0]), false);
});

test('Startansicht geladen: ein alter Wert reicht nicht, es braucht gerenderte Bilder mit "geladen"', async () => {
  let clock = 0;
  let tick = null;
  const renders = [];
  const tileset = { tilesLoaded: true, tileLoadProgressEvent: { addEventListener: () => () => {} } };
  const camera = { positionWC: { x: 0, y: 0, z: 0 }, heading: 0, pitch: -0.5 };
  const scene = {
    globe: { show: false },
    requested: 0,
    requestRender() {
      this.requested += 1;
    },
    postRender: { addEventListener: (fn) => (renders.push(fn), () => renders.splice(renders.indexOf(fn), 1)) },
  };
  let resolved = null;
  void waitForStartView({
    viewer: { camera, scene },
    tileset,
    minFrames: 3,
    quietMs: 500,
    now: () => clock,
    setRepeat: (fn) => ((tick = fn), 1),
    clearRepeat: () => (tick = null),
  }).then((value) => (resolved = value));
  const step = async (ms, frames = 0) => {
    for (let i = 0; i < frames; i += 1) renders[0]?.();
    clock += ms;
    tick?.();
    await Promise.resolve();
  };
  await step(250);
  await step(1000);
  assert.equal(resolved, null, 'no frame rendered yet: the old value does not count');
  assert.ok(scene.requested >= 2, 'renders are requested while waiting');
  await step(250, 3);
  await step(600);
  assert.equal(resolved, true);
  assert.equal(renders.length, 0, 'render listener removed');
});

test('Intro: Regen in den Farben der ASCII-Art, dunkle Stellen sichtbar, Kopf heller', () => {
  const { trail, head } = rainPalette(new Uint8ClampedArray([200, 150, 100, 255, 10, 20, 30, 255]));
  assert.deepEqual(trail, ['rgb(200, 150, 100)', 'rgb(50, 60, 70)']);
  assert.equal(head[0], 'rgb(228, 203, 178)');
});
