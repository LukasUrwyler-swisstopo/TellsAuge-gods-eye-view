<script setup>
import { t } from '../../../i18n/index.js';

// Eine Zelle der Stapelverarbeitung (BatchDialog.vue): das Feld des Werkzeugs, kompakt.
const props = defineProps({
  field: { type: Object, required: true },
  label: { type: String, required: true },
  disabled: { type: Boolean, default: false },
});
const emit = defineEmits(['change']);
const known = () => props.field.options?.some((option) => option.value === (props.field.value ?? ''));
</script>

<template>
  <select v-if="field.options" :value="known() ? (field.value ?? '') : ''" :aria-label="label" :title="field.options.find((option) => option.value === field.value)?.label" :disabled="disabled || field.disabled || !field.options.length" @change="emit('change', $event.target.value)">
    <option v-if="!known()" value="" disabled>{{ field.options.length ? t('Please choose …') : t('nothing available') }}</option>
    <option v-for="option in field.options" :key="option.value" :value="option.value" :disabled="option.disabled" translate="no">{{ option.label }}</option>
  </select>
  <input v-else-if="field.type === 'check'" type="checkbox" :checked="Boolean(field.value)" :aria-label="label" :disabled="disabled || field.disabled" @change="emit('change', $event.target.checked)" />
  <input v-else-if="field.type === 'number' || field.type === 'range'" type="number" :value="field.value" :min="field.min" :max="field.max" :step="field.step" :aria-label="label" :disabled="disabled" @change="emit('change', Number($event.target.value))" />
  <input v-else-if="field.type === 'color'" type="color" :value="field.value" :aria-label="label" :disabled="disabled" @change="emit('change', $event.target.value)" />
  <input v-else type="text" :value="field.value" :placeholder="field.id === 'name' ? t('automatic') : field.placeholder" :title="field.value || undefined" :aria-label="label" spellcheck="false" :disabled="disabled" @change="emit('change', $event.target.value)" />
</template>
