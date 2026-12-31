<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { useDisplayStore } from '../../stores/display.js';
import { swipeForm } from '../../toolForms.js';
import ToolFormPanel from './ToolFormPanel.vue';

// Ansicht ▸ Swipe (geoprocessing/swipeTool.js) im gemeinsamen Formular.
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const { swipe } = storeToRefs(display);
const form = computed(() => swipeForm(swipe.value));
/** `leftLayers`: {id, on} eines Layers; `left`: Id des Einzelbilds. */
const setField = (id, value) => display.act('setSwipe', { [id.replace(/Layers$/, 'Layer')]: value });
const act = (id) => (id === 'swap' ? display.act('setSwipe', { swap: true }) : display.act('closeSwipe'));
</script>

<template>
  <ToolFormPanel tool-id="swipe" :source="form" :on-start="() => display.act('openSwipe')" :on-field="setField" :on-action="act" embedded />
</template>
