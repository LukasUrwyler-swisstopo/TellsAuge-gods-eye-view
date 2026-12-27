<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import AssetPickButton from './AssetPickButton.vue';

// Geoverarbeitung ▸ Swipe (geoprocessing/swipeTool.js): Bild links und
// rechts der Trennlinie wählen.
// `embedded`: im Bereich "Werkzeuge" (ToolCatalog.vue) statt als Pop-up.
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const { swipe: view } = storeToRefs(display);
const SIDES = [
  { id: 'left', label: () => t('Left') },
  { id: 'right', label: () => t('Right') },
];
const act = (name, ...args) => display.act(name, ...args);
</script>

<template>
  <Teleport to="body" :disabled="embedded">
    <section v-if="view?.open" class="draw-export geo-tool geo-tool--side" :class="{ 'is-embedded': embedded }" role="dialog" aria-labelledby="swipe-title" @keydown.esc.stop="act('closeSwipe')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">compare</span>
        <strong id="swipe-title">Swipe</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('closeSwipe')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <p v-if="view.loading" class="draw-export-status is-info" role="status">{{ t('Reading flight index …') }}</p>
        <fieldset v-for="side in SIDES" :key="side.id" class="swipe-side" :data-side="side.id">
          <legend>{{ side.label() }}</legend>
          <label v-for="layer in view.live" :key="layer.id" class="geo-tool-check">
            <input type="checkbox" :checked="layer[side.id]" @change="act('setSwipe', { [`${side.id}Layer`]: { id: layer.id, on: $event.target.checked } })" />
            <span>{{ layer.label }}</span>
          </label>
          <AssetPickButton :target="`swipe:${side.id}`" />
          <label class="draw-export-field">
            <span>{{ t('Single image') }}</span>
            <select :value="view[side.id]" @change="act('setSwipe', { [side.id]: $event.target.value })">
              <option v-for="option in view.options" :key="option.id" :value="option.id" translate="no">{{ option.label }}</option>
            </select>
          </label>
        </fieldset>
        <p v-if="view.message" class="draw-export-note">{{ view.message }}</p>
      </div>
      <footer class="draw-export-foot">
        <button type="button" @click="act('setSwipe', { swap: true })"><span class="material-symbols-outlined" aria-hidden="true">swap_horiz</span>{{ t('Swap sides') }}</button>
        <button type="button" class="is-primary" @click="act('closeSwipe')">{{ t('End swipe') }}</button>
      </footer>
    </section>
  </Teleport>
</template>
