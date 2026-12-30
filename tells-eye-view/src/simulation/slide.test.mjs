// Bergsturz: Rechenkern mit Voellmy-Reibung gegen bekannte Lösungen, Abbruchmasse,
// Perimeter aus der Energielinie, Zeitbilder und Kennzahlen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GRAVITY, INSIDE, createCpuSolver } from './shallowWater.js';
import { MASSES, boxRing, buildSlideModel, frameThickness, reachBox, releaseThickness, scheidegger, slideResults, slopeGravity } from './slideModel.js';
import { cropFrame, runSlide } from './slideRun.js';

const gridOf = (width, height, res, z) => {
  const values = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) for (let col = 0; col < width; col += 1) values[row * width + col] = z((col + 0.5) * res, (row + 0.5) * res);
  return { originX: 0, originY: height * res, width, height, res, values };
};
const boxOf = ({ values: _values, ...box }) => box;

test('Voellmy: eine Masse auf einer Ebene unter dem Reibungswinkel bleibt liegen', () => {
  // Neigung 0.08 < µ 0.1; gleich dicke Schicht, Ränder ausgenommen.
  const width = 40;
  const grid = gridOf(width, 9, 5, (x) => 100 - 0.08 * x);
  const kind = new Uint8Array(width * 9);
  for (let row = 1; row < 8; row += 1) for (let col = 1; col < width - 1; col += 1) kind[row * width + col] = INSIDE;
  const source = new Float32Array(width * 9).fill(10);
  const solver = createCpuSolver({ width, height: 9, res: 5, z: grid.values, kind, source, voellmy: { mu: 0.1, xi: 500 }, gravity: slopeGravity(grid) });
  solver.step(1e-4, { inflow: 1 });
  for (let i = 0; i < 40; i += 1) solver.step(0.02);
  const { depth, east } = solver.snapshot({ flow: true });
  const middle = 4 * width + 20;
  assert.ok(Math.abs(depth[middle] - 10) < 1e-3);
  assert.ok(Math.abs(east[middle]) < 1e-6);
});

test('Voellmy: Beschleunigung und Endgeschwindigkeit am steilen Hang stimmen mit der Theorie', () => {
  // Lange Ebene tan φ = 0.7: waagrechte Beschleunigung g·cos²φ·(tan φ − µ);
  // Endgeschwindigkeit am Hang √(ξ·h·cos φ·(sin φ − µ·cos φ)), h·cos φ = Dicke quer zum Hang.
  const [tan, mu, xi, h] = [0.7, 0.1, 500, 4];
  const width = 700;
  const res = 5;
  const grid = gridOf(width, 5, res, (x) => 3000 - tan * x);
  const kind = new Uint8Array(width * 5);
  for (let row = 1; row < 4; row += 1) for (let col = 1; col < width - 1; col += 1) kind[row * width + col] = INSIDE;
  const solver = createCpuSolver({ width, height: 5, res, z: grid.values, kind, source: new Float32Array(width * 5).fill(h), voellmy: { mu, xi }, gravity: slopeGravity(grid) });
  solver.step(1e-6, { inflow: 1 });
  const at = 2 * width + width - 60;
  const cos = 1 / Math.sqrt(1 + tan * tan);
  for (let i = 0; i < 20; i += 1) solver.step(0.01);
  const early = solver.snapshot({ flow: true });
  const drag = (GRAVITY * (0.2 * GRAVITY * cos * cos * (tan - mu)) ** 2) / (xi * h * cos * cos) / 3;
  const expected = 0.2 * (GRAVITY * cos * cos * (tan - mu) - drag);
  assert.ok(Math.abs(early.east[at] / early.depth[at] - expected) < 0.01 * expected, `${early.east[at] / early.depth[at]} statt ${expected}`);
  for (let i = 0; i < 700; i += 1) solver.step(0.03);
  const late = solver.snapshot({ flow: true });
  const speed = late.east[at] / late.depth[at] / cos;
  const terminal = Math.sqrt(xi * late.depth[at] * cos * (tan * cos - mu * cos));
  assert.ok(Math.abs(speed - terminal) < 0.02 * terminal, `${speed} statt ${terminal}`);
});

