<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Geoverarbeitung ▸ DSM-Differenz (geoprocessing/dsmDiffTool.js): DSM-1 und
// DSM-2 wählen, DSM-1 minus DSM-2 rechnen; das Ergebnis erscheint als
// temporärer Layer "DSM-DIFF" und lässt sich als COG oder TIFF + TFW
// speichern.
const display = useDisplayStore();
const { dsmDiff: view } = storeToRefs(display);
const act = (name, ...args) => display.act(name, ...args);
</script>

<template>
  <Teleport to="body">
    <section v-if="view?.open" class="draw-export geo-tool" role="dialog" aria-labelledby="dsm-diff-title" @keydown.esc.stop="act('closeDsmDiff')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">difference</span>
        <strong id="dsm-diff-title">{{ t('DSM difference') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('closeDsmDiff')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <p class="draw-export-note">{{ t('DSM-DIFF = DSM-1 minus DSM-2 (heights in LN02). Positive: DSM-1 higher, negative: lower. All DSM-Rasters of GLAMOS and Rapid Mapping of all years with data in the map view are offered, whether or not their layers are on.') }}</p>
        <p v-if="view.loading" class="draw-export-status is-info" role="status">{{ t('Reading flight index …') }}</p>
        <label class="draw-export-field">
          <span>DSM-1</span>
          <select :value="view.aId ?? ''" :disabled="view.stage === 'busy' || !view.assets.length" @change="act('setDsmDiff', { aId: $event.target.value })">
            <option v-for="asset in view.assets" :key="asset.id" :value="asset.id" translate="no">{{ asset.label }}</option>
          </select>
        </label>
        <label class="draw-export-field">
          <span>DSM-2</span>
          <select :value="view.bId ?? ''" :disabled="view.stage === 'busy' || !view.assets.length" @change="act('setDsmDiff', { bId: $event.target.value })">
            <option v-for="asset in view.assets" :key="asset.id" :value="asset.id" translate="no">{{ asset.label }}</option>
          </select>
        </label>
        <p v-if="view.aId && view.aId === view.bId" class="draw-export-status is-warn">{{ t('Choose two different DSM-Rasters.') }}</p>
        <label class="draw-export-field">
          <span>{{ t('Cell size') }}</span>
          <select :value="view.resolution" :disabled="view.stage === 'busy'" @change="act('setDsmDiff', { resolution: $event.target.value })">
            <option v-for="option in view.resolutions" :key="option.id" :value="option.id" :disabled="option.disabled" translate="no">{{ option.label }}</option>
          </select>
        </label>
        <label class="geo-tool-check">
          <input type="checkbox" :checked="view.clip" :disabled="view.stage === 'busy'" @change="act('setDsmDiff', { clip: $event.target.checked })" />
          {{ t('Only the current map view (otherwise the whole overlap)') }}
        </label>
        <!-- Gebietsgrösse (folgt der Karte) und warum eine Zellgrösse nicht geht. -->
        <p v-if="view.areaText" class="draw-export-note" translate="no">{{ view.areaText }}</p>
        <p v-if="view.limitHint && view.stage !== 'busy'" class="draw-export-status is-warn" role="status">{{ view.limitHint }}</p>
        <div v-if="view.stage === 'busy'" class="geo-tool-progress" role="progressbar" :aria-valuenow="Math.round(view.progress * 100)" aria-valuemin="0" aria-valuemax="100">
          <span :style="{ width: `${Math.round(view.progress * 100)}%` }"></span>
        </div>
        <p v-if="view.message" class="draw-export-status" :class="`is-${view.messageKind}`" role="status">{{ view.message }}</p>
        <dl v-if="view.stage === 'result' && view.summary" class="geo-tool-summary">
          <template v-for="row in view.summary" :key="row.label">
            <dt>{{ row.label }}</dt>
            <dd translate="no">{{ row.value }}</dd>
          </template>
        </dl>
        <fieldset v-if="view.stage === 'result'">
          <legend>{{ t('Export DSM-DIFF') }}</legend>
          <div class="draw-export-formats" role="radiogroup" :aria-label="t('Format')">
            <label><input type="radio" name="dsm-diff-format" value="cog" :checked="view.exportFormat === 'cog'" @change="act('setDsmDiff', { exportFormat: 'cog' })" /> COG (Cloud Optimized GeoTIFF)</label>
            <label><input type="radio" name="dsm-diff-format" value="tiff" :checked="view.exportFormat === 'tiff'" @change="act('setDsmDiff', { exportFormat: 'tiff' })" /> TIFF + TFW</label>
          </div>
          <label class="draw-export-field">
            <span>{{ t('File name') }}</span>
            <input type="text" :value="view.exportName" spellcheck="false" @input="act('setDsmDiff', { exportName: $event.target.value })" />
          </label>
          <div class="draw-export-field">
            <span>{{ t('Folder') }}</span>
            <div v-if="view.canPickFolder" class="draw-export-folder">
              <button type="button" @click="act('chooseDsmDiffFolder')">
                <span class="material-symbols-outlined" aria-hidden="true">folder_open</span>{{ t('Choose folder…') }}
              </button>
              <span :class="{ 'is-empty': !view.folder }" :title="view.folder || ''">{{ view.folder || t('No folder chosen') }}</span>
            </div>
            <p v-else class="draw-export-note">{{ t('This browser cannot choose a folder: the file is downloaded.') }}</p>
          </div>
          <p class="draw-export-note">{{ t('Float32, CH1903+ / LV95 (EPSG:2056), NoData −9999, Deflate. The TFW world file places the TIFF in programs that do not read GeoTIFF keys.') }}</p>
          <p v-if="view.exportStatus" class="draw-export-status" :class="`is-${view.exportStatusKind}`" role="status">{{ view.exportStatus }}</p>
        </fieldset>
      </div>
      <footer class="draw-export-foot">
        <button type="button" @click="act('closeDsmDiff')">{{ t('Close') }}</button>
        <button v-if="view.stage === 'busy'" type="button" @click="act('cancelDsmDiff')">{{ t('Cancel') }}</button>
        <button v-if="view.stage === 'result'" type="button" @click="act('exportDsmDiff')">
          <span class="material-symbols-outlined" aria-hidden="true">download</span>{{ t('Save') }}
        </button>
        <button type="button" class="is-primary" :disabled="!view.canCompute" @click="act('computeDsmDiff')">{{ view.stage === 'result' ? t('Calculate again') : t('Calculate') }}</button>
      </footer>
    </section>
  </Teleport>
</template>
