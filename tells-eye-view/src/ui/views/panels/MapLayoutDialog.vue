<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { useDisplayStore } from '../../stores/display.js';
import { useWorkspaceStore } from '../../stores/workspace.js';
import { mapLayoutForm } from '../../toolForms.js';
import ToolFormPanel from './ToolFormPanel.vue';

// Karte erstellen (print/mapLayout.js) im gemeinsamen Formular. Die fertige
// Karte öffnet sich als Register "Karte - TITEL" (MapLayoutDocument.vue).
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const workspace = useWorkspaceStore();
const { mapLayout } = storeToRefs(display);
const { active } = storeToRefs(workspace);
const form = computed(() => mapLayoutForm(mapLayout.value, active.value));
const ACTIONS = {
  close: () => display.act('closeMapLayout'),
  create: () => display.act('createMapLayout'),
  show: (id) => workspace.activate(id),
  edit: (id) => display.act('openMapLayout', id),
  remove: (id) => workspace.close(id),
};
</script>

<template>
  <ToolFormPanel tool-id="map-layout" :source="form" :on-start="() => display.act('openMapLayout')" :on-field="(id, value) => display.act('setMapLayout', { [id]: value })" :on-action="(id, payload) => ACTIONS[id]?.(payload)" embedded />
</template>
