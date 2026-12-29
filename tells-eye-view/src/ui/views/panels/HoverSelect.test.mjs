import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import HoverSelect from './HoverSelect.vue';

const blocks = [
  { key: '0', group: '', options: [{ value: '', label: 'Eigener Wert' }] },
  { key: '1', group: 'In der Nähe', options: [{ value: 'a', label: 'Aare – Bern' }, { value: 'b', label: 'Emme – Emmenmatt' }] },
];

function mount(t) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const log = [];
  const app = createApp({ render: () => h(HoverSelect, { value: 'a', blocks, label: 'Station', onHover: (value) => log.push(['hover', value]), onChange: (value) => log.push(['change', value]) }) });
  app.mount(host);
  t.after(() => app.unmount());
  const button = host.querySelector('button');
  const options = () => [...host.querySelectorAll('[role=option]')];
  const key = async (name) => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    await nextTick();
  };
  const open = async () => {
    button.click();
    await nextTick();
    await nextTick();
  };
  return { host, log, button, options, key, open };
}

test('Dropdown meldet den Eintrag unter dem Zeiger und die Wahl', async (t) => {
  const { host, log, button, options, open } = mount(t);
  assert.equal(button.textContent.trim(), 'Aare – Bern');
  await open();
  assert.equal(options().length, 3);
  assert.equal(options()[1].getAttribute('aria-selected'), 'true');
  options()[2].dispatchEvent(new window.Event('pointermove', { bubbles: true }));
  await nextTick();
  host.querySelector('[role=listbox]').dispatchEvent(new window.Event('pointerleave'));
  await nextTick();
  options()[2].click();
  await nextTick();
  assert.deepEqual(log, [['hover', 'a'], ['hover', 'b'], ['hover', null], ['change', 'b']]);
  assert.equal(options().length, 0, 'zu nach der Wahl');
});

test('Dropdown mit der Tastatur; Esc schliesst ohne Wahl und beendet das Zeigen', async (t) => {
  const { log, button, options, key, open } = mount(t);
  await open();
  await key('ArrowDown');
  assert.equal(button.getAttribute('aria-activedescendant'), options()[2].id);
  await key('Home');
  await key('e');
  await key('Escape');
  assert.equal(options().length, 0);
  assert.deepEqual(log.at(-1), ['hover', null]);
  assert.ok(!log.some(([kind]) => kind === 'change'));
  await open();
  await key('End');
  await key('Enter');
  assert.deepEqual(log.filter(([kind]) => kind === 'change'), [['change', 'b']]);
});
