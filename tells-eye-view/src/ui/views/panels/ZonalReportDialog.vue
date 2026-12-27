<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Pop-up "Zonenstatistik" (gisTools/zonalReport.js): Kurzfassung, Kennzahlen
// als Karten und Histogramm links, rechts gross die Karte der Fläche (mit
// DSM-DIFF, wenn gewählt); PDF über das Pop-up "Export-Eigenschaften".
const display = useDisplayStore();
const { gisTools } = storeToRefs(display);
const report = computed(() => gisTools.value?.['zonal-stats']?.report ?? null);
const act = (id) => display.act('gisToolAction', 'zonal-stats', id);
</script>

<template>
  <Teleport to="body">
    <section v-if="report" class="draw-export zonal-report" :class="{ 'has-map': report.map }" role="dialog" aria-labelledby="zonal-report-title" @keydown.esc.stop="act('reportClose')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">query_stats</span>
        <strong id="zonal-report-title">{{ report.title }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('reportClose')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <p class="zonal-report-meta">{{ report.meta }}</p>
        <div class="zonal-report-columns">
        <div class="zonal-report-stats">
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
        </div>
        <!-- Lage der Fläche: Landeskarte (WMS swisstopo) und die Fläche, Marken in LV95. -->
        <div v-if="report.map" class="zonal-report-location">
          <h3 class="zonal-report-heading">{{ report.map.diff ? t('DSM-DIFF in the area') : t('Location of the area') }}</h3>
          <figure class="zonal-report-map">
            <div class="zonal-report-map-frame" :class="{ 'has-diff': report.map.diff }" :style="{ '--map-aspect': report.map.width / report.map.height }">
              <img :src="report.map.src" alt="" />
              <svg :viewBox="`0 0 ${report.map.width} ${report.map.height}`" aria-hidden="true">
                <image v-if="report.map.diff" :href="report.map.diff.src" :opacity="report.map.diff.opacity" :x="report.map.diff.x" :y="report.map.diff.y" :width="report.map.diff.width" :height="report.map.diff.height" preserveAspectRatio="none" />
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
                <g v-if="report.map.legend" class="zonal-report-map-legend" transform="translate(8 8)">
                  <rect class="is-box" :width="report.map.legend.width" height="24" rx="2" />
                  <rect class="is-sample" x="9" y="7" width="20" height="10" />
                  <text x="37" y="16.5" translate="no">{{ report.map.legend.name }}</text>
                </g>
              </svg>
            </div>
            <div v-if="report.diff" class="zonal-report-legend" role="img" :aria-label="report.diff.note">
              <span v-for="cell in report.diff.legend.cells" :key="cell.label" :style="{ background: cell.color }" :title="cell.label"></span>
              <small v-for="(label, i) in report.diff.legend.breaks" :key="label" :style="{ left: `${((i + 1) / report.diff.legend.cells.length) * 100}%` }" translate="no">{{ label }}</small>
            </div>
            <p v-if="report.diff" class="zonal-report-meta">{{ report.diff.note }}</p>
            <figcaption>{{ report.map.caption }} · {{ t('Centre of the area') }} {{ report.map.centre }} · CH1903+ / LV95</figcaption>
          </figure>
        </div>
        </div>
        <div class="tool-pane-actions tool-pane-actions--end">
          <button type="button" @click="act('reportClose')">{{ t('Close') }}</button>
          <button type="button" @click="act('copy')"><span class="material-symbols-outlined" aria-hidden="true">content_copy</span>{{ t('Copy as CSV') }}</button>
          <button type="button" class="is-primary" @click="act('reportPdf')"><span class="material-symbols-outlined" aria-hidden="true">picture_as_pdf</span>{{ t('Export as PDF') }}</button>
        </div>
      </div>
    </section>
  </Teleport>
</template>
