<script setup>
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import { TOOL_GROUPS, useRibbonTools } from '../../ribbonTools.js';
import DrawControls from './DrawControls.vue';
import GeoImport from './GeoImport.vue';

// Bereich "Werkzeuge": alle Werkzeuge des Ribbons, nach seinen Gruppen
// geordnet. Zeichnen (mit Form und Farbe) und Importieren (mit der
// Dateiliste) bringen ihre eigenen Bedienelemente mit.
const tools = useRibbonTools();
const LABELS = {
  search: () => t('Search', { context: 'tool group' }),
  analysis: () => t('Analysis', { context: 'tool group' }),
  geoprocessing: () => t('Geoprocessing', { context: 'tool group' }),
  create: () => t('Create', { context: 'tool group' }),
  data: () => t('Data', { context: 'tool group' }),
  share: () => t('Share', { context: 'tool group' }),
};
const groups = computed(() =>
  TOOL_GROUPS.map((key) => ({
    key,
    label: LABELS[key](),
    // Importieren steht mit seiner Dateiliste in GeoImport.
    buttons: (tools[key]?.value ?? []).filter((tool) => tool.id !== 'import'),
  })),
);
</script>

<template>
  <div id="tool-catalog" class="tool-catalog">
    <section v-for="group in groups" :key="group.key" class="tool-catalog-group" :data-group="group.key">
      <h3 class="tool-catalog-heading">{{ group.label }}</h3>
      <div v-if="group.buttons.length" class="pp-toggle-group">
        <UiButton
          v-for="tool in group.buttons"
          :key="tool.id"
          class="pp-toggle-btn"
          :data-tool="tool.id"
          :pressed="tool.pressed"
          pressed-class="active"
          :title="tool.title"
          @click="tool.run()"
        >
          <span class="pp-icon material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>
          <span class="pp-label">{{ tool.label }}</span>
        </UiButton>
      </div>
      <DrawControls v-if="group.key === 'create'" />
      <GeoImport v-if="group.key === 'data'" />
    </section>
  </div>
</template>
