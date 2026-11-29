import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STARTUP_DISABLED_LAYER_IDS,
  withoutStartupDisabled,
} from './layerStartupDefaults.js';

test('Topo-Ebenen starten ausgeschaltet, andere bleiben wie gespeichert', () => {
  const enabled = withoutStartupDisabled([
    'flights',
    ...STARTUP_DISABLED_LAYER_IDS,
    'ch-glamos-dop',
  ]);
  assert.deepEqual(enabled, ['flights', 'ch-glamos-dop']);
});

test('eine leere oder fehlende Wahl bleibt leer', () => {
  assert.deepEqual(withoutStartupDisabled([]), []);
  assert.deepEqual(withoutStartupDisabled(null), []);
});

test('SWISSIMAGE gehört zu den Ebenen, die ausgeschaltet starten', () => {
  assert.ok(STARTUP_DISABLED_LAYER_IDS.includes('ch-swissimage'));
});
