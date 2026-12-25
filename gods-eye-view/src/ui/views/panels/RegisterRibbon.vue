<script setup>
import { storeToRefs } from 'pinia';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Ribbon-Gruppe "Viewer" (Layout ArcGIS Pro), rechts neben "Navigieren":
// "Map-Viewer hinzufügen" legt ein weiteres Kartenregister an – an der Stelle
// des aktuellen, ohne eingeschaltete Layer (app/mapViewers.js). "Basemap"
// öffnet die Galerie der Hintergrundkarten (maps/basemapControl.js, wie
// ArcGIS Pro ▸ Map ▸ Basemap): 3D-Globen und 2D-Karten mit Vorschaubild.
const display = useDisplayStore();
const { mapViewers, basemapGallery } = storeToRefs(display);
const busy = computed(() => Boolean(mapViewers.value?.busy));
const open = ref(false);
const root = ref(null);
const items = computed(() => basemapGallery.value?.gallery ?? []);
const active = computed(() => items.value.find((item) => item.selected) ?? null);
const THREE_D = new Set(['photoreal', 'swisstopo']);

function choose(item) {
  if (!item.available) return;
  display.act('selectBasemap', item.id);
  open.value = false;
}
function onDocument(event) {
  if (open.value && root.value && !root.value.contains(event.target)) open.value = false;
}
// Klick ausserhalb schliesst die Galerie (erst im Browser, nicht beim Vorrendern).
onMounted(() => document.addEventListener('pointerdown', onDocument, true));
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocument, true));
</script>

<template>
  <div id="register-ribbon" ref="root" role="toolbar" :aria-label="t('Viewer', { context: 'tool group' })">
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
    <button
      id="register-ribbon-basemap"
      type="button"
      class="analysis-tool"
      :class="{ active: open }"
      data-tool="basemap"
      aria-haspopup="dialog"
      :aria-expanded="String(open)"
      :title="active ? t('Basemap: {name}', { name: active.label }) : t('Basemap')"
      @click="open = !open"
    >
      <span class="material-symbols-outlined" aria-hidden="true">layers</span>
      <span class="analysis-tool-label">{{ t('Basemap') }}<span class="material-symbols-outlined ribbon-caret" aria-hidden="true">arrow_drop_down</span></span>
    </button>
    <section v-if="open" class="basemap-gallery ui-scroll" role="dialog" :aria-label="t('Basemap')">
      <h3>{{ t('3D globe') }}</h3>
      <div class="basemap-gallery-grid">
        <button
          v-for="item in items.filter((entry) => THREE_D.has(entry.id))"
          :key="item.id"
          type="button"
          class="basemap-gallery-item"
          :class="{ selected: item.selected, unavailable: !item.available }"
          :disabled="!item.available"
          :title="item.meta || item.label"
          :data-basemap="item.id"
          @click="choose(item)"
        >
          <span class="basemap-gallery-thumb"><img v-if="item.thumb" :src="item.thumb" alt="" loading="lazy" /><span class="basemap-gallery-badge">3D</span></span>
          <span class="basemap-gallery-name">{{ item.label }}</span>
        </button>
      </div>
      <h3>{{ t('2D basemap') }}</h3>
      <div class="basemap-gallery-grid">
        <button
          v-for="item in items.filter((entry) => !THREE_D.has(entry.id))"
          :key="item.id"
          type="button"
          class="basemap-gallery-item"
          :class="{ selected: item.selected, unavailable: !item.available }"
          :disabled="!item.available"
          :title="item.meta || item.label"
          :data-basemap="item.id"
          @click="choose(item)"
        >
          <span class="basemap-gallery-thumb"><img v-if="item.thumb" :src="item.thumb" alt="" loading="lazy" /></span>
          <span class="basemap-gallery-name">{{ item.label }}</span>
        </button>
      </div>
    </section>
    <span class="ribbon-group-label" aria-hidden="true">{{ t('Viewer', { context: 'tool group' }) }}</span>
  </div>
</template>
