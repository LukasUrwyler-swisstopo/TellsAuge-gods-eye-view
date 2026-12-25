<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import ToolFormPanel from './ToolFormPanel.vue';

// Pop-up "Export-Eigenschaften" (export/exportDialog.js): erscheint bei
// jedem Export, egal über welchen Weg (Contents Pane, Werkzeug, Ribbon).
// Dieselben Felder wie die Werkzeuge (ToolFormPanel.vue), im Rahmen und Stil
// des Zeichnungsexports.
const display = useDisplayStore();
const { exportDialog: view } = storeToRefs(display);
const field = (id, value) => display.act('exportField', id, value);
const action = (id) => display.act('exportAction', id);
</script>

<template>
  <Teleport to="body">
    <section
      v-if="view?.open"
      class="draw-export export-properties"
      role="dialog"
      aria-labelledby="export-properties-title"
      @keydown.esc.stop="action('close')"
    >
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">download</span>
        <strong id="export-properties-title">{{ view.title }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="action('close')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body ui-scroll">
        <p class="export-properties-subtitle" :title="view.subtitle">{{ view.subtitle }}</p>
        <ToolFormPanel :source="view" :on-field="field" :on-action="action" embedded />
      </div>
    </section>
  </Teleport>
</template>
