<script setup>
import { computed, nextTick, onBeforeUnmount, ref, useId, useTemplateRef, watch } from 'vue';

// Auswahlliste, die meldet, welcher Eintrag unter dem Zeiger liegt (`hover`,
// null = keiner), z.B. um eine Messstation in der Karte zu zeigen. Ein
// <select> zeichnet der Browser selbst und meldet das nicht. Sieht aus wie die
// übrigen Dropdowns und wird gleich bedient (WAI-ARIA "select-only combobox").
const props = defineProps({
  value: { type: String, default: '' },
  /** Blöcke `{key, group, options: [{value, label, disabled}]}`. */
  blocks: { type: Array, required: true },
  label: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
});
const emit = defineEmits(['change', 'hover']);

const id = useId();
const button = useTemplateRef('button');
const list = useTemplateRef('list');
const open = ref(false);
const active = ref(null);
const place = ref({});
const options = computed(() => props.blocks.flatMap((block) => block.options).filter((option) => !option.disabled && !option.hidden));
const current = computed(() => options.value.find((option) => option.value === props.value) ?? options.value[0]);
const optionId = (value) => `${id}-${options.value.findIndex((option) => option.value === value)}`;

watch(active, (value) => emit('hover', value));

/** Unter dem Knopf, oder darüber, wenn dort mehr Platz ist; so breit wie nötig. */
function position() {
  const box = button.value.getBoundingClientRect();
  const [below, above] = [window.innerHeight - box.bottom - 8, box.top - 8];
  const up = below < Math.min(list.value.scrollHeight + 2, 320) && above > below;
  const width = Math.max(box.width, Math.min(list.value.scrollWidth + 2, 460));
  place.value = {
    left: `${Math.max(4, Math.min(box.left, window.innerWidth - width - 4))}px`,
    minWidth: `${box.width}px`,
    maxHeight: `${Math.min(320, up ? above : below)}px`,
    ...(up ? { bottom: `${window.innerHeight - box.top + 1}px` } : { top: `${box.bottom + 1}px` }),
  };
}
const reveal = () => nextTick(() => list.value?.querySelector('.is-active')?.scrollIntoView?.({ block: 'nearest' }));

async function show() {
  if (open.value || props.disabled) return;
  open.value = true;
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('scroll', onOutside, true);
  window.addEventListener('resize', close);
  await nextTick();
  if (!open.value || !list.value) return;
  // Oberste Ebene: nicht abgeschnitten vom Pane, auch im Pop-up des Werkzeugs.
  list.value.showPopover?.();
  position();
  active.value = current.value?.value ?? null;
  reveal();
}
function close() {
  open.value = false;
  active.value = null;
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('pointerdown', onOutside, true);
  window.removeEventListener('scroll', onOutside, true);
  window.removeEventListener('resize', close);
}
function onOutside(event) {
  if (!list.value?.contains(event.target) && !button.value?.contains(event.target)) close();
}
function choose(value) {
  close();
  button.value?.focus({ preventScroll: true });
  if (value !== null && value !== props.value) emit('change', value);
}

/** Offen gehören die Tasten der Liste, nicht den Tastenkürzeln der App. */
function onKey(event) {
  if (event.ctrlKey || event.altKey || event.metaKey) return;
  const all = options.value;
  const at = all.findIndex((option) => option.value === active.value);
  const last = all.length - 1;
  const go = { ArrowDown: Math.min(last, at + 1), ArrowUp: Math.max(0, at - 1), Home: 0, End: last }[event.key];
  if (event.key === 'Tab') return close();
  if (go !== undefined) active.value = all[go]?.value ?? null;
  else if (event.key === 'Escape') close();
  else if (event.key === 'Enter' || event.key === ' ') choose(active.value);
  else if (event.key.length === 1) {
    // Anfangsbuchstabe: der nächste Eintrag, der so beginnt.
    const found = [...all.slice(at + 1), ...all.slice(0, at + 1)].find((option) => option.label.toLowerCase().startsWith(event.key.toLowerCase()));
    if (found) active.value = found.value;
  } else return;
  event.preventDefault();
  event.stopImmediatePropagation();
  reveal();
}
function onButtonKey(event) {
  if (open.value || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
  event.preventDefault();
  void show();
}
watch(() => props.disabled, (off) => off && close());
onBeforeUnmount(() => {
  if (active.value !== null) emit('hover', null);
  close();
});
</script>

<template>
  <button
    ref="button"
    type="button"
    class="hover-select"
    role="combobox"
    aria-haspopup="listbox"
    :aria-expanded="String(open)"
    :aria-controls="open ? `${id}-list` : undefined"
    :aria-activedescendant="open && active !== null ? optionId(active) : undefined"
    :aria-label="label"
    :title="current?.label"
    :disabled="disabled"
    @click="open ? close() : show()"
    @keydown="onButtonKey"
  >
    <span translate="no">{{ current?.label }}</span>
    <svg viewBox="0 0 10 6" width="10" height="6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" /></svg>
  </button>
  <div v-if="open" :id="`${id}-list`" ref="list" popover="manual" class="hover-select-list" role="listbox" :aria-label="label" :style="place" @pointerleave="active = null">
    <div v-for="block in blocks" :key="block.key" role="group" :aria-label="block.group || undefined">
      <div v-if="block.group" class="hover-select-group" aria-hidden="true">{{ block.group }}</div>
      <template v-for="option in block.options" :key="option.value">
        <div
          v-if="!option.hidden"
          :id="option.disabled ? undefined : optionId(option.value)"
          role="option"
          class="hover-select-option"
          :class="{ 'is-active': option.value === active, 'is-grouped': block.group }"
          :aria-selected="String(option.value === current?.value)"
          :aria-disabled="option.disabled ? 'true' : undefined"
          translate="no"
          @pointermove="active = option.disabled ? null : option.value"
          @click="option.disabled || choose(option.value)"
        >{{ option.label }}</div>
      </template>
    </div>
  </div>
</template>
