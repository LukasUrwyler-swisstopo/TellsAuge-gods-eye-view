// Register "Kontext" (Tell’s Auge): Steckbriefe je Layer, aufklappbare
// Abschnitte und weitere Kontexte nur mit passendem Layer (happy-dom).
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import {
  CONTEXT_GLYPHS,
  CONTEXT_TOOLS,
  FACT_LABELS,
  LIVE_CONTEXTS,
  OUTLINE_LAYERS,
  basemapContextFacts,
  contextIcon,
  layerContextFacts,
  liveContextsFor,
} from './layerContextFacts.js';
import { flightCountOf } from './layerPanel.js';
import { useLayerPanesStore } from './stores/layerPanes.js';
import ContextView from './views/ContextView.vue';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const SWISS_LAYERS = [
  'ch-swissimage',
  'ch-landeskarte',
  'ch-swissalti3d-relief',
  'ch-swisssurface3d-relief',
  'ch-swissalti3d-raster',
  'ch-swisssurface3d-raster',
  'ch-glamos-dsm',
  'ch-glamos-dsm-raster',
  'ch-glamos-pointcloud',
  'ch-glamos-dop',
  'ch-rm-dsm',
  'ch-rm-dsm-raster',
  'ch-rm-dsm-diff',
  'ch-rm-pointcloud',
  'ch-rm-dop',
  'ch-rm-qdop',
  'ch-meteoswiss-radar',
  'ch-dsm-diff',
  'imported-layers',
];

test('jeder Schweizer Layer hat Kurzbeschrieb und Steckbrief mit Bezugssystem', () => {
  const panel = read('./layerPanel.js');
  for (const id of SWISS_LAYERS) {
    assert.match(panel, new RegExp(`'${id}'`), `${id} steht im Contents Pane`);
    const facts = layerContextFacts(id);
    assert.ok(facts.about, `${id}: Kurzbeschrieb`);
    assert.ok(facts.facts.length >= 2, `${id}: Steckbrief`);
    assert.ok(
      facts.facts.some((fact) => fact.label === FACT_LABELS.crs),
      `${id}: Bezugssystem genannt`,
    );
    for (const fact of facts.facts) assert.ok(Object.values(FACT_LABELS).includes(fact.label), `${id}: ${fact.label}`);
  }
  // Spezialbefliegungen: Auftrag, LV95, Zeit und STAC.
  const dop = layerContextFacts('ch-rm-dop');
  assert.match(dop.order, /Rapid Mapping/);
  assert.ok(dop.facts.some((fact) => fact.value === 'LV95 (EPSG:2056)'));
  assert.ok(dop.facts.some((fact) => /spezialbefliegungen/.test(fact.value)));
  assert.match(layerContextFacts('ch-glamos-dsm-raster').order, /GLAMOS/);
  assert.ok(layerContextFacts('ch-glamos-dsm-raster').facts.some((fact) => fact.value === 'LN02'));
});

test('Werkzeuge: nur Ribbon-Werkzeuge, die es gibt; unbekannte Layer bleiben leer', () => {
  const ribbon = read('./ribbonTools.js');
  for (const id of CONTEXT_TOOLS) assert.match(ribbon, new RegExp(`(id: |gisTool\\()'${id}'`), id);
  for (const id of [...SWISS_LAYERS, 'flights', 'satellites', 'radio'])
    for (const tool of layerContextFacts(id).tools) assert.ok(CONTEXT_TOOLS.includes(tool), `${id}: ${tool}`);
  assert.deepEqual(layerContextFacts('ch-rm-dsm-raster').tools.includes('dsm-diff'), true);
  assert.deepEqual(layerContextFacts('no-such-layer'), { about: '', order: '', facts: [], tools: [], live: null });
  assert.ok(basemapContextFacts('swisstopo').length > 0);
  assert.deepEqual(basemapContextFacts('unknown'), []);
});

test('Symbole: Material Symbols in Blau, Hillshade als Umriss, Raster gefüllt', () => {
  const html = read('../../index.html');
  const subset = new Set(/icon_names=([a-z0-9_,]+)/.exec(html)[1].split(','));
  for (const glyph of Object.values(CONTEXT_GLYPHS)) assert.ok(subset.has(glyph), `${glyph} in icon_names`);
  assert.match(html, /Material\+Symbols\+Outlined:opsz,wght,FILL,GRAD@20,400,0\.\.1,0/, 'Achse FILL 0..1 geladen');
  assert.deepEqual(contextIcon('ch-glamos-dsm', '🏔️'), { glyph: 'landscape', fill: false });
  assert.deepEqual(contextIcon('ch-glamos-dsm-raster', '⛰️'), { glyph: 'landscape', fill: true });
  assert.deepEqual(contextIcon('ch-swissalti3d-relief', '⛰️'), { glyph: 'landscape', fill: false });
  assert.deepEqual(contextIcon('ch-rm-dop', '📷'), { glyph: 'photo_camera', fill: true });
  assert.deepEqual(contextIcon('ch-rm-dsm-diff', '±'), { text: '±' });
  for (const id of OUTLINE_LAYERS) assert.match(read('./layerPanel.js'), new RegExp(`'${id}'`), id);
});

test('Contents Pane: keine Anzahl Befliegungen mehr in der Zeile, aber für den Kontext', () => {
  const panel = read('./layerPanel.js');
  assert.doesNotMatch(panel, /\{count\} flt\./);
  assert.deepEqual(flightCountOf({ id: 'ch-rm-dsm-raster', stats: { year: 2025, count: 2 } }), { count: 2, year: 2025 });
  assert.equal(flightCountOf({ id: 'ch-rm-dsm-raster', stats: { year: 2025, count: 0 } }), null);
  assert.equal(flightCountOf({ id: 'flights', stats: { year: 2025, count: 9 } }), null);
});