test('Bergsturz: Masse löst sich, läuft aus, kommt zur Ruhe; kein Volumen geht verloren', async () => {
  // Hang 35° über 600 m, dann ebener Talboden.
  const grid = gridOf(150, 60, 10, (x) => Math.max(0, 420 - 0.7 * x) + 500);
  const release = [[60, 200], [200, 200], [200, 400], [60, 400]];
  const built = buildSlideModel({ grid, ring: boxRing([20, 20, 1480, 580]), release, thickness: 10, bulking: 0.25, mu: 0.1, xi: 500, wetFrom: 0.2 });
  assert.ok(Math.abs(built.release.volume - 10 * 140 * 200) < 1);
  assert.equal(built.cut, 0);
  const frames = [];
  const solver = createCpuSolver(built.model);
  const result = await runSlide(solver, built.model, { duration: 400, interval: 5 }, { onFrame: (state) => frames.push({ time: state.time, stored: state.stored, outflow: state.outflow, top: state.top, mean: state.mean, ...cropFrame(state, 150, 60) }) });
  assert.ok(result.atRest && result.time < 400, `Ruhe nach ${result.time} s`);
  assert.equal(frames[0].time, 0);
  const last = frames.at(-1);
  assert.ok(Math.abs(last.stored + last.outflow - 1.25 * built.release.volume) < 1e-3 * built.release.volume);
  const out = slideResults(result, last, boxOf(grid), built);
  assert.ok(out.topSpeed > 25 && out.topSpeed < 80, `${out.topSpeed} m/s`);
  // Die Ablagerung liegt vor allem auf dem Talboden; die Fahrböschung ist steiler als µ.
  assert.ok(out.toe.x > 700 && out.toe.z < 540);
  assert.ok(out.drop / out.reach > 0.1 && out.drop / out.reach < 0.6);
  assert.ok(out.reached >= out.depositArea);
  // Mehr Reibung, kürzere Reichweite.
  const rough = buildSlideModel({ grid, ring: boxRing([20, 20, 1480, 580]), release, thickness: 10, bulking: 0.25, mu: 0.4, xi: 500, wetFrom: 0.2 });
  let final = null;
  const short = await runSlide(createCpuSolver(rough.model), rough.model, { duration: 400, interval: 5 }, { onFrame: (state) => (final = cropFrame(state, 150, 60)) });
  assert.ok(slideResults(short, final, boxOf(grid), rough).reach < out.reach);
});

test('Abbruchmasse: mittlere Mächtigkeit stimmt, am Rand null, höchster Punkt bekannt', () => {
  const grid = gridOf(50, 50, 2, (x) => x);
  const mass = releaseThickness(grid, [[20, 20], [80, 20], [80, 80], [20, 80]], 12);
  assert.ok(Math.abs(mass.volume / mass.area - 12) < 1e-4);
  assert.ok(mass.greatest > 12 && mass.greatest < 24);
  assert.equal(mass.top.z, 79);
  assert.equal(mass.thickness[0], 0);
});

test('Perimeter aus der Energielinie: hangabwärts weit, hangaufwärts nicht', () => {
  const grid = gridOf(200, 100, 40, (x) => 3000 - 0.5 * Math.min(x, 4000));
  const { bbox, full } = reachBox(grid, [[1000, 1800], [1300, 1800], [1300, 2200], [1000, 2200]], 0.3);
  assert.ok(bbox[0] > 800 && bbox[0] < 1000, String(bbox));
  // Vom höchsten Punkt (x ≈ 1020, z ≈ 2490) trifft die Energielinie den Talboden (z = 1000) nach rund 4970 m.
  assert.ok(Math.abs(bbox[2] - (1020 + 4967 + 120)) < 90, String(bbox));
  assert.equal(full, true); // quer zum Hang bis an den Rasterrand
});

test('Zeitbilder: zugeschnitten und wieder auf das ganze Gitter', () => {
  const depth = new Float32Array(20);
  const east = new Float32Array(20);
  depth[7] = 120.5;
  east[7] = 120.5 * 60;
  const frame = cropFrame({ depth, east, south: new Float32Array(20) }, 5, 4);
  assert.deepEqual(frame.box, [2, 1, 1, 1]);
  assert.equal(frame.east[0], 6000);
  const back = frameThickness(frame, 5, 4, 0.1);
  assert.equal(back[7], 120.5);
  assert.ok(Number.isNaN(back[6]));
});

