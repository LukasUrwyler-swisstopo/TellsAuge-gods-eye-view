<script setup>
import { computed, onBeforeUnmount } from 'vue';
import { storeToRefs } from 'pinia';
import { useHudStore } from '../stores/hud.js';
import { useCockpitStore } from '../stores/cockpit.js';
import { cockpitEntryFace } from '../cockpitPresentation.js';
import { t } from '../../i18n/index.js';
import { onMapZoom } from '../zoomToLayer.js';
import { useWorkspaceStore } from '../stores/workspace.js';
import { useDisplayStore } from '../stores/display.js';

// The readouts, visibility, layout variant and colors IntelHUD publishes.
const { hud } = storeToRefs(useHudStore());
// The corners and edges render from mount, before IntelHUD presents them:
// the panel layout controllers register them as obstacles synchronously,
// right after IntelHUD is built.
const EMPTY = Object.freeze({ vessel: {}, sensor: [], recShown: null });
const view = computed(() => hud.value ?? EMPTY);
// The selected vehicle's readout offers the same entry as the Contacts
// button, so first person needs no Contacts panel. The Cockpit controller
// answers its clicks.
const { presence: cockpit } = storeToRefs(useCockpitStore());
// The entry names the subject it would ride (cockpitEntryFace).
const entry = computed(() => cockpitEntryFace(cockpit.value?.entryKind));
// Layout ArcGIS Pro: Register (Höhenprofil - NAME, STAC-Monitor, Karte -
// TITEL) rechts der Map-Viewer; ein Map-Viewer zeigt wieder die Karte
// (ui/stores/workspace.js). Karten entstehen über Ribbon ▸ Karte erstellen.
const workspace = useWorkspaceStore();
const { tabs: workspaceTabs, active: workspaceActive } = storeToRefs(workspace);
// Register "Map-Viewer 1, 2 …" (app/mapViewers.js) links der anderen: je
// eine Kartenansicht mit eigener Kamera und Layer-Auswahl. Bis der Verwalter
// sich meldet, steht "Map-Viewer 1".
const display = useDisplayStore();
const { mapViewers } = storeToRefs(display);
const mapTabs = computed(
  () =>
    mapViewers.value?.viewers ?? [
      { id: 'map-viewer-1', title: t('Map-Viewer {number}', { number: 1 }), active: true, closable: false },
    ],
);
onBeforeUnmount(onMapZoom(() => workspace.activate(null)));
function openMapViewer(tab) {
  workspace.activate(null);
  if (!tab.active) display.act('activateMapViewer', tab.id);
}
</script>

