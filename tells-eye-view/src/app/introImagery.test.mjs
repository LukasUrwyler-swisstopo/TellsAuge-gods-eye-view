import test from 'node:test';
import assert from 'node:assert/strict';
import { blockOrigin, featherMask, levelShare, mercatorPixel, toneShare, toneTo, wantedLevel } from './introImagery.js';

test('Kachelpixel in Web Mercator', () => {
  assert.deepEqual(mercatorPixel(0, 0, 0).map(Math.round), [128, 128]);
  assert.deepEqual(mercatorPixel(85.0511287798, -180, 0).map(Math.round), [0, 0]);
  const [x, y] = mercatorPixel(46.48, 8.04, 10);
  assert.deepEqual([Math.floor(x / 256), Math.floor(y / 256)], [534, 362]);
});

test('Block um das Ziel, am Rand der Welt verschoben', () => {
  assert.deepEqual(blockOrigin(46.48, 8.04, 10), [533, 360]);
  assert.deepEqual(blockOrigin(80, 179, 4), [12, 0]);
  assert.deepEqual(blockOrigin(0, 0, 2), [0, 0]);
});

test('Bildstufen gehen beim Näherkommen stufenlos ineinander über', () => {
  let last = -Infinity;
  for (let degrees = 2; degrees > 0.001; degrees *= 0.98) {
    const wanted = wantedLevel(degrees);
    assert.ok(wanted > last);
    if (last > -Infinity) for (const z of [2, 6, 10]) assert.ok(levelShare(z, wanted) - levelShare(z, last) < 0.05);
    last = wanted;
  }
  assert.equal(levelShare(10, wantedLevel(1)), 0);
  assert.equal(levelShare(2, wantedLevel(0.01)), 1);
});

test('Bilder laufen gegen Rand und Lücken weich aus', () => {
  const valid = new Uint8Array(64 * 64).fill(1);
  const mask = featherMask(valid);
  assert.equal(mask[0], 0);
  assert.equal(mask[32 * 64 + 32], 1);
  for (let x = 1; x < 64; x += 1) assert.ok(Math.abs(mask[32 * 64 + x] - mask[32 * 64 + x - 1]) < 0.15);
  // Die ganze Welt hat keinen Rand, eine Lücke darin schon.
  assert.equal(featherMask(valid, true)[0], 1);
  valid[32 * 64 + 32] = 0;
  const gap = featherMask(valid, true);
  assert.equal(gap[32 * 64 + 33], 0);
  assert.equal(gap[32 * 64 + 50], 1);
});

test('Weltbild in den Farben des Geoids, SWISSIMAGE nah in eigenen Farben', () => {
  assert.equal(toneShare(1, 0.001), 1);
  assert.equal(toneShare(0, 0.2), 1);
  assert.ok(toneShare(0, 0.05) > 0 && toneShare(0, 0.05) < 1);
  assert.equal(toneShare(0, 0.01), 0);
  // Sattes Blau und Grün werden ruhig und behalten ihre Helligkeit.
  const light = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  const spread = (c) => Math.max(...c) - Math.min(...c);
  for (const vivid of [[10, 90, 200], [40, 160, 30]]) {
    const toned = toneTo([...vivid], 1);
    assert.ok(Math.abs(light(toned) - light(vivid)) < 1);
    assert.ok(spread(toned) < 0.6 * spread(vivid));
    assert.deepEqual(toneTo([...vivid], 0), vivid);
  }
});