test('Fahrböschung nach Scheidegger (1973)', () => {
  // log10 tan α = −0.15666 · 7 + 0.62419 für 10 Mio. m³.
  assert.ok(Math.abs(scheidegger(1e7) - 0.337) < 0.002);
});

test('3D-Animation: Blöcke folgen der Masse, Staub nur wo sie schnell ist', async () => {
  const { AFTER, DUST_PARTS, DUST_STEP, boulderTracks, coarseFrame, dustCloud, frameAt, meshWindow } = await import('./slideMotion.js');
  // Ein Paket 4 × 4 Zellen wandert mit 20 m/s nach Osten, dann steht es.
  const frame = (time, col, speed) => ({ time, box: [col, 2, 4, 4], depth: new Uint16Array(16).fill(500), east: new Int16Array(16).fill(speed * 100), south: new Int16Array(16) });
  const frames = [frame(0, 2, 20), frame(1, 4, 20), frame(2, 6, 20), frame(3, 8, 0), frame(4, 8, 0)];
  const scar = new Float32Array(200);
  for (let row = 2; row < 6; row += 1) for (let col = 2; col < 6; col += 1) scar[row * 20 + col] = 5;
  assert.deepEqual(frameAt(frames, 1.25), [1, 0.25]);
  assert.deepEqual(frameAt(frames, 99), [4, 0]);
  const { steps, tracks, count } = boulderTracks({ frames, scar, width: 20, res: 10, count: 50 });
  for (let b = 0; b < count; b += 1) {
    const [first, last] = [tracks[b * steps * 3], tracks[(b * steps + steps - 1) * 3]];
    // Die Masse kommt 6 Zellen weit; Springende rollen aus ihr heraus und weiter.
    assert.ok(last - first > 1 && last - first < 12, `${last - first} Zellen`);
  }
  const window = meshWindow(frames, scar, 20, 10);
  assert.equal(window.k, 1);
  const fields = frames.map((entry) => coarseFrame(entry, window));
  const at = (3 - window.r0) * window.cols + (3 - window.c0);
  assert.deepEqual([...fields[0].slice(at * 4, at * 4 + 2)], [5, 20]);
  // Staub entsteht nur, solange sich die Masse bewegt, und läuft mit ihr nach Osten.
  const ground = new Float32Array(window.cols * window.rows).fill(1000);
  const dust = dustCloud({ fields, frames, ground, window, res: 10, count: 200 });
  assert.ok(dust.count > 150);
  for (let i = 0; i < dust.count; i += 1) {
    const o = dust.start[i];
    assert.ok(dust.birth[i] <= 3 && dust.tracks[o + DUST_PARTS] > dust.tracks[o]);
    assert.ok(((dust.start[i + 1] ?? dust.tracks.length) - o) / DUST_PARTS >= Math.min(dust.life[i], 4 + AFTER - dust.birth[i]) / DUST_STEP);
  }
  assert.ok(dust.tracks.every(Number.isFinite));
  assert.equal(dustCloud({ fields: [new Float32Array(fields[0].length)], frames: [frames[0]], ground, window, res: 10 }).count, 0);
});

