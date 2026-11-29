<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import { usePanelChromeStore } from '../../stores/panelChrome.js';
import { useWorkspaceStore } from '../../stores/workspace.js';
import { activateTool } from '../../toolExclusivity.js';
import { useRibbonTools } from '../../ribbonTools.js';

// Ribbon-Gruppe "Create" (Layout ArcGIS Pro): Zeichnen und Karte erstellen.
// Zeichnen ist dasselbe Werkzeug wie im Bereich "Werkzeuge", der für die
// Optionen (Form, Farbe) mit aufgeht; "Karte erstellen" öffnet den Dialog
// des Kartenlayouts (print/mapLayout.js), die Karte dann ein Register.
const display = useDisplayStore();
const { create: tools } = useRibbonTools();
const { draw } = storeToRefs(display);
const chrome = usePanelChromeStore();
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
      if (chrome.panels['utilities-panel']?.collapsed !== false) chrome.act('toggle', 'utilities-panel');
      display.act('toggleDraw');
    },
    { display, workspace },
  );
}
</script>

<template>
  <div id="create-ribbon" role="toolbar" :aria-label="t('Create')">
    <button
      type="button"
      class="analysis-tool"
      :class="{ active: draw?.active }"
      data-tool="draw"
      :aria-pressed="String(Boolean(draw?.active))"
      :title="t('Draw on the world — click vertices, double-click or Enter to finish, Esc to cancel')"
      @click="toggleDraw"
    >
      <span class="material-symbols-outlined" aria-hidden="true">draw</span>
      <span class="analysis-tool-label">{{ t('Draw') }}</span>
    </button>
    <button
      v-for="tool in tools"
      :key="tool.id"
      type="button"
      class="analysis-tool"
      :class="{ active: tool.pressed }"
      :data-tool="tool.id"
      :aria-pressed="String(tool.pressed)"
      :title="tool.title"
      @click="tool.run()"
    >
      <span class="material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>
      <span class="analysis-tool-label">{{ tool.label }}</span>
    </button>
  </div>
</template>
