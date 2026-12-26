<script setup>
import { t } from '../../i18n/index.js';
import { useDisplayStore } from '../stores/display.js';
import RowSlider from './RowSlider.vue';

// Unterzeilen eines Layers mit mehreren Ergebnissen (z.B. DSM-DIFF): je
// Auge (sichtbar), Zoom auf das Ergebnis, Name, Exportieren (Pop-up "Export-Eigenschaften"),
// Transparenz-Regler, Kennzahlen und Papierkorb;
// mit `color` (Zeichnungen) eine Farbmarke vor dem Namen.
// Klicks gehen mit der Id an LayerPanel, das den aktuellen Stand nachliest.
// Vektor-Layer haben einen Stift ("Start Editing", features/editController.js).
const display = useDisplayStore();
const layerId = (sub) => String(sub.id).replace(/^file:/, '');
const isEditable = (sub) => Boolean(display.features?.editable?.includes(layerId(sub)));
const isEdited = (sub) => display.features?.session?.layerId === layerId(sub);
const editLabel = (sub) => (isEdited(sub) ? t('Finish editing') : t('Start editing {name}', { name: sub.name }));
const toggleEdit = (sub) => (isEdited(sub) ? display.act('stopFeatureEdit', true) : display.act('startFeatureEdit', layerId(sub)));
defineProps({
  sublayers: { type: Array, required: true },
  onAction: { type: Function, default: () => {} },
});
</script>

<template>
  <div class="data-row-sublayers"
    ><div
      v-for="sub in sublayers"
      :key="sub.id"
      class="data-row-sublayer"
      :class="{ 'is-off': !sub.visible }"
      :data-sublayer-id="sub.id"
      ><div class="data-row-sublayer-head"
        ><button
          type="button"
          class="data-row-sublayer-eye"
          :aria-pressed="String(sub.visible)"
          :aria-label="sub.visibleLabel"
          :title="sub.visibleLabel"
          @click="onAction(sub.id, 'toggle')"
          ><span class="material-symbols-outlined" aria-hidden="true">{{
            sub.visible ? 'visibility' : 'visibility_off'
          }}</span></button
        ><button
          v-if="sub.zoomable"
          type="button"
          class="data-row-sublayer-zoom"
          :aria-label="sub.zoomLabel"
          :title="sub.zoomLabel"
          @click="onAction(sub.id, 'zoom')"
          ><span class="material-symbols-outlined" aria-hidden="true">zoom_in_map</span></button
        ><span
          v-if="sub.color"
          class="data-row-sublayer-swatch"
          :style="{ background: sub.color }"
          aria-hidden="true"
        ></span
        ><span class="data-row-sublayer-name" :title="sub.title">{{ sub.name }}</span
        ><button
          v-if="isEditable(sub)"
          type="button"
          class="data-row-sublayer-edit"
          :aria-pressed="String(isEdited(sub))"
          :aria-label="editLabel(sub)"
          :title="editLabel(sub)"
          @click="toggleEdit(sub)"
          ><span class="material-symbols-outlined" aria-hidden="true">edit_note</span></button
        ><button
          v-if="sub.exportable"
          type="button"
          class="data-row-sublayer-export"
          :aria-label="sub.exportLabel"
          :title="sub.exportLabel"
          @click="onAction(sub.id, 'export')"
          ><span class="material-symbols-outlined" aria-hidden="true">download</span></button
        ><button
          type="button"
          class="data-row-sublayer-remove"
          :aria-label="sub.removeLabel"
          :title="sub.removeLabel"
          @click="onAction(sub.id, 'remove')"
          ><span class="material-symbols-outlined" aria-hidden="true">delete</span></button
        ></div
      ><RowSlider
        v-if="sub.slider && sub.visible"
        :slider="sub.slider"
        :on-input="(value) => onAction(sub.id, 'slider', value)"
      /><div v-if="sub.info" class="data-toggle-controls-info">{{ sub.info }}</div></div
    ></div
  >
</template>
