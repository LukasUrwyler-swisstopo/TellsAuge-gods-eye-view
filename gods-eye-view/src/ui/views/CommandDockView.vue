<script setup>
import { storeToRefs } from 'pinia';
import { msg, t } from '../../i18n/index.js';
import { vPanelState } from '../rail/panelState.js';
import UiButton from '../kit/UiButton.vue';
import { vClassToggle } from '../rail/classToggle.js';
import { useDisplayStore } from '../stores/display.js';
import { computed } from 'vue';
import { useLocationStore } from '../stores/location.js';
import { usePanelChromeStore } from '../stores/panelChrome.js';
import { usePointerReticleStore } from '../stores/pointerReticle.js';
import { useVoiceStore } from '../stores/voice.js';
import PhoneTabBar from './panels/PhoneTabBar.vue';
import VoiceControl from './panels/VoiceControl.vue';
import AnalysisRibbon from './panels/AnalysisRibbon.vue';
import ShareRibbon from './panels/ShareRibbon.vue';
import ProbePopup from './panels/ProbePopup.vue';
import DrawExportDialog from './panels/DrawExportDialog.vue';
import CoordinateEntryDialog from './panels/CoordinateEntryDialog.vue';
import CursorReadout from './panels/CursorReadout.vue';
import MapLayoutDialog from './panels/MapLayoutDialog.vue';
import GeoprocessingRibbon from './panels/GeoprocessingRibbon.vue';
import CreateRibbon from './panels/CreateRibbon.vue';
import DataRibbon from './panels/DataRibbon.vue';
import DsmDiffDialog from './panels/DsmDiffDialog.vue';
import ProfileDialog from './panels/ProfileDialog.vue';
import MeasurePanel from './panels/MeasurePanel.vue';
import AssetExportDialog from './panels/AssetExportDialog.vue';
import SwipePanel from './panels/SwipePanel.vue';
import WorkspaceView from './workspace/WorkspaceView.vue';
import { useWorkspaceStore } from '../stores/workspace.js';
import { activateTool } from '../toolExclusivity.js';

// Das Register "Visuelle Presets" (Stile, Ansichten, Kartenquelle) entfällt:
// Tell’s Auge zeigt nur den Stil "Normal", die Basemap wählt das Contents
// Pane. Der Dock trägt Abfrage, Assistent, Analyse und Teilen.
const display = useDisplayStore();
const { coordinateEntry } = storeToRefs(display);
// Suche ▸ Koordinaten: wie jedes Werkzeug wählt es die anderen ab.
const workspace = useWorkspaceStore();
const toggleCoordinateEntry = () =>
  coordinateEntry.value?.open
    ? display.act('toggleCoordinateEntry')
    : activateTool('coordinate-entry', () => display.act('toggleCoordinateEntry'), { display, workspace });
// LocationControls publishes the location tray; pills call the controls,
// and the search field keeps their listeners.
const { view: loc, controls: locationControls } = storeToRefs(useLocationStore());

// PanelChrome presents each tray's open and pinned state; the tray toggles
// keep its hover and focus listeners, and the pins call it.
const chrome = usePanelChromeStore();
const { panels } = storeToRefs(chrome);
/** A tray toggle's words, or `fallback` until the tray is presented. */
function trayWords(panelId, name, fallback) {
  const state = panels.value[panelId];
  if (!state) return fallback;
  return t(state.collapsed ? msg('Expand {name}') : msg('Collapse {name}'), {
    name,
  });
}
/** A pin's click: a pin never opens the tray behind it. */
function pin(event, panelId) {
  event.stopPropagation();
  chrome.act('pin', panelId);
}

// The voice control, while a voice session presents one, after the location
// bar; the location tray keeps its element when the order changes.
const { view: voice } = storeToRefs(useVoiceStore());
const dockOrder = computed(() =>
  voice.value ? ['location', 'voice'] : ['location'],
);

// Where the user pointed while a voice turn is live (PointerReticle).
const { reticles } = storeToRefs(usePointerReticleStore());
</script>

