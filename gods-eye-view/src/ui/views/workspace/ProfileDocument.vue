<script setup>
import { computed, ref } from 'vue';
import { formatNumber, t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Register "Höhenprofil - NAME": Grafik, Übersichtskarte (LK25, bei langen
// Linien die Landeskarte im passenden Massstab) neben den Kennwerten je
// Quelle und Export. Das PDF (A4 quer) entsteht direkt im Browser
// (geoprocessing/profilePdf.js), auf Wunsch mit derselben Übersichtskarte.
const props = defineProps({ profile: { type: Object, required: true } });
const display = useDisplayStore();
const withMap = ref(true);

// Übersichtskarte aus profileTool.js; schlägt das WMS-Bild fehl, bleibt die
// Linie auf leerem Grund mit Hinweis stehen. Fehler je Bild-URL merken, weil
// die Komponente beim Wechsel zwischen Profil-Registern weiterlebt.
const overview = computed(() => props.profile.overview || null);
const failedSrc = ref('');
const mapFailed = computed(() => Boolean(overview.value) && failedSrc.value === overview.value.src);
const fail = () => {
  failedSrc.value = overview.value?.src || '';
};

// Farbmarke als kurzer Strich wie die Kurve, ab der 7. Oberfläche gestrichelt.
const swatch = (row) => ({
  background: row.dash ? `repeating-linear-gradient(90deg, ${row.color} 0 5px, transparent 5px 8px)` : row.color,
});

const coord = (point) =>
  point ? `E ${formatNumber(Math.round(point.east))} / N ${formatNumber(Math.round(point.north))}` : '–';
</script>

<template>
  <article class="gev-profile-doc ui-scroll" :aria-label="`${t('Elevation profile')} - ${profile.name}`">
    <header class="gev-profile-head">
      <div>
        <h2>{{ t('Elevation profile') }} – {{ profile.name }}</h2>
        <p translate="no">
          {{ t('Length') }} {{ formatNumber(Math.round(profile.length)) }} m · A: {{ coord(profile.a) }} · B: {{ coord(profile.b) }} · {{ profile.crs }}
        </p>
      </div>
      <div class="gev-profile-actions">
        <label v-if="overview" class="gev-profile-option" :title="t('Adds an overview map (national map, LV95) with the profile line next to the table.')">
          <input v-model="withMap" type="checkbox" :disabled="profile.busy" />{{ t('Map with profile line') }}
        </label>
        <button type="button" class="is-primary" :disabled="profile.busy" :title="t('Creates the PDF (A4 landscape) directly, without the print dialog')" @click="display.act('exportProfilePdf', profile.id, { map: withMap })">
          <span class="material-symbols-outlined" aria-hidden="true">picture_as_pdf</span>{{ t('Save as PDF') }}
        </button>
        <button type="button" :disabled="profile.busy" :title="t('Distances and heights per source, semicolon-separated')" @click="display.act('exportProfileCsv', profile.id)">
          <span class="material-symbols-outlined" aria-hidden="true">table</span>CSV
        </button>
        <button type="button" @click="display.act('flyToProfile', profile.id)">
          <span class="material-symbols-outlined" aria-hidden="true">map</span>{{ t('Show line on the map') }}
        </button>
      </div>
    </header>
    <p v-if="profile.exportStatus" class="gev-profile-status" :class="`is-${profile.exportKind}`" role="status">{{ profile.exportStatus }}</p>
    <!-- eslint-disable-next-line vue/no-v-html -- SVG aus profile.js, alle Texte maskiert -->
    <figure class="gev-profile-figure" v-html="profile.svg"></figure>
    <div class="gev-profile-overview">
      <figure v-if="overview" class="gev-profile-map" :style="{ aspectRatio: `${overview.width} / ${overview.height}` }">
        <img v-if="!mapFailed" :src="overview.src" :alt="t('Overview map with the profile line')" decoding="async" @error="fail" />
        <p v-else class="gev-profile-map-error">{{ t('Map not available ({detail}).', { detail: 'WMS swisstopo' }) }}</p>
        <svg :viewBox="`0 0 ${overview.width} ${overview.height}`" aria-hidden="true">
          <polyline class="is-halo" :points="overview.line" />
          <polyline class="is-line" :points="overview.line" />
          <g v-for="[label, point] in [['A', overview.a], ['B', overview.b]]" :key="label" class="gev-profile-map-end">
            <circle :cx="point[0]" :cy="point[1]" r="4" />
            <text :x="point[0] + 6" :y="point[1] - 6">{{ label }}</text>
          </g>
          <g class="gev-profile-map-scale" :transform="`translate(10 ${overview.height - 10})`">
            <path class="is-halo" :d="`M0 -5 V0 H${overview.scaleBar.px} V-5`" />
            <path :d="`M0 -5 V0 H${overview.scaleBar.px} V-5`" />
            <text :x="overview.scaleBar.px + 5" y="0" translate="no">{{ overview.scaleBar.label }}</text>
          </g>
        </svg>
        <figcaption>{{ overview.caption }}</figcaption>
      </figure>
      <div class="gev-profile-table-wrap">
        <table class="gev-profile-table">
          <thead>
            <tr>
              <th scope="col">{{ t('Source') }}</th>
              <th v-for="head in profile.heads" :key="head" scope="col">{{ head }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in profile.rows" :key="row.label">
              <th scope="row"><span class="gev-profile-swatch" :style="swatch(row)"></span>{{ row.label }}</th>
              <td v-for="(cell, index) in row.cells" :key="index" translate="no">{{ cell }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <p class="gev-profile-note">{{ profile.sourceNote }}</p>
  </article>
</template>
