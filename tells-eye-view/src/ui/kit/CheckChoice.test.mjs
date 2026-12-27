import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';

const { default: CheckChoice } = await import('./CheckChoice.vue');
const make = (options, modelValue) => {
  const wrapper = mount(CheckChoice, { attachTo: document.body, props: { options, modelValue, label: 'Thema', 'onUpdate:modelValue': (value) => wrapper.setProps({ modelValue: value }) } });
  return wrapper;
};
const state = (wrapper) => wrapper.findAll('input').map((input) => input.element.checked);
const click = async (wrapper, i) => {
  wrapper.findAll('input')[i].element.click();
  await nextTick();
  await nextTick();
};

test('Checkboxen mit genau einer Wahl; Abwählen geht auf "Alle" zurück', async () => {
  const wrapper = make([{ value: 'all', label: 'Alle' }, { value: 'cog', label: 'COG' }, { value: 'copc', label: 'COPC', disabled: true }], 'all');
  assert.ok(wrapper.findAll('input').every((input) => input.attributes('type') === 'checkbox'));
  await click(wrapper, 1);
  assert.deepEqual(state(wrapper), [false, true, false]);
  await click(wrapper, 1);
  assert.deepEqual(state(wrapper), [true, false, false]);
  await click(wrapper, 0);
  assert.deepEqual(state(wrapper), [true, false, false], '"Alle" bleibt gewählt');
  wrapper.unmount();
});

test('Ohne "Alle" bleibt die gewählte Angabe angehakt', async () => {
  const wrapper = make([{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], 'a');
  await click(wrapper, 0);
  assert.deepEqual(state(wrapper), [true, false]);
  await click(wrapper, 1);
  assert.deepEqual(state(wrapper), [false, true]);
  wrapper.unmount();
});
