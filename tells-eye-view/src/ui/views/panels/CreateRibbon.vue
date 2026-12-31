<script setup>
import { toolTip, useRibbonTools } from '../../ribbonTools.js';
import { groupName, groupNote } from '../../ribbonNames.js';

// Ribbon-Gruppe "Create/Edit Features" (Layout ArcGIS Pro), rechts neben
// "Selection": "Create new Feature", "Start Editing" und die Werkzeuge zum
// Editieren. Ein eigenes KML-Zeichenwerkzeug gibt es nicht mehr (Vorgabe von
// Lukas, 2026-12-27): Jeder Layer lässt sich als KML exportieren.
const { createFeatures: tools } = useRibbonTools();
</script>

<template>
  <div id="create-features-ribbon" role="toolbar" :data-name="groupName('createFeatures')" :aria-label="groupName('createFeatures')" :title="groupNote('createFeatures')">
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
    </button>
  </div>
</template>
