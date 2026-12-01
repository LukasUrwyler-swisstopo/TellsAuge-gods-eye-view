<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Ribbon-Gruppe "Register" (Layout ArcGIS Pro), rechts neben "Suche":
// "Map-Viewer hinzufügen" legt ein weiteres Kartenregister an – an der Stelle
// des aktuellen, ohne eingeschaltete Layer (app/mapViewers.js).
const display = useDisplayStore();
const { mapViewers } = storeToRefs(display);
const busy = computed(() => Boolean(mapViewers.value?.busy));
</script>

<template>
  <div id="register-ribbon" role="toolbar" :aria-label="t('Tabs', { context: 'tool group' })">
    <button
      id="register-ribbon-add-map"
      type="button"
      class="analysis-tool"
      data-tool="add-map-viewer"
      :disabled="busy"
      :title="t('New map tab at the position of the current one, with no layers switched on (like at start)')"
      @click="display.act('addMapViewer')"
    >
      <!-- Plus im blauen Rechteck, passend zu den anderen Ribbon-Symbolen (arcgis.css) -->
      <span class="material-symbols-outlined ribbon-icon-framed" aria-hidden="true">add</span>
      <span class="analysis-tool-label">{{ t('Add Map-Viewer') }}</span>
    </button>
    <span class="ribbon-group-label" aria-hidden="true">{{ t('Tabs', { context: 'tool group' }) }}</span>
  </div>
</template>
