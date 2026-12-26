<script setup>
import { t } from '../../../i18n/index.js';
import { useRibbonTools } from '../../ribbonTools.js';

// Ribbon-Gruppe "Geoprocessing" (Layout ArcGIS Pro): Höhenprofil und
// DSM-Differenz ("STAC - Item/Asset" steht unter "Suche"). Die Werkzeuge
// stehen in ribbonTools.js, wie im Bereich "Werkzeuge".
const { geoprocessing: tools } = useRibbonTools();
</script>

<template>
  <div id="geo-ribbon" role="toolbar" :aria-label="t('Geoprocessing tools')">
    <button
      v-for="tool in tools"
      :key="tool.id"
      type="button"
      class="analysis-tool"
      :class="{ active: tool.pressed }"
      :data-tool="tool.id"
      :aria-pressed="String(tool.pressed)"
      :title="tool.title"
      @click="tool.run()"
    >
      <span class="material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>
      <span class="analysis-tool-label">{{ tool.label }}</span>
    </button>
  </div>
</template>
