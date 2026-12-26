<script setup>
import { t } from '../../../i18n/index.js';
import { useRibbonTools } from '../../ribbonTools.js';

// Ribbon-Gruppe "Punktwolken-Funktionen" (nach RustGIS;
// gisTools/pointCloudTools.js): Raster aus Punktwolke, Punktwolken-Statistik.
const { pointcloud: tools } = useRibbonTools();
</script>

<template>
  <div id="pointcloud-ribbon" role="toolbar" :aria-label="t('Point cloud functions')">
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
