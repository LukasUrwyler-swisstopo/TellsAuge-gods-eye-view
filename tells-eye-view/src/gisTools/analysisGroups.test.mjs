// Contents Pane: je Berechnung eine Zeile "Analyse-<Name>" statt einer für alle Ergebnisse.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalysisLayer, newResultGroup } from './analysisLayer.js';
import { LayerPanel } from '../ui/layerPanel.js';

const grid = () => ({ originX: 2_600_000, originY: 1_200_000, width: 2, height: 2, res: 1, epsg: 2056, values: Float32Array.of(1, 2, 3, 4) });

function setup() {
  const layer = createAnalysisLayer();
  const [a, b] = [newResultGroup('Bergsturz'), newResultGroup('Bergsturz')];
  const add = (name, group = null) => layer.addResult({ kind: 'grid', name, group, grid: grid() });
  const ids = { deposit: add('Ablagerung · Bergsturz', a), max: add('Mächtigkeit · Bergsturz', a), second: add('Mächtigkeit · Bergsturz', b), shade: add('Hillshade X') };
  layer.updateResult(ids.deposit, { visible: false });
  const shown = () => Object.entries(ids).filter(([, id]) => layer.getResultById(id)?.visible).map(([key]) => key);
  const groups = () => layer.getRowControls().groups;
  return { layer, ids, shown, groups };
}

test('Ergebnisse: Gruppen je Berechnung, gleichnamige Läufe getrennt', () => {
  const { layer, ids, shown, groups } = setup();
  assert.deepEqual(groups().map(({ name, ids: own }) => [name, own]), [
    ['Analysis-Hillshade X', [ids.shade]],
    ['Analysis-Bergsturz', [ids.second]],
    ['Analysis-Bergsturz', [ids.max, ids.deposit]],
  ]);
  // Aus und wieder ein: dieselben Ergebnisse wie vorher, die anderen Gruppen unberührt.
  groups()[2].onToggle();
  assert.deepEqual(shown(), ['second', 'shade']);
  assert.equal(groups()[2].visible, false);
  groups()[2].onToggle();
  assert.deepEqual(shown(), ['max', 'second', 'shade']);
  // Nach "Datenebenen ausschalten" kommt nur die angeklickte Gruppe zurück.
  groups()[1].onSolo();
  assert.deepEqual(shown(), ['second']);
  // Kurzer Name in der Gruppe; Umbenennen behält den Namen des Ereignisses.
  const sub = () => layer.getRowControls().sublayers.find(({ id }) => id === ids.deposit);
  assert.equal(sub().shortName, 'Ablagerung');
  sub().onRenameShort('Deposit neu');
  assert.equal(sub().name, 'Deposit neu · Bergsturz');
});

test('Contents Pane: eine Zeile je Gruppe mit eigener Checkbox', async () => {
  const { layer, ids, shown } = setup();
  const zoomed = [];
  const state = { id: 'analysis-results', name: 'Analysis results', enabled: true, stats: { count: 4 } };
  const panel = Object.assign(Object.create(LayerPanel.prototype), {
    _generation: 1,
    _pending: new Set(),
    getAll: () => [state],
    isEnabled: () => state.enabled,
    setEnabled: async (_, on) => (state.enabled = on),
    zoomToLayer: (id) => zoomed.push(id),
    _rowControlsFor: () => layer.getRowControls(),
    _paint() {},
  });
  const rows = () => panel._splitRow(panel._presentRow({ controls: true, count: true }, state), state);
  assert.deepEqual(rows().map(({ name }) => name), ['Analysis-Hillshade X', 'Analysis-Bergsturz', 'Analysis-Bergsturz']);
  assert.equal(new Set(rows().map(({ key }) => key)).size, 3);
  assert.deepEqual(rows()[2].controls.sublayers.map(({ name }) => name), ['Mächtigkeit', 'Ablagerung']);
  await panel._toggle(rows()[2].key, 1);
  assert.equal(rows()[2].toggle.classes.active, false);
  assert.equal(rows()[0].toggle.classes.active, true);
  assert.equal(state.enabled, true, 'die übrigen Berechnungen bleiben an');
  // Ganzer Layer aus: ein Klick schaltet ihn mit nur dieser Gruppe ein.
  state.enabled = false;
  assert.equal(rows()[0].toggle.classes.active, false);
  await panel._toggle(rows()[2].key, 1);
  assert.equal(state.enabled, true);
  assert.deepEqual(shown(), ['max']);
  panel._sublayerAction('analysis-results', ids.max, 'renameShort', 'Dicke', 1);
  assert.equal(layer.getResultById(ids.max).name, 'Dicke · Bergsturz');
});
