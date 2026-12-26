<script setup>
import { computed, ref } from 'vue';
import { formatDate, formatNumber, t } from '../../../i18n/index.js';

// Register "Einzelphoto - EBO/EBN" (stacMonitor/stacMonitorTool.js): ein im
// STAC-Monitor gewähltes Foto (JPG), ohne Georeferenz – das STAC-Item hat nur
// einen Punkt, keinen Bildausschnitt. Eingepasst oder in Originalgrösse.
const props = defineProps({
  photo: { type: Object, required: true },
  title: { type: String, default: '' },
});
const actual = ref(false);
const status = ref('loading');

const UTC_DATE_TIME = Object.freeze({ dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' });
const taken = computed(() => {
  const ms = Date.parse(props.photo.time);
  return Number.isFinite(ms) ? `${formatDate(ms, UTC_DATE_TIME)} UTC` : '';
});
const kindText = computed(() =>
  props.photo.kind === 'EBO' ? t('oblique single image') : props.photo.kind === 'EBN' ? t('nadir single image') : '',
);
const where = computed(() => {
  const point = props.photo.point;
  if (!point) return '';
  if (Number.isFinite(point.east))
    return `E ${formatNumber(Math.round(point.east))} / N ${formatNumber(Math.round(point.north))} (LV95, EPSG:2056)`;
  return `${point.lat.toFixed(5)}° N / ${point.lon.toFixed(5)}° E (WGS 84, EPSG:4326)`;
});

function openOriginal() {
  window.open(props.photo.href, '_blank', 'noopener');
}
</script>

<template>
  <article class="gev-photo-doc" :aria-label="title">
    <header class="gev-profile-head">
      <div>
        <h2>{{ title }}<template v-if="photo.area"> · <span translate="no">{{ photo.area }}</span></template></h2>
        <p translate="no">{{ photo.fileName }}<template v-if="taken"> · {{ taken }}</template><template v-if="kindText"> · {{ kindText }}</template></p>
        <p v-if="photo.camera || photo.comment">{{ [photo.camera, photo.comment].filter(Boolean).join(' · ') }}</p>
        <p v-if="where">{{ t('Point in the STAC item: {position} · the photo has no georeference', { position: where }) }}</p>
      </div>
      <div class="gev-profile-actions">
        <button type="button" :aria-pressed="String(actual)" @click="actual = !actual">
          <span class="material-symbols-outlined" aria-hidden="true">{{ actual ? 'close_fullscreen' : 'open_in_full' }}</span>{{ actual ? t('Fit to window') : t('Actual size') }}
        </button>
        <button type="button" :title="photo.href" @click="openOriginal">
          <span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>{{ t('Open original') }}
        </button>
      </div>
    </header>
    <p v-if="status === 'loading'" class="gev-profile-status" role="status">{{ t('Loading the photo …') }}</p>
    <p v-else-if="status === 'error'" class="gev-profile-status is-error" role="status">{{ t('The photo could not be loaded.') }}</p>
    <div class="gev-photo-frame" :class="{ 'is-actual': actual }">
      <img :src="photo.href" :alt="photo.fileName" decoding="async" @load="status = 'ready'" @error="status = 'error'" />
    </div>
  </article>
</template>
