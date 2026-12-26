import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOAD_LEVEL,
  createFlightMarks,
  drawHourglass,
  estimateLevel,
  hourglassState,
  markKind,
  nearestInBbox,
} from './flightMarks.js';

test('Sanduhr: Sand rinnt von oben nach unten, dann dreht sie, das Leuchten pulsiert', () => {
  const start = hourglassState(0);
  const middle = hourglassState(1200);
  assert.equal(start.top, 1);
  assert.equal(start.bottom, 0);
  assert.ok(middle.top < start.top && middle.bottom > start.bottom);
  assert.equal(middle.turn, 0);
  const flipping = hourglassState(2400 + 160);
  assert.ok(flipping.turn > 0 && flipping.turn < Math.PI, 'dreht nach dem Durchlaufen');
  assert.deepEqual(hourglassState(2720).top, 1, 'beginnt von vorn');
  const pulses = Array.from({ length: 12 }, (_, i) => hourglassState(i * 100).pulse);
  assert.ok(Math.max(...pulses) - Math.min(...pulses) > 0.8, 'pulsiert');
});

test('Sanduhr zeichnen: Glas, Sand und Leuchten ohne Fehler', () => {
  const calls = [];
  const ctx = new Proxy(
    {},
    {
      get: (target, name) => (name in target ? target[name] : (...args) => calls.push([name, ...args])),
      set: (target, name, value) => {
        target[name] = value;
        return true;
      },
    },
  );
  drawHourglass(ctx, 100, 80, 30, 600);
  assert.ok(calls.some(([name]) => name === 'stroke'), 'Glas');
  assert.ok(calls.filter(([name]) => name === 'fill').length >= 2, 'Sand oben und unten');
  assert.ok(ctx.shadowBlur > 0, 'leuchtet');
  assert.match(ctx.shadowColor, /^rgba\(0, 170, 255/);
});

test('Kachelstufe aus der Distanz zur nächsten Stelle: näher heisst feiner', () => {
  // Kamera 60° Bildwinkel vertikal, 1000 px hoch.
  const sse = 2 * Math.tan(Math.PI / 6);
  const far = estimateLevel(300_000, 46, sse, 1000);
  const near = estimateLevel(3_000, 46, sse, 1000);
  assert.ok(near > far + 6, `${far} → ${near}`);
  assert.ok(far < LOAD_LEVEL && near > LOAD_LEVEL);
  assert.ok(Number.isFinite(estimateLevel(0, 46, sse, 1000)), 'Kamera auf der Befliegung');
  assert.equal(estimateLevel(3_000, 46, sse, 0), 0);
});

test('nächste Stelle der Befliegung: innerhalb die Kamera selbst, ausserhalb der Rand', () => {
  const bbox = [7.8, 46.0, 7.9, 46.1];
  // Schräglage über dem Asset (Blick nach NO): die Kamera steht in der bbox,
  // die SW-Ecke liegt hinter ihr – massgebend ist die Stelle unter ihr.
  assert.deepEqual(nearestInBbox(bbox, 7.85, 46.05), [7.85, 46.05]);
  assert.deepEqual(nearestInBbox(bbox, 7.5, 46.05), [7.8, 46.05]);
  assert.deepEqual(nearestInBbox(bbox, 8.2, 46.3), [7.9, 46.1]);
});

test('Raster: Sanduhr sofort für jedes noch nie gezeigte Asset, nie mehr nach dem ersten Anzeigen', () => {
  // Gross genug zum Laden, noch nie gezeigt: Sanduhr – auch ohne Kachelabruf.
  assert.equal(markKind({ mode: 'view', level: 13 }), 'hourglass');
  // Einmal gezeigt: nichts mehr, auch wenn beim Zoomen eine andere Stufe lädt.
  assert.equal(markKind({ mode: 'view', level: 13, shown: true, requested: true }), null);
  // Übersicht (es lädt nichts): Punkt; lädt doch schon eine Kachel: Sanduhr.
  assert.equal(markKind({ mode: 'view', level: 8 }), 'dot');
  assert.equal(markKind({ mode: 'view', level: 8, requested: true }), 'hourglass');
  assert.equal(markKind({ mode: 'view', level: 8, shown: true }), 'dot');
});

test('Punktwolke: Sanduhr nur solange die ersten Punkte laden', () => {
  assert.equal(markKind({ mode: 'explicit', loading: true }), 'hourglass');
  assert.equal(markKind({ mode: 'explicit', loading: false }), null);
  assert.equal(markKind({ mode: 'explicit', loading: true, shown: true }), null);
});

test('Register: angezeigt bleibt angezeigt, neues Jahr oder Wiedereinschalten beginnt neu', () => {
  const marks = createFlightMarks({ raf: () => 1, now: () => 0 });
  const a = { id: 'kry-2025-08-01t10000000', bbox: [7.8, 46.0, 7.9, 46.1] };
  const b = { id: 'kry-2025-08-02t10000000', bbox: [8.0, 46.2, 8.1, 46.3] };
  marks.showLayer('ch-glamos-dop', [a, b], [53, 198, 255]);
  marks.report('ch-glamos-dop', a.id, 'shown');
  assert.equal(marks.isShown('ch-glamos-dop', a.id), true);
  // Dieselben Befliegungen erneut (sync): bleibt angezeigt.
  marks.showLayer('ch-glamos-dop', [a, b], [53, 198, 255]);
  assert.equal(marks.isShown('ch-glamos-dop', a.id), true);
  // Nicht lesbar zählt wie angezeigt (keine Sanduhr für immer).
  marks.report('ch-glamos-dop', b.id, 'failed');
  assert.equal(marks.isShown('ch-glamos-dop', b.id), true);
  // Anderes Jahr: neu.
  marks.showLayer('ch-glamos-dop', [b], [53, 198, 255]);
  assert.equal(marks.isShown('ch-glamos-dop', b.id), false);
  // Aus und wieder ein: neu.
  marks.report('ch-glamos-dop', b.id, 'shown');
  marks.hideLayer('ch-glamos-dop');
  marks.showLayer('ch-glamos-dop', [b], [53, 198, 255]);
  assert.equal(marks.isShown('ch-glamos-dop', b.id), false);
  // Ladezähler (Punktwolke): nie negativ.
  marks.loading('ch-glamos-pointcloud', a, 1);
  marks.loading('ch-glamos-pointcloud', a, -1);
  marks.loading('ch-glamos-pointcloud', a, -1);
  assert.equal(marks.isLoading('ch-glamos-pointcloud', a.id), false);
  marks.loading('ch-glamos-pointcloud', a, 1);
  assert.equal(marks.isLoading('ch-glamos-pointcloud', a.id), true);
  marks.destroy();
});
