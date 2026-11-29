// Data-Info-Pop-up: der Knopf "Asset in den Vordergrund", über happy-dom.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { useDisplayStore } from './stores/display.js';
import ProbePopup from './views/panels/ProbePopup.vue';

function fixture(t) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(ProbePopup).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    document.body.replaceChildren();
  });
  return useDisplayStore(pinia);
}

const section = (id, active) => ({
  layerId: 'ch-glamos-dop',
  title: 'Spezialbefliegungen - GLAMOS · DOP',
  subtitle: id,
  rows: [{ label: 'Area', value: 'SILVRETTA_2nd' }],
  action: {
    id: 'front',
    value: id,
    active,
    label: 'Asset to foreground',
    activeLabel: 'Asset currently in the foreground',
  },
});

test('der Knopf steht über dem Item-Namen; aktiv beim obersten Asset', async (t) => {
  const store = fixture(t);
  const calls = [];
  store.connect({ runProbeSectionAction: (index) => calls.push(index) });
  store.publishProbe({
    active: 'data-info',
    popup: {
      tool: 'data-info',
      title: 'Data info',
      anchor: { x: 100, y: 100 },
      sections: [section('kry-2022-09-12', true), section('kry-2022-07-17', false)],
    },
  });
  await nextTick();
  const popup = document.querySelector('.probe-popup');
  assert.equal(popup.dataset.probeTool, 'data-info');
  const buttons = [...document.querySelectorAll('.probe-action')];
  assert.equal(buttons.length, 2);
  // Oberhalb des STAC-Item-Namens.
  assert.ok(buttons[0].nextElementSibling.classList.contains('probe-item'));
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true');
  assert.ok(buttons[0].classList.contains('is-active'));
  assert.equal(buttons[1].getAttribute('aria-pressed'), 'false');
  // Beschriftung je nach Zustand.
  assert.equal(buttons[0].textContent.trim(), 'flip_to_frontAsset currently in the foreground');
  assert.equal(buttons[1].textContent.trim(), 'flip_to_frontAsset to foreground');
  // Der aktive Knopf tut nichts; der andere holt sein Asset nach vorne.
  buttons[0].click();
  buttons[1].click();
  assert.deepEqual(calls, [1]);
});

test('ohne Aktion (ein einzelnes Asset) kein Knopf', async (t) => {
  const store = fixture(t);
  const { action, ...single } = section('kry-2022-09-12', true);
  store.publishProbe({
    active: 'data-info',
    popup: {
      tool: 'data-info',
      title: 'Data info',
      anchor: { x: 10, y: 10 },
      sections: [single],
    },
  });
  await nextTick();
  assert.equal(document.querySelectorAll('.probe-action').length, 0);
  assert.equal(document.querySelector('.probe-item').textContent, 'kry-2022-09-12');
});
