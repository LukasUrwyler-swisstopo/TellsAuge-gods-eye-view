import test from 'node:test';
import assert from 'node:assert/strict';
import { VERTEX_GRAB_PX, nearestVertex } from './sketch.js';

test('Linie bearbeiten: der nächste Stützpunkt im Greifradius, sonst keiner', () => {
  const points = [{ x: 100, y: 100 }, { x: 200, y: 100 }, null, { x: 206, y: 104 }];
  assert.equal(nearestVertex(points, { x: 104, y: 103 }), 0);
  assert.equal(nearestVertex(points, { x: 205, y: 103 }), 3, 'the closer of two neighbours');
  assert.equal(nearestVertex(points, { x: 150, y: 150 }), -1);
  assert.equal(nearestVertex(points, { x: 100 + VERTEX_GRAB_PX + 1, y: 100 }), -1);
});
