<script setup>
import { storeToRefs } from 'pinia';
import { computed, h, nextTick, onBeforeUnmount, onMounted, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import { TOOL_GROUPS, useRibbonTools } from '../../ribbonTools.js';
import { useDisplayStore } from '../../stores/display.js';
import { showToolOnTop } from '../../toolPaneScroll.js';
import { revealToolPane, useToolPaneStore } from '../../stores/toolPane.js';
import CoordinateEntryDialog from './CoordinateEntryDialog.vue';
import DsmDiffPanel from './DsmDiffPanel.vue';
import GeoImport from './GeoImport.vue';
import MapLayoutDialog from './MapLayoutDialog.vue';
import MeasurePanel from './MeasurePanel.vue';
import ProfilePanel from './ProfilePanel.vue';
import StacMonitorPanel from './StacMonitorPanel.vue';
import SwipePanel from './SwipePanel.vue';
import ToolFormPanel from './ToolFormPanel.vue';
import ToolWindow from './ToolWindow.vue';
import VertexEditorPanel from './VertexEditorPanel.vue';

// Bereich "Werkzeuge": alle Werkzeuge des Ribbons, nach seinen Gruppen
// geordnet. Jedes Werkzeug mit Einstellungen klappt hier auf, sobald es
// gewählt ist (im Ribbon oder hier) – die Einstellungen stehen im Pane statt
// in einem Pop-up. Höhenprofil, DSM-Differenz, STAC-Monitor und Karte
// erstellen zeigen auch ausgeschaltet ihre Liste (Profile, temporäre Layer,
// Register), aufklappbar mit dem Pfeil. Zeichnen und Importieren bringen
// ihre eigenen Bedienelemente mit.
const tools = useRibbonTools();
const pane = useToolPaneStore();
const { expanded, focus, openGroups, windowId } = storeToRefs(pane);
const display = useDisplayStore();

const LABELS = {
  project: () => t('Project'),
  view: () => t('View'),
  analysis: () => t('Analysis', { context: 'tool group' }),
  heights: () => t('DEM raster tools'),
  pointcloud: () => t('DEM point cloud tools'),
  simulation: () => t('Simulations'),
  selection: () => t('Selection', { context: 'tool group' }),
  createFeatures: () => t('Create/Edit Features'),
  attributes: () => t('Attribute table'),
  create: () => t('Generate map'),
  data: () => t('Data', { context: 'tool group' }),
};

// Einstellungen je Werkzeug; `persistent`: auch ausgeschaltet mit Inhalt.
const PANELS = {
  'coordinate-entry': { component: CoordinateEntryDialog, persistent: false },
  measure: { component: MeasurePanel, persistent: false },
  swipe: { component: SwipePanel, persistent: false },
  'stac-monitor': { component: StacMonitorPanel, persistent: true },
  profile: { component: ProfilePanel, persistent: true },
  'dsm-diff': { component: DsmDiffPanel, persistent: true },
  'map-layout': { component: MapLayoutDialog, persistent: true },
  // Nach RustGIS (gisTools/): ein Formular-Panel für alle, je mit seiner Id.
  ...Object.fromEntries(
    ['stac-search', 'contours', 'hillshade', 'slope-aspect', 'zonal-stats', 'point-series', 'pc-dsm', 'pc-stats', 'pc-section', 'pc-splat', 'pc-wire', 'pc-brep', 'pc-tin', 'raster-tin', 'edit-tin', 'vpc', 'flood-sim', 'rockslide-sim', 'data-cube'].map((id) => [
      id,
      { component: { name: `ToolForm-${id}`, render: () => h(ToolFormPanel, { toolId: id, embedded: true }) }, persistent: true },
    ]),
  ),
  // Attributtabelle (features/attributeController.js).
  ...Object.fromEntries(
    ['attribute-table', 'add-field', 'edit-field', 'calculate-field', 'field-statistics'].map((id) => [
      id,
      {
        component: {
          name: `AttributeForm-${id}`,
          render: () =>
            h(ToolFormPanel, {
              toolId: id,
              embedded: true,
              source: display.attributes?.panes?.[id] ?? { open: true, fields: [] },
              onField: (field, value) => display.act('attributePaneField', id, field, value),
              onAction: (action, payload) => display.act('attributePaneAction', id, action, payload),
            }),
        },
        persistent: true,
      },
    ]),
  ),
  'vertex-editor': { component: VertexEditorPanel, persistent: true },
  // Selection und Edit Features (features/editController.js).
  ...Object.fromEntries(
    ['select-location', 'select-attributes', 'create-feature', 'start-edit'].map((id) => [
      id,
      {
        component: {
          name: `FeatureForm-${id}`,
          render: () =>
            h(ToolFormPanel, {
              toolId: id,
              embedded: true,
              source: display.features?.panes?.[id] ?? { open: true, fields: [] },
              onField: (field, value) => display.act('featurePaneField', id, field, value),
              onAction: (action) => {
                display.act('featurePaneAction', id, action);
                // Der neue Layer ist in Bearbeitung: weiter zu seinen Angaben.
                if (id === 'create-feature' && display.features?.session) revealToolPane('start-edit');
              },
            }),
        },
        persistent: true,
      },
    ]),
  ),
};

const groups = computed(() =>
  TOOL_GROUPS.map((key) => ({
    key,
    label: LABELS[key](),
    // Importieren steht mit seiner Dateiliste in GeoImport.
    buttons: (tools[key]?.value ?? []).filter((tool) => tool.id !== 'import'),
  })),
);

const panelOf = (tool) => PANELS[tool.id] ?? null;
const isOpen = (tool) => {
  const panel = panelOf(tool);
  if (!panel) return false;
  return tool.pressed || (panel.persistent && Boolean(expanded.value[tool.id]));
};

// Pop-up eines Werkzeugs: dieselben Einstellungen wie im Pane (ToolWindow.vue). Es wählt das
// Werkzeug, falls nötig, und schliesst sich, wenn es abgewählt wird.
const windowTool = computed(() => (windowId.value ? groups.value.flatMap((group) => group.buttons).find((tool) => tool.id === windowId.value) ?? null : null));
function openWindow(tool) {
  if (windowId.value === tool.id) {
    pane.closeWindow();
    return;
  }
  if (!tool.pressed) tool.run();
  pane.openWindow(tool.id);
}
// Doppelklick auf ein Werkzeug im Ribbon: gleich sein Pop-up (Vorgabe von
// Lukas). Der zweite Klick gehört zum Doppelklick und wählt nicht wieder ab.
function ribbonTool(event) {
  const id = event.target?.closest?.('[data-tool]')?.dataset.tool;
  const tool = id && groups.value.flatMap((group) => group.buttons).find((entry) => entry.id === id);
  return tool && panelOf(tool) && !tool.disabled ? tool : null;
}
function onRibbonClick(event) {
  if (event.detail < 2 || !ribbonTool(event)) return;
  event.preventDefault();
  event.stopPropagation();
}
function onRibbonDoubleClick(event) {
  const tool = ribbonTool(event);
  if (!tool) return;
  if (!tool.pressed) tool.run();
  pane.openWindow(tool.id);
}
onMounted(() => {
  document.addEventListener('click', onRibbonClick, true);
  document.addEventListener('dblclick', onRibbonDoubleClick);
});
onBeforeUnmount(() => {
  document.removeEventListener('click', onRibbonClick, true);
  document.removeEventListener('dblclick', onRibbonDoubleClick);
});
watch(
  () => windowTool.value && { id: windowTool.value.id, pressed: Boolean(windowTool.value.pressed) },
  (now, before) => {
    if (before?.pressed && now?.id === before.id && !now.pressed) pane.closeWindow();
  },
);

// Zeichnen und Importieren haben ihre eigenen Bedienelemente.
const OWN_CONTROLS = { draw: 'createFeatures', import: 'data' };
const groupOf = (id) => groups.value.find((group) => group.buttons.some((tool) => tool.id === id))?.key ?? OWN_CONTROLS[id] ?? null;
const hasActive = (group) => group.buttons.some((tool) => panelOf(tool) && tool.pressed);

// Gewählt: nur sein Thema aufklappen und das Werkzeug mit seinem Namen
// zuoberst im Pane zeigen.
watch(focus, async (next) => {
  if (!next) return;
  const group = groupOf(next.id);
  if (group) pane.showGroup(group);
  await nextTick();
  const catalog = document.getElementById('tool-catalog');
  const item = catalog?.querySelector(`[data-tool-item="${CSS.escape(next.id)}"]`);
  if (item) showToolOnTop(item, catalog);
});
</script>

<template>
  <div id="tool-catalog" class="tool-catalog">
    <section v-for="group in groups" :key="group.key" class="tool-catalog-group" :data-group="group.key">
      <h3 class="tool-catalog-heading">
        <button
          type="button"
          :class="{ 'has-active': hasActive(group) }"
          :aria-expanded="String(Boolean(openGroups[group.key]))"
          :aria-controls="`tool-group-${group.key}`"
          @click="pane.toggleGroup(group.key)"
        >
          <span class="material-symbols-outlined" aria-hidden="true">chevron_right</span>
          <span>{{ group.label }}</span>
        </button>
      </h3>
      <!-- Nur versteckt, nicht entfernt: Zeichnen und Import behalten ihren Zustand. -->
      <div v-show="openGroups[group.key]" :id="`tool-group-${group.key}`" class="tool-catalog-tools">
      <div v-if="group.buttons.length" class="pp-toggle-group">
        <div
          v-for="tool in group.buttons"
          :key="tool.id"
          class="tool-catalog-item"
          :class="{ 'is-open': isOpen(tool), 'is-active': tool.pressed || windowId === tool.id }"
          :data-tool-item="tool.id"
        >
          <div class="tool-catalog-row">
            <button
              v-if="panelOf(tool)"
              type="button"
              class="tool-catalog-window"
              :disabled="tool.disabled || undefined"
              :aria-pressed="String(windowId === tool.id)"
              :aria-label="t('Open {name} in a window of its own', { name: tool.label })"
              :title="t('Open {name} in a window of its own', { name: tool.label })"
              @click="openWindow(tool)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>
            </button>
            <!-- Ohne eigene Angaben kein Pop-up: Platzhalter, damit die Namen bündig stehen. -->
            <span v-else class="tool-catalog-window-gap" aria-hidden="true"></span>
            <UiButton
              class="pp-toggle-btn"
              :data-tool="tool.id"
              :pressed="tool.pressed"
              :disabled="tool.disabled || undefined"
              pressed-class="active"
              :title="tool.title"
              @click="tool.run()"
            >
              <span class="pp-icon material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>
              <span class="pp-label">{{ tool.label }}</span>
            </UiButton>
            <button
              v-if="panelOf(tool)?.persistent"
              type="button"
              class="tool-catalog-expand"
              :aria-expanded="String(isOpen(tool))"
              :aria-label="isOpen(tool) ? t('Collapse {name}', { name: tool.label }) : t('Expand {name}', { name: tool.label })"
              :title="isOpen(tool) ? t('Collapse {name}', { name: tool.label }) : t('Expand {name}', { name: tool.label })"
              :disabled="tool.pressed"
              @click="pane.toggleExpanded(tool.id)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">chevron_right</span>
            </button>
          </div>
          <div v-if="isOpen(tool)" class="tool-catalog-panel">
            <!-- Im Pop-up offen: die Angaben stehen nur dort. -->
            <div v-if="windowId === tool.id" class="tool-pane-actions tool-window-note">
              <button type="button" @click="pane.closeWindow()"><span class="material-symbols-outlined" aria-hidden="true">dock_to_left</span>{{ t('Settings are in the window: show them here') }}</button>
            </div>
            <template v-else>
              <h4 class="tool-title"><span class="material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>{{ tool.label }}</h4>
              <component :is="panelOf(tool).component" embedded />
            </template>
          </div>
        </div>
      </div>
      <GeoImport v-if="group.key === 'data'" />
      </div>
    </section>
    <ToolWindow v-if="windowTool && panelOf(windowTool)" :key="windowTool.id" :tool="windowTool" :component="panelOf(windowTool).component" @close="pane.closeWindow()" />
  </div>
</template>
