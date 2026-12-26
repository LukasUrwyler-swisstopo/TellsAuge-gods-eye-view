<script setup>
import { t } from '../../../i18n/index.js';
import { toolTip, useRibbonTools } from '../../ribbonTools.js';

// Ribbon-Gruppe "Analyse" (Layout ArcGIS Pro): Data-Info, Info XYZ, Messen
// und Swipe.
// Die Werkzeuge stehen in ribbonTools.js, wie im Bereich "Werkzeuge".
// Immer nur ein Werkzeug aktiv (toolExclusivity.js).
const { analysis: tools } = useRibbonTools();
</script>

<template>
  <div id="analysis-ribbon" role="toolbar" :aria-label="t('Analysis tools')">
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
