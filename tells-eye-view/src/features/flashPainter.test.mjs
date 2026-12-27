import test from 'node:test';
import assert from 'node:assert/strict';
import { createFlashPainter, flashStrength } from './flashPainter.js';

test('STAC-Item: Bounding Box leuchtet kurz auf, erst wenn sie im Bild ist', () => {
  let time = 0;
  let strokes = 0;
  const painter = createFlashPainter({ refresh: () => {}, now: () => time, later: () => {}, nextFrame: () => {} });
  const context = { beginPath() {}, moveTo() {}, lineTo() {}, fill() {}, stroke: () => (strokes += 1) };
  let shift = 5000;
  const surface = { toScreen: ([lon, lat]) => ({ x: lon * 100 + shift, y: lat * 100 }) };
  const paint = () => painter.paint(context, surface, { width: 800, height: 600 });
  painter.show([1, 1, 2, 2]);
  paint();
  assert.equal(strokes, 0, 'ausserhalb des Bilds');
  assert.ok(painter.active(), 'wartet');
  shift = 0;
  paint();
  assert.equal(strokes, 1);
  painter.cancel();
  assert.ok(painter.active(), 'ein laufendes Aufleuchten geht zu Ende');
  time = 5000;
  paint();
  assert.ok(!painter.active());
  // Zeiger weg, bevor es im Bild war: entfällt; nach dem Hinzoomen bleibt es.
  shift = 5000;
  painter.show([1, 1, 2, 2]);
  painter.cancel();
  assert.ok(!painter.active());
  painter.show([1, 1, 2, 2], { delay: 100 });
  painter.cancel();
  assert.ok(painter.active());
  painter.show(null);
  assert.ok(flashStrength(0.25) > 0.99 && flashStrength(1) === 0);
});
