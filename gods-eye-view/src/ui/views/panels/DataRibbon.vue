<script setup>
import { t } from '../../../i18n/index.js';
import { useRibbonTools } from '../../ribbonTools.js';

// Ribbon-Gruppe "Daten" (Layout ArcGIS Pro): Exportieren (Assets der
// Befliegungen im Kartenausschnitt, geoprocessing/assetExport.js) und
// Importieren (eigene GeoJSON/KML/KMZ/GPX, derselbe Dateidialog wie im
// Bereich "Werkzeuge"). Die Werkzeuge stehen in ribbonTools.js.
const { data: tools } = useRibbonTools();
</script>

<template>
  <div id="data-ribbon" role="toolbar" :aria-label="t('Import and export')">
    <button
      v-for="tool in tools"
      :key="tool.id"
      type="button"
      class="analysis-tool"
      :class="{ active: tool.pressed }"
      :data-tool="tool.id"
      :aria-pressed="tool.id === 'import' ? null : String(tool.pressed)"
      :title="tool.title"
      @click="tool.run()"
    >
      <span class="material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>
      <span class="analysis-tool-label">{{ tool.label }}</span>
    </button>
  </div>
</template>
