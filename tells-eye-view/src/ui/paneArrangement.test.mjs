import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { arrange, clampWidth, dropIndex, initPaneArrangement } from './paneArrangement.js';

const memory = (value = null) => ({ value, getItem() { return this.value; }, setItem(_, next) { this.value = next; } });
const ids = (side) => [...document.getElementById(side).querySelectorAll('[data-panel-id]')].map((panel) => panel.id);
function stage() {
  const panel = (id, open) => `<div id="${id}" data-panel-id="${id}" class="${open ? '' : 'collapsed'}"></div>`;
  document.body.innerHTML = `<div id="left-panel-stack">${panel('data', true)}${panel('settings')}</div><div id="right-context-rail">${panel('context')}${panel('tools', true)}</div>`;
}
const collapse = (id, collapsed) => document.getElementById(id).classList.toggle('collapsed', collapsed);

test('Breite bleibt lesbar und lässt der Karte Platz', () => {
  assert.equal(clampWidth(100, 1500), 240);
  assert.equal(clampWidth(400.4, 1500), 400);
  assert.equal(clampWidth(2000, 1500), 675);
});

test('Ablageort: vor dem Register, dessen Mitte hinter der Maus liegt', () => {
  const boxes = [{ left: 0, top: 0, width: 100, height: 20 }, { left: 100, top: 20, width: 100, height: 20 }];
  assert.equal(dropIndex(boxes, { x: 40, y: 0 }, false), 0);
  assert.equal(dropIndex(boxes, { x: 60, y: 0 }, false), 1);
  assert.equal(dropIndex(boxes, { x: 190, y: 0 }, false), 2);
  assert.equal(dropIndex(boxes, { x: 0, y: 25 }, true), 1);
});

test('gespeicherte Anordnung: Unbekanntes fällt weg, Neues bleibt hinter seinem Vorgänger', () => {
  assert.deepEqual(arrange({ left: ['a', 'b'], right: ['c', 'neu', 'd'] }, { left: ['c', 'a', 'weg'], right: ['d', 'b'] }), { left: ['c', 'neu', 'a'].filter((id) => id !== 'neu'), right: ['neu', 'd', 'b'] });
  const current = { left: ['a'], right: [] };
  assert.equal(arrange(current, null), current);
});

test('verschieben: offene Pane bleibt offen, Anordnung und Breite gelten nach dem Neustart', () => {
  stage();
  const storage = memory();
  const first = initPaneArrangement({ setPanelCollapsed: collapse, storage });
  first.move('tools', 'left', 'settings');
  assert.deepEqual(ids('left-panel-stack'), ['data', 'tools', 'settings']);
  assert.deepEqual(ids('right-context-rail'), ['context']);
  assert.equal(document.getElementById('tools').classList.contains('collapsed'), false);
  first.setWidth('left', 420);
  first.destroy();
  assert.equal(document.documentElement.style.getPropertyValue('--agp-left-open'), '');

  stage();
  const second = initPaneArrangement({ setPanelCollapsed: collapse, storage });
  assert.deepEqual(ids('left-panel-stack'), ['data', 'tools', 'settings']);
  assert.equal(document.documentElement.style.getPropertyValue('--agp-left-open'), '420px');
  second.setWidth('left', null);
  assert.equal(document.documentElement.style.getPropertyValue('--agp-left-open'), '');
  second.destroy();
});
