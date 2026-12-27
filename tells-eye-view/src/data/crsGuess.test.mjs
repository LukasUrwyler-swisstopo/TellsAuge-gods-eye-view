import test from 'node:test';
import assert from 'node:assert/strict';
import { guessEpsg } from './crsGuess.js';
import { crsSync, transformBox } from './crsRegistry.js';
import { createHeightShift, rasterHeights } from './heightShift.js';
import { ellipsoidalToLn02, lv95Ln02ToWgs84, lv95ToWgs84 } from './lv95.js';
import { ensureGeoidReady, geoidHeight } from './geoid.js';

const offline = async () => { throw new Error('offline'); };

test('Datei ohne EPSG: swissSURFACE3D-Kachel bei Open Lidar Data ist LV95', async () => {
  // Kopf und Item-Box der echten Datei 2488_1111.copc.laz.
  const box = [2488000, 1111000, 2488999.99, 1111999.99];
  const itemBox = [5.9889429765725675, 46.141156449890325, 6.002121024157749, 46.15031599691707];
  assert.equal(await guessEpsg({ box, itemBox, fetchImpl: offline }), 2056);
  assert.equal(await guessEpsg({ box, fetchImpl: offline }), 2056, 'auch ohne Item: eindeutiger Zahlenbereich');
});

test('Datei ohne EPSG: UTM und LV03 an der Item-Box erkannt, sonst null', async () => {
  for (const code of [21781, 25832, 25833, 3857]) {
    const itemBox = [9.1, 46.9, 9.12, 46.92];
    const box = transformBox(itemBox, crsSync(4326), crsSync(code));
    const back = transformBox(box, crsSync(code), crsSync(4326));
    assert.equal(await guessEpsg({ box, itemBox: back, fetchImpl: offline }), code);
  }
  assert.equal(await guessEpsg({ box: [500000, 5200000, 501000, 5201000], fetchImpl: offline }), null, 'ohne Item nicht eindeutig');
  assert.equal(await guessEpsg({ box: [1, 2, 3, 4], itemBox: [7, 46, 7.1, 46.1], fetchImpl: offline }), null);
});

test('Höhen nach LN02 wie die strenge Umrechnung, ausserhalb der Schweiz NaN', async () => {
  await ensureGeoidReady();
  const utm = crsSync(25832);
  const shift = createHeightShift({ crs: utm, toEllipsoid: await rasterHeights(25832), target: 'ln02' });
  for (const [e, n, h] of [[2600123, 1200456, 550], [2647321, 1140222, 2950]]) {
    const [lon, lat] = lv95ToWgs84(e, n);
    const strict = ellipsoidalToLn02(e, n, h + geoidHeight(lat, lon));
    assert.ok(Math.abs(shift(...utm.forward(lon, lat), h) - strict) < 0.02, `${shift(...utm.forward(lon, lat), h)} / ${strict}`);
    // LN02 → Ellipsoid gegen die Formel der Karte.
    const up = createHeightShift({ crs: crsSync(2056), toEllipsoid: await rasterHeights(2056), target: 'ellipsoid' });
    assert.ok(Math.abs(up(e, n, h) - lv95Ln02ToWgs84(e, n, h)[2]) < 0.02);
  }
  assert.ok(Number.isNaN(shift(...utm.forward(2.35, 48.85), 100)));
});
