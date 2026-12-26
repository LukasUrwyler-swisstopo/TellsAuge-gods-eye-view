<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Über jedem Asset-Dropdown der Werkzeuge: das Asset durch Klick in die Karte
// wählen (geoprocessing/assetPick.js). Aktiv sind Zeigersymbol und Mauszeiger
// über der Karte eisblau.
const props = defineProps({
  // "<Werkzeug>:<Feld>", z.B. "zonal-stats:source".
  target: { type: String, required: true },
  disabled: { type: Boolean, default: false },
});
const display = useDisplayStore();
const { assetPick } = storeToRefs(display);
const state = computed(() => (assetPick.value?.target === props.target ? assetPick.value : null));
</script>

<template>
  <div class="asset-pick" :class="{ 'is-active': state }">
    <button
      type="button"
      class="asset-pick-btn"
      :aria-pressed="String(Boolean(state))"
      :aria-label="t('Choose by clicking in the map')"
      :title="state ? t('End the selection in the map (Esc)') : t('Choose by clicking in the map')"
      :disabled="disabled"
      @click="display.act('toggleAssetPick', target)"
    >
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 2.5v17l4.6-4.3 2.9 6.3 2.9-1.3-2.9-6.2h6.3z" /></svg>
    </button>
    <span>{{ state?.busy ? t('Looking for data at this spot …') : t('Click on data in the map view') }}</span>
    <p v-if="state?.message" class="asset-pick-message" :class="`is-${state.message.kind}`" role="status">{{ state.message.text }}</p>
  </div>
</template>
