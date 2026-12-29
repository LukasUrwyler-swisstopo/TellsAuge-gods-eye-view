import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { useDisplayStore } from '../../stores/display.js';
import ProjectionPrompt from './ProjectionPrompt.vue';

test('Pop-up "Projektion wechseln?" schliesst nach der Wahl, in der Schweiz und im Ausland', async (t) => {
  const pinia = createPinia();
  setActivePinia(pinia);
  const display = useDisplayStore();
  const errors = [];
  const app = createApp(ProjectionPrompt);
  app.config.errorHandler = (error) => errors.push(error.message);
  app.use(pinia).mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  for (const swiss of [false, true]) {
    display.projectionPrompt = { id: 'a', name: 'DEM', epsg: swiss ? 25832 : 3413, bbox: [7, 61, 8, 62], swiss, crsName: '', current: 'Globus' };
    await nextTick();
    await nextTick();
    assert.ok(document.querySelector('#projection-prompt'));
    assert.ok(document.activeElement.classList.contains('is-primary'), 'Enter gehört dem Hauptknopf');
    display.projectionPrompt = null;
    await nextTick();
    assert.equal(document.querySelector('#projection-prompt'), null);
  }
  assert.deepEqual(errors, []);
});
