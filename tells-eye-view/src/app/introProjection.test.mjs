import test from 'node:test';
import assert from 'node:assert/strict';
import { circlePath, gridNorthAzimuth, viewAxes } from './introProjection.js';

const RAD = Math.PI / 180;
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('Der Kreis beginnt genau in der Schrägansicht und endet senkrecht, Gitternord oben', () => {
  const north = gridNorthAzimuth(8.04, 46.47);
  assert.ok(Math.abs(north) > 0.3 * RAD && Math.abs(north) < 0.6 * RAD, `Meridiankonvergenz ${north / RAD}°`);
  const from = { heading: 302 * RAD, pitch: -30 * RAD, roll: 0.002 };
  const path = circlePath(from, north);
  const start = path(0);
  near(start.heading, from.heading);
  near(start.pitch, from.pitch);
  near(start.roll, from.roll);
  assert.equal(start.flat, 0);
  const end = path(1);
  near(end.pitch, -Math.PI / 2);
  near(end.roll, 0);
  near(end.flat, 1);
  const { direction, up } = viewAxes(end);
  near(direction[2], -1);
  near(Math.atan2(up[0], up[1]), north);
  const turned = (start.heading - end.heading) / RAD;
  assert.ok(turned > 250 && turned < 310, `${turned}° um den Gletscher`);
});

test('Es wird immer steiler und nie zurückgedreht', () => {
  const path = circlePath({ heading: 302 * RAD, pitch: -30 * RAD, roll: 0 }, 0);
  for (let i = 1; i <= 50; i += 1) {
    const [a, b] = [path((i - 1) / 50), path(i / 50)];
    assert.ok(b.pitch <= a.pitch && b.heading <= a.heading);
  }
});

test('Blickrichtung und "oben" stehen senkrecht aufeinander', () => {
  const { direction, up } = viewAxes({ heading: 1.1, pitch: -0.7, roll: 0.3 });
  near(direction.reduce((sum, value, k) => sum + value * up[k], 0), 0);
  near(Math.hypot(...up), 1);
});
