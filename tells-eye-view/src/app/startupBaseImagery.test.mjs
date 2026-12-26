import test from 'node:test';
import assert from 'node:assert/strict';
import { holdStartupBaseImagery } from './startupBaseImagery.js';

const layerFor = (provider) => ({ provider, show: true, isDestroyed: () => false });

test('Start auf swisstopo 3D: Esri bleibt aus (lädt nichts), bis die Startansicht steht', () => {
  let renders = 0;
  const timers = [];
  const hold = holdStartupBaseImagery({
    createLayer: layerFor,
    requestRender: () => (renders += 1),
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => {},
  });
  const esri = hold.create('esri');
  assert.equal(esri.show, false);
  assert.equal(esri.provider, 'esri');
  assert.equal(hold.release(), true);
  assert.equal(esri.show, true);
  assert.equal(renders, 1);
  // Danach entstehen Ebenen normal; ein zweites release tut nichts.
  assert.equal(hold.create('osm').show, true);
  assert.equal(hold.release(), false);
  assert.equal(renders, 1);
});

test('spätestens nach der Frist erscheint Esri; zerstörte Ebenen bleiben unberührt', () => {
  const timers = [];
  const hold = holdStartupBaseImagery({
    createLayer: (provider) => ({ provider, show: true, isDestroyed: () => provider === 'old' }),
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => {},
  });
  const esri = hold.create('esri');
  const gone = hold.create('old');
  timers[0]();
  assert.equal(esri.show, true);
  assert.equal(gone.show, false);
});
