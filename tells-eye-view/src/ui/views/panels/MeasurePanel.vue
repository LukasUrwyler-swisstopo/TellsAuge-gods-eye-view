<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Geoverarbeitung ▸ Messen (geoprocessing/measureTool.js): Strecke oder
// Fläche; jeder Wert nennt sein Bezugssystem (EPSG).
// `embedded`: im Bereich "Werkzeuge" (ToolCatalog.vue) statt als Pop-up.
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const { measure: view } = storeToRefs(display);
const act = (name, ...args) => display.act(name, ...args);
</script>

<template>
  <Teleport to="body" :disabled="embedded">
    <section v-if="view?.open" class="draw-export geo-tool geo-tool--side" :class="{ 'is-embedded': embedded }" role="dialog" aria-labelledby="measure-title" @keydown.esc.stop="act('closeMeasure')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">straighten</span>
        <strong id="measure-title">{{ t('Measure') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('closeMeasure')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <div class="draw-export-formats" role="radiogroup" :aria-label="t('Measure')">
          <label><input type="radio" name="measure-mode" value="line" :checked="view.mode === 'line'" @change="act('setMeasureMode', 'line')" /> {{ t('Distance') }}</label>
          <label><input type="radio" name="measure-mode" value="polygon" :checked="view.mode === 'polygon'" @change="act('setMeasureMode', 'polygon')" /> {{ t('Area') }}</label>
        </div>
        <dl v-if="view.rows.length" class="geo-tool-summary geo-tool-summary--hints">
          <template v-for="(row, index) in view.rows" :key="index">
            <dt>{{ row.label }}<small v-if="row.hint">{{ row.hint }}</small></dt>
            <dd translate="no">{{ row.value }}</dd>
          </template>
        </dl>
        <p class="draw-export-note">{{ view.note }}</p>
      </div>
      <footer class="draw-export-foot">
        <button type="button" @click="act('closeMeasure')">{{ t('Close') }}</button>
        <button type="button" class="is-primary" @click="act('restartMeasure')">{{ view.measuring ? t('Restart') : t('Measure again') }}</button>
      </footer>
    </section>
  </Teleport>
</template>
