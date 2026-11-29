<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Abfrage ▸ Koordinaten (coordinates/coordinateEntry.js): Bezugssystem
// wählen, Werte eingeben, hinfliegen. Fehler stehen direkt unter den Feldern.
// `embedded`: im Bereich "Werkzeuge" (ToolCatalog.vue) statt als Pop-up.
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const { coordinateEntry: view } = storeToRefs(display);
const act = (name, ...args) => display.act(name, ...args);
</script>

<template>
  <Teleport to="body" :disabled="embedded">
    <section v-if="view?.open" class="draw-export coordinate-entry" :class="{ 'is-embedded': embedded }" role="dialog" aria-labelledby="coordinate-entry-title" @keydown.esc.stop="act('closeCoordinateEntry')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">pin_drop</span>
        <strong id="coordinate-entry-title">{{ t('Enter coordinates') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('closeCoordinateEntry')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <form class="draw-export-body" @submit.prevent="act('goToCoordinates')">
        <fieldset>
          <legend>{{ t('Coordinate system') }}</legend>
          <label v-for="system in view.systems" :key="system.id" class="coordinate-entry-system">
            <input type="radio" name="coordinate-entry-system" :value="system.id" :checked="view.system === system.id" @change="act('setCoordinateEntry', { system: system.id })" />
            <span>{{ system.label }}</span>
            <small translate="no">{{ system.epsg }}</small>
          </label>
        </fieldset>
        <label v-for="field in view.fields" :key="`${view.system}:${field.id}`" class="draw-export-field">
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
    </section>
  </Teleport>
</template>
