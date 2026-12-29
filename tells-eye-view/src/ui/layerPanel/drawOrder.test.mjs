// Darstellungsreihenfolge des Contents Pane: verschieben nur unter
// Geschwistern, Rang für die Darstellung, gemerkt im Browser, und die
// Rasterebenen folgen ihr.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { h, nextTick, render } from 'vue';
import { DRAW_RANK_BASE, ROOT_KEY, createDrawOrder, groupKey } from './drawOrder.js';
import {
  SWISS_IMAGERY_RANK,
  addRankedImageryLayer,
  resortRankedImagery,
  setDrawRankProvider,
} from '../../data/swissImageryOrder.js';
import LayerRows from './LayerRows.vue';

const ENTRIES = [
  { id: 'temp', path: ['Temporary layers'] },
  { id: 'radar', path: ['Switzerland', 'MeteoSchweiz'] },
  { id: 'rm-dop', path: ['Switzerland', 'swisstopo', 'RM'] },
  { id: 'glamos-dop', path: ['Switzerland', 'swisstopo', 'GLAMOS'] },
  { id: 'swissimage', path: ['Switzerland', 'swisstopo', 'Standard'] },
  { id: 'landeskarte', path: ['Switzerland', 'swisstopo', 'Standard'] },
  { id: 'flights', path: ['World', 'Movement'] },
];

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
    data,
  };
}

test('Vorgabe wie die Liste; oben = grösster Rang', () => {
  const order = createDrawOrder({ entries: ENTRIES, storage: memoryStorage() });
  assert.deepEqual(order.flat(), ENTRIES.map((entry) => entry.id));
  assert.deepEqual(order.children(ROOT_KEY), ['group:Temporary layers', 'group:Switzerland', 'group:World']);
  assert.equal(order.rankOf('temp'), DRAW_RANK_BASE + ENTRIES.length);
  assert.ok(order.rankOf('rm-dop') > order.rankOf('swissimage'), 'special flights above standard flights');
  assert.equal(order.rankOf('unknown'), null);
  assert.equal(order.parentOf('landeskarte'), groupKey(['Switzerland', 'swisstopo', 'Standard']));
  // Unbekannte Layer kommen ans Ende (unter "Other layers").
  assert.equal(order.indexOf('mystery'), ENTRIES.length);
});

test('Layer nur in ihrem Group Layer, Group Layer nur unter Geschwistern', () => {
  const storage = memoryStorage();
  const order = createDrawOrder({ entries: ENTRIES, storage });
  let changes = 0;
  order.subscribe(() => (changes += 1));
  // Landeskarte über SWISSIMAGE.
  assert.equal(order.move('landeskarte', { before: 'swissimage' }), true);
  assert.ok(order.rankOf('landeskarte') > order.rankOf('swissimage'));
  // Aus dem Group Layer heraus: abgelehnt.
  assert.equal(order.move('landeskarte', { before: 'glamos-dop' }), false);
  assert.equal(order.move('swissimage', { after: groupKey(['Switzerland', 'swisstopo', 'RM']) }), false);
  // Standardbefliegungen über die Spezialbefliegungen (Geschwister unter swisstopo).
  const standard = groupKey(['Switzerland', 'swisstopo', 'Standard']);
  assert.equal(order.move(standard, { before: groupKey(['Switzerland', 'swisstopo', 'RM']) }), true);
  assert.deepEqual(order.flat().slice(2, 6), ['landeskarte', 'swissimage', 'rm-dop', 'glamos-dop']);
  assert.ok(order.rankOf('swissimage') > order.rankOf('rm-dop'));
  // Schweiz unter die Welt (oberste Ebene).
  assert.equal(order.move('group:Switzerland', { after: 'group:World' }), true);
  assert.deepEqual(order.flat().slice(0, 2), ['temp', 'flights']);
  // Dasselbe nochmals ändert nichts.
  assert.equal(order.move('group:Switzerland', { after: 'group:World' }), false);
  assert.equal(changes, 3);
  // Gemerkt: eine neue Instanz liest dieselbe Reihenfolge.
  const again = createDrawOrder({ entries: ENTRIES, storage });
  assert.deepEqual(again.flat(), order.flat());
  assert.equal(again.customized, true);
  again.reset();
  assert.deepEqual(again.flat(), ENTRIES.map((entry) => entry.id));
  assert.equal(storage.data.size, 0);
});

