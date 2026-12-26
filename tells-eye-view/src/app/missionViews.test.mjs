import assert from 'node:assert/strict';
import test from 'node:test';
import { applyTellsAugeView } from './missionViews.js';
import { STARTUP_VISUAL_DEFAULTS } from './startupDefaults.js';

test('Tell’s Auge: Kontext aus, ArcGIS-Pro-Vorgaben, alle Layer aus, nur Basemap', async () => {
  const applied = [];
  const panels = [];
  const contextModes = [];
  const enabled = new Set(['flights', 'ch-swissimage', 'earthquakes']);
  const styleManager = {
    setContextMode: async (mode) => contextModes.push(mode),
    applyStartupDefaults: async (state) => applied.push(state),
    setPanelCollapsed: (id, collapsed) => panels.push([id, collapsed]),
  };
  const dataManager = {
    getAll: () =>
      ['flights', 'ch-swissimage', 'earthquakes', 'satellites', 'hidden-helper'].map((id) => ({
        id,
        enabled: enabled.has(id) || id === 'hidden-helper',
        showInTogglePanel: id !== 'hidden-helper',
      })),
    setEnabled: async (id, on) => (on ? enabled.add(id) : enabled.delete(id)),
    isEnabled: (id) => enabled.has(id),
  };
  let basemapCalls = 0;
  let darkCanvas = true;
  const result = await applyTellsAugeView({
    styleManager,
    dataManager,
    basemap: {
      selectDefault: async () => (basemapCalls += 1),
      setDarkCanvas: (on) => (darkCanvas = on),
    },
  });
  assert.deepEqual(result, { ok: true, failedLayerIds: [] });
  assert.deepEqual(contextModes, [null]);
  assert.equal(applied[0], STARTUP_VISUAL_DEFAULTS);
  assert.equal(enabled.size, 0);
  assert.equal(basemapCalls, 1);
  assert.equal(darkCanvas, false);
  assert.deepEqual(panels.at(-1), ['data-panel', false]);
  assert.ok(panels.some(([id, collapsed]) => id === 'global-context-panel' && collapsed));
});

test('ein Layer, der sich nicht ausschalten lässt, wird gemeldet', async () => {
  const dataManager = {
    getAll: () => [{ id: 'flights', enabled: true, showInTogglePanel: true }],
    setEnabled: async () => {
      throw new Error('busy');
    },
    isEnabled: () => true,
  };
  const result = await applyTellsAugeView({ dataManager });
  assert.deepEqual(result, { ok: false, failedLayerIds: ['flights'] });
});
