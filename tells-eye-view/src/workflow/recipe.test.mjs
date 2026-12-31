// Rezepte als Daten: Eingänge, Verknüpfungen, Schritt entfernen, Vorschlag für die nächste Befliegung.
import test from 'node:test';
import assert from 'node:assert/strict';
import { addStep, rollForward, toolValue, validRecipe, valuesFor, withoutStep } from './recipe.js';

const select = (id, value, extra = {}) => ({ id, type: 'select', label: id, value, options: [{ value, label: `Name ${value}` }], ...extra });
function recipe() {
  const out = { steps: [], slots: [] };
  addStep(out, { tool: 'dsm-diff', label: 'DSM-DIFF', fields: [select('aId', 'f24|dsmRaster', { pick: true }), select('bId', 'f23|dsmRaster', { pick: true }), { id: 'threshold', type: 'number', value: 0.5 }], outputs: [{ id: 'diff:1', name: 'D' }] });
  addStep(out, { tool: 'volume-error', label: 'Volumen', fields: [select('aId', 'asset:f24|dsmRaster', { pick: true }), select('src', 'diff:1', { pick: true }), select('level', '95')], outputs: [{ id: 'analysis:9', name: 'V' }] });
  return out;
}

test('Gleicher Eingang in zwei Werkzeugen ist ein Platz; Ergebnisse werden verknüpft', () => {
  const r = recipe();
  assert.deepEqual(r.slots.map((slot) => slot.value), ['f24|dsmRaster', 'f23|dsmRaster']);
  assert.deepEqual(r.steps[1].links, { src: { step: 0, output: 0 } });
  const values = Object.fromEntries(valuesFor(r.steps[1], { slot1: 'f25|dsmRaster' }, [[{ id: 'diff:7', name: 'D' }]], r.steps));
  assert.deepEqual(values, { aId: 'asset:f25|dsmRaster', src: 'diff:7', level: '95' });
  assert.equal(toolValue('dsm-diff', 'f25|dsmRaster'), 'f25|dsmRaster');
  assert.equal(validRecipe({ id: 'a', name: 'b', ...r }), true);
});

test('Schritt entfernen: sein Ergebnis wird wieder ein wählbarer Eingang', () => {
  const r = withoutStep(recipe(), 0);
  assert.equal(r.steps.length, 1);
  assert.deepEqual(r.steps[0].links, {});
  assert.deepEqual(r.slots.map((slot) => slot.value).sort(), ['diff:1', 'f24|dsmRaster']);
  assert.equal(validRecipe({ id: 'a', name: 'b', ...r }), true);
  assert.equal(validRecipe({ id: 'a', name: 'b', steps: [{ tool: 'x', values: [], outputs: [], links: { a: { step: 0 } } }], slots: [] }), false);
});

test('Nächste Befliegung: 2024 − 2023 wird 2025 − 2024, ein alter Bezug bleibt', () => {
  const entry = (year) => ({ id: `f${year}|dsmRaster`, asset: { group: 'g', product: 'dsmRaster', area: 'ALETSCH', time: Date.UTC(year, 8, 1) } });
  const entries = [2019, 2023, 2024, 2025].map(entry);
  const slots = (...years) => years.map((year, i) => ({ key: `s${i}`, value: `f${year}|dsmRaster` }));
  assert.deepEqual(rollForward(slots(2024, 2023), entries), { s0: 'f2025|dsmRaster', s1: 'f2024|dsmRaster' });
  assert.deepEqual(rollForward(slots(2024, 2019), entries), { s0: 'f2025|dsmRaster' });
  assert.deepEqual(rollForward(slots(2025, 2024), entries), {});
});
