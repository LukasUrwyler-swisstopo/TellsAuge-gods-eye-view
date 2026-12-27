<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useGlobeActionsStore } from '../../stores/globeActions.js';
import { useDisplayStore } from '../../stores/display.js';
import GlobeCompass from './GlobeCompass.vue';
import ProjectionControl from './ProjectionControl.vue';

// The top-center camera and share actions. The shell answers the buttons
// through the store and publishes a clear under way, which keeps the button
// focusable and marks it busy, and the camera's tilt and heading. The heading
// changes on every frame a rotating camera draws, so only the compass reads
// it; the bar renders again only when the tilt changes.
const globe = useGlobeActionsStore();
const { clearBusy, resetBusy, camera } = storeToRefs(globe);
// "Geoid" und "Projektion" (ProjectionControl.vue) sind ein Paar: Geoid ist
// gewählt, solange der Globus zu sehen ist. In der 2D-Karte führt Geoid
// (reset) zum Globus zurück und Nord richtet die 2D-Karte aus; auf dem
// Globus gehen beide wie bisher an ihren Besitzer (ganze Erde, Norden).
const display = useDisplayStore();
const { mapProjection } = storeToRefs(display);
const in2d = computed(() => Boolean(mapProjection.value?.is2d));
// Die 2D-Karte ist nie schräg; der Globus darunter behält seine letzte Neigung.
const tilted = computed(() => !in2d.value && Boolean(camera.value?.tilted));
const MAP2D_ACTIONS = Object.freeze({ reset: 'showGlobe', northUp: 'northUpMap2d' });
function act(name) {
  if (in2d.value && name === 'tilt') {
    // Schräg geht nur auf dem Globus: zurück dorthin (senkrecht) und kippen.
    display.act('showGlobe');
    globe.act('tilt');
  } else if (in2d.value && MAP2D_ACTIONS[name]) display.act(MAP2D_ACTIONS[name]);
  else globe.act(name);
}
const geoidLabel = computed(() =>
  in2d.value
    ? t('Geoid: back to the globe (3D)')
    : resetBusy.value
      ? t('Resetting to full globe view')
      : t('Geoid (3D globe). Click again to show the whole Earth.'),
);
</script>

<template>
<nav id="top-center-actions" :aria-label="t('Globe actions')">
  <button id="clear-selected-layers" type="button" :aria-label="clearBusy ? t('Clearing selected data layers') : t('Clear selected data layers')" :aria-disabled="clearBusy == null ? undefined : String(clearBusy)" :aria-busy="clearBusy == null ? undefined : String(clearBusy)" :title="t('Turn off all selected data layers')" @click="act('clear')">
    <span class="material-symbols-outlined" aria-hidden="true">layers_clear</span>
  </button>
  <button id="share-btn" type="button" :aria-label="t('Copy share link')" :title="t('Copy share link')" @click="act('share')">
    <span class="share-icon" aria-hidden="true">&#x1F517;</span>
  </button>
  <button id="tilt-map-view" type="button" :aria-label="tilted ? t('Return map to straight-down view') : t('Tilt map to oblique view')" :aria-pressed="String(tilted)" :title="t('Toggle straight-down and tilted map views')" @click="act('tilt')">
    <span class="material-symbols-outlined" aria-hidden="true">view_in_ar</span>
  </button>
  <GlobeCompass @click="act('northUp')" />
  <button id="reset-globe-view" type="button" :class="{ active: mapProjection && !in2d }" :aria-pressed="mapProjection ? String(!in2d) : undefined" :aria-label="mapProjection ? geoidLabel : resetBusy ? t('Resetting to full globe view') : t('Reset to full globe view')" :title="mapProjection ? geoidLabel : t('Reset camera and return to full globe view')" @click="act('reset')">
    <span class="material-symbols-outlined" aria-hidden="true">public</span>
  </button>
  <!-- Globus oder 2D-Karte in einer Projektion (map2d/map2dView.js). -->
  <ProjectionControl />
</nav>
</template>
