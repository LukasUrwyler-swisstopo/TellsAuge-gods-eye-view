// src/ui/layerPanel/layerRows.test.mjs — a layer row's own classes change
// without wiping classes other code adds, such as the voice highlight.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'vue';
import LayerRows from './LayerRows.vue';

const row = (countLine) => ({
  key: 'flights',
  id: 'flights',
  englishName: 'Flights',
  icon: 'flight',
  name: 'Flights',
  meta: '',
  toggle: {
    classes: [],
    text: 'OFF',
    ariaLabel: 'Flights',
    title: '',
    ariaBusy: 'false',
    ariaDisabled: 'false',
    feedState: '',
  },
  count: { countLine, text: '12', empty: false },
  controls: null,
});

test('the count-line class toggles without dropping the voice highlight', () => {
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  render(h(LayerRows, { items: [row(false)] }), container);
  const element = container.querySelector('[data-layer-id="flights"]');
  assert.equal(element.className, 'data-toggle-row');
  element.classList.add('gev-voice-focus');

  render(h(LayerRows, { items: [row(true)] }), container);
  assert.equal(element.classList.contains('data-toggle-row--count-line'), true);
  assert.equal(element.classList.contains('gev-voice-focus'), true);

  render(h(LayerRows, { items: [row(false)] }), container);
  assert.equal(
    element.classList.contains('data-toggle-row--count-line'),
    false,
  );
  assert.equal(element.classList.contains('gev-voice-focus'), true);
  assert.equal(element.classList.contains('data-toggle-row'), true);
  render(null, container);
});

const fireRow = (value, active = 'all') => ({
  ...row(false),
  key: 'fires',
  id: 'fires',
  controls: {
    hidden: false,
    chips: [],
    segmented: {
      id: 'confidence',
      label: 'Confidence',
      ariaLabel: 'Detection confidence',
      options: ['all', 'high'].map((mode) => ({
        id: `confidence-${mode}`,
        label: mode.toUpperCase(),
        title: `${mode} title`,
        active: mode === active,
      })),
    },
    slider: {
      id: 'min-frp',
      label: 'Fire intensity (FRP)',
      ariaLabel: 'Minimum fire radiative power, megawatts',
      valueText: value ? `≥ ${value} MW` : 'All',
      min: 0,
      max: 1000,
      step: 1,
      value,
      track: 'linear-gradient(90deg, #9e2a1b, #fff3b0)',
      ticks: [
        { at: 0, label: '0' },
        { at: 0.5, label: '30' },
      ],
    },
    legend: [],
    info: null,
    list: null,
  },
});

test('a row switch and slider render their markup and report choices', () => {
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const chips = [];
  const moves = [];
  const props = {
    onChip: (id, chipId) => chips.push([id, chipId]),
    onSlider: (id, sliderId, value) => moves.push([id, sliderId, value]),
  };
  render(h(LayerRows, { items: [fireRow(0)], ...props }), container);

  const caption = container.querySelector('.data-toggle-segmented-label');
  assert.equal(caption.textContent, 'Confidence');
  const group = container.querySelector('.gev-segmented.data-toggle-segmented');
  assert.equal(group.getAttribute('role'), 'radiogroup');
  assert.equal(group.getAttribute('aria-label'), 'Detection confidence');
  const segments = [
    ...group.querySelectorAll('.gev-segment.data-toggle-segment'),
  ];
  assert.deepEqual(
    segments.map((button) => button.dataset.chipId),
    ['confidence-all', 'confidence-high'],
  );
  assert.equal(segments[0].classList.contains('active'), true);
  assert.equal(segments[1].title, 'high title');
  segments[1].click();
  assert.deepEqual(chips, [['fires', 'confidence-high']]);

  const block = container.querySelector('.data-toggle-slider');
  assert.equal(block.dataset.sliderId, 'min-frp');
  assert.equal(
    block.querySelector('.data-toggle-slider-label').textContent,
    'Fire intensity (FRP)',
  );
  assert.equal(
    block.querySelector('.data-toggle-slider-value').textContent,
    'All',
  );
  const input = block.querySelector('input.data-toggle-slider-input');
  assert.equal(input.classList.contains('gev-quantitative-slider'), true);
  assert.equal(input.type, 'range');
  assert.equal(input.max, '1000');
  assert.equal(
    input.getAttribute('aria-label'),
    'Minimum fire radiative power, megawatts',
  );
  assert.equal(input.getAttribute('aria-valuetext'), 'All');
  assert.match(
    input.style.getPropertyValue('--slider-track'),
    /^linear-gradient/,
  );
  const ticks = [...block.querySelectorAll('.data-toggle-slider-tick')];
  assert.deepEqual(
    ticks.map((tick) => tick.textContent),
    ['0', '30'],
  );
  assert.equal(ticks[1].style.getPropertyValue('--at'), '50.00%');

  input.value = '120';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  assert.deepEqual(moves, [['fires', 'min-frp', 120]]);

  // The refresh that tick triggers keeps the same nodes and updates the text.
  render(h(LayerRows, { items: [fireRow(120, 'high')], ...props }), container);
  assert.equal(
    container.querySelector('input.data-toggle-slider-input'),
    input,
  );
  assert.equal(input.getAttribute('aria-valuetext'), '≥ 120 MW');
  assert.equal(segments[1].classList.contains('active'), true);
  render(null, container);
});