test('Staubwolke: läuft mit der Front zu Tal, brandet am Gegenhang auf und bleibt über dem Boden', async () => {
  const { DUST_PARTS, DUST_STEP, coarseFrame, dustCloud, meshWindow } = await import('./slideMotion.js');
  // Masse mit 50 m/s auf 35° nach Osten, 20 s lang, dann Talboden und Gegenhang.
  const [width, height, res] = [400, 40, 10];
  const z = (x) => (x < 1200 ? 840 - 0.7 * x : x < 1600 ? 0 : 0.7 * (x - 1600));
  const frames = Array.from({ length: 41 }, (_, time) => {
    const speed = time < 24 ? 50 : 0;
    return { time, box: [Math.min(120, time * 5), 15, 12, 10], depth: new Uint16Array(120).fill(800), east: new Int16Array(120).fill(speed * 100), south: new Int16Array(120) };
  });
  const scar = new Float32Array(width * height);
  // Das Netz soll bis zum Gegenhang reichen.
  scar[20 * width + 390] = 1;
  const window = meshWindow(frames, scar, width, height);
  const ground = Float32Array.from({ length: window.cols * window.rows }, (_, i) => z(((i % window.cols) + window.c0 + 0.5) * res));
  const dust = dustCloud({ fields: frames.map((frame) => coarseFrame(frame, window)), frames, ground, window, res, count: 600 });
  const place = (time) => {
    const out = [];
    for (let i = 0; i < dust.count; i += 1) {
      const age = time - dust.birth[i];
      if (age < 0 || age >= dust.life[i]) continue;
      const o = dust.start[i] + Math.floor(age / DUST_STEP) * DUST_PARTS;
      out.push([(dust.tracks[o] + window.c0) * res, dust.tracks[o + 2]]);
    }
    return out;
  };
  const far = (time) => {
    const xs = place(time).map(([x]) => x).sort((a, b) => a - b);
    return xs[Math.floor(xs.length * 0.95)];
  };
  // Die Front der Masse steht nach 20 s bei 1120 m: der Staub ist auf gleicher Höhe.
  assert.ok(far(20) > 1080 && far(20) < 1350, String(far(20)));
  // Am Gegenhang ist Schluss, bevor er die Starthöhe wieder erreicht.
  assert.ok(far(60) > 1600 && far(60) < 1600 + 840 / 0.7 / 2, String(far(60)));
  for (const time of [10, 30, 60]) for (const [x, height] of place(time)) assert.ok(height > z(x) - 8, `${time} s: ${x} ${height}`);
});

test('Fels und Eis (an Blatten geeicht) ist schneller und kommt weiter als Fels', () => {
  const [ice, rock] = [MASSES.ice, MASSES.rock];
  // Endgeschwindigkeit nach Voellmy auf 35°, 20 m dick (senkrecht gemessen).
  const speed = ({ mu, xi }) => Math.sqrt(xi * 20 * 0.819 * (0.574 - mu * 0.819));
  assert.ok(speed(ice) > 110 && speed(ice) / speed(rock) > 1.9, `${speed(ice)} ${speed(rock)}`);
});

test('Wirbelmuster der Staubwolke: wiederholt sich nahtlos und nutzt den ganzen Bereich', async () => {
  const { dustNoise } = await import('./dustNoise.js');
  const side = 32;
  const data = dustNoise(side);
  assert.equal(data.length, side ** 3 * 4);
  const at = (x, y, z, channel) => data[((z * side + y) * side + x) * 4 + channel];
  for (let channel = 0; channel < 4; channel += 1) {
    let [inside, seam, low, high] = [0, 0, 255, 0];
    for (let z = 0; z < side; z += 1)
      for (let y = 0; y < side; y += 1) {
        inside += Math.abs(at(15, y, z, channel) - at(16, y, z, channel));
        seam += Math.abs(at(side - 1, y, z, channel) - at(0, y, z, channel));
        for (let x = 0; x < side; x += 1) [low, high] = [Math.min(low, at(x, y, z, channel)), Math.max(high, at(x, y, z, channel))];
      }
    // Über die Kante hinweg nicht grösser als irgendwo im Innern.
    assert.ok(seam < 1.6 * inside, `Kanal ${channel}: ${seam} ${inside}`);
    assert.deepEqual([low, high], [0, 255]);
  }
});

