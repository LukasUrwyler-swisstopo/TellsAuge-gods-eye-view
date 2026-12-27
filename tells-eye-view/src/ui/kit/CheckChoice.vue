<script setup>
import { nextTick, ref } from 'vue';

// Einstellungen der Werkzeuge als Checkboxen statt Knöpfe (Vorgabe von Lukas,
// 2026-12-27). Es gilt immer genau eine Angabe: anhaken wählt um; das Häkchen
// der gewählten entfernen geht zurück auf "Alle" (Wert `all`), falls es das
// gibt, sonst bleibt sie gewählt.
const props = defineProps({
  options: { type: Array, default: () => [] },
  modelValue: { type: [String, Number, Boolean], default: null },
  label: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
});
const emit = defineEmits(['update:modelValue']);
const root = ref(null);

function pick(option) {
  if (option.value !== props.modelValue) emit('update:modelValue', option.value);
  else if (option.value !== 'all' && props.options.some(({ value, disabled }) => value === 'all' && !disabled)) emit('update:modelValue', 'all');
  // Der Klick hat das Häkchen schon geändert: wieder nach der gültigen Wahl setzen.
  void nextTick(() => {
    root.value?.querySelectorAll('input').forEach((input, i) => (input.checked = props.options[i]?.value === props.modelValue));
  });
}
</script>

<template>
  <div ref="root" class="check-choice" role="group" :aria-label="label || undefined">
    <label v-for="option in options" :key="String(option.value)" class="check-choice-item" :class="{ 'is-disabled': disabled || option.disabled }" :title="option.title || undefined">
      <input type="checkbox" :value="option.value" :checked="option.value === modelValue" :disabled="disabled || option.disabled" v-bind="option.attrs" @change="pick(option)" />
      <span v-if="option.icon" class="material-symbols-outlined" aria-hidden="true">{{ option.icon }}</span>
      <span>{{ option.label }}</span>
      <small v-if="option.hint" translate="no">{{ option.hint }}</small>
    </label>
  </div>
</template>
