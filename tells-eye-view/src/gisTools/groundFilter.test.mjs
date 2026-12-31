// Bodenfilter (SMRF): Haus und Bäume verschwinden, Hang und Kante bleiben.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyGround } from './groundFilter.js';

test('Haus und Bäume sind kein Boden, der Hang schon', () => {
  const points = { x: [], y: [], z: [] };
  const truth = [];
  const add = (x, y, z, ground) => {
    points.x.push(x);
    points.y.push(y);
    points.z.push(z);
    truth.push(ground);
  };
  const slope = (x, y) => 500 + 0.1 * x + 0.05 * y;
  for (let x = 0.25; x < 100; x += 0.5)
    for (let y = 0.25; y < 100; y += 0.5) {
      const house = x > 40 && x < 52 && y > 40 && y < 50;
      const tree = Math.hypot(x - 20, y - 70) < 3;
      if (house) add(x, y, slope(x, y) + 8, false);
      else if (tree && Math.round((x + y) * 2) % 3) add(x, y, slope(x, y) + 6, false);
      else add(x, y, slope(x, y), true);
    }
  const { ground } = classifyGround({ x: Float64Array.from(points.x), y: Float64Array.from(points.y), z: Float64Array.from(points.z) }, { originX: 0, originY: 100, width: 100, height: 100, res: 1 });
  let [missed, wrong, total, objects] = [0, 0, 0, 0];
  truth.forEach((isGround, i) => {
    if (isGround) [total, missed] = [total + 1, missed + (ground[i] ? 0 : 1)];
    else [objects, wrong] = [objects + 1, wrong + ground[i]];
  });
  assert.ok(missed / total < 0.01, `Boden verpasst: ${missed}/${total}`);
  assert.ok(wrong / objects < 0.01, `Objekt als Boden: ${wrong}/${objects}`);
});
