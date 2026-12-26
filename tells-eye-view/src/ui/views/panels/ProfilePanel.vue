<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { formatNumber, t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import { useWorkspaceStore } from '../../stores/workspace.js';
import { activateTool } from '../../toolExclusivity.js';

// Bereich "Werkzeuge" ▸ Höhenprofil (geoprocessing/profileTool.js): Name,
// neue Linie zeichnen, Linie bearbeiten (Stützpunkte ziehen), Linien aus
// der Karte löschen, Quellen wählen, erstellen. Darunter die erstellten
// Profile (je ein Register) mit Auge (Linie in der Karte) und Papierkorb.
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const workspace = useWorkspaceStore();
const { profileTool } = storeToRefs(display);
const { active } = storeToRefs(workspace);
const view = computed(() => profileTool.value?.dialog ?? null);
const profiles = computed(() => profileTool.value?.profiles ?? []);
const busy = computed(() => view.value?.stage === 'computing');
const act = (name, ...args) => display.act(name, ...args);
const start = () => activateTool('profile', () => act('openProfileTool'), { display, workspace });
const anyLine = computed(() => Boolean(view.value?.draft) || profiles.value.some((profile) => profile.lineVisible));
</script>

<template>
  <div class="tool-pane" data-tool-pane="profile">
    <template v-if="view?.open">
      <label class="draw-export-field">
        <span>{{ t('Name of the new profile') }}</span>
        <input type="text" :value="view.name" spellcheck="false" :disabled="busy" @input="act('setProfileTool', { name: $event.target.value })" />
      </label>
      <div class="tool-pane-actions">
        <button type="button" :disabled="busy || view.drawing" :title="t('Click the vertices on the map; double-click or Enter finishes, Esc cancels, Backspace removes the last one.')" @click="act('drawProfileLine')">
          <span class="material-symbols-outlined" aria-hidden="true">draw</span>{{ t('Draw new elevation line') }}
        </button>
        <button v-if="!view.editing" type="button" :disabled="busy || !view.vertices || view.drawing" :title="t('Move the vertices of the line with the mouse')" @click="act('editProfileLine')">
          <span class="material-symbols-outlined" aria-hidden="true">edit</span>{{ t('Edit line') }}
        </button>
        <button v-else type="button" class="is-primary" @click="act('finishProfileEdit')">
          <span class="material-symbols-outlined" aria-hidden="true">check</span>{{ t('Finish editing') }}
        </button>
        <button type="button" class="is-danger" :disabled="busy || !anyLine" :title="t('Removes the elevation lines from the map; the profile tabs stay open. Then draw a new line.')" @click="act('clearProfileLines')">
          <span class="material-symbols-outlined" aria-hidden="true">delete</span>{{ t('Delete elevation line') }}
        </button>
      </div>
      <p class="tool-pane-note" :class="{ 'is-empty': !view.length }" translate="no">
        {{ view.length ? `${formatNumber(Math.round(view.length))} m · ${view.vertices} ${t('vertices')}${view.draft ? ` · ${t('draft')}` : ''}` : t('No line yet') }}
      </p>
      <fieldset v-if="view.stage === 'ready' || view.stage === 'computing'">
        <legend>{{ t('Sources') }}</legend>
        <label v-if="view.swiss" class="geo-tool-check">
          <input type="checkbox" :checked="view.terrain" :disabled="busy" @change="act('setProfileTool', { terrain: $event.target.checked })" />
          {{ t('Terrain swissALTI3D (swisstopo profile service, LN02)') }}
        </label>
        <label v-for="choice in view.choices" :key="choice.id" class="geo-tool-check">
          <input type="checkbox" :checked="choice.checked" :disabled="busy" @change="act('setProfileTool', { toggle: choice.id })" />
          <span translate="no">{{ choice.label }}</span>
          <small v-if="choice.partial !== null" class="geo-tool-partial" :title="t('Covers only part of the line: its curve starts and ends where the raster has data.')">{{ choice.partial ? t('part of the line (≈ {percent} %)', { percent: choice.partial }) : t('part of the line') }}</small>
        </label>
        <p v-if="!view.choices.length" class="draw-export-note">{{ t('No imported elevation raster and no DSM-Raster of the special flights along this line.') }}</p>
      </fieldset>
      <div v-if="busy" class="geo-tool-progress" role="progressbar" :aria-valuenow="Math.round(view.progress * 100)" aria-valuemin="0" aria-valuemax="100">
        <span :style="{ width: `${Math.round(view.progress * 100)}%` }"></span>
      </div>
      <p v-if="view.message" class="draw-export-status" :class="`is-${view.messageKind}`" role="status">{{ view.message }}</p>
      <div class="tool-pane-actions tool-pane-actions--end">
        <button type="button" @click="act('closeProfileTool')">{{ t('Close') }}</button>
        <button v-if="busy" type="button" @click="act('cancelProfile')">{{ t('Cancel') }}</button>
        <button type="button" class="is-primary" :disabled="!view.canCompute || view.editing" @click="act('computeProfile')">{{ t('Create profile') }}</button>
      </div>
    </template>
    <div v-else class="tool-pane-actions">
      <button type="button" class="is-primary" @click="start">
        <span class="material-symbols-outlined" aria-hidden="true">show_chart</span>{{ t('New elevation profile') }}
      </button>
    </div>

    <section class="tool-pane-list" :aria-label="t('Open elevation profiles')">
      <h4>{{ t('Open elevation profiles') }}</h4>
      <p v-if="!profiles.length" class="tool-pane-note is-empty">{{ t('None yet: they open as tabs above the map.') }}</p>
      <ul v-else>
        <li v-for="profile in profiles" :key="profile.id" :class="{ active: active === profile.id }">
          <button type="button" class="tool-pane-list-name" :title="t('Show the tab')" @click="act('showProfile', profile.id)">
            <span class="material-symbols-outlined" aria-hidden="true">picture_as_pdf</span>
            <span>{{ profile.name }}</span>
            <small translate="no">{{ formatNumber(Math.round(profile.length)) }} m</small>
          </button>
          <button type="button" class="tool-pane-icon" :aria-pressed="String(profile.lineVisible)" :aria-label="profile.lineVisible ? t('Hide the line on the map') : t('Show the line on the map')" :title="profile.lineVisible ? t('Hide the line on the map') : t('Show the line on the map')" @click="act('toggleProfileLine', profile.id)">
            <span class="material-symbols-outlined" aria-hidden="true">{{ profile.lineVisible ? 'visibility' : 'visibility_off' }}</span>
          </button>
          <button type="button" class="tool-pane-icon is-danger" :aria-label="t('Delete {name}', { name: profile.name })" :title="t('Delete the profile (closes its tab and removes its line)')" @click="act('removeProfile', profile.id)">
            <span class="material-symbols-outlined" aria-hidden="true">delete</span>
          </button>
        </li>
      </ul>
    </section>
  </div>
</template>
