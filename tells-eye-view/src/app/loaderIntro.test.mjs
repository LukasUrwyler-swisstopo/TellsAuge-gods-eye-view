import test from 'node:test';
import assert from 'node:assert/strict';
import {
  artCharset,
  behindGlobe,
  burstControl,
  burstFlight,
  burstSource,
  createSatellites,
  densityRamp,
  easeInOutCubic,
  globeColor,
  globeSample,
  globeSpot,
  orbitPoint,
  shadeChar,
  textureCell,
  textureGrain,
} from './loaderIntro.js';
import { landAt } from './introLandMask.js';

/** Wiederholbarer Zufall für die Tests. */
function seeded(seed = 7) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

const luminance = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;

test('Land/Meer-Maske: Kontinente und Ozeane an bekannten Orten', () => {
  assert.equal(landAt(46.8, 8.2), true, 'Schweiz');
  assert.equal(landAt(0, 20), true, 'Kongobecken');
  assert.equal(landAt(-25, 135), true, 'Australien');
  assert.equal(landAt(40, -100), true, 'Nordamerika');
  assert.equal(landAt(0, -140), false, 'Pazifik');
  assert.equal(landAt(-30, -20), false, 'Südatlantik');
  assert.equal(landAt(-20, 75), false, 'Indischer Ozean');
  assert.equal(landAt(Number.NaN, 0), false);
});

test('Zeichensatz: nur die Zeichen der Art, ohne Leerzeichen, je einmal', () => {
  assert.deepEqual(artCharset(['ab a', ' b@', '']).sort(), ['@', 'a', 'b']);
});

test('Textur: Länge und Breite laufen über die ganze Art, auch über die Datumsgrenze', () => {
  assert.deepEqual(textureCell(90, -180, 143, 200), { row: 0, col: 0 });
  assert.deepEqual(textureCell(-90, 179.99, 143, 200), { row: 142, col: 199 });
  assert.deepEqual(textureCell(0, 0, 143, 200), { row: 71, col: 100 });
  assert.deepEqual(textureCell(0, 360, 143, 200), textureCell(0, 0, 143, 200));
});

test('Globus: ausserhalb der Scheibe nichts, Tagseite heller als Nachtseite', () => {
  assert.equal(globeSample(0.9, 0.9, 0), null);
  const day = globeSample(-0.5, -0.4, 0);
  const night = globeSample(0.6, 0.5, 0);
  assert.ok(day.level > night.level, `${day.level} > ${night.level}`);
  assert.ok(night.level >= 0.2, 'Nachtseite bleibt sichtbar');
  // Die Drehung verschiebt die Länge, nicht die Breite.
  const a = globeSample(0.1, 0.2, 0);
  const b = globeSample(0.1, 0.2, 1);
  assert.equal(a.latitude, b.latitude);
  assert.ok(Math.abs(b.longitude - a.longitude - 180 / Math.PI) < 1e-9);
  // Oben (Norden, zum Betrachter gekippt) liegt Eis.
  assert.equal(globeSample(-0.2, -0.95, 0).kind, 'ice');
});

test('Globusfarben: Farbton der Art, Land hell, Meer dunkel und bläulich, Licht hellt auf', () => {
  const art = [150, 140, 110];
  const land = globeColor(art, 'land', 1);
  const ocean = globeColor(art, 'ocean', 1);
  assert.ok(luminance(land) > 1.4 * luminance(ocean), 'Meer dunkler als Land');
  assert.ok(ocean[2] > ocean[0], 'Meer bläulich');
  assert.ok(land[0] > land[2], 'Land behält den warmen Ton der Art');
  assert.ok(luminance(globeColor(art, 'land', 0.1)) < luminance(land));
  // Dunkle Stellen der Art werden auf dem Land nicht schwarz.
  assert.ok(luminance(globeColor([10, 10, 10], 'land', 1)) > 150);
});

test('Satelliten: Zeichen der Art, Bahnen ausserhalb des Globus, hinten verdeckt, innen schneller', () => {
  const radius = 100;
  const satellites = createSatellites(11, radius, seeded(3), ['@', 'q', '%']);
  assert.deepEqual(new Set(satellites.map((satellite) => satellite.char)), new Set(['@', 'q', '%']));
  for (const satellite of satellites) {
    assert.ok(satellite.a >= 1.2 * radius && satellite.a <= 1.82 * radius);
    for (let i = 0; i < 12; i += 1) {
      const point = orbitPoint(satellite, (i / 12) * 2 * Math.PI);
      assert.ok(Math.abs(Math.hypot(point.x, point.y, point.z) - satellite.a) < 1e-9, 'Kreisbahn');
    }
  }
  const sorted = [...satellites].sort((l, r) => l.a - r.a);
  assert.ok(Math.abs(sorted[0].speed) > Math.abs(sorted.at(-1).speed));
  assert.equal(behindGlobe({ x: 10, y: 10, z: -50 }, radius), true);
  assert.equal(behindGlobe({ x: 10, y: 10, z: 50 }, radius), false);
  assert.equal(behindGlobe({ x: 150, y: 0, z: -50 }, radius), false, 'seitlich neben dem Globus sichtbar');
});

