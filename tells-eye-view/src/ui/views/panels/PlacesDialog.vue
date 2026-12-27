<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Ribbon ▸ Ansicht ▸ Bookmarks, wie die Lesezeichen in ArcGIS Pro: eines aus der
// aktuellen Ansicht erstellen und zu den eigenen zoomen (ui/viewHistory.js). Orte
// suchen: Ansicht ▸ Ort / Koordinaten (CoordinateEntryDialog.vue).
const display = useDisplayStore();
const view = computed(() => display.viewHistory);
const name = ref('');
watch(() => view.value?.placesOpen, (open) => {
  if (open) void nextTick(() => nameField.value?.focus());
});
const nameField = ref(null);
/** Das gewählte eigene Bookmark. */
const chosen = ref('');
function save() {
  const text = name.value.trim();
  if (!display.act('savePlace', text)) return;
  name.value = '';
  chosen.value = view.value.places.find((place) => place.name === text)?.id ?? '';
}
function remove() {
  display.act('removePlace', chosen.value);
  chosen.value = '';
}
</script>

<template>
  <Teleport to="body">
    <section v-if="view?.placesOpen" class="draw-export places-dialog" role="dialog" aria-labelledby="places-title" @keydown.esc.stop="display.act('togglePlaces', false)">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">bookmark</span>
        <strong id="places-title">{{ t('Bookmarks') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="display.act('togglePlaces', false)"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
      </header>
      <div class="draw-export-body ui-scroll">
        <section class="places-group">
          <h3>{{ t('Create bookmark') }}</h3>
          <form class="places-save" @submit.prevent="save">
            <input ref="nameField" v-model="name" type="text" maxlength="60" spellcheck="false" autocomplete="off" :placeholder="t('Name of the bookmark')" :aria-label="t('Name of the bookmark')" />
            <button type="submit" :disabled="!name.trim()">{{ t('Save') }}</button>
          </form>
          <p class="draw-export-note">{{ t('Stores the current view under this name.') }}</p>
        </section>
        <section class="places-group">
          <h3>{{ t('My bookmarks') }}</h3>
          <div class="places-save places-own">
            <select v-model="chosen" :disabled="!view.places.length" :aria-label="t('My bookmarks')" @change="display.act('goToPlace', chosen)">
              <option value="" disabled>{{ view.places.length ? t('Choose a bookmark …') : t('No bookmarks yet') }}</option>
              <option v-for="place in view.places" :key="place.id" :value="place.id">{{ place.name }}</option>
            </select>
            <button type="button" :disabled="!chosen" :aria-label="t('Zoom to the bookmark')" :title="t('Zoom to the bookmark')" @click="display.act('goToPlace', chosen)"><span class="material-symbols-outlined" aria-hidden="true">zoom_in_map</span></button>
            <button type="button" :disabled="!chosen" :aria-label="t('Delete the bookmark')" :title="t('Delete the bookmark')" @click="remove()"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>
          </div>
        </section>
      </div>
    </section>
  </Teleport>
</template>
