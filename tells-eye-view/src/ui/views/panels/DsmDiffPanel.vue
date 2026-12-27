<script setup>
import { storeToRefs } from 'pinia';
import { computed, inject } from 'vue';
import { t } from '../../../i18n/index.js';
import CheckChoice from '../../kit/CheckChoice.vue';
import { useDisplayStore } from '../../stores/display.js';
import { useWorkspaceStore } from '../../stores/workspace.js';
import { activateTool } from '../../toolExclusivity.js';
import AssetPickButton from './AssetPickButton.vue';
import ToolFormPanel from './ToolFormPanel.vue';

// Bereich "Werkzeuge" ▸ DSM-Differenz (geoprocessing/dsmDiffTool.js): DSM-1
// und DSM-2 wählen, Zellgrösse, Name des Ergebnisses und Transparenz, dann
// DSM-1 minus DSM-2 rechnen. Jedes Ergebnis wird ein temporärer Layer; die
// Liste darunter (wie im Contents Pane) hat Auge, Transparenz, Hinfliegen und
// Papierkorb. Das zuletzt gerechnete lässt sich als COG oder TIFF speichern.
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const workspace = useWorkspaceStore();
const { dsmDiff } = storeToRefs(display);
const view = computed(() => (dsmDiff.value?.open ? dsmDiff.value : null));
const results = computed(() => dsmDiff.value?.results ?? []);
const busy = computed(() => view.value?.stage === 'busy');
const act = (name, ...args) => display.act(name, ...args);
// Nur im Pop-up (ToolWindow.vue): die erweiterten Einstellungen.
const inWindow = inject('toolWindow', false);
const changed = computed(() => (view.value?.advanced ?? []).filter((field) => field.changed).length);
const start = () => activateTool('dsm-diff', () => act('openDsmDiff'), { display, workspace });
</script>