test('Explosion: Zeichen kommen aus derselben Richtung, Rand des Bildes vom Rand des Globus', () => {
  assert.equal(easeInOutCubic(0), 0);
  assert.equal(easeInOutCubic(1), 1);
  const center = { x: 960, y: 540 };
  const random = seeded(11);
  for (const target of [{ x: 1900, y: 540 }, { x: 960, y: 60 }, { x: 100, y: 1000 }, { x: 980, y: 560 }]) {
    const spot = burstSource(target, center, Math.hypot(960, 540), random);
    assert.ok(Math.hypot(spot.x, spot.y) <= 0.97 + 1e-9, 'auf der Scheibe');
    const want = Math.atan2(target.y - center.y, target.x - center.x);
    const got = Math.atan2(spot.y, spot.x);
    const diff = Math.abs(Math.atan2(Math.sin(want - got), Math.cos(want - got)));
    assert.ok(diff <= 0.15 + 1e-9, `Richtung ${diff}`);
  }
  const rim = burstSource({ x: 1910, y: 1075 }, center, Math.hypot(960, 540), () => 0.5);
  const core = burstSource({ x: 980, y: 550 }, center, Math.hypot(960, 540), () => 0.5);
  assert.ok(rim.rho > 0.9 && core.rho < 0.05);
});

test('Explosionsbahn: beginnt genau am Start, schiesst über das Ziel hinaus, landet genau', () => {
  const center = { x: 960, y: 540 };
  for (const [start, target] of [
    [{ x: 900, y: 500 }, { x: 120, y: 80 }],
    [{ x: 1100, y: 600 }, { x: 1800, y: 1000 }],
    [{ x: 960, y: 520 }, { x: 960, y: 1060 }],
  ]) {
    const control = burstControl(start, target, center, 0.15, 0.2);
    const first = burstFlight(start, control, target, 0);
    const last = burstFlight(start, control, target, 1);
    assert.ok(Math.hypot(first.x - start.x, first.y - start.y) < 1e-9, 'Start');
    assert.ok(Math.hypot(last.x - target.x, last.y - target.y) < 1e-9, 'Ziel');
    // Der Kontrollpunkt liegt weiter von der Mitte als das Ziel (Überschwingen).
    assert.ok(
      Math.hypot(control.x - center.x, control.y - center.y) > Math.hypot(target.x - center.x, target.y - center.y),
    );
    // Schnell beim Bersten: nach 20 % der Zeit ist mehr als die Hälfte geflogen.
    const early = burstFlight(start, control, target, 0.2);
    const flown = Math.hypot(early.x - start.x, early.y - start.y) / Math.hypot(target.x - start.x, target.y - start.y);
    assert.ok(flown > 0.4, `früh ${flown}`);
  }
});

test('Globus fein: Zeichen nach Dichte – Land dichter als Meer, Licht verdichtet, Körnung variiert', () => {
  const ramp = densityRamp(['q', '-', '@', '~', '(', 'O', 'x', '!']);
  assert.deepEqual(ramp, ['!', '~', '-', '(', 'x', 'O', 'q', '@'], 'locker → dicht wie die Rampe der Art');
  const rank = (char) => ramp.indexOf(char);
  assert.ok(rank(shadeChar(ramp, 'land', 1)) > rank(shadeChar(ramp, 'ocean', 1)), 'Land dichter als Meer');
  assert.ok(rank(shadeChar(ramp, 'land', 1)) > rank(shadeChar(ramp, 'land', 0.22)), 'Tagseite dichter');
  assert.ok(rank(shadeChar(ramp, 'ocean', 0.6, 0.5)) > rank(shadeChar(ramp, 'ocean', 0.6, -0.5)), 'Körnung verschiebt');
  // Ränder der Rampe werden nie überschritten.
  assert.equal(shadeChar(ramp, 'land', 1, 0.5), '@');
  assert.equal(shadeChar(ramp, 'ocean', 0.22, -0.5), '!');
  // Körnung je Zelle in −0.5…0.5, und sie wechselt von Zelle zu Zelle.
  const grain = textureGrain(['qq q', '@-~O'], 2, 4, ramp);
  assert.equal(grain.length, 8);
  assert.ok(grain.every((value) => value >= -0.5 && value <= 0.5));
  assert.ok(new Set(grain).size >= 6);
  // Auf einem echten Globusausschnitt kommen viele verschiedene Zeichen vor.
  const art = densityRamp([...'qwertzuiopasdfghjklyxcvbnm@#%$*!~+-_()[]{}|/QWERTZUIOPASDFGHJKLYXCVBNM0123456789']);
  const lines = Array.from({ length: 143 }, (_, r) =>
    Array.from({ length: 200 }, (_, c) => art[(r * 7 + c * 13) % art.length]).join(''),
  );
  const fineGrain = textureGrain(lines, 143, 200, art);
  const seen = new Set();
  for (let i = -20; i <= 20; i += 1)
    for (let j = -20; j <= 20; j += 1) {
      const sample = globeSample(i / 20, j / 20, 0.4);
      if (!sample) continue;
      const { row, col } = textureCell(sample.latitude, sample.longitude, 143, 200);
      seen.add(shadeChar(art, sample.kind, sample.level, fineGrain[row * 200 + col]));
    }
  assert.ok(seen.size >= 30, `${seen.size} verschiedene Zeichen`);
});

test('Globus: fester Teil je Stelle (globeSpot), die Drehung verschiebt nur die Länge', () => {
  assert.equal(globeSpot(0.9, 0.9), null);
  const spot = globeSpot(0.3, -0.2);
  const sample = globeSample(0.3, -0.2, 0.8);
  assert.equal(sample.latitude, spot.latitude);
  assert.equal(sample.level, spot.level);
  assert.ok(Math.abs(sample.longitude - spot.longitude - (0.8 * 180) / Math.PI) < 1e-9);
  // globeColor schreibt in ein vorhandenes Array (ohne neue Arrays je Bild).
  const out = [0, 0, 0];
  assert.equal(globeColor([150, 140, 110], 'ocean', 0.7, out), out);
  assert.deepEqual(out, globeColor([150, 140, 110], 'ocean', 0.7));
});
