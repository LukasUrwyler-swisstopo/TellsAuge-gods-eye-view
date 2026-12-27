<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { t } from '../../i18n/index.js';
import { useDisplayStore } from '../stores/display.js';
import RowSlider from './RowSlider.vue';
import { closedRows, contents, rowKey, toggleRow } from './contentsState.js';

// Unterzeilen eines Layers mit mehreren Ergebnissen (z.B. DSM-DIFF): je
// Auge (sichtbar), Zoom auf das Ergebnis, Name, Exportieren (Pop-up "Export-Eigenschaften"),
// Transparenz-Regler, Kennzahlen und Papierkorb;
// mit `color` (Zeichnungen) eine Farbmarke vor dem Namen.
// Klicks gehen mit der Id an LayerPanel, das den aktuellen Stand nachliest.
// Doppelklick auf den Namen benennt um (Enter/Verlassen speichert, Esc verwirft).
// Vektor-Layer haben einen Stift ("Start Editing", features/editController.js).
const display = useDisplayStore();
const layerId = (sub) => String(sub.id).replace(/^file:/, '');
const isEditable = (sub) => Boolean(display.features?.editable?.includes(layerId(sub)));
const isEdited = (sub) => display.features?.session?.layerId === layerId(sub);
const editLabel = (sub) => (isEdited(sub) ? t('Finish editing') : t('Start editing {name}', { name: sub.name }));
const toggleEdit = (sub) => (isEdited(sub) ? display.act('stopFeatureEdit', true) : display.act('startFeatureEdit', layerId(sub)));
const props = defineProps({
  sublayers: { type: Array, required: true },
  onAction: { type: Function, default: () => {} },
  /** Der Layer dieser Unterzeilen. */
  layerId: { type: String, default: '' },
  onChoose: { type: Function, default: () => {} },
  onMenu: { type: Function, default: () => {} },
});
const keyOf = (sub) => rowKey(props.layerId, sub.id);
// Symbole unter dem Namen, wie in ArcGIS Pro: das Einzelsymbol oder die Klassen.
const symbols = computed(() => {
  const map = new Map();
  if (props.layerId === 'drawings') return map;
  for (const layer of display.contents?.layers ?? []) map.set(layer.id, layer);
  return map;
});
const symbolsOf = (sub) => symbols.value.get(layerId(sub))?.symbols ?? [];
const queryOf = (sub) => symbols.value.get(layerId(sub))?.queryText ?? '';
const hasBody = (sub) => Boolean(symbolsOf(sub).length || queryOf(sub) || sub.info || (sub.slider && sub.visible));
const swatch = (symbol) => ({ background: symbol.line ? 'none' : symbol.color, borderColor: symbol.outline || undefined, ...(symbol.line ? { borderColor: 'transparent', borderBottomColor: symbol.line } : null) });

/** Id der Unterzeile, deren Name gerade bearbeitet wird. */
const renaming = ref(null);
const nameTitle = (sub) => [sub.title, sub.renamable ? t('Double-click to rename') : ''].filter(Boolean).join('\n');

async function startRename(sub, event) {
  if (!sub.renamable) return;
  const head = event.currentTarget.closest('.data-row-sublayer-head');
  renaming.value = sub.id;
  await nextTick();
  const input = head.querySelector('.data-row-sublayer-rename');
  if (!input) return;
  // Einmal gesetzt: ein Neuzeichnen beim Tippen behält den Entwurf.
  input.value = sub.name;
  input.focus();
  input.select();
}

// Rechte Maustaste ▸ Umbenennen.
const list = ref(null);
watch(
  () => contents.renaming,
  (key) => {
    const sub = key && props.sublayers.find((entry) => keyOf(entry) === key);
    if (!sub) return;
    contents.renaming = null;
    const name = list.value?.querySelector(`[data-sublayer-id="${CSS.escape(String(sub.id))}"] .data-row-sublayer-name`);
    if (name) void startRename(sub, { currentTarget: name });
  },
);

function finishRename(sub, input, save) {
  if (renaming.value !== sub.id) return;
  renaming.value = null;
  const name = input.value.trim();
  if (save && name && name !== sub.name) props.onAction(sub.id, 'rename', name);
}

function onRenameKey(sub, event) {
  // Pfeiltasten, Esc usw. gehören dem Feld, nicht der Layerliste.
  event.stopPropagation();
  if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
  event.preventDefault();
  finishRename(sub, event.currentTarget, event.key === 'Enter');
}
</script>

<template>
  <div ref="list" class="data-row-sublayers"
    ><div
      v-for="sub in sublayers"
      :key="sub.id"
      class="data-row-sublayer"
      :class="{ 'is-off': !sub.visible, 'is-selected': contents.selected === keyOf(sub) }"
      :data-sublayer-id="sub.id"
      @contextmenu="onMenu($event, sub)"
      ><div class="data-row-sublayer-head" @click.stop="onChoose(sub.id)"
        ><button
          v-if="hasBody(sub)"
          type="button"
          class="data-row-caret"
          :aria-expanded="String(!closedRows.has(keyOf(sub)))"
          :aria-label="closedRows.has(keyOf(sub)) ? t('Expand {name}', { name: sub.name }) : t('Collapse {name}', { name: sub.name })"
          @click.stop="toggleRow(keyOf(sub))"
        ></button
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
        ><input
          v-if="renaming === sub.id"
          type="text"
          class="data-row-sublayer-rename"
          maxlength="120"
          draggable="true"
          :aria-label="t('Layer name')"
          @dragstart.prevent.stop
          @keydown="onRenameKey(sub, $event)"
          @blur="finishRename(sub, $event.currentTarget, true)"
        /><span v-else class="data-row-sublayer-name" :title="nameTitle(sub)" @dblclick="startRename(sub, $event)">{{ sub.name }}</span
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
      ><template v-if="!closedRows.has(keyOf(sub))"
      ><div v-for="(symbol, i) in symbolsOf(sub)" :key="i" class="data-row-symbol" :class="symbol.kind && `is-${symbol.kind}`"
        ><span class="data-row-symbol-swatch" :style="swatch(symbol)" aria-hidden="true"></span
        ><span v-if="symbol.label">{{ symbol.label }}</span></div
      ><div v-if="queryOf(sub)" class="data-toggle-controls-info data-row-query" :title="t('Definition query')"
        ><span class="material-symbols-outlined" aria-hidden="true">filter_alt</span><code translate="no">{{ queryOf(sub) }}</code></div
      ><RowSlider
        v-if="sub.slider && sub.visible"
        :slider="sub.slider"
        :on-input="(value) => onAction(sub.id, 'slider', value)"
      /><div v-if="sub.info" class="data-toggle-controls-info">{{ sub.info }}</div></template></div
    ></div
  >
</template>
