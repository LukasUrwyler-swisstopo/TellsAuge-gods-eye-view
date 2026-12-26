import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldClock } from '../../time/worldClock.js';
import { createMeteoswissRadarLayer } from './index.js';

test('Radar einschalten lässt eine gewählte Zeit stehen (kein Sprung auf Live)', async () => {
  const clock = createWorldClock({ requestFrame: null, cancelFrame: null });
  // Wie nach dem Einschalten einer Spezialbefliegung: Ende 2025.
  const at = Date.UTC(2025, 11, 31, 12);
  clock.seek(at);
  const layer = createMeteoswissRadarLayer({
    clock,
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    host: () => ({ collection: null, kind: 'none' }),
  });
  layer.init({ scene: { requestRender() {} } });
  try {
    layer.enable();
    await layer.update(null, {});
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(clock.isLive(), false);
    assert.equal(clock.now(), at);
    // Ausserhalb des 14-Tage-Archivs: kein Bild, aber die Zeit bleibt.
    assert.match(layer.getRowControls().info, /14-day archive/);
  } finally {
    layer.destroy();
  }
});
