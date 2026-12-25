<script setup>
import { storeToRefs } from 'pinia';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Navigieren ▸ Projektion (map2d/map2dView.js): zusammen mit "Geoid" (Globus)
// ein Paar, immer ist einer gewählt. Der Knopf zeigt die 2D-Karte mit der
// Automatik (LV95, wenn die Schweiz das Fenster grösstenteils füllt, sonst
// Web Mercator); der Pfeil öffnet die Liste der Projektionen wie in RustGIS,
// darunter "Koordinatensystem…" (EPSG-Code).
const display = useDisplayStore();
const { mapProjection } = storeToRefs(display);
const view = computed(() => mapProjection.value);
const open = ref(false);
const code = ref('');
const root = ref(null);

const toggleTitle = computed(() =>
  view.value?.is2d
    ? view.value.auto
      ? t('Projection: {name} (automatic: LV95 in Switzerland, otherwise Web Mercator)', { name: view.value.activeLabel })
      : t('Projection: {name}. Click for the automatic projection.', { name: view.value.activeLabel })
    : t('Projection: 2D map ({name}); LV95 when Switzerland fills most of the view, otherwise Web Mercator', {
        name: view.value?.defaultLabel || 'LV95',
      }),
);

function choose(id) {
  open.value = false;
  display.act('chooseProjection', id);
}
function activateAuto() {
  open.value = false;
  display.act('activateProjection');
}
function lookup() {
  const text = code.value.trim();
  if (!text) return;
  display.act('lookupProjection', text);
}
function onOutside(event) {
  if (open.value && root.value && !root.value.contains(event.target)) open.value = false;
}
function onKey(event) {
  if (open.value && event.key === 'Escape') {
    open.value = false;
    event.stopPropagation();
  }
}
watch(open, (next) => {
  if (next) display.act('presentProjections');
  const method = next ? 'addEventListener' : 'removeEventListener';
  document[method]('pointerdown', onOutside, true);
  document[method]('keydown', onKey, true);
});
// Nach einem nachgeschlagenen Code, der angezeigt wird: Menü zu.
watch(
  () => view.value?.active,
  (next, previous) => {
    if (next !== previous && next?.startsWith?.('epsg:')) {
      open.value = false;
      code.value = '';
    }
  },
);
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutside, true);
  document.removeEventListener('keydown', onKey, true);
});
</script>

<template>
  <div v-if="view" ref="root" class="map-projection">
    <button
      id="map-projection"
      type="button"
      :class="{ active: view.is2d }"
      :aria-pressed="String(view.is2d)"
      :aria-label="toggleTitle"
      :title="toggleTitle"
      @click="display.act('activateProjection')"
    >
      <span class="material-symbols-outlined" aria-hidden="true">map</span>
    </button>
    <button
      id="map-projection-menu"
      type="button"
      aria-haspopup="menu"
      :aria-expanded="String(open)"
      :aria-label="t('Choose the projection')"
      :title="t('Projection: {name}', { name: view.activeLabel })"
      @click="open = !open"
    >
      <span class="material-symbols-outlined" aria-hidden="true">arrow_drop_down</span>
    </button>
    <div v-if="open" class="map-projection-menu" role="menu" :aria-label="t('Projection')">
      <button
        type="button"
        role="menuitemradio"
        class="map-projection-item"
        :aria-checked="String(Boolean(view.is2d && view.auto))"
        @click="activateAuto"
      >
        <span class="map-projection-mark" aria-hidden="true"></span
        ><span class="map-projection-label">{{ t('Automatic (LV95 / Web Mercator)') }}</span>
      </button>
      <template v-for="group in view.groups" :key="group.id">
        <div class="map-projection-group" role="presentation">{{ group.label }}</div>
        <button
          v-for="option in group.options"
          :key="option.id"
          type="button"
          role="menuitemradio"
          class="map-projection-item"
          :aria-checked="String(option.selected)"
          @click="choose(option.id)"
        >
          <span class="map-projection-mark" aria-hidden="true"></span
          ><span class="map-projection-label" translate="no">{{ option.label }}</span
          ><span v-if="option.code" class="map-projection-code" translate="no">{{ option.code }}</span>
        </button>
      </template>
      <div class="map-projection-group" role="presentation">{{ t('Coordinate system…') }}</div>
      <form class="map-projection-lookup" @submit.prevent="lookup">
        <input
          v-model="code"
          type="text"
          inputmode="numeric"
          :placeholder="t('EPSG code, e.g. 2056')"
          :aria-label="t('EPSG code')"
          :disabled="view.busy"
        />
        <button type="submit" :disabled="view.busy || !code.trim()">{{ t('Show') }}</button>
      </form>
      <p class="map-projection-note">{{ t('The definition comes from epsg.io; only the code is sent.') }}</p>
      <p v-if="view.error" class="map-projection-error" role="alert">{{ view.error }}</p>
    </div>
  </div>
</template>