<template>
  <div class="tool-pane" data-tool-pane="dsm-diff">
    <template v-if="view">
      <p class="tool-pane-note">{{ t('DSM-DIFF = DSM-1 minus DSM-2. Positive: DSM-1 higher, negative: lower. Offered are your imported and calculated elevation rasters (any coordinate system) and all DSM-Rasters of GLAMOS and Rapid Mapping of all years with data in the map view, whether or not their layers are on.') }}</p>
      <p v-if="view.loading" class="draw-export-status is-info" role="status">{{ t('Reading flight index …') }}</p>
      <AssetPickButton target="dsm-diff:aId" :disabled="busy" />
      <label class="draw-export-field">
        <span>DSM-1</span>
        <select :value="view.aId ?? ''" :disabled="busy || !view.assets.length" @change="act('setDsmDiff', { aId: $event.target.value })">
          <option v-for="asset in view.assets" :key="asset.id" :value="asset.id" translate="no">{{ asset.label }}</option>
        </select>
      </label>
      <AssetPickButton target="dsm-diff:bId" :disabled="busy" />
      <label class="draw-export-field">
        <span>DSM-2</span>
        <select :value="view.bId ?? ''" :disabled="busy || !view.assets.length" @change="act('setDsmDiff', { bId: $event.target.value })">
          <option v-for="asset in view.assets" :key="asset.id" :value="asset.id" translate="no">{{ asset.label }}</option>
        </select>
      </label>
      <p v-if="view.aId && view.aId === view.bId" class="draw-export-status is-warn">{{ t('Choose two different DSM-Rasters.') }}</p>
      <label class="draw-export-field">
        <span>{{ t('Cell size') }}</span>
        <select :value="view.resolution" :disabled="busy" @change="act('setDsmDiff', { resolution: $event.target.value })">
          <option v-for="option in view.resolutions" :key="option.id" :value="option.id" :disabled="option.disabled" translate="no">{{ option.label }}</option>
        </select>
      </label>
      <ToolFormPanel :source="{ open: true, busy, fields: [view.clipping] }" :on-field="(id, value) => act('setDsmDiff', { [id]: value })" embedded />
      <label class="geo-tool-check">
        <input type="checkbox" :checked="view.clip && !view.clipping.value" :disabled="busy || Boolean(view.clipping.value)" @change="act('setDsmDiff', { clip: $event.target.checked })" />
        {{ t('Only the current map view (otherwise the whole overlap)') }}
      </label>
      <p v-if="view.areaText" class="tool-pane-note" translate="no">{{ view.areaText }}</p>
      <p v-if="view.limitHint && !busy" class="draw-export-status is-warn" role="status">{{ view.limitHint }}</p>
      <label class="draw-export-field">
        <span>{{ t('Output name (temporary layer)') }}</span>
        <input type="text" :value="view.outputName" spellcheck="false" :disabled="busy" @input="act('setDsmDiff', { outputName: $event.target.value })" />
      </label>
      <label class="draw-export-field tool-pane-range">
        <span>{{ t('Transparency') }} <output translate="no">{{ view.transparency }} %</output></span>
        <input type="range" min="0" max="95" step="5" :value="view.transparency" :disabled="busy" @input="act('setDsmDiff', { transparency: Number($event.target.value) })" />
      </label>
      <ToolFormPanel v-if="inWindow" class="tool-window-more" :source="{ open: true, busy, fields: view.advanced }" :on-field="(id, value) => act('setDsmDiff', { [id]: value })" embedded />
      <p v-else-if="changed" class="draw-export-status is-warn">{{ t('{n} advanced settings are changed.', { n: changed }) }}</p>
      <div v-if="busy" class="geo-tool-progress" role="progressbar" :aria-valuenow="Math.round(view.progress * 100)" aria-valuemin="0" aria-valuemax="100">
        <span :style="{ width: `${Math.round(view.progress * 100)}%` }"></span>
      </div>
      <p v-if="view.message" class="draw-export-status" :class="`is-${view.messageKind}`" role="status">{{ view.message }}</p>
      <dl v-if="view.stage === 'result' && view.summary" class="geo-tool-summary">
        <template v-for="row in view.summary" :key="row.label">
          <dt>{{ row.label }}</dt>
          <dd translate="no">{{ row.value }}</dd>
        </template>
      </dl>
      <div class="tool-pane-actions tool-pane-actions--end">
        <button type="button" @click="act('closeDsmDiff')">{{ t('Close') }}</button>
        <button v-if="busy" type="button" @click="act('cancelDsmDiff')">{{ t('Cancel') }}</button>
        <button type="button" class="is-primary" :disabled="!view.canCompute" @click="act('computeDsmDiff')">{{ t('Calculate') }}</button>
      </div>
      <fieldset v-if="view.stage === 'result'">
        <legend>{{ t('Export DSM-DIFF') }}</legend>
        <CheckChoice :label="t('Format')" :options="[{ value: 'cog', label: 'COG' }, { value: 'tiff', label: 'TIFF + TFW' }]" :model-value="view.exportFormat" @update:model-value="act('setDsmDiff', { exportFormat: $event })" />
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
          <p v-else class="tool-pane-note">{{ t('This browser cannot choose a folder: the file is downloaded.') }}</p>
        </div>
        <p class="tool-pane-note">{{ t('Float32, NoData −9999, Deflate; LV95 (EPSG:2056), outside Switzerland UTM. The TFW world file places the TIFF in programs that do not read GeoTIFF keys.') }}</p>
        <p v-if="view.exportStatus" class="draw-export-status" :class="`is-${view.exportStatusKind}`" role="status">{{ view.exportStatus }}</p>
        <div class="tool-pane-actions tool-pane-actions--end">
          <button type="button" @click="act('exportDsmDiff')">
            <span class="material-symbols-outlined" aria-hidden="true">download</span>{{ t('Save') }}
          </button>
        </div>
      </fieldset>
    </template>
    <div v-else class="tool-pane-actions">
      <button type="button" class="is-primary" @click="start">
        <span class="material-symbols-outlined" aria-hidden="true">difference</span>{{ t('New DSM difference') }}
      </button>
    </div>

    <section class="tool-pane-list" :aria-label="t('Temporary layers')">
      <h4>{{ t('Temporary layers') }}</h4>
      <p v-if="!results.length" class="tool-pane-note is-empty">{{ t('None yet: each calculation adds one (also under Temporary layers in Data Layers).') }}</p>
      <ul v-else>
        <li v-for="entry in results" :key="entry.id" class="tool-pane-list-layer" :class="{ 'is-off': !entry.visible, active: view?.resultId === entry.id }">
          <div class="tool-pane-list-row">
            <button type="button" class="tool-pane-icon" :aria-pressed="String(entry.visible)" :aria-label="t('Show {name} on the map', { name: entry.name })" :title="t('Show {name} on the map', { name: entry.name })" @click="act('setDsmDiffResult', entry.id, { visible: !entry.visible })">
              <span class="material-symbols-outlined" aria-hidden="true">{{ entry.visible ? 'visibility' : 'visibility_off' }}</span>
            </button>
            <button type="button" class="tool-pane-list-name" :title="`${entry.summary} · ${t('Fly to the result')}`" @click="act('zoomDsmDiffResult', entry.id)">
              <span>{{ entry.name }}</span>
              <small translate="no">{{ entry.summary }}</small>
            </button>
            <button type="button" class="tool-pane-icon is-danger" :aria-label="t('Delete {name}', { name: entry.name })" :title="t('Delete {name}', { name: entry.name })" @click="act('removeDsmDiffResult', entry.id)">
              <span class="material-symbols-outlined" aria-hidden="true">delete</span>
            </button>
          </div>
          <label v-if="entry.visible" class="tool-pane-range tool-pane-range--inline">
            <span>{{ t('Transparency') }} <output translate="no">{{ entry.transparency }} %</output></span>
            <input type="range" min="0" max="95" step="5" :value="entry.transparency" :aria-label="`${entry.name} · ${t('Transparency')}`" @input="act('setDsmDiffResult', entry.id, { transparency: Number($event.target.value) })" />
          </label>
        </li>
      </ul>
    </section>
  </div>
</template>