test('Alt+↑/↓ überspringt verborgene Geschwister', () => {
  const order = createDrawOrder({ entries: ENTRIES, storage: memoryStorage() });
  const swisstopo = (name) => groupKey(['Switzerland', 'swisstopo', name]);
  // GLAMOS ist nicht sichtbar: RM rückt eine Stufe nach unten, hinter Standard.
  const shown = (key) => key !== swisstopo('GLAMOS');
  assert.equal(order.moveBy(swisstopo('RM'), 1, shown), true);
  assert.deepEqual(order.children(groupKey(['Switzerland', 'swisstopo'])), [
    swisstopo('GLAMOS'),
    swisstopo('Standard'),
    swisstopo('RM'),
  ]);
  assert.equal(order.moveBy(swisstopo('RM'), 1, shown), false, 'already last');
  assert.equal(order.moveBy('temp', -1), false, 'already first');
});

/** Eine Imagery-Sammlung wie Cesiums, mit add(layer, index) und lower(layer). */
function fakeCollection() {
  const layers = [];
  return {
    layers,
    get length() {
      return layers.length;
    },
    get: (index) => layers[index],
    add(layer, index = layers.length) {
      layers.splice(index, 0, layer);
    },
    lower(layer) {
      const index = layers.indexOf(layer);
      if (index > 0) [layers[index - 1], layers[index]] = [layers[index], layers[index - 1]];
    },
    isDestroyed: () => false,
  };
}

test('die Rasterebenen folgen der Liste und werden nach einer Verschiebung umsortiert', () => {
  const order = createDrawOrder({ entries: ENTRIES, storage: memoryStorage() });
  setDrawRankProvider((id) => order.rankOf(id));
  try {
    const collection = fakeCollection();
    const base = { name: 'basemap' };
    collection.add(base);
    const image = { name: 'swissimage' };
    const map = { name: 'landeskarte' };
    const dop = { name: 'rm-dop' };
    const swipe = { name: 'swipe' };
    addRankedImageryLayer(collection, dop, SWISS_IMAGERY_RANK.survey, { layerId: 'rm-dop' });
    addRankedImageryLayer(collection, swipe, SWISS_IMAGERY_RANK.tool);
    addRankedImageryLayer(collection, map, SWISS_IMAGERY_RANK.base, { layerId: 'landeskarte' });
    addRankedImageryLayer(collection, image, SWISS_IMAGERY_RANK.base, { layerId: 'swissimage' });
    const names = () => collection.layers.map((layer) => layer.name);
    // Unten die Grundkarte (ohne Rang), dann von unten nach oben wie die Liste; Swipe zuoberst.
    assert.deepEqual(names(), ['basemap', 'landeskarte', 'swissimage', 'rm-dop', 'swipe']);
    order.move('landeskarte', { before: 'swissimage' });
    order.move(groupKey(['Switzerland', 'swisstopo', 'Standard']), { before: groupKey(['Switzerland', 'swisstopo', 'RM']) });
    assert.ok(resortRankedImagery(collection) > 0);
    assert.deepEqual(names(), ['basemap', 'rm-dop', 'swissimage', 'landeskarte', 'swipe']);
    assert.equal(resortRankedImagery(collection), 0, 'already in order');
  } finally {
    setDrawRankProvider(null);
  }
});

const rows = () => [
  { key: 'group:CH', heading: 'Schweiz', level: 0, parent: ROOT_KEY },
  { key: 'group:CH/A', heading: 'A', level: 1, parent: 'group:CH' },
  layerRow('a1', 'group:CH/A'),
  layerRow('a2', 'group:CH/A'),
  { key: 'group:CH/B', heading: 'B', level: 1, parent: 'group:CH' },
  layerRow('b1', 'group:CH/B'),
];
function layerRow(id, parent) {
  return {
    key: id,
    id,
    parent,
    englishName: id,
    name: id,
    meta: '',
    toggle: { classes: {}, text: 'OFF', ariaLabel: id, title: '', ariaBusy: 'false', ariaDisabled: 'false', feedState: '' },
    count: null,
    controls: null,
  };
}
function dragEvent(type, clientY = 0) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clientY', { value: clientY });
  Object.defineProperty(event, 'dataTransfer', { value: { setData() {}, effectAllowed: '', dropEffect: '' } });
  return event;
}

