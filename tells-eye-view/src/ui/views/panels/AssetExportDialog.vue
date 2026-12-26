<script setup>
import { storeToRefs } from 'pinia';
import { formatNumber, t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Analyse ▸ Exportieren (geoprocessing/assetExport.js): Assets der
// Befliegungen im Kartenausschnitt wählen; ganz herunterladen oder nur den
// Ausschnitt per GDAL/PDAL.
const display = useDisplayStore();
const { assetExport: view } = storeToRefs(display);
const act = (name, ...args) => display.act(name, ...args);

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* ohne Zwischenablage: das Feld lässt sich markieren */
  }
}
</script>

<template>
  <Teleport to="body">
    <section v-if="view?.open" class="draw-export geo-tool geo-tool--wide" role="dialog" aria-labelledby="asset-export-title" @keydown.esc.stop="act('closeAssetExport')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">download</span>
        <strong id="asset-export-title">{{ t('Export assets') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('closeAssetExport')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <p class="draw-export-note">{{ t('All assets of the swisstopo special flights (all years) whose extent touches the map view.') }}<span v-if="view.bbox" translate="no"> LV95: E {{ formatNumber(Math.round(view.bbox[0])) }}–{{ formatNumber(Math.round(view.bbox[2])) }}, N {{ formatNumber(Math.round(view.bbox[1])) }}–{{ formatNumber(Math.round(view.bbox[3])) }}</span></p>
        <p v-if="view.loading" class="draw-export-status is-info" role="status">{{ t('Reading flight index …') }}</p>
        <div v-if="view.products.length" class="geo-tool-chips">
          <button v-for="product in view.products" :key="product.key" type="button" :class="{ active: product.checked }" :aria-pressed="String(product.checked)" :disabled="view.busy" @click="act('setAssetExport', { product: product.key })">{{ product.label }}</button>
          <button type="button" :disabled="view.busy" @click="act('setAssetExport', { all: view.count === 0 })">{{ view.count ? t('Select none') : t('Select all') }}</button>
        </div>
        <div class="geo-tool-tree">
          <!-- Temporäre Layer zuoberst (auch ausgeschaltet, sofern im Ausschnitt). -->
          <div v-if="view.temps?.length" class="geo-tool-flight geo-tool-flight--temp">
            <strong>{{ t('Temporary layers') }}</strong>
            <label v-for="item in view.temps" :key="item.id" class="geo-tool-check">
              <input type="checkbox" :checked="item.checked" :disabled="view.busy" @change="act('setAssetExport', { toggle: item.id })" />
              <span translate="no">{{ item.title }} · {{ item.label }}</span>
              <small translate="no">{{ item.file }}</small>
              <span v-if="item.progress !== null" class="geo-tool-mini-progress"><span :style="{ width: `${Math.round((item.progress ?? 0) * 100)}%` }"></span></span>
            </label>
          </div>
          <div v-for="flight in view.flights" :key="flight.flightId" class="geo-tool-flight">
            <strong translate="no">{{ flight.title }}<span v-if="flight.area"> · {{ flight.area }}</span></strong>
            <label v-for="asset in flight.assets" :key="asset.id" class="geo-tool-check">
              <input type="checkbox" :checked="asset.checked" :disabled="view.busy" @change="act('setAssetExport', { toggle: asset.id })" />
              <span>{{ asset.label }}</span>
              <small translate="no">{{ asset.file }}</small>
              <span v-if="asset.progress !== null" class="geo-tool-mini-progress"><span :style="{ width: `${Math.round((asset.progress ?? 0) * 100)}%` }"></span></span>
            </label>
          </div>
        </div>
        <div class="draw-export-field">
          <span>{{ t('Folder') }}</span>
          <div v-if="view.canPickFolder" class="draw-export-folder">
            <button type="button" :disabled="view.busy" @click="act('chooseAssetExportFolder')">
              <span class="material-symbols-outlined" aria-hidden="true">folder_open</span>{{ t('Choose folder…') }}
            </button>
            <span :class="{ 'is-empty': !view.folder }" :title="view.folder || ''">{{ view.folder || t('No folder chosen') }}</span>
          </div>
          <p v-else class="draw-export-note">{{ t('This browser cannot choose a folder: the file is downloaded.') }}</p>
        </div>
        <template v-if="view.commands">
          <textarea class="geo-tool-commands" readonly spellcheck="false" :value="view.commands" translate="no"></textarea>
          <div class="draw-export-folder">
            <button type="button" @click="copy(view.commands)"><span class="material-symbols-outlined" aria-hidden="true">content_copy</span>{{ t('Copy') }}</button>
            <button type="button" @click="act('saveClipCommands')"><span class="material-symbols-outlined" aria-hidden="true">download</span>{{ t('Save as .bat') }}</button>
          </div>
        </template>
        <p v-if="view.message" class="draw-export-status" :class="`is-${view.messageKind}`" role="status">{{ view.message }}</p>
      </div>
      <footer class="draw-export-foot">
        <button type="button" @click="act('closeAssetExport')">{{ t('Close') }}</button>
        <button v-if="view.busy" type="button" @click="act('cancelAssetExport')">{{ t('Cancel') }}</button>
        <button type="button" :disabled="!view.count || view.busy" :title="t('GDAL/PDAL commands that read only the map view (OSGeo4W shell)')" @click="act('showClipCommands')">{{ t('Map view only (GDAL/PDAL)') }}</button>
        <button type="button" class="is-primary" :disabled="!view.count || view.busy" @click="act('downloadAssets')">{{ t('Download {count} files', { count: view.count }) }}</button>
      </footer>
    </section>
  </Teleport>
</template>
