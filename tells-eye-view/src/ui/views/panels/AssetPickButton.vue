<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Vor jedem Asset-Dropdown der Werkzeuge (Slot), auf derselben Zeile: das Asset
// durch Klick in die Karte wählen (geoprocessing/assetPick.js). Aktiv sind
// Zeigersymbol und Mauszeiger über der Karte eisblau, der Hinweis steht darunter.
const props = defineProps({
  // "<Werkzeug>:<Feld>", z.B. "zonal-stats:source".
  target: { type: String, required: true },
  label: { type: String, default: '' },
  /** Erklärung beim Überfahren des Namens. */
  hint: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
});
const display = useDisplayStore();
const { assetPick } = storeToRefs(display);
const state = computed(() => (assetPick.value?.target === props.target ? assetPick.value : null));
</script>

<template>
  <div class="draw-export-field asset-pick" :class="{ 'is-active': state }">
    <span v-if="label" :title="hint || undefined">{{ label }}</span>
    <div class="asset-pick-row">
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
      <slot />
    </div>
    <p v-if="state" class="asset-pick-message" :class="state.message ? `is-${state.message.kind}` : null" role="status">{{ state.busy ? t('Looking for data at this spot …') : (state.message?.text ?? t('Click on data in the map view')) }}</p>
  </div>
</template>