test('weitere Kontexte kommen mit passenden Layern dazu', () => {
  assert.deepEqual(liveContextsFor([]), { contacts: false, missions: false, radio: false });
  assert.deepEqual(liveContextsFor(['ch-swissimage', 'flights']), { contacts: true, missions: false, radio: false });
  assert.deepEqual(liveContextsFor(['rocket-launches', 'radio']), { contacts: false, missions: true, radio: true });
  for (const [key, ids] of Object.entries(LIVE_CONTEXTS))
    for (const id of ids) assert.equal(layerContextFacts(id).live, key, id);
});

const turn = () => new Promise((resolve) => setImmediate(resolve));
const PANES = (layers) => ({
  basemap: { options: [{ id: 'swisstopo', label: 'swisstopo 3D', selected: true }], darkCanvas: false },
  layers,
  actions: {},
});
const LAYER = (id, name, extra = {}) => ({
  id,
  name,
  group: 'Gruppe',
  icon: '📷',
  meta: `${name} meta`,
  count: { text: '3', empty: false },
  controls: null,
  ...extra,
});

function mountArcgis(t) {
  document.body.replaceChildren();
  document.documentElement.dataset.uiTheme = 'arcgis';
  try {
    localStorage.removeItem('gev:context-open:v1');
  } catch {
    /* ohne Speicher */
  }
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(ContextView).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    delete document.documentElement.dataset.uiTheme;
  });
  return { panes: useLayerPanesStore(pinia), $: (selector) => document.querySelector(selector) };
}

test('Tell’s Auge: Erklärzeile, je Layer ein Abschnitt, der zuletzt eingeschaltete ist offen', async (t) => {
  const { panes, $ } = mountArcgis(t);
  panes.publish(PANES([LAYER('ch-swissimage', 'SWISSIMAGE')]));
  await nextTick();
  await turn();
  const section = $('#layer-context');
  assert.ok(section, 'Abschnitt Layer-Kontext');
  assert.equal(section.firstElementChild.className, 'layer-context-intro', 'Erklärung auf der ersten Zeile');
  const items = () => [...document.querySelectorAll('#layer-context details.layer-context-item')];
  assert.deepEqual(items().map((el) => el.dataset.contextLayer), ['basemap', 'ch-swissimage']);
  assert.equal(items().every((el) => !el.open), true, 'beim Start alles zugeklappt');
  const image = $('[data-context-layer="ch-swissimage"]');
  assert.match(image.textContent, /10 cm/);
  assert.match(image.textContent, /EPSG:3857/);
  assert.ok(image.querySelector('.layer-context-tool'), 'Werkzeug-Knöpfe');
  // Ein neuer Layer kommt dazu und ist offen; der bisherige bleibt zu.
  panes.publish(PANES([LAYER('ch-swissimage', 'SWISSIMAGE'), LAYER('ch-rm-dsm-diff', 'DSM-DIFF')]));
  await nextTick();
  await turn();
  assert.deepEqual(items().map((el) => [el.dataset.contextLayer, el.open]), [
    ['basemap', false],
    ['ch-swissimage', false],
    ['ch-rm-dsm-diff', true],
  ]);
  // Alle aufklappen / zuklappen.
  const [expand, collapse] = document.querySelectorAll('#layer-context .layer-context-bar-button');
  expand.click();
  await nextTick();
  assert.equal(items().every((el) => el.open), true);
  collapse.click();
  await nextTick();
  assert.equal(items().every((el) => !el.open), true);
  assert.deepEqual(Object.values(JSON.parse(localStorage.getItem('gev:context-open:v1'))), [false, false, false]);
});

test('Tell’s Auge: Kontakte, Raummissionen und Radio nur mit passendem Layer', async (t) => {
  const { panes, $ } = mountArcgis(t);
  panes.publish(PANES([LAYER('ch-swissimage', 'SWISSIMAGE')]));
  await nextTick();
  assert.equal($('#context-live').hidden, true);
  assert.equal($('#radio-panel').hidden, true);
  panes.publish(PANES([LAYER('flights', 'Live-Flüge')]));
  await nextTick();
  assert.equal($('#context-live').hidden, false);
  assert.equal($('#context-live').tagName, 'DETAILS');
  assert.equal($('#global-context-flights-btn').hidden, false);
  assert.equal($('#global-context-missions-btn').hidden, true);
  assert.equal($('#radio-panel').hidden, true);
  panes.publish(PANES([LAYER('rocket-launches', 'Raummissionen'), LAYER('radio', 'Radio')]));
  await nextTick();
  assert.equal($('#global-context-flights-btn').hidden, true);
  assert.equal($('#global-context-missions-btn').hidden, false);
  assert.equal($('#radio-panel').hidden, false);
});

test('andere Layouts zeigen die Modi wie bisher immer (ohne Aufklapp-Hülle)', async (t) => {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(ContextView).use(createPinia());
  app.mount(host);
  t.after(() => app.unmount());
  await nextTick();
  const live = document.getElementById('context-live');
  assert.equal(live.tagName, 'DIV');
  assert.equal(live.hidden, false);
  assert.equal(document.getElementById('global-context-flights-btn').hidden, false);
  assert.equal(document.getElementById('radio-panel').hidden, false);
  assert.equal(document.getElementById('layer-context'), null);
});
