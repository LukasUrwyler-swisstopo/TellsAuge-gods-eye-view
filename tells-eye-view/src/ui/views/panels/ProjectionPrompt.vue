<script setup>
import { storeToRefs } from 'pinia';
import { nextTick, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Nach einem Import in einem anderen Koordinatensystem: Projektion der Karte
// wechseln? (import/projectionPrompt.js)
const display = useDisplayStore();
const { projectionPrompt: view } = storeToRefs(display);
const primary = ref(null);
const code = ref('');
watch(view, async (next) => {
  if (!next) return;
  if (next.ask) code.value = next.code;
  await nextTick();
  primary.value?.focus();
});
</script>

<template>
  <Teleport to="body">
    <section v-if="view" id="projection-prompt" class="draw-export" role="dialog" aria-labelledby="projection-prompt-title" @keydown.esc.stop="display.act('keepImportProjection')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">public</span>
        <strong id="projection-prompt-title">{{ view.ask ? t('Which coordinate system?') : t('Change the projection?') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="display.act('keepImportProjection')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <form v-if="view.ask" class="draw-export-body" @submit.prevent="display.act('confirmImportCrs', code)">
        <p class="draw-export-note">{{ t('"{name}" does not say in which coordinate system it is. South-west corner in the file: {corner}.', { name: view.name, corner: view.corner }) }}</p>
        <label class="draw-export-field">
          <span>{{ t('Coordinate system') }}</span>
          <select :value="view.suggestions.some((entry) => String(entry.code) === code) ? code : ''" @change="code = $event.target.value">
            <option value="">{{ t('Other EPSG code …') }}</option>
            <option v-for="entry in view.suggestions" :key="entry.code" :value="String(entry.code)" translate="no">{{ entry.label }}</option>
          </select>
        </label>
        <label class="draw-export-field">
          <span>{{ t('EPSG code') }}</span>
          <input ref="primary" v-model="code" type="text" inputmode="numeric" placeholder="2056" spellcheck="false" />
        </label>
        <p v-if="view.error" class="draw-export-status is-error" role="alert">{{ view.error }}</p>
        <footer class="draw-export-foot">
          <button type="button" @click="display.act('keepImportProjection')">{{ t('Cancel') }}</button>
          <button type="submit" class="is-primary" :disabled="!code">{{ t('Import') }}</button>
        </footer>
      </form>
      <div v-else class="draw-export-body">
        <p class="draw-export-note">{{ t('"{name}" is in {crs}, not in a Swiss reference system. Current map: {current}.', { name: view.name, crs: view.crsName ? `${view.crsName} (EPSG:${view.epsg})` : `EPSG:${view.epsg}`, current: view.current }) }}</p>
        <p class="draw-export-note">{{ view.swiss ? t('Transform: the data are shown transformed in the current view. Change: the map switches to the 2D map in this system.') : t('Change: the map switches to the 2D map in this system. Keep: the data are transformed into the current view.') }}</p>
        <footer class="draw-export-foot">
          <button v-if="view.swiss" type="button" :title="t('Opens the export properties with EPSG:2056 and LN02 heights')" @click="display.act('transformImport')">{{ t('Save as LV95 / LN02 file …') }}</button>
          <button :ref="(el) => el && view?.swiss && (primary = el)" type="button" :class="{ 'is-primary': view.swiss }" @click="display.act('keepImportProjection')">{{ view.swiss ? t('Transform to EPSG:2056') : t('Keep the view') }}</button>
          <button :ref="(el) => el && !view?.swiss && (primary = el)" type="button" :class="{ 'is-primary': !view.swiss }" @click="display.act('switchImportProjection')">{{ t('Change to EPSG:{code}', { code: view.epsg }) }}</button>
        </footer>
      </div>
    </section>
  </Teleport>
</template>
