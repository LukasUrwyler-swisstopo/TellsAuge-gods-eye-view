<script setup>
import { computed } from 'vue';
import { toolTip, useRibbonTools } from '../../ribbonTools.js';
import { groupName, groupNote } from '../../ribbonNames.js';

// Eine Ribbon-Gruppe aus ribbonTools.js (Raster-Darstellung, Gelände,
// Veränderung & Statistik, Punktwolken): Symbol und Name je Werkzeug, wie im
// Bereich "Werkzeuge". Die Beschriftung der Gruppe steht in arcgis.css.
const props = defineProps({
  groupId: { type: String, required: true },
  group: { type: String, required: true },
});
const all = useRibbonTools();
const tools = computed(() => all[props.group]?.value ?? []);
</script>

<template>
  <div :id="groupId" role="toolbar" :data-name="groupName(group)" :aria-label="groupName(group)" :title="groupNote(group)">
    <button
      v-for="tool in tools"
      :key="tool.id"
      type="button"
      class="analysis-tool"
      :class="{ active: tool.pressed }"
      :data-tool="tool.id"
      :aria-pressed="String(tool.pressed)"
      :disabled="tool.disabled || undefined"
      :title="toolTip(tool)"
      @click="tool.run()"
    >
      <span class="material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>
      <span class="analysis-tool-label">{{ tool.label }}</span>
      <span v-if="tool.badge" class="ribbon-badge">{{ tool.badge }}</span>
    </button>
  </div>
</template>
