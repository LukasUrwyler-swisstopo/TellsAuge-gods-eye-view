<script setup>
import { onBeforeUnmount, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { toolTip, useRibbonTools } from '../../ribbonTools.js';
import { groupName, groupNote } from '../../ribbonNames.js';
import { useDisplayStore } from '../../stores/display.js';

// Ribbon-Gruppe "Daten" (Layout ArcGIS Pro): Exportieren (Assets der
// Befliegungen im Kartenausschnitt, geoprocessing/assetExport.js) und
// Importieren. "Import" klappt eine Auswahl auf (wie "Ort / Suche"):
// "Lokal" öffnet den Dateidialog (GeoJSON/KML/KMZ/GPX sowie COG/COPC,
// derselbe wie im Bereich "Werkzeuge"), "Online" den Dialog für die Adresse eines COG oder
// einer COPC-Punktwolke (import/onlineImport.js). Beides steht danach im
// Contents Pane unter "Importierte Layer".
const { data: tools } = useRibbonTools();
const display = useDisplayStore();
const menuOpen = ref(false);
const root = ref(null);

function press(tool) {
  if (tool.id === 'import') menuOpen.value = !menuOpen.value;
  else tool.run();
}
function chooseLocal() {
  menuOpen.value = false;
  tools.value.find((tool) => tool.id === 'import')?.run();
}
function chooseOnline() {
  menuOpen.value = false;
  display.act('openOnlineImport');
}

// Ein Klick daneben oder Esc schliesst die Auswahl.
const onPointer = (event) => {
  if (!root.value?.contains(event.target)) menuOpen.value = false;
};
const onKey = (event) => {
  if (event.key === 'Escape') menuOpen.value = false;
};
function listen(on) {
  const method = on ? 'addEventListener' : 'removeEventListener';
  document[method]('pointerdown', onPointer, true);
  document[method]('keydown', onKey, true);
}
watch(menuOpen, listen);
onBeforeUnmount(() => listen(false));
</script>

<template>
  <div id="data-ribbon" ref="root" role="toolbar" :data-name="groupName('data')" :aria-label="groupName('data')" :title="groupNote('data')">
    <button
      v-for="tool in tools"
      :key="tool.id"
      type="button"
      class="analysis-tool"
      :class="{ active: tool.pressed || (tool.id === 'import' && menuOpen) }"
      :data-tool="tool.id"
      :aria-pressed="tool.id === 'import' ? null : String(tool.pressed)"
      :aria-expanded="tool.id === 'import' ? String(menuOpen) : null"
      :aria-haspopup="tool.id === 'import' ? 'menu' : null"
      :title="toolTip(tool)"
      @click="press(tool)"
    >
      <span class="material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>
      <span class="analysis-tool-label">{{ tool.label }}</span>
    </button>
    <div v-if="menuOpen" class="ribbon-choice import-choice" role="menu" :aria-label="t('Import')">
      <button type="button" class="ribbon-choice-pill" role="menuitem" :title="t('Own GeoJSON, GeoPackage (.gpkg), Shapefile (.zip or .shp with .dbf and .prj), KML, KMZ, GPX, GeoTIFF (.tif, with .tfw if needed) or COPC (.laz) files from this computer')" @click="chooseLocal">{{ t('Local') }}</button>
      <button type="button" class="ribbon-choice-pill" role="menuitem" :title="t('A GeoTIFF (COG or plain) or COPC point cloud from an address (href)')" @click="chooseOnline">{{ t('Online') }}</button>
    </div>
  </div>
</template>
