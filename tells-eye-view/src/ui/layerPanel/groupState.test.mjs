import test from 'node:test';
import assert from 'node:assert/strict';
import { BASEMAP_OPEN, DEFAULT_OPEN_GROUPS, openGroups, resetLayerGroups, toggleGroup } from './groupState.js';

test('Startvorgabe: Schweiz und swisstopo offen, Untergruppen und Hintergrund Modelle zu', () => {
  toggleGroup('group:World');
  toggleGroup('group:Switzerland/swisstopo/Special flights - swisstopo');
  resetLayerGroups();
  assert.deepEqual([...openGroups].sort(), [...DEFAULT_OPEN_GROUPS].sort());
  assert.ok(openGroups.has('group:Switzerland'));
  assert.ok(openGroups.has('group:Switzerland/swisstopo'));
  assert.ok(!openGroups.has(BASEMAP_OPEN));
  assert.ok(!openGroups.has('group:Switzerland/swisstopo/Special flights - swisstopo'));
  assert.ok(!openGroups.has('group:World'));
});
