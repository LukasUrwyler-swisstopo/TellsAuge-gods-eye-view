<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import ToolFormPanel from './ToolFormPanel.vue';

// Daten ▸ Exportieren (geoprocessing/assetExport.js): die Layer aus dem
// Contents Pane wählen und mit gemeinsamen Einstellungen exportieren.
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
        <strong id="asset-export-title">{{ t('Export layers') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('closeAssetExport')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <p class="draw-export-note">{{ t('Layers from the contents pane: your own layers, and the flights shown in the map view of the layers switched on.') }}</p>
        <p v-if="view.loading" class="draw-export-status is-info" role="status">{{ t('Reading layers …') }}</p>
        <div v-if="view.layers.length" class="geo-tool-tree asset-export-layers">
          <label v-for="item in view.layers" :key="item.id" class="geo-tool-check">
            <input type="checkbox" :checked="item.checked" :disabled="view.busy" @change="act('setAssetExport', { toggle: item.id })" />
            <span translate="no">{{ item.name }}</span>
            <small>{{ item.info }}{{ item.visible ? '' : ` · ${t('hidden')}` }}</small>
            <span v-if="item.progress !== null" class="geo-tool-mini-progress"><span :style="{ width: `${Math.round((item.progress ?? 0) * 100)}%` }"></span></span>
          </label>
        </div>
        <div v-if="view.layers.length > 1" class="geo-tool-chips">
          <button type="button" :disabled="view.busy" @click="act('setAssetExport', { all: view.count === 0 })">{{ view.count ? t('Select none') : t('Select all') }}</button>
        </div>
        <h4 v-if="view.fields.length" class="tool-window-heading">{{ t('Settings') }}</h4>
        <ToolFormPanel :source="{ open: true, busy: view.busy, fields: view.fields }" :on-field="(field, value) => act('setAssetExport', { field, value })" embedded />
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
        <button v-if="view.hasFiles" type="button" :disabled="view.busy" :title="t('GDAL/PDAL commands that read only the map view (OSGeo4W shell)')" @click="act('showClipCommands')">{{ t('Map view only (GDAL/PDAL)') }}</button>
        <button type="button" class="is-primary" :disabled="!view.count || view.busy" @click="act('downloadAssets')">{{ t('Export {count} layers', { count: view.count }) }}</button>
      </footer>
    </section>
  </Teleport>
</template>
