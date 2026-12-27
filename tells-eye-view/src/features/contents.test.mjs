import test from 'node:test';
import assert from 'node:assert/strict';
import { createFeatureHub } from './featureHub.js';
import { applyQuery, cleanQuery, queryText } from './layerQuery.js';
import { initContentsController } from './contentsController.js';

const point = (id, properties, lon = 8) => ({ id, name: `P${id}`, geometry: { type: 'Point', coordinates: [lon, 47] }, properties });
const features = () => [point('a', { art: 'Fichte', h: 12 }), point('b', { art: 'Buche', h: 30 }), point('c', { art: 'Fichte', h: 25 }), point('d', { art: null, h: 5 })];
const query = { match: 'all', clauses: [{ field: 'art', operator: '=', value: 'Fichte' }, { field: 'h', operator: '>', value: '20' }] };

test('Definitionsabfrage: UND, ODER, SQL-Text, ungültige Angaben', () => {
  const list = features();
  assert.deepEqual(applyQuery(list, query).map(({ id }) => id), ['c']);
  assert.deepEqual(applyQuery(list, { ...query, match: 'any' }).map(({ id }) => id), ['a', 'b', 'c']);
  assert.equal(applyQuery(list, null), list);
  assert.equal(queryText(query), `"art" = 'Fichte' AND "h" > 20`);
  assert.equal(queryText({ match: 'any', clauses: [{ field: 'n', operator: 'contains', value: "d'Or" }, { field: 'x', operator: 'empty', value: '' }] }), `"n" LIKE '%d''Or%' OR "x" IS NULL`);
  assert.equal(cleanQuery({ clauses: [{ field: '', operator: '=', value: '1' }, { field: 'a', operator: 'DROP', value: '' }] }), null);
});

test('Hub: die Abfrage gilt für Karte, Auswahl, Klassen und Export; Editieren behält alle Features', () => {
  const hub = createFeatureHub();
  const { id } = hub.createLayer({ name: 'Bäume', features: features() });
  hub.select([[id, 'a'], [id, 'c']]);
  hub.setOptions(id, { query });
  assert.deepEqual(hub.shownOf(id).map((f) => f.id), ['c']);
  assert.deepEqual(hub.drawn().find(({ layer }) => layer.id === id).items.map(({ feature }) => feature.id), ['c']);
  assert.deepEqual(hub.selectedIds(id), ['c']);
  assert.equal(hub.exportDescriptor(id).vector.features.length, 1);
  hub.setStyle(id, { mode: 'categories', field: 'art' });
  assert.deepEqual(hub.classes(id).map(({ count }) => count), [1]);
  assert.equal(hub.featuresOf(id).length, 4);
  hub.replaceFeatures(id, hub.featuresOf(id).filter((f) => f.id !== 'c'));
  assert.deepEqual([hub.featuresOf(id).length, hub.shownOf(id).length], [3, 0]);
  // Feld umbenannt: die Abfrage folgt; gelöscht: die Bedingung fällt weg.
  const rename = (list, from, to) => list.map((f) => ({ ...f, properties: Object.fromEntries(Object.entries(f.properties).filter(([key]) => to || key !== from).map(([key, value]) => [key === from ? to : key, value])) }));
  hub.replaceFeatures(id, rename(hub.featuresOf(id), 'art', 'baum'), { fields: [], renamed: ['art', 'baum'] });
  assert.equal(hub.optionsOf(id).query.clauses[0].field, 'baum');
  hub.replaceFeatures(id, rename(hub.featuresOf(id), 'baum', null), { fields: [] });
  assert.deepEqual(hub.optionsOf(id).query.clauses.map(({ field }) => field), ['h']);
  hub.setOptions(id, { query: null, locked: true });
  assert.equal(hub.canEdit(id), false);
  assert.equal(hub.shownOf(id), hub.featuresOf(id));
});

test('Contents Pane: Angaben je Layer, Kopie, Layer aus Auswahl, Auswahl nur in einem Layer', () => {
  const hub = createFeatureHub();
  let view;
  let actions;
  const chosen = [];
  initContentsController({ hub, publish: (next) => (view = next), connect: (next) => ((actions = next), () => {}), choose: (id) => chosen.push(id) });
  const one = hub.createLayer({ name: 'Eins', features: features() }).id;
  const two = hub.createLayer({ name: 'Zwei', features: [point('z', {})] }).id;
  hub.select([[two, 'z']]);
  actions.setLayerQuery(one, query);
  let layer = view.layers.find(({ id }) => id === one);
  assert.deepEqual([layer.count, layer.shown, layer.queryText], [4, 1, `"art" = 'Fichte' AND "h" > 20`]);
  assert.equal(layer.symbols[0].kind, 'point');
  actions.setLayerQuery(one, null);
  actions.selectInLayer(one, 'all');
  assert.deepEqual([hub.selectedIds(one).length, hub.selectedIds(two).length], [4, 1]);
  hub.select([[one, 'b']], 'remove');
  actions.selectInLayer(one, 'switch');
  assert.deepEqual(hub.selectedIds(one), ['b']);
  const part = hub.get(actions.layerFromSelection(one));
  assert.deepEqual(hub.featuresOf(part).map(({ properties }) => properties.art), ['Buche']);
  assert.notEqual(hub.featuresOf(part)[0].id, 'b', 'eigene Kennung');
  assert.equal(hub.featuresOf(actions.copyVectorLayer(one)).length, 4);
  actions.selectInLayer(one, 'clear');
  assert.deepEqual([hub.selectedIds(one).length, hub.selectedIds(two).length], [0, 1]);
  actions.onlySelectable(two);
  layer = view.layers.find(({ id }) => id === one);
  assert.equal(layer.selectable, false);
  actions.chooseContentsLayer(two);
  assert.deepEqual(chosen, [two]);
  actions.openLayerProperties({ layerId: 'feature-layers', subId: one, tab: 'query' });
  assert.equal(view.properties.tab, 'query');
});
