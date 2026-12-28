import test from 'node:test';
import assert from 'node:assert/strict';
import {
  artCharset,
  behindGlobe,
  createSatellites,
  curlPoint,
  densityRamp,
  easeInOutCubic,
  globeColor,
  globeSample,
  globeSpot,
  lookTarget,
  flightPath,
  orbitPoint,
  shadeChar,
  sheetBend,
  sheetLift,
  textureCell,
  stretchTones,
  textureGrain,
  viewSpot,
} from './loaderIntro.js';
import { blendAt, progressAt } from './introReveal.js';
import { geoidShape } from './introGeoid.js';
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

test('Tell-Fläche → Kugel: flach am Anfang, am Ende jede Stelle auf ihrem Ort der Weltkugel', () => {
  assert.equal(easeInOutCubic(0), 0);
  assert.equal(easeInOutCubic(1), 1);
  const shape = { width: 200, height: 143, radius: 40 };
  for (const [u, v] of [[-0.5, 0.5], [0.3, -0.2], [0, 0]]) {
    const flat = curlPoint(u, v, 0, shape);
    assert.ok(Math.hypot(flat.x - u * 200, flat.y - v * 143, flat.z) < 0.1, `flach ${u}/${v}`);
    const round = curlPoint(u, v, 1, shape);
    assert.ok(Math.abs(Math.hypot(round.x, round.y, round.z) - 40) < 1e-6, 'auf der Kugel');
  }
  // Vorne liegende Stellen treffen genau die Stelle, die der Globus dort zeichnet.
  for (const [u, v] of [[0.05, 0.1], [-0.12, -0.05], [0.1, 0.2]]) {
    const point = curlPoint(u, v, 1, shape);
    assert.ok(point.z > 0);
    const spot = globeSpot(point.x / 40, -point.y / 40);
    assert.ok(Math.abs(spot.latitude - v * 180) < 1e-6 && Math.abs(spot.longitude - u * 360) < 1e-6);
  }
});

test('Blatt Papier: Anfang flach, Ende überall geschlossen und glatt, die Ecken biegen sich zuerst', () => {
  for (const [u, v] of [[0, 0], [0.5, 0.5], [-0.3, 0.2], [0.1, -0.5]]) {
    assert.equal(sheetBend(u, v, 0), 0);
    assert.ok(Math.abs(sheetLift(u, v, 0)) < 1e-9);
    assert.ok(Math.abs(sheetBend(u, v, 1) - 1) < 1e-9);
    assert.ok(Math.abs(sheetLift(u, v, 1)) < 1e-9);
  }
  assert.ok(sheetBend(0.5, 0.5, 0.4) > sheetBend(0, 0, 0.4) + 0.2);
  assert.ok(Math.abs(sheetLift(0.2, 0.1, 0.5) - sheetLift(-0.2, 0.1, 0.5)) > 0.01, 'Falten');
});

const SPACE_VIEW = { distance: 18000, latitude: 16, longitude: 86, tilt: 0.4, lean: 0, focal: 170, x: 100, y: 60 };
const START_VIEW = { distance: 24.3, latitude: 46.46, longitude: 8.04, tilt: -1.01, lean: Math.PI / 3, focal: 130, x: 115, y: 70 };

test('Flug: übernimmt die Drehung ohne Ruck, das Ziel bleibt im Bild, endet genau in der Startansicht', () => {
  const flight = flightPath(SPACE_VIEW, START_VIEW, -42, 4.6);
  const step = 1e-4;
  assert.ok(Math.abs((flight.at(step).longitude - 86) / step + 42) < 0.2, 'gleiche Geschwindigkeit');
  const end = flight.at(flight.seconds);
  for (const key of Object.keys(START_VIEW)) assert.ok(Math.abs(end[key] - START_VIEW[key]) < 1e-9, key);
  let last = flight.at(0);
  for (let i = 1; i <= 60; i += 1) {
    const now = flight.at((flight.seconds * i) / 60);
    assert.ok(now.longitude <= last.longitude + 1e-9 && now.distance <= last.distance, 'nie zurück');
    const aside = ((now.longitude - START_VIEW.longitude) * 111 * 0.69) / now.distance;
    assert.ok(aside < 0.6, `Ziel im Bild (${i}: ${aside})`);
    last = now;
  }
});