<template>
  <div id="intel-hud" :class="{ active: hud?.active }" :data-variant="hud?.variant" :style="hud?.colors ?? undefined">
    <div class="hud-sonar" aria-hidden="true"></div>
    <div class="hud-corner hud-top-left">
      <div class="hud-bracket">┌</div>
      <div class="hud-content">
        <div class="hud-readout"><div class="hud-classification">{{ view.classification }}</div></div>
        <div class="hud-readout"><div class="hud-system">{{ view.system }}</div></div>
        <div class="hud-readout"><div class="hud-mode" id="hud-mode" :class="{ 'is-inactive': workspaceActive }" :role="workspaceActive ? 'button' : undefined" :tabindex="workspaceActive ? 0 : undefined" @click="workspace.activate(null)" @keydown.enter="workspace.activate(null)">{{ view.mode }}</div></div>
        <div v-for="tab in mapTabs" :key="tab.id" class="hud-workspace-tab hud-map-viewer-tab" :class="{ active: !workspaceActive && tab.active }">
          <button type="button" class="hud-workspace-tab-open" :aria-pressed="String(!workspaceActive && tab.active)" :title="tab.title" @click="openMapViewer(tab)">{{ tab.title }}</button>
          <button v-if="tab.closable" type="button" class="hud-workspace-tab-close" :aria-label="t('Close tab {name}', { name: tab.title })" :title="t('Close tab')" @click="display.act('closeMapViewer', tab.id)">×</button>
        </div>
        <div v-for="tab in workspaceTabs" :key="tab.id" class="hud-workspace-tab" :class="{ active: workspaceActive === tab.id }">
          <button type="button" class="hud-workspace-tab-open" :aria-pressed="String(workspaceActive === tab.id)" :title="tab.title" @click="workspace.activate(tab.id)">{{ tab.title }}</button>
          <button type="button" class="hud-workspace-tab-close" :aria-label="t('Close tab {name}', { name: tab.title })" :title="t('Close tab')" @click="workspace.close(tab.id)">×</button>
        </div>
        <div class="hud-map-summary" id="hud-map-summary">{{ view.mapSummary }}</div>
        <div class="hud-summary-wrap">
          <div class="hud-readout"><div class="hud-summary-label">{{ view.summaryLabel }}</div></div>
          <div class="hud-readout"><div class="hud-summary" id="hud-summary">{{ view.summary }}</div></div>
        </div>
      </div>
    </div>
    <div class="hud-corner hud-top-right">
      <div class="hud-content" style="text-align: right">
        <div class="hud-readout"><div class="hud-rec"><span id="hud-rec-dot" :style="view.recShown === null ? undefined : { visibility: view.recShown ? 'visible' : 'hidden' }">●</span>{{ view.rec ? ` ${view.rec}  ` : '' }}<span id="hud-timestamp">{{ view.timestamp }}</span></div></div>
        <div class="hud-readout"><div class="hud-orbital">{{ view.orbital }}</div></div>
      </div>
      <div class="hud-bracket">┐</div>
    </div>
    <div class="hud-corner hud-bottom-left">
      <div class="hud-bracket">└</div>
      <div class="hud-content">
        <div class="hud-readout"><div id="hud-mgrs">{{ view.mgrs }}</div></div>
        <div class="hud-readout"><div id="hud-latlon">{{ view.latlon }}</div></div>
        <!-- Layout ArcGIS Pro: Lage der Kamera in WGS 84 und (Schweiz) LV95. -->
        <div v-if="view.position" id="hud-position" class="hud-readout hud-position" :title="view.position.title"
          ><span class="hud-position-label">{{ view.position.label }}</span
          ><span v-for="part in view.position.parts" :key="part.system" class="hud-position-group"
            ><span class="hud-position-system" translate="no" :title="part.system">{{ part.system.split(' · ')[0] }}</span
            ><span translate="no">{{ part.text }}</span></span
          ></div
        >
      </div>
    </div>
    <div class="hud-corner hud-bottom-right">
      <div class="hud-content" style="text-align: right">
        <div class="hud-readout"><div id="hud-gsd">{{ view.gsd }}</div></div>
        <div class="hud-readout"><div id="hud-alt">{{ view.alt }}</div></div>
        <div class="hud-readout"><div id="hud-ais-vessel" :class="['hud-ais-vessel', { active: view.vessel.active }]">{{ view.vessel.text }}</div></div>
        <button id="cockpit-entry-readout" type="button" :hidden="!cockpit?.entryAvailable">
          <span class="material-symbols-outlined" aria-hidden="true">{{ entry.icon }}</span>
          <span>{{ entry.label }}</span>
        </button>
      </div>
      <div class="hud-bracket">┘</div>
    </div>
    <div class="hud-edge hud-left-edge">
      <div class="hud-readout"><div id="hud-coll">{{ view.coll }}</div></div>
      <div class="hud-readout"><div id="hud-ona">{{ view.ona }}</div></div>
    </div>
    <div class="hud-edge hud-right-edge">
      <div v-for="line in view.sensor" :key="line" class="hud-readout"><div>{{ line }}</div></div>
    </div>
    <div class="hud-bottom-bar">
      <span class="hud-readout"><span id="hud-bottom-line">{{ view.bottom }}</span></span>
    </div>
  </div>
</template>
