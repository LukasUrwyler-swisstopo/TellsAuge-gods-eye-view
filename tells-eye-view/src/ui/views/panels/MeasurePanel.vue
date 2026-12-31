<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { useDisplayStore } from '../../stores/display.js';
import { measureForm } from '../../toolForms.js';
import ToolFormPanel from './ToolFormPanel.vue';

// Ansicht ▸ Messen (geoprocessing/measureTool.js) im gemeinsamen Formular.
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const { measure } = storeToRefs(display);
const form = computed(() => measureForm(measure.value));
const ACTIONS = { close: 'closeMeasure', restart: 'restartMeasure' };
</script>

<template>
  <ToolFormPanel tool-id="measure" :source="form" :on-start="() => display.act('openMeasure')" :on-field="(_id, mode) => display.act('setMeasureMode', mode)" :on-action="(id) => display.act(ACTIONS[id])" embedded />
</template>
