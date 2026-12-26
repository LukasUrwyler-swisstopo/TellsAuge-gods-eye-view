<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Werkzeuge ▸ Zeichnen ▸ Exportieren (export/drawExport.js): Formen, Format,
// Bezugssystem, Name und Ordner wählen und speichern.
const display = useDisplayStore();
const { drawExport: view } = storeToRefs(display);
const act = (name, ...args) => display.act(name, ...args);

const KIND_ICONS = { polygon: 'pentagon', line: 'timeline', point: 'location_on' };
const KIND_NAMES = computed(() => ({
  polygon: t('Polygon'),
  line: t('Line'),
  point: t('Pin'),
}));
</script>

<template>
  <Teleport to="body">
    <section v-if="view?.open" class="draw-export" role="dialog" aria-labelledby="draw-export-title" @keydown.esc.stop="act('closeDrawExport')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">download</span>
        <strong id="draw-export-title">{{ t('Export drawing') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('closeDrawExport')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <fieldset>
          <legend>{{ t('Shapes') }}</legend>
          <label v-for="shape in view.shapes" :key="shape.id" class="draw-export-shape">
            <input type="checkbox" :checked="shape.checked" :disabled="view.busy" @change="act('setDrawExport', { toggle: shape.id })" />
            <span class="material-symbols-outlined" aria-hidden="true">{{ KIND_ICONS[shape.kind] }}</span>
            <span class="draw-export-shape-name">{{ shape.name }}</span>
            <small>{{ KIND_NAMES[shape.kind] }}</small>
          </label>
        </fieldset>
        <fieldset>
          <legend>{{ t('Format') }}</legend>
          <div class="draw-export-formats" role="radiogroup" :aria-label="t('Format')">
            <label><input type="radio" name="draw-export-format" value="shp" :checked="view.format === 'shp'" :disabled="view.busy" @change="act('setDrawExport', { format: 'shp' })" /> Shapefile</label>
            <label><input type="radio" name="draw-export-format" value="kml" :checked="view.format === 'kml'" :disabled="view.busy" @change="act('setDrawExport', { format: 'kml' })" /> KML</label>
          </div>
        </fieldset>
        <label class="draw-export-field">
          <span>{{ t('Coordinate system') }}</span>
          <select :value="view.crsId" :disabled="view.crsLocked || view.busy" @change="act('setDrawExport', { crsId: $event.target.value })">
            <option v-for="option in view.crsOptions" :key="option.id" :value="option.id" translate="no">{{ option.label }}</option>
          </select>
        </label>
        <p class="draw-export-note">{{ view.crsLocked ? t('KML is always WGS 84 (EPSG:4326, OGC KML 2.2).') : t('WGS 84 and ETRS89 are treated as equal, as in web maps (about 0.9 m apart today). EPSG:2056 is offered when all shapes lie in Switzerland.') }}</p>
        <label class="draw-export-field">
          <span>{{ t('File name') }}</span>
          <input type="text" :value="view.name" spellcheck="false" :disabled="view.busy" @input="act('setDrawExport', { name: $event.target.value })" />
        </label>
        <div class="draw-export-field">
          <span>{{ t('Folder') }}</span>
          <div v-if="view.canPickFolder" class="draw-export-folder">
            <button type="button" :disabled="view.busy" @click="act('chooseDrawExportFolder')">
              <span class="material-symbols-outlined" aria-hidden="true">folder_open</span>{{ t('Choose folder…') }}
            </button>
            <span :class="{ 'is-empty': !view.folder }" :title="view.folder || ''">{{ view.folder || t('No folder chosen') }}</span>
          </div>
          <p v-else class="draw-export-note">{{ t('This browser cannot choose a folder: the file is downloaded.') }}</p>
        </div>
        <div v-if="view.files.length" class="draw-export-files">
          <span>{{ t('Files') }}</span>
          <ul><li v-for="file in view.files" :key="file" translate="no">{{ file }}</li></ul>
        </div>
        <p v-if="view.status" class="draw-export-status" :class="`is-${view.statusKind}`" role="status">{{ view.status }}</p>
      </div>
      <footer class="draw-export-foot">
        <button type="button" @click="act('closeDrawExport')">{{ t('Cancel') }}</button>
        <button type="button" class="is-primary" :disabled="!view.canSave" @click="act('saveDrawExport')">{{ view.busy ? t('Saving…') : t('Save') }}</button>
      </footer>
    </section>
  </Teleport>
</template>
