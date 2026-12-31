<script setup>
import { storeToRefs } from 'pinia';
import { computed, ref, watch } from 'vue';
import { t, tn } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import { useRibbonTools } from '../../ribbonTools.js';
import { useWindowDrag } from '../../windowDrag.js';
import BatchCell from './BatchCell.vue';
import ToolFormPanel from './ToolFormPanel.vue';

// Stapelverarbeitung (gisTools/batch.js): oben eine Zeile je Lauf, darunter die
// Einstellungen für alle Zeilen (Environments zuerst). Die Karte bleibt bedienbar.
const display = useDisplayStore();
const { batch } = storeToRefs(display);
const ribbon = useRibbonTools();
const tool = computed(() => Object.values(ribbon).flatMap((group) => group.value ?? []).find(({ id }) => id === batch.value?.toolId) ?? null);
const act = (id, payload) => display.act('batchAction', id, payload);
const root = ref(null);
const { style, onDown } = useWindowDrag(root);

// Mehrere Werte einer Spalte wählen: je Wert eine Zeile.
const picking = ref(null);
const pickOptions = computed(() => {
  const options = new Map();
  for (const row of batch.value?.rows ?? []) for (const option of row.cells[picking.value?.id]?.options ?? []) if (!options.has(option.value) && !option.disabled) options.set(option.value, option.label);
  return [...options].map(([value, label]) => ({ value, label }));
});
const usedIn = (id) => [...new Set((batch.value?.rows ?? []).map((row) => row.cells[id]?.value).filter((value) => value !== undefined && value !== null && value !== ''))];
/** Neue Werte mit jeder Zeile verbinden: nur sinnvoll, wenn sich die Zeilen sonst unterscheiden. */
const canCombine = computed(() => (batch.value?.columns ?? []).some(({ id, many }) => many && id !== picking.value?.id && usedIn(id).length > 1));
function pick(column) {
  picking.value = picking.value?.id === column.id ? null : { id: column.id, label: column.label, values: usedIn(column.id), combine: true };
}
function takePick() {
  const { id, values, combine } = picking.value;
  // Reihenfolge der Liste, nicht der Klicks.
  const order = pickOptions.value.map(({ value }) => value).filter((value) => values.includes(value));
  act('fillColumn', { column: id, values: order, combine: combine && canCombine.value });
  picking.value = null;
}
watch(() => batch.value?.toolId, () => (picking.value = null));
const icon = { ok: 'check', error: 'close', busy: 'play_arrow', waiting: 'more_horiz', idle: '' };
</script>