test('Sehstrahl: Mitte trifft das Ziel, schräg liegt oben weiter weg, neben der Kugel nichts', () => {
  const out = {};
  viewSpot(0, 0, START_VIEW, out);
  assert.ok(out.hit && Math.abs(out.latitude - 46.46) < 1e-6 && Math.abs(out.longitude) < 1e-6);
  assert.ok(Math.abs(out.range - 24.3) < 1e-3);
  viewSpot(0, -30, START_VIEW, out);
  assert.ok(out.hit && out.range > 26 && out.latitude > 46.46 && out.longitude < 0, 'oben: Nordwesten');
  viewSpot(0, 30, START_VIEW, out);
  assert.ok(out.range < 23);
  viewSpot(120, 0, SPACE_VIEW, out);
  assert.equal(out.hit, false);
  assert.ok(out.miss > 0.08);
});

test('Zeichen → echtes Bild: weich und stetig, Farbe vor Grund vor Zeichen, am Schluss ganz weg', () => {
  assert.deepEqual(blendAt(0), { color: 0, ground: 1, glyph: 1 });
  assert.deepEqual(blendAt(1), { color: 1, ground: 0, glyph: 0 });
  let before = blendAt(0);
  for (let own = 0.02; own <= 1; own += 0.02) {
    const now = blendAt(own);
    assert.ok(now.color >= before.color && now.ground <= before.ground && now.glyph <= before.glyph);
    // Kein Sprung von Bild zu Bild und die Zeichen bleiben länger als ihr Grund.
    assert.ok(before.ground - now.ground < 0.08 && before.glyph - now.glyph < 0.08);
    assert.ok(now.glyph >= now.ground - 1e-9);
    before = now;
  }
  // Die Welle beginnt in der Mitte, erreicht den Rand, und Nachbarn liegen nah beieinander.
  assert.equal(progressAt(0, 0), 0);
  assert.ok(progressAt(0.3, 0) > progressAt(0.3, 0.5));
  assert.equal(progressAt(1, 1), 1);
  assert.ok(progressAt(0.5, 0.3) - progressAt(0.5, 0.31) < 0.01);
});

test('Tonwerte: ein heller Gletscher füllt den ganzen Bereich, die Reihenfolge bleibt', () => {
  const data = Uint8ClampedArray.from({ length: 400 }, (_, i) => (i % 4 === 3 ? 255 : 170 + Math.floor(i / 4) / 2));
  stretchTones(data);
  assert.ok(data[0] < 50 && data[396] > 240);
  for (let i = 4; i < 400; i += 4) assert.ok(data[i] >= data[i - 4]);
});

test('Zoomziel: die Mitte der Startansicht am Aletschgletscher; oben im Bild liegt die Blickrichtung', () => {
  const { lat, lon } = lookTarget();
  assert.ok(lat > 46.42 && lat < 46.52 && lon > 7.95 && lon < 8.12, `${lat}, ${lon}`);
  const up = globeSpot(0, -0.001, (lat * Math.PI) / 180, (-58 * Math.PI) / 180);
  assert.ok(up.latitude > lat && up.longitude < 0, 'Blick nach Nordwesten');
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

test('Geoid: Dellen und Beulen an den bekannten Stellen, ohne Naht, und ohne `geoid` bleibt es eine Kugel', () => {
  assert.ok(geoidShape(2, 78) < -0.08, 'Delle südlich von Indien');
  assert.ok(geoidShape(-6, 146) > 0.04, 'Beule bei Neuguinea');
  assert.ok(Math.abs(geoidShape(10, -180) - geoidShape(10, 179.999)) < 1e-3);
  const view = { distance: 18000, latitude: 2, longitude: 78, tilt: 0, lean: 0, focal: 170 };
  const dent = viewSpot(0, 0, { ...view, geoid: 1 }, {});
  const ball = viewSpot(0, 0, view, {});
  assert.ok(Math.abs(ball.range - 18000) < 1);
  assert.ok(dent.range > 18000 + 400, 'in der Delle ist der Boden weiter weg');
  assert.ok(Math.abs(dent.latitude - 2) < 1e-6);
});