test('Contents Pane: ziehen nur unter Geschwistern, Ablagelinie, Alt+↑/↓', async () => {
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const moves = [];
  const steps = [];
  render(
    h(LayerRows, {
      items: rows(),
      onMove: (...args) => moves.push(args),
      onMoveBy: (...args) => steps.push(args),
    }),
    container,
  );
  const byKey = (key) => container.querySelector(`[data-order-key="${key}"]`);
  assert.equal(byKey('group:CH/A').getAttribute('draggable'), 'true');
  assert.equal(byKey('a1').querySelector('.data-toggle-top').getAttribute('draggable'), 'true');

  // a2 auf a1 (oberer Teil): davor ablegen.
  byKey('a2').querySelector('.data-toggle-top').dispatchEvent(dragEvent('dragstart'));
  const over = dragEvent('dragover', -1);
  byKey('a1').dispatchEvent(over);
  assert.equal(over.defaultPrevented, true, 'a sibling accepts the drop');
  await nextTick();
  assert.ok(byKey('a1').classList.contains('is-drop-before'));
  byKey('a1').dispatchEvent(dragEvent('drop', -1));
  assert.deepEqual(moves, [['a2', 'a1', 'before']]);

  // a1 auf b1 (anderer Group Layer): nicht ablegbar.
  byKey('a1').querySelector('.data-toggle-top').dispatchEvent(dragEvent('dragstart'));
  const foreign = dragEvent('dragover', 0);
  byKey('b1').dispatchEvent(foreign);
  assert.equal(foreign.defaultPrevented, false, 'another group refuses the drop');
  byKey('a1').querySelector('.data-toggle-top').dispatchEvent(dragEvent('dragend'));

  // Group Layer B über einer Zeile von A: das Geschwister A ist das Ziel.
  byKey('group:CH/B').dispatchEvent(dragEvent('dragstart'));
  const intoA = dragEvent('dragover', 1);
  byKey('a2').dispatchEvent(intoA);
  assert.equal(intoA.defaultPrevented, true);
  byKey('a2').dispatchEvent(dragEvent('drop', 1));
  assert.equal(moves.at(-1)[0], 'group:CH/B');
  assert.equal(moves.at(-1)[1], 'group:CH/A');

  // Alt+↓ auf der Überschrift, Alt+↑ in einer Zeile.
  byKey('group:CH/A').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
  byKey('b1').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
  assert.deepEqual(steps, [
    ['group:CH/A', 1],
    ['b1', -1],
  ]);
  render(null, container);
});

test('gemerkte Reihenfolge überlebt das Verschieben von Group Layern in einen neuen', () => {
  const stored = JSON.stringify({
    'group:CH': ['group:CH/B alt', 'group:CH/A alt', 'group:CH/Standard'],
    'group:CH/A alt': ['a2', 'a1'],
  });
  const order = createDrawOrder({
    entries: [
      { id: 'a1', path: ['CH', 'Spezial', 'A'] },
      { id: 'a2', path: ['CH', 'Spezial', 'A'] },
      { id: 'b1', path: ['CH', 'Spezial', 'B'] },
      { id: 's1', path: ['CH', 'Standard'] },
    ],
    movedGroups: [
      ['group:CH/A alt', 'group:CH/Spezial/A'],
      ['group:CH/B alt', 'group:CH/Spezial/B'],
    ],
    storage: { getItem: () => stored, setItem() {}, removeItem() {} },
  });
  // Spezial bleibt über Standard, darin B vor A und a2 vor a1.
  assert.deepEqual(order.flat(), ['b1', 'a2', 'a1', 's1']);
});

test('Vorgabe der App: GLAMOS, Rapid Mapping, Standard, dann MeteoSchweiz', async () => {
  const { drawOrder } = await import('../layerPanel.js');
  const special = 'group:Switzerland/swisstopo/Special flights - swisstopo';
  assert.deepEqual(drawOrder.children('group:Switzerland'), ['group:Switzerland/swisstopo', 'group:Switzerland/MeteoSchweiz']);
  assert.deepEqual(drawOrder.children('group:Switzerland/swisstopo'), [special, 'group:Switzerland/swisstopo/Standard flights - swisstopo']);
  const standard = 'group:Switzerland/swisstopo/Standard flights - swisstopo';
  assert.deepEqual(drawOrder.children(standard), ['ch-swissimage', 'ch-landeskarte', `${standard}/swissALTI3D`, `${standard}/swissSURFACE3D`]);
  assert.deepEqual(drawOrder.children(`${standard}/swissALTI3D`), ['ch-swissalti3d-relief', 'ch-swissalti3d-raster']);
  assert.deepEqual(drawOrder.children(special), [`${special}/Cryosphere / GLAMOS`, `${special}/Rapid Mapping`]);
});