test('"Hintergrund Modelle" zuunterst nach einer Trennlinie, mit der aktiven Karte darunter; Dark Canvas eigenständig danach', () => {
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const basemap = {
    options: [
      { id: 'photoreal', label: 'Google 3D', meta: 'Google Photorealistic 3D Tiles', selected: false, available: true },
      { id: 'esri-imagery', label: 'Esri Satellite', meta: 'World Imagery', selected: true, available: true },
    ],
    activeLabel: 'Esri Satellite',
    darkCanvas: false,
    darkCanvasAuto: false,
  };
  render(h(LayerRows, { items: [{ key: 'group:Switzerland', heading: 'Switzerland', level: 0 }, row(false)], basemap }), container);
  const order = [...container.querySelectorAll('h3, [data-layer-id], [data-basemap-id]')].map(
    (element) => element.dataset.layerId || element.dataset.basemapId || element.textContent.trim(),
  );
  assert.deepEqual(order, ['Switzerland', 'flights', 'Basemap', 'photoreal', 'esri-imagery', 'dark-canvas']);
  const heading = container.querySelector('.data-layer-group-heading--basemap');
  assert.ok(!heading.textContent.includes('Esri Satellite'), 'the active map is not repeated in the heading');
  // Eine Zeile unter der Überschrift beschreibt die aktive Karte, auch zugeklappt.
  const active = container.querySelector('.basemap-active');
  assert.equal(active.previousElementSibling, heading);
  assert.equal(active.textContent, 'Esri SatelliteWorld Imagery');
  assert.equal(container.querySelector('[data-basemap-id="esri-imagery"] .data-toggle-meta').textContent, 'World Imagery');
  // Trennlinie statt eines verirrten ">" vor dem Abschnitt.
  assert.equal(heading.previousElementSibling.className, 'data-layer-divider');
  assert.ok(![...container.childNodes].some((node) => node.nodeType === 3 && node.textContent.includes('>')));
  // Dark Canvas steht ausserhalb der (zugeklappten) Gruppe und bleibt sichtbar.
  const dark = container.querySelector('[data-basemap-id="dark-canvas"]');
  assert.notEqual(dark.style.display, 'none');
  assert.equal(container.querySelector('[data-basemap-id="photoreal"]').style.display, 'none');
  render(null, container);
});

test('Doppelklick auf den Namen einer Unterzeile benennt um: Enter speichert, Esc und leer verwerfen', async () => {
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  const calls = [];
  const sub = (id, name, renamable = true) => ({ id, name, renamable, title: 'Info', visible: true, visibleLabel: '', removeLabel: '', slider: null, info: '' });
  const paint = (name) =>
    render(
      h(LayerRows, {
        items: [{ ...row(false), controls: { hidden: false, chips: [], segmented: null, slider: null, legend: [], info: null, list: null, sublayers: [sub('a', name), sub('b', 'Fest', false)] } }],
        onSublayer: (...args) => calls.push(args),
      }),
      container,
    );
  const label = (id) => container.querySelector(`[data-sublayer-id="${id}"] .data-row-sublayer-name`);
  const field = () => container.querySelector('.data-row-sublayer-rename');
  const open = async (id) => {
    label(id).dispatchEvent(new Event('dblclick', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const key = async (name) => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  paint('DSM-DIFF');
  await open('b');
  assert.equal(field(), null, 'ohne onRename kein Feld');
  await open('a');
  assert.equal(field().value, 'DSM-DIFF');
  field().value = ' Moosfluh ';
  paint('DSM-DIFF');
  assert.equal(field().value, ' Moosfluh ', 'Neuzeichnen behält den Entwurf');
  await key('Enter');
  assert.deepEqual(calls, [['flights', 'a', 'rename', 'Moosfluh']]);
  assert.equal(field(), null);
  for (const [text, end] of [['Anders', 'Escape'], ['   ', 'Enter']]) {
    await open('a');
    field().value = text;
    await key(end);
  }
  assert.equal(calls.length, 1);
  render(null, container);
});
