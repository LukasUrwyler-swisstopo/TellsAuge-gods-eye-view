import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RADAR_GRID,
  RAIN_CLASSES,
  latestRzcAsset,
  nearestByTime,
  paintRainTile,
  rainClassIndex,
  rainStats,
  rzcAssets,
  rzcTime,
  stacItemId,
  wgs84ToLv95,
} from './model.js';

// Eckpunkte des Komposits aus den ODIM-Metadaten (`where_*`) einer RZC-Datei;
// dort als Float32 abgelegt, daher wenige Meter Toleranz.
const CORNERS = [
  [3.16878008842468, 43.6290016174316, 2_255_000, 840_000],
  [2.6894199848175, 49.3744010925293, 2_255_000, 1_480_000],
  [12.4623003005981, 49.3633003234863, 2_965_000, 1_480_000],
  [11.9555997848511, 43.6189994812012, 2_965_000, 840_000],
];

test('WGS84 -> LV95 trifft die Eckpunkte des Radarkomposits', () => {
  for (const [lon, lat, east, north] of CORNERS) {
    const [e, n] = wgs84ToLv95(lon, lat);
    assert.ok(Math.abs(e - east) < 5, `E ${e} statt ${east}`);
    assert.ok(Math.abs(n - north) < 5, `N ${n} statt ${north}`);
  }
});

test('WGS84 -> LV95 trifft den Fundamentalpunkt Bern', () => {
  // Alte Sternwarte Bern in WGS84 (swisstopo): E 2'600'000 / N 1'200'000.
  const [e, n] = wgs84ToLv95(7.4386324175389, 46.9510827861504);
  assert.ok(Math.abs(e - 2_600_000) < 1 && Math.abs(n - 1_200_000) < 1);
});

test('Dateinamen liefern Messzeit und Tages-Item', () => {
  assert.equal(
    rzcTime('rzc263142300vl.001.h5').toISOString(),
    '2026-11-10T23:00:00.000Z',
  );
  assert.equal(rzcTime('cpc2631422550_00060.001.h5'), null);
  assert.equal(rzcTime('rzc263992300vl.001.h5'), null);
  assert.equal(stacItemId(new Date(Date.UTC(2026, 10, 10, 23, 59))), '20261110-ch');
});

test('Assets werden nach Zeit sortiert; das jüngste und das nächste stimmen', () => {
  const item = {
    assets: {
      'rzc263142300vl.001.h5': { href: 'b' },
      'tzc263142300vl.801.h5': { href: 'x' },
      'rzc263142255vl.001.h5': { href: 'a' },
      'rzc263142305vl.001.h5': {},
    },
  };
  assert.deepEqual(
    rzcAssets(item).map((asset) => asset.href),
    ['a', 'b'],
  );
  assert.equal(latestRzcAsset(item).href, 'b');
  assert.equal(latestRzcAsset({}), null);
  const at = Date.UTC(2026, 10, 10, 22, 56);
  assert.equal(nearestByTime(rzcAssets(item), at).href, 'a');
  assert.equal(nearestByTime([], at), null);
});

test('Klassen: trocken und NaN bleiben transparent', () => {
  assert.equal(rainClassIndex(Number.NaN), -1);
  assert.equal(rainClassIndex(0), -1);
  assert.equal(rainClassIndex(0.1), 0);
  assert.equal(rainClassIndex(5), 4);
  assert.equal(rainClassIndex(500), RAIN_CLASSES.length - 1);
});

test('eine Kachel malt die nasse Zelle an der richtigen Stelle', () => {
  const values = new Float32Array(RADAR_GRID.width * RADAR_GRID.height).fill(
    Number.NaN,
  );
  // Ein 20x20-km-Feld um Bern (E 2'600'000 / N 1'200'000) mit 12 mm/h.
  const col0 = (2_600_000 - RADAR_GRID.eastMin) / 1000 - 10;
  const row0 = (RADAR_GRID.northMax - 1_200_000) / 1000 - 10;
  for (let row = row0; row < row0 + 20; row += 1)
    for (let col = col0; col < col0 + 20; col += 1)
      values[row * RADAR_GRID.width + col] = 12;
  assert.deepEqual(rainStats(values), { wetCells: 400, maxRate: 12 });
  // Kachel 8/133/90 enthält Bern (7.44° E, 46.95° N).
  const tile = paintRainTile(values, 133, 90, 8);
  assert.ok(tile, 'Kachel über Bern ist nicht leer');
  const px = Math.floor((((7.44 + 180) / 360) * 256 - 133) * 256);
  const py = Math.floor(
    (((1 - Math.asinh(Math.tan((46.95 * Math.PI) / 180)) / Math.PI) / 2) * 256 -
      90) *
      256,
  );
  const o = (py * 256 + px) * 4;
  assert.deepEqual([...tile.slice(o, o + 3)], RAIN_CLASSES[6].rgb);
  // Weit weg vom Raster entsteht keine Kachel.
  assert.equal(paintRainTile(values, 0, 0, 8), null);
});
