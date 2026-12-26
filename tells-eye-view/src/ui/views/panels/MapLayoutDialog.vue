<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import { useWorkspaceStore } from '../../stores/workspace.js';
import { activateTool } from '../../toolExclusivity.js';

// Werkzeug "Karte erstellen" (Ribbon ▸ Erstellen, print/mapLayout.js):
// Titel, Papier, Ausrichtung und Massstab wählen. Die fertige Karte öffnet
// sich als Register "Karte - TITEL" (MapLayoutDocument.vue).
// `embedded`: im Bereich "Werkzeuge" (ToolCatalog.vue) statt als Pop-up.
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const { mapLayout } = storeToRefs(display);
const view = computed(() => mapLayout.value?.dialog ?? null);
const act = (name, ...args) => display.act(name, ...args);
// Im Pane: die erstellten Karten (je ein Register) mit Ändern und Löschen.
const workspace = useWorkspaceStore();
const maps = computed(() => mapLayout.value?.maps ?? []);
const start = () => activateTool('map-layout', () => act('openMapLayout'), { display, workspace });
</script>

<template>
  <Teleport to="body" :disabled="embedded">
    <section v-if="view?.open" class="draw-export map-layout" :class="{ 'is-embedded': embedded }" role="dialog" aria-labelledby="map-layout-title" @keydown.esc.stop="act('closeMapLayout')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">map</span>
        <strong id="map-layout-title">{{ view.editing ? t('Change map') : t('Create map') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" :disabled="view.stage === 'busy'" @click="act('closeMapLayout')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <form class="draw-export-body" @submit.prevent="act('createMapLayout')">
        <p class="draw-export-note">{{ t('The layout shows the current view from straight above, like a map: north up (in Switzerland LV95 grid north), with a coordinate frame. All layers that are switched on appear on the map and in the legend.') }}</p>
        <label class="draw-export-field">
          <span>{{ t('Title') }}</span>
          <input type="text" :value="view.title" :placeholder="t('Map')" spellcheck="false" :disabled="view.stage === 'busy'" @input="act('setMapLayout', { title: $event.target.value })" />
        </label>
        <fieldset>
          <legend>{{ t('Paper') }}</legend>
          <div class="draw-export-formats">
            <label><input type="radio" name="map-layout-paper" value="A4" :checked="view.paper === 'A4'" :disabled="view.stage === 'busy'" @change="act('setMapLayout', { paper: 'A4' })" /> A4</label>
            <label><input type="radio" name="map-layout-paper" value="A3" :checked="view.paper === 'A3'" :disabled="view.stage === 'busy'" @change="act('setMapLayout', { paper: 'A3' })" /> A3</label>
          </div>
        </fieldset>
        <fieldset>
          <legend>{{ t('Orientation') }}</legend>
          <div class="draw-export-formats">
            <label><input type="radio" name="map-layout-orientation" value="landscape" :checked="view.orientation === 'landscape'" :disabled="view.stage === 'busy'" @change="act('setMapLayout', { orientation: 'landscape' })" /> {{ t('landscape') }}</label>
            <label><input type="radio" name="map-layout-orientation" value="portrait" :checked="view.orientation === 'portrait'" :disabled="view.stage === 'busy'" @change="act('setMapLayout', { orientation: 'portrait' })" /> {{ t('portrait') }}</label>
          </div>
        </fieldset>
        <label class="draw-export-field">
          <span>{{ t('Scale') }}</span>
          <select :value="view.scale" :disabled="view.stage === 'busy'" @change="act('setMapLayout', { scale: $event.target.value })">
            <option v-for="option in view.scales" :key="option.id" :value="option.id" translate="no">{{ option.label }}</option>
          </select>
        </label>
        <p v-if="view.message" class="draw-export-status" :class="view.stage === 'busy' ? 'is-warn' : 'is-error'" role="status">{{ view.message }}</p>
        <footer class="draw-export-foot">
          <button type="button" :disabled="view.stage === 'busy'" @click="act('closeMapLayout')">{{ t('Cancel') }}</button>
          <button type="submit" class="is-primary" :disabled="view.stage === 'busy'">{{ view.stage === 'busy' ? t('Creating…') : view.editing ? t('Update map') : t('Create map') }}</button>
        </footer>
      </form>
    </section>
  </Teleport>
  <template v-if="embedded">
    <div v-if="!view?.open" class="tool-pane-actions">
      <button type="button" class="is-primary" @click="start">
        <span class="material-symbols-outlined" aria-hidden="true">map</span>{{ t('New map') }}
      </button>
    </div>
    <section class="tool-pane-list" :aria-label="t('Created maps')">
      <h4>{{ t('Created maps') }}</h4>
      <p v-if="!maps.length" class="tool-pane-note is-empty">{{ t('None yet: each map opens as a tab above the map.') }}</p>
      <ul v-else>
        <li v-for="map in maps" :key="map.id" :class="{ active: workspace.active === map.id }">
          <button type="button" class="tool-pane-list-name" :title="t('Show the tab')" @click="workspace.activate(map.id)">
            <span class="material-symbols-outlined" aria-hidden="true">map</span>
            <span>{{ map.label }}</span>
            <small>{{ map.subtitle }}</small>
          </button>
          <button type="button" class="tool-pane-icon" :aria-label="t('Change {name}', { name: map.label })" :title="t('Change title, paper or scale; the map is taken again from the current view')" @click="act('openMapLayout', map.id)">
            <span class="material-symbols-outlined" aria-hidden="true">edit</span>
          </button>
          <button type="button" class="tool-pane-icon is-danger" :aria-label="t('Delete {name}', { name: map.label })" :title="t('Delete {name}', { name: map.label })" @click="workspace.close(map.id)">
            <span class="material-symbols-outlined" aria-hidden="true">delete</span>
          </button>
        </li>
      </ul>
    </section>
  </template>
</template>
