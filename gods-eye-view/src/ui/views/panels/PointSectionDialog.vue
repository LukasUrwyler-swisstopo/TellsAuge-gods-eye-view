<script setup>
import { storeToRefs } from 'pinia';
import { computed, ref } from 'vue';
import { formatNumber, t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Pop-up "Querprofil" (gisTools/pointCloudSection.js): der Schnitt gross, mit
// Distanz und Höhe unter dem Mauszeiger; Export als PNG und CSV.
const display = useDisplayStore();
const { gisTools } = storeToRefs(display);
const report = computed(() => gisTools.value?.['pc-section']?.report ?? null);
const act = (id) => display.act('gisToolAction', 'pc-section', id);
const setField = (id, value) => display.act('gisToolField', 'pc-section', id, value);
const pointer = ref('');
const metres = (value) => formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function onMove(event) {
  const box = event.currentTarget.getBoundingClientRect();
  const p = report.value.plot;
  const x = ((event.clientX - box.left) / box.width) * p.width;
  const y = ((event.clientY - box.top) / box.height) * p.height;
  const inside = x >= p.left && x <= p.right && y >= p.top && y <= p.bottom;
  pointer.value = inside
    ? t('Distance {distance} m · height {height} m', {
        distance: metres(((x - p.left) / (p.right - p.left)) * p.length),
        height: metres(p.z1 - ((y - p.top) / (p.bottom - p.top)) * (p.z1 - p.z0)),
      })
    : '';
}
</script>

<template>
  <Teleport to="body">
    <section v-if="report" class="draw-export zonal-report point-section" role="dialog" aria-labelledby="point-section-title" @keydown.esc.stop="act('reportClose')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">ssid_chart</span>
        <strong id="point-section-title">{{ report.title }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('reportClose')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <p class="zonal-report-meta">{{ report.meta }}</p>
        <div class="point-section-bar">
          <label>{{ t('Colour by') }}
            <select :value="report.colorBy" @change="setField('colorBy', $event.target.value)">
              <option value="class">{{ t('Class') }}</option>
              <option value="height">{{ t('Height') }}</option>
            </select>
          </label>
          <label>{{ t('Vertical exaggeration') }}
            <select :value="report.exaggeration" @change="setField('exaggeration', $event.target.value)">
              <option value="auto">{{ t('Automatic') }}</option>
              <option value="1">1×</option>
              <option value="2">2×</option>
              <option value="5">5×</option>
            </select>
          </label>
          <span translate="no">{{ pointer || report.exaggerationText }}</span>
        </div>
        <!-- eslint-disable-next-line vue/no-v-html -- eigenes SVG, Texte maskiert (pointCloudSection.js) -->
        <div class="point-section-plot" @pointermove="onMove" @pointerleave="pointer = ''" v-html="report.svg"></div>
        <ul v-if="report.legend.length" class="point-section-legend">
          <li v-for="entry in report.legend" :key="entry.label"><i :style="{ background: entry.color }" aria-hidden="true"></i>{{ entry.label }}</li>
        </ul>
        <div class="tool-pane-actions tool-pane-actions--end">
          <button type="button" @click="act('reportClose')">{{ t('Close') }}</button>
          <button type="button" @click="act('csv')"><span class="material-symbols-outlined" aria-hidden="true">download</span>CSV</button>
          <button type="button" class="is-primary" @click="act('png')"><span class="material-symbols-outlined" aria-hidden="true">download</span>PNG</button>
        </div>
      </div>
    </section>
  </Teleport>
</template>
