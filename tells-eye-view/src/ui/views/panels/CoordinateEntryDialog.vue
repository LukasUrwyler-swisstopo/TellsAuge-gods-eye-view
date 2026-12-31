<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import CheckChoice from '../../kit/CheckChoice.vue';
import { PLACE_GROUPS } from '../../../data/swissPlaces.js';
import { useDisplayStore } from '../../stores/display.js';
import { useLocationStore } from '../../stores/location.js';

// Ansicht ▸ Ort / Koordinaten: zuerst die Ortssuche, vorgegebene Orte, dann Koordinaten
// (coordinates/coordinateEntry.js; Vorgabe von Lukas: ein Werkzeug): Bezugssystem wählen, Werte eingeben, hinfliegen. Fehler stehen direkt unter den Feldern.
// `embedded`: im Bereich "Werkzeuge" (ToolCatalog.vue) statt als Pop-up.
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const { coordinateEntry: view } = storeToRefs(display);
const act = (name, ...args) => display.act(name, ...args);
// Ortssuche: ein Name oder Koordinaten als Text, Enter fliegt hin (ui/locationNavigation.js).
const location = useLocationStore();
const query = ref('');
const asked = ref(false);
const searching = computed(() => Boolean(location.view?.searching));
const searchError = computed(() => (asked.value ? location.view?.searchError : null));
async function search() {
  const text = query.value.trim();
  if (!text || !location.controls) return;
  asked.value = true;
  await location.controls.search(text);
  // Inzwischen etwas anderes eingegeben: Diese Antwort gilt nicht mehr.
  if (query.value.trim() !== text || location.view?.searchError) return;
  query.value = '';
  act('closeCoordinateEntry');
}
/** Vorgegebener Ort (data/swissPlaces.js): hinzoomen und die Karte freigeben. */
function goTo(id) {
  act('goToPlace', id);
  act('closeCoordinateEntry');
}
const placeField = ref(null);
watch(
  () => view.value?.open,
  (open) => {
    asked.value = false;
    if (open) void nextTick(() => placeField.value?.focus());
  },
  { immediate: true },
);
</script>

<template>
  <Teleport to="body" :disabled="embedded">
    <section v-if="view?.open" class="draw-export coordinate-entry" :class="{ 'is-embedded': embedded }" role="dialog" aria-labelledby="coordinate-entry-title" @keydown.esc.stop="act('closeCoordinateEntry')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">search</span>
        <strong id="coordinate-entry-title">{{ t('Place / coordinates') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('closeCoordinateEntry')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <p class="tool-pane-note">{{ t('Moves the map to a place: by name, from the list or by coordinates.') }}</p>
        <form class="places-group" role="search" @submit.prevent="search">
          <h3 class="tool-window-heading">{{ t('Search place') }}</h3>
          <div class="places-save">
            <input ref="placeField" v-model="query" type="text" spellcheck="false" autocomplete="off" :placeholder="t('Search any location...')" :aria-label="t('Search location by name or coordinates')" :aria-invalid="searchError ? 'true' : null" @input="asked = false" />
            <button type="submit" :disabled="!query.trim() || searching">{{ searching ? t('Searching …') : t('Search') }}</button>
          </div>
          <p v-if="searchError" class="draw-export-note" role="alert">{{ searchError }}</p>
        </form>
        <section v-for="group in PLACE_GROUPS" :key="group.title" class="places-group">
          <h3 class="tool-window-heading">{{ t(group.title) }}</h3>
          <div class="places-list">
            <button v-for="place in group.places" :key="place.id" type="button" :data-place="place.id" @click="goTo(place.id)">{{ t(place.name) }}</button>
          </div>
        </section>
        <form class="places-group" @submit.prevent="act('goToCoordinates')">
          <h3 class="tool-window-heading">{{ t('Enter coordinates') }}</h3>
          <fieldset>
            <legend :title="t('Coordinate system of the numbers you enter or read.')">{{ t('Coordinate system') }}</legend>
            <CheckChoice :label="t('Coordinate system')" :options="view.systems.map(({ id, label, epsg }) => ({ value: id, label, hint: epsg }))" :model-value="view.system" @update:model-value="act('setCoordinateEntry', { system: $event })" />
          </fieldset>
          <label v-for="field in view.fields" :key="`${view.system}:${field.id}`" class="draw-export-field" :title="t('Type the value in the chosen coordinate system, as in the example.')">
            <span>{{ field.label }}</span>
            <input
              type="text"
              inputmode="decimal"
              spellcheck="false"
              autocomplete="off"
              :data-field="field.id"
              :value="field.value"
              :placeholder="field.example"
              :aria-invalid="field.invalid ? 'true' : null"
              @input="act('setCoordinateEntry', { field: field.id, value: $event.target.value })"
            />
          </label>
          <p class="draw-export-note">{{ view.note }}</p>
          <p v-if="view.error" class="draw-export-status is-error" role="alert">{{ view.error }}</p>
          <p v-else-if="view.result" class="draw-export-status is-ok" role="status">{{ view.result }}</p>
          <footer class="draw-export-foot">
            <button type="button" @click="act('closeCoordinateEntry')">{{ t('Close') }}</button>
            <button type="submit" class="is-primary">{{ t('Fly there') }}</button>
          </footer>
        </form>
      </div>
    </section>
  </Teleport>
</template>
