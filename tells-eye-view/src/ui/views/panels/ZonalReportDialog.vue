<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Bericht eines Werkzeugs als Pop-up: Zonenstatistik (gisTools/zonalReport.js)
// und Hochwassersimulation (simulation/floodReport.js). Links Zusammenfassung,
// Methode, Tabellen und Diagramm (auch mehrere: `charts`, `tables`, Data Cube),
// rechts gross die Karten, die beim Scrollen stehen bleiben; PDF über das Pop-up "Export-Eigenschaften".
const props = defineProps({ tool: { type: String, default: 'zonal-stats' }, icon: { type: String, default: 'query_stats' } });
const display = useDisplayStore();
const { gisTools } = storeToRefs(display);
const report = computed(() => gisTools.value?.[props.tool]?.report ?? null);
// `maps`: mehrere Karten; sonst die eine des Berichts.
const maps = computed(() => report.value?.maps ?? (report.value?.map ? [{ map: report.value.map, diff: report.value.diff, caption: report.value.captions.map }] : []));
const act = (id) => display.act('gisToolAction', props.tool, id);
</script>

<template>
  <Teleport to="body">
    <section v-if="report" class="draw-export zonal-report" :class="{ 'has-map': maps.length }" role="dialog" :aria-labelledby="`${tool}-report-title`" @keydown.esc.stop="act('reportClose')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">{{ icon }}</span>
        <strong :id="`${tool}-report-title`">{{ report.title }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('reportClose')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <p class="zonal-report-meta">{{ report.meta }}</p>
        <div class="zonal-report-columns">
        <div class="zonal-report-stats">
          <h3 class="zonal-report-heading">{{ t('Summary') }}</h3>
          <p class="zonal-report-summary">{{ report.summary }}</p>
          <table class="zonal-report-table is-base">
            <caption>{{ report.captions.base }}</caption>
            <tbody>
              <tr v-for="row in report.base" :key="row.label"><th scope="row">{{ row.label }}</th><td translate="no">{{ row.value }}</td></tr>
            </tbody>
          </table>
          <h3 class="zonal-report-heading">{{ t('Method') }}</h3>
          <p class="zonal-report-method">{{ report.method.join(' ') }}</p>
          <p class="zonal-report-method is-source">{{ t('Source') }}: {{ report.source }}</p>
          <table class="zonal-report-table">
            <caption>{{ report.captions.figures }}</caption>
            <tbody v-for="group in report.figures" :key="group.title">
              <tr class="is-group"><th scope="rowgroup" colspan="2">{{ group.title }}</th></tr>
              <tr v-for="row in group.rows" :key="row.label" :class="{ 'is-strong': row.strong }"><th scope="row">{{ row.label }}</th><td>{{ row.value }}</td></tr>
            </tbody>
          </table>
          <figure v-for="entry in report.charts || []" :key="entry.caption" class="zonal-report-figure">
            <h4 class="zonal-report-title">{{ entry.caption }}</h4>
            <!-- eslint-disable-next-line vue/no-v-html -- eigenes SVG, Texte maskiert (dataCube/cubeCharts.js) -->
            <div class="zonal-report-chart" v-html="entry.svg"></div>
            <figcaption>{{ entry.note }}</figcaption>
          </figure>
          <table v-for="entry in report.tables || []" :key="entry.caption" class="zonal-report-table">
            <caption>{{ entry.caption }}</caption>
            <thead>
              <tr><th v-for="title in entry.head" :key="title" scope="col">{{ title }}</th></tr>
            </thead>
            <tbody>
              <tr v-for="cells in entry.rows" :key="cells[0]"><th scope="row">{{ cells[0] }}</th><td v-for="(cell, i) in cells.slice(1)" :key="i" translate="no">{{ cell }}</td></tr>
            </tbody>
          </table>
          <figure v-if="report.svg" class="zonal-report-figure">
            <h4 class="zonal-report-title">{{ report.captions.chart }}</h4>
            <!-- eslint-disable-next-line vue/no-v-html -- eigenes SVG, Texte maskiert (zonalReport.js) -->
            <div class="zonal-report-chart" v-html="report.svg"></div>
            <figcaption>{{ report.captions.histogram }}</figcaption>
          </figure>
          <table v-if="report.classes.length" class="zonal-report-table is-classes">
            <caption>{{ report.captions.classes }}</caption>
            <thead>
              <tr><th v-for="title in report.classHead" :key="title" scope="col">{{ title }}</th></tr>
            </thead>
            <tbody>
              <tr v-for="row in report.classes" :key="row.label"><th scope="row"><i :style="{ background: row.color }" aria-hidden="true"></i>{{ row.label }}</th><td>{{ row.share }}</td><td>{{ row.area }}</td><td>{{ row.volume }}</td></tr>
            </tbody>
          </table>
        </div>
        <div v-if="maps.length" class="zonal-report-location" :class="{ 'is-many': maps.length > 1 }">
          <!-- Lage des Polygons: Landeskarte (WMS swisstopo), Marken in LV95. -->
          <figure v-for="{ map, diff, caption } in maps" :key="caption" class="zonal-report-map">
            <h4 class="zonal-report-title">{{ caption }}</h4>
            <div class="zonal-report-map-frame" :class="{ 'has-diff': map.diff }" :style="{ '--map-aspect': map.width / map.height }">
              <img :src="map.src" alt="" />
              <svg :viewBox="`0 0 ${map.width} ${map.height}`" aria-hidden="true">
                <image v-if="map.diff" :href="map.diff.src" :opacity="map.diff.opacity" :x="map.diff.x" :y="map.diff.y" :width="map.diff.width" :height="map.diff.height" preserveAspectRatio="none" />
                <polygon class="zonal-report-map-halo" :points="map.points" />
                <polygon class="zonal-report-map-area" :points="map.points" />
                <g class="zonal-report-map-ticks">
                  <text v-for="tick in map.ticksE" :key="`e${tick.label}`" :x="tick.px" :y="map.height - 4" text-anchor="middle">{{ tick.label }}</text>
                  <text v-for="tick in map.ticksN" :key="`n${tick.label}`" x="4" :y="tick.px + 3">{{ tick.label }}</text>
                </g>
                <g class="zonal-report-map-scale" :transform="`translate(${map.width - map.scaleBar.px - 12} 14)`">
                  <rect :width="map.scaleBar.px" height="3" />
                  <text :x="map.scaleBar.px / 2" y="-3" text-anchor="middle">{{ map.scaleBar.label }}</text>
                </g>
                <g v-if="map.legend" class="zonal-report-map-legend" transform="translate(8 8)">
                  <rect class="is-box" :width="map.legend.width" height="24" rx="2" />
                  <rect class="is-sample" x="9" y="7" width="20" height="10" />
                  <text x="37" y="16.5" translate="no">{{ map.legend.name }}</text>
                </g>
              </svg>
            </div>
            <div v-if="diff?.legend.cells.length" class="zonal-report-legend" role="img" :aria-label="diff.note">
              <span v-for="cell in diff.legend.cells" :key="cell.label" :style="{ background: cell.color }" :title="cell.label"></span>
              <small v-for="(label, i) in diff.legend.breaks" :key="label" :style="{ left: `${((i + 1) / diff.legend.cells.length) * 100}%` }" translate="no">{{ label }}</small>
            </div>
            <p v-if="diff" class="zonal-report-meta">{{ diff.note }}</p>
            <figcaption>{{ map.caption }} · {{ t('Centre of the area') }} {{ map.centre }} · CH1903+ / LV95</figcaption>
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
