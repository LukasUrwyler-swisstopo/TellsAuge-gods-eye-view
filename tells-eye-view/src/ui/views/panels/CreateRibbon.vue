<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import { useWorkspaceStore } from '../../stores/workspace.js';
import { activateTool } from '../../toolExclusivity.js';
import { toolTip, useRibbonTools } from '../../ribbonTools.js';
import { revealToolPane } from '../../stores/toolPane.js';

// Ribbon-Gruppe "Create Features" (Layout ArcGIS Pro), rechts neben
// "Selection": KML-draw, "Create new Feature" und "Start Editing".
// KML-draw (schnell Formen zeichnen und als KML speichern) ist dasselbe Werkzeug wie im Bereich "Werkzeuge", der für die
// Optionen (Form, Farbe) mit aufgeht. "Karte erstellen" steht in "Create".
const display = useDisplayStore();
const { createFeatures: tools } = useRibbonTools();
const { draw } = storeToRefs(display);
const workspace = useWorkspaceStore();

function toggleDraw() {
  if (draw.value?.active) {
    display.act('toggleDraw');
    return;
  }
  // Einschalten: andere Werkzeuge abwählen, die Optionen (Form, Farbe) zeigen.
  activateTool(
    'draw',
    () => {
      display.act('toggleDraw');
      revealToolPane('draw');
    },
    { display, workspace },
  );
}
</script>

<template>
  <div id="create-features-ribbon" role="toolbar" :aria-label="t('Create Features')">
    <button
      type="button"
      class="analysis-tool"
      :class="{ active: draw?.active }"
      data-tool="draw"
      :aria-pressed="String(Boolean(draw?.active))"
      :title="toolTip({ label: t('KML-draw'), title: t('Quickly draw polygons, lines and pins and save them as KML') })"
      @click="toggleDraw"
    >
      <span class="material-symbols-outlined" aria-hidden="true">draw</span>
      <span class="analysis-tool-label">{{ t('KML-draw') }}</span>
    </button>
    <button
      v-for="tool in tools"
      :key="tool.id"
      type="button"
      class="analysis-tool"
      :class="{ active: tool.pressed }"
      :data-tool="tool.id"
      :aria-pressed="String(tool.pressed)"
      :title="toolTip(tool)"
      @click="tool.run()"
    >
      <span class="material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>
      <span class="analysis-tool-label">{{ tool.label }}</span>
    </button>
  </div>
</template>
