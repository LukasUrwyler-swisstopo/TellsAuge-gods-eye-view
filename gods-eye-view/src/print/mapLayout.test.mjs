import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { initMapLayout } from './mapLayout.js';

/** Register wie ui/stores/workspace.js, ohne Pinia. */
function fakeWorkspace() {
  return {
    tabs: [],
    active: null,
    activated: [],
    open(tab) {
      const index = this.tabs.findIndex((entry) => entry.id === tab.id);
      if (index >= 0) this.tabs[index] = { ...tab };
      else this.tabs.push({ ...tab });
      this.active = tab.id;
    },
    activate(id) {
      this.activated.push(id);
      this.active = id;
    },
    close(id) {
      const tab = this.tabs.find((entry) => entry.id === id);
      this.tabs = this.tabs.filter((entry) => entry.id !== id);
      if (this.active === id) this.active = null;
      tab?.onClose?.();
    },
  };
}

function setup() {
  const viewer = {
    scene: {
      canvas: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }) },
      pickPositionSupported: false,
    },
    camera: { pickEllipsoid: () => null },
  };
  const workspace = fakeWorkspace();
  const builds = [];
  let view = null;
  let actions = null;
  const tool = initMapLayout({
    viewer,
    publish: (next) => (view = next),
    connect: (next) => ((actions = next), () => {}),
    workspace,
    buildLayout: async (settings) => {
      builds.push(settings);
      return { html: `<p>${settings.title}</p>`, scale: 25000, fileName: 'karte_A4', message: null };
    },
  });
  return { tool, workspace, builds, get view() { return view; }, get actions() { return actions; } };
}

test('Karte erstellen: Dialog, dann die Karte als eigenes Register', async () => {
  const s = setup();
  assert.equal(s.view.dialog, null, 'no dialog before the tool is used');
  assert.deepEqual(s.view.maps, []);

  s.actions.openMapLayout();
  assert.equal(s.view.dialog.open, true);
  assert.equal(s.view.dialog.editing, false);
  s.actions.setMapLayout({ title: 'Silvretta', scale: '25000' });
  await s.actions.createMapLayout();

  assert.equal(s.view.dialog, null, 'the dialog closes once the map exists');
  assert.equal(s.view.maps.length, 1);
  const [map] = s.view.maps;
  assert.equal(map.label, 'Map - Silvretta');
  assert.match(map.subtitle, /1:25'000 · A4 landscape/);
  assert.equal(map.html, '<p>Silvretta</p>');
  assert.deepEqual(s.workspace.tabs.map((tab) => [tab.kind, tab.title]), [['map-layout', 'Map - Silvretta']]);
  assert.equal(s.workspace.active, map.id, 'the new tab is shown');

  // Ändern: Karte nach vorne, Dialog mit den Werten dieser Karte, gleiches Register.
  s.actions.openMapLayout(map.id);
  assert.deepEqual(s.workspace.activated, [null]);
  assert.equal(s.view.dialog.editing, true);
  assert.equal(s.view.dialog.title, 'Silvretta');
  assert.equal(s.view.dialog.scale, '25000');
  s.actions.setMapLayout({ title: 'Silvretta 2025' });
  await s.actions.createMapLayout();
  assert.equal(s.view.maps.length, 1);
  assert.equal(s.view.maps[0].id, map.id);
  assert.deepEqual(s.workspace.tabs.map((tab) => tab.title), ['Map - Silvretta 2025']);

  // Eine neue Karte ohne Titel: eigenes Register, Papier und Massstab wie zuletzt.
  s.actions.openMapLayout();
  assert.equal(s.view.dialog.title, '');
  assert.equal(s.view.dialog.scale, '25000');
  await s.actions.createMapLayout();
  assert.deepEqual(s.view.maps.map((entry) => entry.label), ['Map - Silvretta 2025', 'Map 2']);

  // Register schliessen verwirft die Karte.
  s.workspace.close(map.id);
  assert.deepEqual(s.view.maps.map((entry) => entry.label), ['Map 2']);
  s.tool.destroy();
  assert.equal(s.workspace.tabs.length, 0, 'destroy closes the map tabs');
});

test('Karte erstellen: Abbrechen erstellt nichts; ein Fehler bleibt im Dialog', async () => {
  const s = setup();
  s.actions.openMapLayout();
  s.actions.closeMapLayout();
  assert.equal(s.view.dialog, null);
  assert.equal(s.workspace.tabs.length, 0);

  const failing = initMapLayout({
    viewer: { scene: { canvas: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }) } }, camera: { pickEllipsoid: () => null } },
    publish: (next) => (s.failed = next),
    connect: (next) => ((s.failedActions = next), () => {}),
    workspace: fakeWorkspace(),
    buildLayout: async () => {
      throw new Error('The map centre is not on the globe.');
    },
  });
  s.failedActions.openMapLayout();
  await s.failedActions.createMapLayout();
  assert.equal(s.failed.dialog.open, true);
  assert.equal(s.failed.dialog.stage, 'options');
  assert.equal(s.failed.dialog.message, 'The map centre is not on the globe.');
  assert.deepEqual(s.failed.maps, []);
  failing.destroy();
  s.tool.destroy();
});
