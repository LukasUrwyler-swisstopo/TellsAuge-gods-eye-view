<script setup>
import { storeToRefs } from 'pinia';
import { computed, h, nextTick, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import { TOOL_GROUPS, useRibbonTools } from '../../ribbonTools.js';
import { useDisplayStore } from '../../stores/display.js';
import { showToolOnTop } from '../../toolPaneScroll.js';
import { revealToolPane, useToolPaneStore } from '../../stores/toolPane.js';
import CoordinateEntryDialog from './CoordinateEntryDialog.vue';
import DrawControls from './DrawControls.vue';
import DsmDiffPanel from './DsmDiffPanel.vue';
import GeoImport from './GeoImport.vue';
import MapLayoutDialog from './MapLayoutDialog.vue';
import MeasurePanel from './MeasurePanel.vue';
import ProfilePanel from './ProfilePanel.vue';
import StacMonitorPanel from './StacMonitorPanel.vue';
import SwipePanel from './SwipePanel.vue';
import ToolFormPanel from './ToolFormPanel.vue';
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
const { expanded, focus } = storeToRefs(pane);
const display = useDisplayStore();

const LABELS = {
  view: () => t('View'),
  search: () => t('Search', { context: 'tool group' }),
  analysis: () => t('Analysis', { context: 'tool group' }),
  heights: () => t('Raster DSM/DTM functions'),
  pointcloud: () => t('DSM/DTM point cloud functions'),
  selection: () => t('Selection', { context: 'tool group' }),
  createFeatures: () => t('Create Features'),
  edit: () => t('Edit Features'),
  attributes: () => t('Attribute table'),
  create: () => t('Create', { context: 'tool group' }),
  data: () => t('Data', { context: 'tool group' }),
  share: () => t('Share', { context: 'tool group' }),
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
    ['stac-search', 'contours', 'hillshade', 'slope-aspect', 'zonal-stats', 'point-series', 'pc-dsm', 'pc-stats', 'pc-section', 'vpc'].map((id) => [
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

// Gewählt: das Werkzeug mit seinem Namen zuoberst im Pane zeigen.
watch(focus, async (next) => {
  if (!next) return;
  await nextTick();
  const catalog = document.getElementById('tool-catalog');
  const item = catalog?.querySelector(`[data-tool-item="${CSS.escape(next.id)}"]`);
  if (item) showToolOnTop(item, catalog);
});
</script>

<template>
  <div id="tool-catalog" class="tool-catalog">
    <section v-for="group in groups" :key="group.key" class="tool-catalog-group" :data-group="group.key">
      <h3 class="tool-catalog-heading">{{ group.label }}</h3>
      <div v-if="group.key === 'createFeatures'" class="tool-catalog-item" data-tool-item="draw">
        <DrawControls />
      </div>
      <div v-if="group.buttons.length" class="pp-toggle-group">
        <div
          v-for="tool in group.buttons"
          :key="tool.id"
          class="tool-catalog-item"
          :class="{ 'is-open': isOpen(tool) }"
          :data-tool-item="tool.id"
        >
          <div class="tool-catalog-row">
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
            <component :is="panelOf(tool).component" embedded />
          </div>
        </div>
      </div>
      <GeoImport v-if="group.key === 'data'" />
    </section>
  </div>
</template>
