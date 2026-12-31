<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { useDisplayStore } from '../../stores/display.js';
import { useWorkspaceStore } from '../../stores/workspace.js';
import { profileForm } from '../../toolForms.js';
import ToolFormPanel from './ToolFormPanel.vue';

// Höhenprofil (geoprocessing/profileTool.js) im gemeinsamen Formular; die
// Liste der erstellten Profile (je ein Register) steht auch bei geschlossenem Werkzeug.
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const { profileTool } = storeToRefs(display);
const { active } = storeToRefs(useWorkspaceStore());
const form = computed(() => profileForm(profileTool.value, active.value));
const ACTIONS = {
  draw: 'drawProfileLine',
  edit: 'editProfileLine',
  finishEdit: 'finishProfileEdit',
  clear: 'clearProfileLines',
  close: 'closeProfileTool',
  cancel: 'cancelProfile',
  compute: 'computeProfile',
  show: 'showProfile',
  toggleLine: 'toggleProfileLine',
  remove: 'removeProfile',
};
function setField(id, value) {
  if (id === 'name') display.act('setProfileTool', { name: value });
  else if (value.id === 'terrain') display.act('setProfileTool', { terrain: value.on });
  else display.act('setProfileTool', { toggle: value.id });
}
</script>

<template>
  <ToolFormPanel tool-id="profile" :source="form" sections :on-start="() => display.act('openProfileTool')" :on-field="setField" :on-action="(id, payload) => display.act(ACTIONS[id], payload)" embedded />
</template>
