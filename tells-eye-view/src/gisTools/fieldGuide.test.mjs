// Gleicher Aufbau aller Werkzeuge: Reihenfolge, Abschnitte und eine Erklärung je Einstellung.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD_HELP, arrangeFields, helpOf } from './fieldGuide.js';
import { GIS_TOOL_IDS, initGisTools } from './index.js';

/** Alle Werkzeuge offen, mit einem Polygon im Contents Pane und ohne Netz. */
async function openAll() {
  const views = {};
  let actions = null;
  const warn = console.warn;
  console.warn = () => {};
  initGisTools({
    viewer: { camera: { moveEnd: { addEventListener: () => () => {} } }, scene: {} },
    dataManager: { layers: new Map(), subscribe: () => () => {} },
    annotations: { list: () => [{ id: 'a1', manual: true, type: 'area', name: 'P', ring: [[7.8, 46.4], [7.81, 46.4], [7.81, 46.41]] }], lines: () => [], onChange: () => () => {}, show() {}, release() {} },
    publish: (id, view) => (views[id] = view),
    connect: (next) => ((actions = next), () => {}),
    index: { ensure: async () => {}, entries: () => [] },
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  // Die Zeitreihe braucht einen echten Zeiger auf der Karte.
  const ids = GIS_TOOL_IDS.filter((id) => id !== 'point-series');
  for (const id of ids) actions.openGisTool(id);
  await new Promise((resolve) => setTimeout(resolve, 50));
  console.warn = warn;
  const open = structuredClone(views);
  // Schliessen, sonst hält die Überwachung der STAC-Suche den Lauf offen.
  for (const id of ids) actions.closeGisTool(id);
  return { ids, views: open };
}

test('jede Einstellung jedes Werkzeugs erklärt sich beim Überfahren', async () => {
  const { ids, views } = await openAll();
  for (const id of ids) {
    assert.ok(views[id].note, `${id}: Beschreibung`);
    for (const field of arrangeFields(id, views[id].fields)) assert.ok(field.title, `${id}: ${field.id} (${field.label})`);
  }
});

test('Reihenfolge in jedem Werkzeug: Eingang, Gebiet, Klassen, Einstellungen, Ergebnis, Erweitert', async () => {
  const { ids, views } = await openAll();
  for (const id of ids.filter((entry) => !['stac-search', 'vpc', 'recipe', 'flight-watch'].includes(entry))) {
    const own = views[id].fields.filter((field) => field.section !== 'environment');
    const list = arrangeFields(id, own, { sections: true });
    assert.deepEqual(list.map((field) => field.id).sort(), own.map((field) => field.id).sort(), id);
    const at = (name) => list.findIndex((field) => field.id === name);
    assert.ok(['source', 'cloud', 'tin', 'assets', 'input', 'aId', 'A', 'inputLayer', 'layerA'].includes(list[0].id), `${id}: ${list[0].id}`);
    for (const name of ['area', 'classes']) if (at(name) >= 0) assert.ok(at(name) <= 3, `${id}: ${name}`);
    const points = at('points:classList');
    if (at('name') >= 0 && points >= 0) assert.ok(at('name') < points, id);
    if (at('transparency') >= 0) assert.equal(at('transparency'), at('name') + 1, id);
    const headings = list.map((field) => field.heading).filter(Boolean);
    assert.equal(new Set(headings).size, headings.length, `${id}: ${headings}`);
  }
});

test('eigene Erklärung geht vor, Familien und Alias-Namen gelten', () => {
  assert.equal(helpOf('contours', { id: 'interval', title: 'eigene' }), 'eigene');
  assert.notEqual(helpOf('rockslide-sim', { id: 'interval' }), helpOf('contours', { id: 'interval' }));
  assert.notEqual(helpOf('create-feature', { id: 'name' }), helpOf('contours', { id: 'name' }));
  assert.equal(helpOf('raster-tin', { id: 'add:p1:height' }), FIELD_HELP['add:height']);
  assert.equal(helpOf('contours', { id: 'unbekannt' }), '');
});
