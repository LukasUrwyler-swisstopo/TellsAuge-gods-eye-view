import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SWISSTOPO_OVERLAYS,
  swisstopoStateFor,
  swisstopoTileUrl,
} from './swisstopoOverlays.js';

const byId = (id) => SWISSTOPO_OVERLAYS.find((overlay) => overlay.id === id);
const NOW = Date.UTC(2026, 10, 11);

test('live und nahe an heute gilt der aktuelle Stand', () => {
  const image = byId('ch-swissimage');
  assert.equal(swisstopoStateFor(image, null, NOW), null);
  assert.equal(swisstopoStateFor(image, NOW - 6 * 3_600_000, NOW), null);
});

test('ein eingestellter Zeitpunkt wählt den nächstgelegenen Jahresstand', () => {
  const image = byId('ch-swissimage');
  assert.equal(swisstopoStateFor(image, Date.UTC(1985, 6, 1), NOW), 1985);
  // 1928 fehlt in der Zeitreihe: der Nachbar gewinnt.
  assert.equal(swisstopoStateFor(image, Date.UTC(1928, 3, 1), NOW), 1927);
  assert.equal(swisstopoStateFor(image, Date.UTC(1800, 0, 1), NOW), 1926);
  const map = byId('ch-landeskarte');
  // Das Kalenderjahr geht vor, auch wenn der Stichtag (31.12.) des
  // Vorjahres näher läge.
  assert.equal(swisstopoStateFor(map, Date.UTC(1900, 5, 1), NOW), 1900);
  assert.equal(swisstopoStateFor(map, Date.UTC(1843, 5, 1), NOW), 1844);
});

test('Ebenen ohne Zeitreihe bleiben beim aktuellen Stand', () => {
  const relief = byId('ch-swissalti3d-relief');
  assert.equal(swisstopoStateFor(relief, Date.UTC(1985, 6, 1), NOW), null);
});

test('Kachel-URLs nennen Ebene, Stand und Format', () => {
  assert.equal(
    swisstopoTileUrl(byId('ch-swissimage')),
    'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
  );
  assert.equal(
    swisstopoTileUrl(byId('ch-swissimage'), 1985),
    'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage-product/default/1985/3857/{z}/{x}/{y}.jpeg',
  );
  assert.equal(
    swisstopoTileUrl(byId('ch-landeskarte'), 1899),
    'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.zeitreihen/default/18991231/3857/{z}/{x}/{y}.png',
  );
});
