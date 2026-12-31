// Adaptives Ribbon: Gruppen schrumpfen von rechts her, erst klein, dann nur Symbole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RIBBON_FIT_GROUPS, attachRibbonFit, ribbonFitSteps } from './ribbonFit.js';

// Breiten je Grösse (gross, klein, nur Symbole) und Zahl der Werkzeuge.
const MODEL = {
  'project-ribbon': { tools: 3, widths: [250, 120, 60, 40] },
  'view-ribbon': { tools: 4, widths: [300, 200, 80, 60] },
  'location-bar': { tools: 2, widths: [300, 200, 80, 60] },
  'create-features-ribbon': { tools: 15, widths: [1040, 550, 180, 120] },
  'data-ribbon': { tools: 4, widths: [186, 110, 50, 30] },
  'analysis-ribbon': { tools: 4, widths: [291, 200, 120, 72] },
  'heights-ribbon': { tools: 9, widths: [824, 290, 160, 96] },
  'pointcloud-ribbon': { tools: 5, widths: [430, 200, 110, 72] },
  'models-ribbon': { tools: 6, widths: [560, 300, 110, 72] },
  'change-ribbon': { tools: 8, widths: [600, 340, 110, 72] },
  'simulation-ribbon': { tools: 2, widths: [150, 110, 60, 40] },
  'workflow-ribbon': { tools: 2, widths: [150, 110, 60, 40] },
  'vector-ribbon': { tools: 4, widths: [260, 150, 80, 48] },
  'selection-ribbon': { tools: 7, widths: [500, 330, 100, 60] },
  'attributes-ribbon': { tools: 6, widths: [420, 240, 100, 60] },
  'create-ribbon': { tools: 2, widths: [187, 120, 60, 36] },
};
// Dreizeilig mit ganzem Titel: zwischen zwei Zeilen und gekürztem Titel; "Create" gewinnt damit nichts.
for (const [id, { widths }] of Object.entries(MODEL)) widths.splice(3, 0, id === 'create-ribbon' ? widths[2] : (widths[2] + widths[3]) / 2);
const LEFT = 6;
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
      level: () => (classes.has('ribbon-tight') ? 4 : classes.has('ribbon-dense') ? 3 : classes.has('ribbon-icons') ? 2 : classes.has('ribbon-compact') ? 1 : 0),
    };
  });
  const width = () => FIXED + groups.reduce((sum, group) => sum + MODEL[group.id].widths[group.level()], 0);
  groups.forEach((group, index) => {
    Object.defineProperty(group, 'offsetWidth', { get: () => MODEL[group.id].widths[group.level()] });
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
    document: { documentElement: { clientWidth, style: { setProperty() {} } } },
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
    ['c1', 'b1', 'a1', 'c2', 'b2', 'a2', 'c3', 'b3', 'a3', 'c4', 'b4', 'a4'],
  );
  // Eine Gruppe mit nur einem Werkzeug wird gleich zum Symbol.
  assert.deepEqual(
    ribbonFitSteps(['a', 'b', 'one'], (group) => (group === 'one' ? 1 : 3)).map(({ group, level }) => `${group}${level}`),
    ['b1', 'a1', 'one2', 'b2', 'a2', 'one3', 'b3', 'a3', 'one4', 'b4', 'a4'],
  );
});

test('Ribbon: "Projekt" und mehr als drei Werkzeuge immer klein, der Rest passt sich an', () => {
  const dock = fakeDock();
  const many = Object.keys(MODEL).filter((id) => (MODEL[id].tools > 3 && id !== 'data-ribbon') || id === 'project-ribbon');
  assert.deepEqual(many.sort(), ['view-ribbon', 'project-ribbon', 'create-features-ribbon', 'analysis-ribbon', 'heights-ribbon', 'models-ribbon', 'selection-ribbon', 'attributes-ribbon', 'pointcloud-ribbon', 'change-ribbon', 'vector-ribbon'].sort());
  const expect = (large) => {
    for (const [id, size] of Object.entries(sizes(dock))) assert.equal(size, many.includes(id) ? 'icons' : large, id);
  };
  // Breit genug: Gruppen mit höchstens drei Werkzeugen gross.
  let win = fakeWindow(4000);
  let detach = attachRibbonFit(dock, { win });
  win.flush();
  expect('large');
  const group = (id) => dock.groups.find((entry) => entry.id === id);
  // Nur Symbole, zwei je Spalte: 15 Werkzeuge in 8 Spalten.
  assert.equal(group('create-features-ribbon').style.get('--ribbon-cols'), '8');
  assert.equal(group('create-features-ribbon').style.get('--ribbon-rows'), '2');
  const full = LEFT + dock.scrollWidth;

  // 60 px zu wenig: "Create" wird klein.
  win.document.documentElement.clientWidth = full - 60 + 8;
  win.listeners.get('resize')();
  win.flush();
  assert.equal(sizes(dock)['create-ribbon'], 'compact');
  assert.equal(sizes(dock)['data-ribbon'], 'large');
  assert.equal(sizes(dock)['simulation-ribbon'], 'large');
  assert.ok(LEFT + dock.scrollWidth <= full - 60);

  // Alle Themen nur mit Symbolen und noch 20 px zu wenig: zuerst dreizeilig, die Titel bleiben ganz.
  const icons = LEFT + 500 + Object.entries(MODEL).reduce((sum, [id, { widths }]) => sum + widths[id === 'data-ribbon' ? 0 : 2], 0);
  win.document.documentElement.clientWidth = icons - 20 + 8;
  win.listeners.get('resize')();
  win.flush();
  assert.equal(sizes(dock)['create-ribbon'], 'icons');
  assert.equal(sizes(dock)['simulation-ribbon'], 'dense');
  assert.equal(sizes(dock)['change-ribbon'], 'icons');
  assert.ok(Object.values(sizes(dock)).every((size) => size !== 'tight'));

  // "Daten" schrumpft nach allen anderen, aber bevor sich Themennamen kürzen.
  const least = (data, level) => LEFT + 500 + Object.entries(MODEL).reduce((sum, [id, { widths }]) => sum + widths[id === 'data-ribbon' ? data : level], 0) + 8;
  win.document.documentElement.clientWidth = least(1, 3);
  win.listeners.get('resize')();
  win.flush();
  assert.equal(sizes(dock)['data-ribbon'], 'compact');
  assert.ok(Object.values(sizes(dock)).every((size) => size !== 'tight'));
  win.document.documentElement.clientWidth = least(4, 4);
  win.listeners.get('resize')();
  win.flush();
  assert.equal(sizes(dock)['project-ribbon'], 'tight');

  // Fenster breiter: wieder wie am Anfang.
  win.document.documentElement.clientWidth = 4200;
  win.listeners.get('resize')();
  win.flush();
  expect('large');
  detach();

  // Sehr schmal: alle nur mit Symbolen und schmalem Titel, drei je Spalte.
  win = fakeWindow(1000);
  detach = attachRibbonFit(dock, { win });
  win.flush();
  assert.ok(Object.values(sizes(dock)).every((size) => size === 'tight'));
  assert.equal(group('analysis-ribbon').style.get('--ribbon-cols'), '2');
  // Lösen setzt alles zurück.
  detach();
  assert.ok(Object.values(sizes(dock)).every((size) => size === 'large'));
  assert.equal(win.listeners.size, 0);
});