<template>
  <Teleport to="body">
    <section v-if="batch" ref="root" class="draw-export tool-window batch-window" :style="style" role="dialog" aria-labelledby="batch-title">
      <header class="draw-export-head tool-window-head" @pointerdown="onDown">
        <span class="material-symbols-outlined" aria-hidden="true">table_view</span>
        <strong id="batch-title">{{ t('Batch processing') }}{{ tool ? ` · ${tool.label}` : '' }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close the window')" :title="t('Close the window')" @click="act('close')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body batch-body ui-scroll">
        <p class="draw-export-note">{{ t('One row = one calculation with its own input. The rows run one after the other; an error stops only its own row. The settings below the table apply to all rows.') }}</p>

        <div class="batch-table-wrap ui-scroll">
          <table class="batch-table">
            <thead>
              <tr>
                <th scope="col">{{ t('Row') }}</th>
                <th v-for="column in batch.columns" :key="column.id" scope="col" :title="column.title || undefined" :class="{ 'is-wide': column.wide }">
                  <span>{{ column.label }}</span>
                  <span class="batch-head-tools">
                    <button v-if="column.many" type="button" class="tool-pane-icon" :aria-expanded="String(picking?.id === column.id)" :aria-label="t('Choose several: one row per value')" :title="t('Choose several: one row per value')" :disabled="batch.busy" @click="pick(column)"><span class="material-symbols-outlined" aria-hidden="true">playlist_add</span></button>
                    <button v-if="batch.rows.length > 1 && column.id !== 'name'" type="button" class="tool-pane-icon" :aria-label="t('Value of row 1 in all rows')" :title="t('Value of row 1 in all rows')" :disabled="batch.busy" @click="act('fillDown', column.id)"><span class="material-symbols-outlined" aria-hidden="true">arrow_downward</span></button>
                  </span>
                </th>
                <th scope="col">{{ t('Status') }}</th>
                <th scope="col" :aria-label="t('Edit rows')"></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, index) in batch.rows" :key="row.id" :class="`is-${row.status}`">
                <th scope="row">{{ index + 1 }}</th>
                <td v-for="column in batch.columns" :key="column.id" :class="{ 'is-wide': column.wide }">
                  <BatchCell v-if="row.cells[column.id]" :field="row.cells[column.id]" :label="`${t('Row')} ${index + 1} · ${column.label}`" :disabled="batch.busy || row.loading" @change="display.act('batchCell', row.id, column.id, $event)" />
                  <span v-else aria-hidden="true">–</span>
                </td>
                <td class="batch-status">
                  <span class="batch-state"><span v-if="icon[row.status]" class="material-symbols-outlined" aria-hidden="true">{{ icon[row.status] }}</span>{{ row.loading ? t('Reading …') : row.statusText }}{{ row.progress != null ? ` ${Math.round(row.progress * 100)} %` : '' }}</span>
                  <small v-if="row.message" class="batch-message" :class="{ 'is-warn': row.warn }" :title="row.message">{{ row.message }}</small>
                  <small v-for="name in row.outputs" :key="name" translate="no">{{ name }}</small>
                </td>
                <td class="batch-row-tools">
                  <button v-if="row.report" type="button" class="tool-pane-icon" :aria-label="t('Report as PDF')" :title="t('Report as PDF')" :disabled="batch.busy" @click="act('report', row.id)"><span class="material-symbols-outlined" aria-hidden="true">picture_as_pdf</span></button>
                  <button type="button" class="tool-pane-icon" :aria-label="t('Copy row')" :title="t('Copy row')" :disabled="batch.busy || batch.full" @click="act('copy', row.id)"><span class="material-symbols-outlined" aria-hidden="true">content_copy</span></button>
                  <button type="button" class="tool-pane-icon is-danger" :aria-label="t('Remove row')" :title="t('Remove row')" :disabled="batch.busy || batch.rows.length < 2" @click="act('remove', row.id)"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <fieldset v-if="picking" class="batch-pick">
          <legend>{{ picking.label }}: {{ t('one row per ticked value') }}</legend>
          <div class="batch-pick-list ui-scroll">
            <label v-for="option in pickOptions" :key="option.value" class="check-choice-item">
              <input v-model="picking.values" type="checkbox" :value="option.value" />
              <span translate="no">{{ option.label }}</span>
            </label>
          </div>
          <label v-if="canCombine" class="check-choice-item batch-combine"><input v-model="picking.combine" type="checkbox" /><span>{{ t('Combine every new value with all existing rows') }}</span></label>
          <div class="tool-pane-actions">
            <button type="button" @click="picking.values = pickOptions.map(({ value }) => value)">{{ t('All') }}</button>
            <button type="button" @click="picking.values = []">{{ t('None', { context: 'batch' }) }}</button>
            <button type="button" @click="picking = null">{{ t('Cancel') }}</button>
            <button type="button" class="is-primary" :disabled="!picking.values.length" @click="takePick">{{ t('Apply') }}</button>
          </div>
        </fieldset>

        <div class="tool-pane-actions">
          <button type="button" :disabled="batch.busy || batch.full" @click="act('add')"><span class="material-symbols-outlined" aria-hidden="true">add</span>{{ t('Add row') }}</button>
          <button type="button" :disabled="batch.busy" :title="t('Reads the map view, the polygons and the inputs again. The rows keep their values.')" @click="act('reread')"><span class="material-symbols-outlined" aria-hidden="true">refresh</span>{{ t('Read lists again') }}</button>
        </div>

        <details class="batch-shared" open>
          <summary>{{ t('Environments') }} <small>{{ t('for all rows') }}</small></summary>
          <ToolFormPanel :source="{ open: true, busy: batch.busy, fields: batch.environment }" :on-field="(id, value) => display.act('batchShared', id, value)" embedded />
        </details>
        <details v-if="batch.settings.length" class="batch-shared">
          <summary>{{ t('More settings') }} <small>{{ t('for all rows') }}</small></summary>
          <ToolFormPanel :source="{ open: true, busy: batch.busy, fields: batch.settings }" :on-field="(id, value) => display.act('batchShared', id, value)" embedded />
        </details>
      </div>
      <footer class="draw-export-foot batch-foot">
        <span class="batch-count" role="status">{{ t('{done} of {all} rows done', { done: batch.done, all: batch.rows.length }) }}{{ batch.failed ? ` · ${t('{n} failed', { n: batch.failed })}` : '' }}</span>
        <button v-if="batch.hasFigures" type="button" :disabled="batch.busy" @click="act('csv')"><span class="material-symbols-outlined" aria-hidden="true">download</span>{{ t('Figures as CSV') }}</button>
        <button v-if="batch.busy" type="button" @click="act('cancel')">{{ t('Cancel') }}</button>
        <button v-else type="button" @click="act('close')">{{ t('Close') }}</button>
        <button type="button" class="is-primary" :disabled="batch.busy" @click="act('run')">{{ batch.pending ? tn(batch.pending, 'Calculate {count} row', 'Calculate {count} rows') : t('Calculate all again') }}</button>
      </footer>
    </section>
  </Teleport>
</template>
