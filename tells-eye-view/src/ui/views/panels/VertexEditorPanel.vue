<script setup>
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Edit Features ▸ Vertex Editor: die Stützpunkte des selektierten Features als
// Liste; Koordinaten lassen sich einzeln eintippen (features/editController.js).
const display = useDisplayStore();
const view = computed(() => display.features?.vertexEditor ?? null);
const act = (name, ...args) => display.act(name, ...args);
/** Zeile wählen und den ganzen Wert markieren, damit Tippen ihn ersetzt. */
function onFocus(event, row) {
  const input = event.target;
  if (!row.active) act('activateVertex', row.index);
  requestAnimationFrame(() => document.activeElement === input && input.select());
}
</script>

<template>
  <div class="tool-pane vertex-editor" data-tool-pane="vertex-editor">
    <p class="tool-pane-note">{{ view?.hint }}</p>
    <template v-if="view?.rows">
      <label class="draw-export-field" :title="t('Coordinate system of the numbers you enter or read.')">
        <span>{{ t('Coordinate system') }}</span>
        <select :value="view.system" @change="act('setVertexSystem', $event.target.value)">
          <option v-for="option in view.systems" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
      </label>
      <table>
        <thead>
          <tr>
            <th scope="col">{{ t('No.') }}</th>
            <th v-for="axis in view.axes" :key="axis.id" scope="col">{{ axis.label }}</th>
            <th scope="col" :aria-label="t('Actions')"></th>
          </tr>
        </thead>
        <tbody>
          <template v-for="row in view.rows" :key="`${view.revision}:${row.index}`">
            <tr v-if="row.heading" class="vertex-editor-part"><th colspan="4" scope="colgroup">{{ row.heading }}</th></tr>
            <tr :class="{ 'is-active': row.active }" :aria-selected="String(row.active)">
              <td>
                <button type="button" :title="t('Show vertex {number} on the map', { number: row.number })" @click="act('activateVertex', row.index)">{{ row.number }}</button>
              </td>
              <td v-for="(axis, a) in view.axes" :key="axis.id">
                <input
                  type="text"
                  inputmode="decimal"
                  spellcheck="false"
                  autocomplete="off"
                  :value="row.values[a]"
                  :aria-label="`${axis.label} ${row.number}`"
                  @focus="onFocus($event, row)"
                  @change="act('setVertexCoordinate', row.index, a, $event.target.value)"
                />
              </td>
              <td class="vertex-editor-actions">
                <button type="button" :disabled="!row.canInsert" :title="t('Insert a vertex after this one')" :aria-label="t('Insert a vertex after this one')" @click="act('insertVertexAfter', row.index)"><span class="material-symbols-outlined" aria-hidden="true">add</span></button>
                <button type="button" :disabled="!row.canDelete" :title="t('Delete vertex')" :aria-label="t('Delete vertex')" @click="act('deleteVertexAt', row.index)"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
      <div v-if="view.pages > 1" class="tool-pane-actions vertex-editor-pages">
        <button type="button" :disabled="view.page < 1" @click="act('setVertexPage', view.page - 1)">{{ t('Back') }}</button>
        <span translate="no">{{ view.page + 1 }} / {{ view.pages }}</span>
        <button type="button" :disabled="view.page + 1 >= view.pages" @click="act('setVertexPage', view.page + 1)">{{ t('Next') }}</button>
      </div>
    </template>
    <p v-if="view?.message" class="draw-export-status" :class="`is-${view.message.kind}`" role="status">{{ view.message.text }}</p>
  </div>
</template>
