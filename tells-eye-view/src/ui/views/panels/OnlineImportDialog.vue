<script setup>
import { storeToRefs } from 'pinia';
import { computed, nextTick, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Daten ▸ Import ▸ Online (import/onlineImport.js): Adresse (Href) eines COG
// oder einer COPC-Punktwolke eingeben und importieren. Fehler (Adresse,
// CORS, Koordinatensystem) stehen unter den Feldern.
const display = useDisplayStore();
const { onlineImport: view } = storeToRefs(display);
const act = (name, ...args) => display.act(name, ...args);
const urlField = ref(null);
const kindLabel = computed(() =>
  view.value?.kind === 'cog'
    ? t('GeoTIFF: image or height raster')
    : view.value?.kind === 'copc'
      ? t('COPC: point cloud')
      : '',
);
// Beim Öffnen gleich in das Adressfeld.
watch(
  () => view.value?.open,
  async (open) => {
    if (!open) return;
    await nextTick();
    urlField.value?.focus();
  },
);
</script>

<template>
  <Teleport to="body">
    <section v-if="view?.open" class="draw-export online-import" role="dialog" aria-labelledby="online-import-title" @keydown.esc.stop="act('closeOnlineImport')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">link</span>
        <strong id="online-import-title">{{ t('Import online data') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('closeOnlineImport')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <form class="draw-export-body" @submit.prevent="act('runOnlineImport')">
        <label class="draw-export-field">
          <span>{{ t('Address (href)') }}</span>
          <input ref="urlField" type="url" spellcheck="false" autocomplete="off" placeholder="https://…/file.tif · …/file.copc.laz" :value="view.url" :aria-invalid="view.error ? 'true' : null" @input="act('setOnlineImport', { url: $event.target.value })" />
        </label>
        <p class="draw-export-note">{{ kindLabel || t('A GeoTIFF (.tif; COG or plain, also with a world file .tfw next to it) or a COPC point cloud (.copc.laz), in any projected coordinate system with an EPSG code; the server must allow access (CORS).') }}</p>
        <label class="draw-export-field">
          <span>{{ t('Name') }} <small>[{{ t('optional') }}]</small></span>
          <input type="text" spellcheck="false" autocomplete="off" :value="view.name" @input="act('setOnlineImport', { name: $event.target.value })" />
        </label>
        <p v-if="view.error" class="draw-export-status is-error" role="alert">{{ view.error }}</p>
        <footer class="draw-export-foot">
          <button type="button" @click="act('closeOnlineImport')">{{ t('Cancel') }}</button>
          <button type="submit" class="is-primary" :disabled="view.busy || !view.url">{{ view.busy ? t('Reading the file …') : t('Import') }}</button>
        </footer>
      </form>
    </section>
  </Teleport>
</template>
