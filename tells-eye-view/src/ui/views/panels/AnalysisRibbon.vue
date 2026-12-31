<script setup>
import { toolTip, useRibbonTools } from '../../ribbonTools.js';
import { groupName, groupNote } from '../../ribbonNames.js';

// Ribbon-Gruppe "Data Analyse" (Layout ArcGIS Pro): Data-Info, Info XYZ,
// Messen, Swipe und 4D Data Cube.
// Die Werkzeuge stehen in ribbonTools.js, wie im Bereich "Werkzeuge".
// Immer nur ein Werkzeug aktiv (toolExclusivity.js).
const { analysis: tools } = useRibbonTools();
</script>

<template>
  <div id="analysis-ribbon" role="toolbar" :data-name="groupName('analysis')" :aria-label="groupName('analysis')" :title="groupNote('analysis')">
    <button
      v-for="tool in tools"
      :key="tool.id"
      type="button"
      class="analysis-tool"
      :class="{ active: tool.pressed }"
      :data-tool="tool.id"
      :aria-pressed="String(tool.pressed)"
      :title="toolTip(tool)"
      @click="tool.run()"
    >
      <span class="material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>
      <span class="analysis-tool-label">{{ tool.label }}</span>
    </button>
  </div>
</template>
