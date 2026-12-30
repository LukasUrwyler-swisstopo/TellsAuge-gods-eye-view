import test from 'node:test';
import assert from 'node:assert/strict';
import { layerMenu, tidy } from './layerMenu.js';

const run = new Proxy({}, { get: (_, name) => () => name });
const ids = (items) => items.filter((item) => !item.separator).map(({ id }) => id);
const vector = { id: 'f1', kind: 'feature', editable: true, locked: false, selected: 0, shown: 3, label: false, query: null };

test('Trennlinien nur zwischen Einträgen', () => {
  const line = { separator: true };
  assert.deepEqual(tidy([line, { id: 'a' }, line, line, null, { id: 'b' }, line]).map((item) => item.id ?? '-'), ['a', '-', 'b']);
});

test('Vektor-Layer: Kopieren, Entfernen, Tabelle, Zoom, Auswahl, Editieren, Abfrage, Symbology, Eigenschaften', () => {
  const sub = { id: 'f1', visible: true, renamable: true, zoomable: true, exportable: true };
  const items = layerMenu({ layerId: 'feature-layers', subId: 'f1', item: {}, sub }, { vector, symbologyKey: 'vector:f1', exportable: true, run });
  assert.deepEqual(ids(items), ['copy', 'remove', 'rename', 'table', 'chart', 'zoom', 'selection', 'edit', 'label', 'query', 'symbology', 'export', 'properties']);
  const selection = items.find(({ id }) => id === 'selection').items;
  assert.equal(selection.find(({ id }) => id === 'select-layer').disabled, true, 'ohne Auswahl');
  assert.equal(items.filter((item, i) => item.separator && items[i + 1]?.separator).length, 0);
});

test('Zeichnung (auch der Perimeter eines Werkzeugs): umbenennen, editieren, exportieren', () => {
  const sub = { id: 'a1', visible: true, renamable: true, zoomable: true, exportable: true };
  const items = layerMenu({ layerId: 'drawings', subId: 'a1', item: {}, sub }, { vector: { ...vector, id: 'drawings' }, symbologyKey: 'vector:drawings', exportable: true, run });
  assert.deepEqual(ids(items), ['remove', 'rename', 'select-feature', 'table', 'edit', 'zoom', 'symbology', 'export', 'properties']);
});

test('Raster: Werkzeuge nur für Höhen; Katalog-Layer: einschalten und entfernen', () => {
  const sub = { id: 'import-1', visible: true, copyable: true, zoomable: true };
  const items = layerMenu({ layerId: 'imported-layers', subId: 'import-1', item: {}, sub }, { rasterTools: [{ id: 'hillshade', label: 'H', icon: 'landscape' }], run });
  assert.ok(ids(items).includes('raster-tools') && ids(items).includes('copy') && !ids(items).includes('table'));
  const off = layerMenu({ layerId: 'ch-x', item: { toggle: { classes: { active: false } }, zoomLabel: 'Zoom' }, movable: true }, { run });
  assert.deepEqual(ids(off), ['visible', 'remove', 'zoom', 'up', 'down', 'export', 'properties']);
  assert.equal(off.find(({ id }) => id === 'export').disabled, true, 'Kartendienst: keine Daten zum Exportieren');
  assert.deepEqual(ids(layerMenu({ heading: 'Schweiz', open: true, active: 2, movable: false }, { run })), ['toggle', 'group-off']);
});
