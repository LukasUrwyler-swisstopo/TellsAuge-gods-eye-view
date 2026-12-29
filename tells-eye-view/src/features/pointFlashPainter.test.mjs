import test from 'node:test';
import assert from 'node:assert/strict';
import { createPointFlashPainter, directionTo, edgePoint } from './pointFlashPainter.js';

const size = { width: 800, height: 600 };
const area = { x0: 0, y0: 0, x1: 800, y1: 600 };
/** 100 Pixel je Grad, Norden oben; hinter x = 2000 bildet die Karte nichts mehr ab (hinter der Kamera). */
const surface = {
  toScreen: ([lon, lat]) => (lon * 100 > 2000 ? null : { x: lon * 100, y: 600 - lat * 100 }),
  toLonLat: ({ x, y }) => [x / 100, (600 - y) / 100],
};

test('Ort ausserhalb des Bilds: Richtung und Pfeil am Rand', () => {
  const east = directionTo(surface, [50, 3], area);
  assert.ok(Math.abs(east.x - 1) < 1e-9 && Math.abs(east.y) < 1e-9);
  assert.deepEqual(edgePoint(east, area), { x: 766, y: 300 });
  assert.deepEqual(edgePoint(east, { ...area, x0: 300, x1: 700 }), { x: 666, y: 300 }, 'neben den Panes');
  const south = directionTo(surface, [4, -9], area);
  assert.deepEqual(edgePoint(south, area), { x: 400, y: 566 });
  assert.equal(directionTo({ ...surface, toLonLat: () => null }, [50, 3], area), null, 'Himmel in der Bildmitte');
});

test('Station blinkt, bis der Zeiger weg ist; im Bild ein Punkt, sonst ein Pfeil', () => {
  const calls = { arc: [], text: [], lines: 0 };
  const context = { beginPath() {}, moveTo() {}, lineTo: () => (calls.lines += 1), closePath() {}, fill() {}, stroke() {}, strokeText() {}, measureText: () => ({ width: 80 }), arc: (x, y) => calls.arc.push([x, y]), fillText: (text) => calls.text.push(text) };
  let frames = 0;
  let time = 0;
  let calm = false;
  const painter = createPointFlashPainter({ refresh: () => {}, now: () => time, nextFrame: () => (frames += 1), still: () => calm });
  assert.equal(painter.active(), false);
  painter.show({ lon: 2, lat: 3, label: 'Sionne – Sion' });
  for (const at of [0, 400, 5000]) {
    time = at;
    painter.paint(context, surface, size);
  }
  assert.ok(painter.active(), 'blinkt weiter');
  assert.equal(frames, 3);
  assert.deepEqual(calls.arc[0], [200, 300]);
  assert.equal(calls.lines, 0);
  painter.show({ lon: 50, lat: 3, label: 'Rhone' });
  painter.paint(context, surface, size);
  assert.equal(calls.lines, 3);
  assert.equal(calls.text.at(-1), 'Rhone');
  // Reduzierte Bewegung: ruhig, ohne weitere Bilder.
  calm = true;
  painter.paint(context, surface, size);
  assert.equal(frames, 4);
  painter.show(null);
  assert.equal(painter.active(), false);
  painter.show({ lon: Number.NaN, lat: 1 });
  assert.equal(painter.active(), false);
});
