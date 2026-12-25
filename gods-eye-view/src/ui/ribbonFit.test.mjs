// Adaptives Ribbon: Gruppen schrumpfen von rechts her, erst klein, dann nur Symbole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RIBBON_FIT_GROUPS, attachRibbonFit, ribbonFitSteps } from './ribbonFit.js';

// Breiten je Grösse (gross, klein, nur Symbole) und Zahl der Werkzeuge.
const MODEL = {
  'data-ribbon': { tools: 2, widths: [186, 110, 50] },
  'analysis-ribbon': { tools: 4, widths: [291, 200, 120] },
  'heights-ribbon': { tools: 7, widths: [824, 290, 160] },
  'pointcloud-ribbon': { tools: 3, widths: [330, 170, 130] },
  'create-ribbon': { tools: 2, widths: [187, 120, 60] },
  'share-ribbon': { tools: 1, widths: [114, 105, 45] },
};
const LEFT = 224;
const FIXED = 500; // Viewer, Suche

function fakeDock() {
  const groups = RIBBON_FIT_GROUPS.map((id) => {
    const classes = new Set();
    const props = new Map();
    return {
      id,
      offsetParent: {},
      dataset: {},
      classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)), contains: (name) => classes.has(name) },
      style: { setProperty: (key, value) => props.set(key, value), removeProperty: (key) => props.delete(key), get: (key) => props.get(key) },
      querySelectorAll: () => Array.from({ length: MODEL[id].tools }),
      level: () => (classes.has('ribbon-icons') ? 2 : classes.has('ribbon-compact') ? 1 : 0),
    };
  });
  const width = () => FIXED + groups.reduce((sum, group) => sum + MODEL[group.id].widths[group.level()], 0);
  groups.forEach((group, index) => {
    Object.defineProperty(group, 'offsetLeft', {
      get: () => FIXED + groups.slice(0, index).reduce((sum, g) => sum + MODEL[g.id].widths[g.level()], 0),
    });
  });
  return {
    groups,
    querySelector: (selector) => groups.find((group) => selector === `:scope > #${group.id}`) ?? null,
    // Der Dock endet am Fensterrand (Platz 1056 px bei 1280); scrollWidth zählt alles.
    get offsetWidth() {
      return Math.min(width(), 1056);
    },
    get scrollWidth() {
      return width();
    },
    // Wie im Lade-Intro: halb so gross skaliert; darf die Messung nicht täuschen.
    getBoundingClientRect: () => ({ left: LEFT, right: LEFT + width() / 2, width: width() / 2 }),
  };
}

function fakeWindow(clientWidth) {
  const frames = [];
  const listeners = new Map();
  return {
    frames,
    listeners,
    document: { documentElement: { clientWidth } },
    getComputedStyle: () => ({ left: `${LEFT}px` }),
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
    requestAnimationFrame: (fn) => frames.push(fn),
    cancelAnimationFrame: () => {},
    flush() {
      while (frames.length) frames.shift()();
    },
  };
}

const sizes = (dock) => Object.fromEntries(dock.groups.map((group) => [group.id, group.dataset.ribbonSize]));

test('Schrittfolge: von rechts klein, dann von rechts nur Symbole', () => {
  assert.deepEqual(
    ribbonFitSteps(['a', 'b', 'c']).map(({ group, level }) => `${group}${level}`),
    ['c1', 'b1', 'a1', 'c2', 'b2', 'a2'],
  );
  // Eine Gruppe mit nur einem Werkzeug wird gleich zum Symbol.
  assert.deepEqual(
    ribbonFitSteps(['a', 'b', 'one'], (group) => (group === 'one' ? 1 : 3)).map(({ group, level }) => `${group}${level}`),
    ['b1', 'a1', 'one2', 'b2', 'a2'],
  );
});

test('Ribbon passt sich der Fensterbreite an und kehrt zurück', () => {
  const dock = fakeDock();
  // Breit genug: alles gross (Gesamtbreite 224 + 500 + 1932 = 2656).
  let win = fakeWindow(2700);
  let detach = attachRibbonFit(dock, { win });
  win.flush();
  assert.ok(Object.values(sizes(dock)).every((size) => size === 'large'));
  detach();

  // 140 px zu wenig: "Create" und "Punktwolken" werden klein ("Teilen" mit
  // einem Werkzeug überspringt "klein"), der Rest bleibt gross.
  win = fakeWindow(2656 - 140 + 8);
  detach = attachRibbonFit(dock, { win });
  win.flush();
  assert.deepEqual(sizes(dock), {
    'data-ribbon': 'large',
    'analysis-ribbon': 'large',
    'heights-ribbon': 'large',
    'pointcloud-ribbon': 'compact',
    'create-ribbon': 'compact',
    'share-ribbon': 'large',
  });
  assert.ok(LEFT + dock.scrollWidth <= 2656 - 140);
  assert.equal(dock.groups[4].style.get('--ribbon-cols'), '1');

  // Fenster breiter: beim nächsten Anpassen wieder gross.
  win.document.documentElement.clientWidth = 2800;
  win.listeners.get('resize')();
  win.flush();
  assert.ok(Object.values(sizes(dock)).every((size) => size === 'large'));
  detach();

  // Sehr schmal: alle Werkzeuggruppen nur mit Symbolen; "Analyse" hat 2 Spalten.
  win = fakeWindow(1000);
  detach = attachRibbonFit(dock, { win });
  win.flush();
  assert.ok(Object.values(sizes(dock)).every((size) => size === 'icons'));
  assert.equal(dock.groups[1].style.get('--ribbon-cols'), '2');
  // Lösen setzt alles zurück.
  detach();
  assert.ok(Object.values(sizes(dock)).every((size) => size === 'large'));
  assert.equal(win.listeners.size, 0);
});
