<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { formatNumber, t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Geoverarbeitung ▸ Höhenprofil (geoprocessing/profileTool.js): Name, Linie
// zeichnen, Quellen wählen, erstellen. Das Profil öffnet ein Register
// "Höhenprofil - NAME" (WorkspaceView.vue).
const display = useDisplayStore();
const { profileTool } = storeToRefs(display);
const view = computed(() => profileTool.value?.dialog ?? null);
const act = (name, ...args) => display.act(name, ...args);
</script>

<template>
  <Teleport to="body">
    <section v-if="view?.open" class="draw-export geo-tool" role="dialog" aria-labelledby="profile-tool-title" @keydown.esc.stop="act('closeProfileTool')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">show_chart</span>
        <strong id="profile-tool-title">{{ t('Elevation profile') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('closeProfileTool')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <label class="draw-export-field">
          <span>{{ t('Name') }}</span>
          <input type="text" :value="view.name" spellcheck="false" :disabled="view.stage === 'computing'" @input="act('setProfileTool', { name: $event.target.value })" />
        </label>
        <div class="draw-export-field">
          <span>{{ t('Profile line') }}</span>
          <div class="draw-export-folder">
            <button type="button" :disabled="view.stage === 'computing'" @click="act('drawProfileLine')">
              <span class="material-symbols-outlined" aria-hidden="true">draw</span>{{ view.vertices ? t('Draw again') : t('Draw line on the map') }}
            </button>
            <span :class="{ 'is-empty': !view.length }">{{ view.length ? `${formatNumber(Math.round(view.length))} m · ${view.vertices} ${t('vertices')}` : t('No line yet') }}</span>
          </div>
        </div>
        <fieldset v-if="view.stage === 'ready' || view.stage === 'computing'">
          <legend>{{ t('Sources') }}</legend>
          <label class="geo-tool-check">
            <input type="checkbox" :checked="view.terrain" :disabled="view.stage === 'computing'" @change="act('setProfileTool', { terrain: $event.target.checked })" />
            {{ t('Terrain swissALTI3D (swisstopo profile service, LN02)') }}
          </label>
          <label v-for="choice in view.choices" :key="choice.id" class="geo-tool-check">
            <input type="checkbox" :checked="choice.checked" :disabled="view.stage === 'computing'" @change="act('setProfileTool', { toggle: choice.id })" />
            <span translate="no">DSM · {{ choice.label }}</span>
            <small v-if="choice.partial !== null" class="geo-tool-partial" :title="t('Covers only part of the line: its curve starts and ends where the raster has data.')">{{ choice.partial ? t('part of the line (≈ {percent} %)', { percent: choice.partial }) : t('part of the line') }}</small>
          </label>
          <p v-if="!view.choices.length" class="draw-export-note">{{ t('No DSM-Raster of the special flights along this line.') }}</p>
        </fieldset>
        <div v-if="view.stage === 'computing'" class="geo-tool-progress" role="progressbar" :aria-valuenow="Math.round(view.progress * 100)" aria-valuemin="0" aria-valuemax="100">
          <span :style="{ width: `${Math.round(view.progress * 100)}%` }"></span>
        </div>
        <p v-if="view.message" class="draw-export-status" :class="`is-${view.messageKind}`" role="status">{{ view.message }}</p>
      </div>
      <footer class="draw-export-foot">
        <button type="button" @click="act('closeProfileTool')">{{ t('Close') }}</button>
        <button v-if="view.stage === 'computing'" type="button" @click="act('cancelProfile')">{{ t('Cancel') }}</button>
        <button type="button" class="is-primary" :disabled="!view.canCompute" @click="act('computeProfile')">{{ t('Create profile') }}</button>
      </footer>
    </section>
  </Teleport>
</template>
