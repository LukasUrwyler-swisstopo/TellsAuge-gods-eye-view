<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Pop-up "Zonenstatistik" (gisTools/zonalReport.js): Kurzfassung, Kennzahlen
// als Karten und Histogramm; PDF über das Pop-up "Export-Eigenschaften".
const display = useDisplayStore();
const { gisTools } = storeToRefs(display);
const report = computed(() => gisTools.value?.['zonal-stats']?.report ?? null);
const act = (id) => display.act('gisToolAction', 'zonal-stats', id);
</script>

<template>
  <Teleport to="body">
    <section v-if="report" class="draw-export zonal-report" role="dialog" aria-labelledby="zonal-report-title" @keydown.esc.stop="act('reportClose')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">query_stats</span>
        <strong id="zonal-report-title">{{ report.title }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('reportClose')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <p class="zonal-report-meta">{{ report.meta }}</p>
        <p class="zonal-report-summary">{{ report.summary }}</p>
        <div class="zonal-report-cards">
          <div v-for="card in report.cards" :key="card.label" class="zonal-report-card" :class="[card.tone && `is-${card.tone}`, { 'is-strong': card.strong }]">
            <span>{{ card.label }}</span>
            <strong>{{ card.value }}</strong>
          </div>
        </div>
        <h3 class="zonal-report-heading">{{ t('Histogram of the values in the area') }}</h3>
        <!-- eslint-disable-next-line vue/no-v-html -- eigenes SVG, Texte maskiert (zonalReport.js) -->
        <div class="zonal-report-chart" v-html="report.svg"></div>
        <!-- Lage der Fläche: Landeskarte (WMS swisstopo) und die Fläche, Marken in LV95. -->
        <template v-if="report.map">
          <h3 class="zonal-report-heading">{{ t('Location of the area') }}</h3>
          <figure class="zonal-report-map">
            <div class="zonal-report-map-frame" :style="{ aspectRatio: `${report.map.width} / ${report.map.height}` }">
              <img :src="report.map.src" alt="" />
              <svg :viewBox="`0 0 ${report.map.width} ${report.map.height}`" aria-hidden="true">
                <polygon class="zonal-report-map-halo" :points="report.map.points" />
                <polygon class="zonal-report-map-area" :points="report.map.points" />
                <g class="zonal-report-map-ticks">
                  <text v-for="tick in report.map.ticksE" :key="`e${tick.label}`" :x="tick.px" :y="report.map.height - 4" text-anchor="middle">{{ tick.label }}</text>
                  <text v-for="tick in report.map.ticksN" :key="`n${tick.label}`" x="4" :y="tick.px + 3">{{ tick.label }}</text>
                </g>
                <g class="zonal-report-map-scale" :transform="`translate(${report.map.width - report.map.scaleBar.px - 12} 14)`">
                  <rect :width="report.map.scaleBar.px" height="3" />
                  <text :x="report.map.scaleBar.px / 2" y="-3" text-anchor="middle">{{ report.map.scaleBar.label }}</text>
                </g>
              </svg>
            </div>
            <figcaption>{{ report.map.caption }} · {{ t('Centre of the area') }} {{ report.map.centre }} · CH1903+ / LV95</figcaption>
          </figure>
        </template>
        <div class="tool-pane-actions tool-pane-actions--end">
          <button type="button" @click="act('reportClose')">{{ t('Close') }}</button>
          <button type="button" @click="act('copy')"><span class="material-symbols-outlined" aria-hidden="true">content_copy</span>{{ t('Copy as CSV') }}</button>
          <button type="button" class="is-primary" @click="act('reportPdf')"><span class="material-symbols-outlined" aria-hidden="true">picture_as_pdf</span>{{ t('Export as PDF') }}</button>
        </div>
      </div>
    </section>
  </Teleport>
</template>
