<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { useDisplayStore } from '../../stores/display.js';
import { dsmDiffForm } from '../../toolForms.js';
import ToolFormPanel from './ToolFormPanel.vue';

// DSM-Differenz (geoprocessing/dsmDiffTool.js) im gemeinsamen Formular; die
// Liste der Ergebnisse (temporäre Layer) steht auch bei geschlossenem Werkzeug.
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const { dsmDiff } = storeToRefs(display);
const form = computed(() => dsmDiffForm(dsmDiff.value));
const setField = (id, value) => display.act('setDsmDiff', { [id === 'name' ? 'outputName' : id]: value });
const ACTIONS = {
  close: () => display.act('closeDsmDiff'),
  cancel: () => display.act('cancelDsmDiff'),
  compute: () => display.act('computeDsmDiff'),
  export: (id) => display.act('exportDsmDiff', id),
  zoom: (id) => display.act('zoomDsmDiffResult', id),
  remove: (id) => display.act('removeDsmDiffResult', id),
  toggleResult: (id) => display.act('setDsmDiffResult', id, { visible: !dsmDiff.value.results.find((entry) => entry.id === id)?.visible }),
  resultTransparency: ({ id, value }) => display.act('setDsmDiffResult', id, { transparency: value }),
};
</script>

<template>
  <ToolFormPanel tool-id="dsm-diff" :source="form" sections :on-start="() => display.act('openDsmDiff')" :on-field="setField" :on-action="(id, payload) => ACTIONS[id]?.(payload)" embedded />
</template>
