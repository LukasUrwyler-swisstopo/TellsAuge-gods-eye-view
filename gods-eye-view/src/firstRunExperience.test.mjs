import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FIRST_RUN_SESSION_KEY,
  initFirstRunExperience,
  shouldApplyStartView,
} from './firstRunExperience.js';

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
  };
}

test('Tell’s Auge gilt einmal je Sitzung, nie für Share-Links, ?welcome=0 oder eingebettet', () => {
  const fresh = memoryStorage();
  const seen = memoryStorage({ [FIRST_RUN_SESSION_KEY]: 'dismissed' });
  const at = (search) => ({ search });
  assert.equal(shouldApplyStartView({ sessionStorageRef: fresh, location: at('') }), true);
  assert.equal(shouldApplyStartView({ sessionStorageRef: seen, location: at('') }), false);
  assert.equal(
    shouldApplyStartView({ hasShareState: true, sessionStorageRef: fresh, location: at('') }),
    false,
  );
  assert.equal(shouldApplyStartView({ sessionStorageRef: fresh, location: at('?welcome=0') }), false);
  assert.equal(shouldApplyStartView({ sessionStorageRef: fresh, location: at('?embed=1') }), false);
  // ?welcome=1 wendet sie in derselben Sitzung erneut an.
  assert.equal(shouldApplyStartView({ sessionStorageRef: seen, location: at('?welcome=1') }), true);
});

test('ein gesperrter Speicher verhindert den Start nicht', () => {
  const hostile = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('SecurityError');
    },
  };
  assert.equal(shouldApplyStartView({ sessionStorageRef: hostile, location: { search: '' } }), true);
  const start = initFirstRunExperience({
    styleManager: {},
    sessionStorageRef: hostile,
    location: { search: '' },
    apply: async () => ({ ok: true, failedLayerIds: [] }),
  });
  assert.ok(start);
});

test('der Start stellt Tell’s Auge her und merkt sich das für die Sitzung', async () => {
  const session = memoryStorage();
  const calls = [];
  const basemap = { id: 'basemap' };
  const styleManager = { hasShareState: false, _dataManager: { id: 'layers' } };
  const start = initFirstRunExperience({
    styleManager,
    basemap,
    sessionStorageRef: session,
    location: { search: '' },
    apply: async (deps) => {
      calls.push(deps);
      return { ok: true, failedLayerIds: [] };
    },
  });
  assert.equal(session.values.get(FIRST_RUN_SESSION_KEY), 'dismissed');
  assert.deepEqual(await start.ready, { ok: true, failedLayerIds: [] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].styleManager, styleManager);
  assert.equal(calls[0].dataManager, styleManager._dataManager);
  assert.equal(calls[0].basemap, basemap);
  // Ein zweiter Aufruf in derselben Sitzung tut nichts.
  assert.equal(
    initFirstRunExperience({
      styleManager,
      sessionStorageRef: session,
      location: { search: '' },
      apply: async () => assert.fail('nicht erneut'),
    }),
    null,
  );
});

test('Layer, die sich nicht ausschalten lassen, meldet ein Hinweis', async () => {
  const toasts = [];
  const start = initFirstRunExperience({
    styleManager: { _showToast: (text) => toasts.push(text) },
    sessionStorageRef: memoryStorage(),
    location: { search: '' },
    apply: async () => ({ ok: false, failedLayerIds: ['flights'] }),
  });
  await start.ready;
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /flights/);
});

test('ein Fehler beim Herstellen bricht den Start nicht ab', async () => {
  const start = initFirstRunExperience({
    styleManager: {},
    sessionStorageRef: memoryStorage(),
    location: { search: '' },
    apply: async () => {
      throw new Error('kaputt');
    },
  });
  assert.equal(await start.ready, null);
});
