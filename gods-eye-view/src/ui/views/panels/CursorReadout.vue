<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Koordinaten des Mauszeigers in der Statusleiste (coordinates/cursorReadout.js):
// WGS 84 im Globus, LV95 + LN02 mit "swisstopo 3D" in der Schweiz. Nur das
// Layout ArcGIS Pro zeigt die Statusleiste; sonst blendet das Stylesheet sie aus.
const { cursor } = storeToRefs(useDisplayStore());
</script>

<template>
  <Teleport to="body">
    <div id="cursor-readout" role="status" aria-live="off" :title="t('Coordinates under the mouse pointer')">
      <template v-if="cursor?.parts?.length">
        <span class="cursor-readout-system" translate="no">{{ cursor.system }}</span>
        <span v-for="part in cursor.parts" :key="part" class="cursor-readout-part" translate="no">{{ part }}</span>
      </template>
      <span v-else class="cursor-readout-system">{{ t('Pointer: –') }}</span>
    </div>
  </Teleport>
</template>