<template>
  <!-- Unified command dock: locations and voice (Ribbon im Layout ArcGIS Pro) -->
  <div id="command-dock" class="ui-scroll" :aria-label="t('Navigation and voice controls')">
  <template v-for="slot in dockOrder" :key="slot">
  <VoiceControl v-if="slot === 'voice'" :key="voice.id" :view="voice" />

  <!-- Location bar -->
  <div v-else-if="slot === 'location'" id="location-bar" v-panel-state="'location-bar'" class="panel-collapsible collapsed">
    <div class="panel-glow"></div>
    <div class="location-inner">
      <div class="location-toolbar">
        <button id="location-bar-toggle" class="dock-tray-toggle" type="button" data-dock-toggle-target="location-bar" aria-controls="location-bar-popover" :aria-expanded="String(panels['location-bar']?.collapsed === false)" :aria-label="trayWords('location-bar', t('LOCATION'), t('Expand LOCATION'))" :title="trayWords('location-bar', t('LOCATION'), t('Expand LOCATION'))">
          <!-- Layout ArcGIS Pro: "Ort / Suche" mit Lupe (arcgis.css); sonst "LOCATION". -->
          <span class="location-toolbar-label"><span class="dock-label-icon dock-label-icon-location" aria-hidden="true"></span><span class="location-toolbar-name">{{ t('LOCATION') }}</span><span class="location-toolbar-ribbon-name">{{ t('Place / search') }}</span></span>
        </button>
        <button class="panel-collapse-btn" data-collapse-target="location-bar" :title="t('Collapse panel')" @click="chrome.act('toggle', 'location-bar')">+</button>
        <!-- Abfrage ▸ Koordinaten (nur im Layout ArcGIS Pro; coordinates/coordinateEntry.js) -->
        <button id="coordinate-entry-toggle" class="analysis-tool" :class="{ active: !!coordinateEntry?.open }" type="button" :aria-pressed="String(!!coordinateEntry?.open)" :title="t('Enter coordinates (WGS 84, LV95 or LV03) and fly there')" @click="toggleCoordinateEntry"><span class="material-symbols-outlined" aria-hidden="true">pin_drop</span><span class="analysis-tool-label">{{ t('Coordinates') }}</span></button>
      </div>
      <div id="location-mini-status" class="location-mini-status" aria-live="polite">
        <div id="location-mini-city" class="location-mini-city">{{ loc ? loc.status.city : t('📍 Location: --') }}</div>
        <div id="location-mini-poi" class="location-mini-poi">{{ loc ? loc.status.poi : t('Landmark: --') }}</div>
      </div>
      <div id="location-bar-popover" class="dock-popover-content">
        <UiButton variant="icon" class="dock-pin-btn" data-pin-target="location-bar" :label="t('Pin location tray')" :title="t('Keep location tray open')" :pressed="!!panels['location-bar']?.pinned" @click="pin($event, 'location-bar')"><img src="/pin.svg" alt="" /></UiButton>
        <div id="poi-row" class="poi-row-container" v-class-toggle="{ expanded: !!loc?.poisExpanded }"><UiButton v-for="poi in loc?.pois" :key="`${loc.poiCity}:${poi.index}`" class="poi-pill" :pressed="Boolean(poi.active)" pressed-class="active" :data-poi-index="poi.index" @click="locationControls?.choosePoi(poi.index)"><span class="poi-pill-key">{{ poi.key }}</span><span class="poi-pill-name">{{ poi.name }}</span></UiButton></div>
        <div class="location-bar-divider" id="location-bar-divider" v-class-toggle="{ visible: !!loc?.poisExpanded }"></div>
        <div class="location-city-row">
          <div id="location-pills" class="location-pills"><UiButton v-for="city in loc?.cities" :key="city.id" class="location-pill" :pressed="Boolean(city.active)" pressed-class="active" :data-location-id="city.id" @click="locationControls?.chooseCity(city.id)">{{ city.label }}</UiButton></div>
          <div class="location-search-wrap">
            <button id="search-toggle" class="search-toggle-btn" :title="t('Search any location')" @click="locationControls?.toggleSearch()">
              <span>&#x1F50E;</span>
            </button>
            <input type="text" id="location-search" v-class-toggle="{ expanded: !!loc?.searchExpanded, searching: !!loc?.searching }" :placeholder="t('Search any location...')" autocomplete="off" spellcheck="false" :aria-label="t('Search location by name or coordinates')" :aria-invalid="loc?.searchError ? 'true' : null" :aria-describedby="loc?.searchError ? 'location-search-error' : null" />
          </div>
        </div>
        <p id="location-search-error" class="location-search-error" role="alert">{{ loc?.searchError }}</p>
      </div>
    </div>
  </div>
  </template>
  <AnalysisRibbon />
  <GeoprocessingRibbon />
  <CreateRibbon />
  <DataRibbon />
  <ShareRibbon />
  <ProbePopup />
  <DrawExportDialog />
  <CoordinateEntryDialog />
  <CursorReadout />
  <MapLayoutDialog />
  <DsmDiffDialog />
  <ProfileDialog />
  <MeasurePanel />
  <AssetExportDialog />
  <SwipePanel />
  <WorkspaceView />
  <PhoneTabBar />
  <Teleport to="body">
    <div v-for="reticle in reticles" :key="reticle.owner.key" class="gev-pointer-reticle" aria-hidden="true" :hidden="!reticle.visible" :data-target="reticle.target" :style="{ left: `${reticle.left}px`, top: `${reticle.top}px` }"></div>
  </Teleport>
  </div>
</template>
