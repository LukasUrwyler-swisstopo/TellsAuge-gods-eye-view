<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { computed } from 'vue';
import { useDisplayStore } from '../../stores/display.js';
import { useHudStore } from '../../stores/hud.js';

// Koordinaten des Mauszeigers in der Statusleiste (coordinates/cursorReadout.js):
// in der Schweiz LV95 (mit LN02 bei "swisstopo 3D") und WGS 84, sonst WGS 84.
// Daneben die Ansicht in Kurzform (hud.js: Ausschnitt, Kamerahöhe, Blick,
// Sonne). Nur das Layout ArcGIS Pro zeigt die Statusleiste; sonst blendet
// das Stylesheet sie aus.
const { cursor } = storeToRefs(useDisplayStore());
const { hud } = storeToRefs(useHudStore());
const groups = computed(() => cursor.value?.groups ?? (cursor.value?.parts?.length ? [cursor.value] : []));
</script>

<template>
  <Teleport to="body">
    <div id="cursor-readout" role="status" aria-live="off">
      <span class="cursor-readout-pointer" :title="t('Coordinates under the mouse pointer')">
        <template v-if="groups.length">
          <span v-for="group in groups" :key="group.system" class="cursor-readout-group">
            <span class="cursor-readout-system" translate="no" :title="group.system">{{ group.system.split(' · ')[0] }}</span>
            <span v-for="part in group.parts" :key="part" class="cursor-readout-part" translate="no">{{ part }}</span>
          </span>
        </template>
        <span v-else class="cursor-readout-system">{{ t('Pointer: –') }}</span>
      </span>
      <span v-if="hud?.mapSummaryShort" class="cursor-readout-view" :title="hud.mapSummary || ''">{{ hud.mapSummaryShort }}</span>
    </div>
  </Teleport>
</template>