test('3D-Animation: die Masse trägt den Ort ihres Ursprungs mit', async () => {
  const { ORIGIN_STEPS, coarseFrame, meshWindow, nearestIndex, traceOrigins } = await import('./slideMotion.js');
  assert.deepEqual([...nearestIndex((i) => i === 0 || i === 5, 3, 2)], [0, 0, 5, 0, 5, 5].map((v, i) => (i === 1 ? 0 : v)));
  assert.equal(nearestIndex(() => false, 2, 2)[3], -1);
  // Ein Paket 4 × 4 Zellen (10 m) wandert je Sekunde genau zwei Zellen nach Osten.
  const frame = (time, col) => ({ time, box: [col, 2, 4, 4], depth: new Uint16Array(16).fill(500), east: new Int16Array(16).fill(2000), south: new Int16Array(16) });
  const frames = [frame(0, 2), frame(1, 4), frame(2, 6), frame(3, 8)];
  const scar = new Float32Array(200);
  for (let row = 2; row < 6; row += 1) for (let col = 2; col < 6; col += 1) scar[row * 20 + col] = 5;
  const window = meshWindow(frames, scar, 20, 10);
  const fields = frames.map((entry) => coarseFrame(entry, window));
  const cut = new Float32Array(window.cols * window.rows);
  for (let row = 2; row < 6; row += 1) for (let col = 2; col < 6; col += 1) cut[(row - window.r0) * window.cols + col - window.c0] = 5;
  const [c0, r0, w, h] = traceOrigins({ fields, frames, cut, window, spacing: 10 });
  assert.deepEqual([c0 + window.c0, r0 + window.r0, w, h], [2, 2, 3, 3]);
  const origin = (f, col, row) => {
    const both = fields[f][((row - window.r0) * window.cols + col - window.c0) * 4 + 3];
    const a = Math.floor(both / (ORIGIN_STEPS + 1));
    return [2 + (a / ORIGIN_STEPS) * w, 2 + ((both - a * (ORIGIN_STEPS + 1)) / ORIGIN_STEPS) * h];
  };
  for (const [f, shift] of [[0, 0], [1, 2], [3, 6]])
    for (const [col, row] of [[3, 3], [5, 4]]) {
      const [x, y] = origin(f, col + shift, row);
      assert.ok(Math.abs(x - col) < 0.15 && Math.abs(y - row) < 0.15, `${f}: ${x} ${y}`);
    }
});

test('Luftbild der Abbruchmasse: nur Farben aus dem Abbruchgebiet', async () => {
  const { keepInside, photoTiles } = await import('./releasePhoto.js');
  // 4 × 4 Bildpunkte: links (im Gebiet) rot, rechts grün.
  const make = () => Uint8ClampedArray.from({ length: 64 }, (_, i) => [(i >> 2) % 4 < 2 ? 200 : 0, (i >> 2) % 4 < 2 ? 0 : 200, 0, 255][i % 4]);
  const data = make();
  const mean = keepInside(data, 4, (i) => i % 4 < 2);
  assert.ok(Math.abs(mean[0] - 200 / 255) < 1e-9 && mean[1] === 0);
  for (let i = 0; i < 16; i += 1) assert.deepEqual([...data.slice(i * 4, i * 4 + 4)], [200, 0, 0, 255]);
  // Weisse Kacheln (ausserhalb der Schweiz) gelten als fehlendes Bild.
  assert.equal(keepInside(new Uint8ClampedArray(64).fill(255), 4, () => true), null);
  const tiles = photoTiles([7.829, 46.4085, 7.835, 46.413], 500);
  assert.ok(tiles.z >= 17 && tiles.z <= 19 && tiles.cols * tiles.rows <= 49, JSON.stringify(tiles));
});

test('Lücken im Höhenmodell: Anteil im Abbruchgebiet und im Perimeter bekannt', () => {
  const [width, height, res] = [40, 40, 10];
  const values = new Float32Array(width * height).fill(1000);
  // Die Spalten ab 30 haben keine Höhe.
  for (let i = 0; i < values.length; i += 1) if (i % width >= 30) values[i] = Number.NaN;
  const ring = (x0, y0, x1, y1) => [[x0, -y0], [x1, -y0], [x1, -y1], [x0, -y1]];
  const build = (release) => buildSlideModel({ grid: { originX: 0, originY: 0, width, height, res, values }, ring: ring(10, 10, 390, 390), release, thickness: 5, bulking: 0, mu: 0.1, xi: 500, wetFrom: 0.1 });
  const half = build(ring(250, 100, 350, 200));
  assert.equal(half.release.gap, 0.5);
  assert.ok(Math.abs(half.gap - 9 / 38) < 1e-9, String(half.gap));
  assert.equal(build(ring(100, 100, 200, 200)).release.gap, 0);
});
