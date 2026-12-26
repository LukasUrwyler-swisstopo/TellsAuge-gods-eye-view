<script setup>
import { storeToRefs } from 'pinia';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { cellText, isEmpty, isNumberType } from '../../../features/attributes.js';
import { fieldValue } from '../../../features/style.js';
import { formatNumber, t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import { revealToolPane } from '../../stores/toolPane.js';

// Register "Attributtabelle - LAYER" (features/attributeController.js): eine
// Zeile je Feature. Klick selektiert (Ctrl, Shift wie in ArcGIS Pro),
// Doppelklick ändert einen Wert, Klick auf den Spaltenkopf sortiert. Gezeichnet
// werden nur die sichtbaren Zeilen, damit auch grosse Layer flüssig bleiben.
const props = defineProps({ layerId: { type: String, required: true } });
const ROW = 24;
const display = useDisplayStore();
const { attributes } = storeToRefs(display);
const table = computed(() => attributes.value?.tables?.[props.layerId] ?? null);
const act = (name, ...args) => display.act(name, props.layerId, ...args);

// ── Zeilen: filtern, sortieren ──
const sort = ref({ field: '', down: false });
const search = ref('');
const onlySelected = ref(false);
const column = (name) => table.value?.columns.find((entry) => entry.name === name) ?? null;
// '@name' zeigt nur den eigenen Namen, nicht die automatische Beschriftung.
const valueOf = (feature, col) => (col.name === '@name' ? feature.name : fieldValue(feature, col.name));
const show = (feature, col) => {
  const value = valueOf(feature, col);
  return col.computed && !isEmpty(value) ? formatNumber(value, { maximumFractionDigits: 2, minimumFractionDigits: 2 }) : cellText(col, value);
};
const rows = computed(() => {
  if (!table.value) return [];
  const { features, columns, selected } = table.value;
  let list = features.map((feature, index) => ({ feature, number: index + 1 }));
  if (onlySelected.value) list = list.filter(({ feature }) => selected.has(feature.id));
  const needle = search.value.trim().toLowerCase();
  if (needle) list = list.filter(({ feature }) => columns.some((col) => show(feature, col).toLowerCase().includes(needle)));
  const by = column(sort.value.field);
  if (!by) return sort.value.field === '#' && sort.value.down ? list.reverse() : list;
  const keyed = list.map((row) => ({ row, key: valueOf(row.feature, by) }));
  const way = sort.value.down ? -1 : 1;
  // Leere Werte stehen immer am Schluss.
  keyed.sort((a, b) => {
    if (isEmpty(a.key) || isEmpty(b.key)) return Number(isEmpty(a.key)) - Number(isEmpty(b.key));
    return way * (typeof a.key === 'number' && typeof b.key === 'number' ? a.key - b.key : cellText(by, a.key).localeCompare(cellText(by, b.key), undefined, { numeric: true }));
  });
  return keyed.map(({ row }) => row);
});
function sortBy(name, event = null) {
  // Ctrl+Klick wählt mehrere Spalten für die Grafik, ohne umzusortieren.
  if (name !== '#' && (event?.ctrlKey || event?.metaKey)) {
    act('chooseAttributeField', name, true);
    return;
  }
  sort.value = { field: name, down: sort.value.field === name && !sort.value.down };
  if (name !== '#') act('chooseAttributeField', name);
}
const ariaSort = (name) => (sort.value.field !== name ? 'none' : sort.value.down ? 'descending' : 'ascending');

// ── Sichtbarer Ausschnitt ──
const scroller = ref(null);
const top = ref(0);
const height = ref(600);
let observer = null;
onMounted(() => {
  if (typeof ResizeObserver !== 'function' || !scroller.value) return;
  observer = new ResizeObserver(([entry]) => (height.value = entry.contentRect.height));
  observer.observe(scroller.value);
});
onBeforeUnmount(() => observer?.disconnect());
const first = computed(() => Math.max(0, Math.min(Math.floor(top.value / ROW) - 8, rows.value.length - 1)));
const visible = computed(() => rows.value.slice(first.value, first.value + Math.ceil(height.value / ROW) + 18));
/** Spaltenbreite nach Titel und den ersten Werten. */
const template = computed(() => {
  const sample = (table.value?.features ?? []).slice(0, 60);
  const widths = (table.value?.columns ?? []).map((col) => {
    const longest = Math.max(col.label.length + 3, ...sample.map((feature) => show(feature, col).length));
    return `${Math.min(320, Math.max(90, longest * 7 + 20))}px`;
  });
  return ['64px', ...widths].join(' ');
});

// ── Selektion ──
let anchor = null;
function pick(event, row, index) {
  const { id } = row.feature;
  if (event.shiftKey && anchor !== null) {
    const [from, to] = [Math.min(anchor, index), Math.max(anchor, index)];
    act('selectAttributeRows', rows.value.slice(from, to + 1).map((entry) => entry.feature.id), event.ctrlKey || event.metaKey ? 'add' : 'new');
    return;
  }
  anchor = index;
  act('selectAttributeRows', [id], event.ctrlKey || event.metaKey ? 'toggle' : 'new');
}
watch([sort, search, onlySelected], () => (anchor = null));

// ── Werte ändern ──
const editing = ref(null);
const isEditing = (row, col) => editing.value?.id === row.feature.id && editing.value?.name === col.name;
async function edit(row, col) {
  if (!col?.editable || !row) return;
  editing.value = { id: row.feature.id, name: col.name };
  await nextTick();
  const input = scroller.value?.querySelector('.attribute-table-input');
  input?.focus();
  input?.select?.();
}
function finish(event, row, col) {
  if (!isEditing(row, col)) return;
  editing.value = null;
  act('setAttributeCell', row.feature.id, col.name, event.target.value);
}
function onKey(event, row, col, index) {
  if (event.key === 'Escape') editing.value = null;
  else if (event.key === 'Enter') finish(event, row, col);
  else if (event.key === 'Tab') {
    // Tab: übernehmen und zur nächsten Spalte bzw. Zeile.
    const cols = table.value.columns.filter((entry) => entry.editable);
    const at = cols.findIndex((entry) => entry.name === col.name) + (event.shiftKey ? -1 : 1);
    const nextRow = rows.value[index + (at < 0 ? -1 : at >= cols.length ? 1 : 0)];
    const nextCol = cols[(at + cols.length) % cols.length];
    finish(event, row, col);
    if (nextRow) void edit(nextRow, nextCol);
  } else return;
  event.preventDefault();
  event.stopPropagation();
}
/** Rückgängig mit der Tastatur; bei laufendem Editieren macht es editController.js. */
function onTableKey(event) {
  if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.target.closest('input, select')) return;
  const key = event.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  event.preventDefault();
  act(key === 'y' || event.shiftKey ? 'redoAttributes' : 'undoAttributes');
}
const summary = computed(() => {
  const total = table.value?.features.length ?? 0;
  const parts = [t('{selected} of {total} features selected', { selected: formatNumber(table.value?.selected.size ?? 0), total: formatNumber(total) })];
  if (rows.value.length !== total) parts.push(t('{count} shown', { count: formatNumber(rows.value.length) }));
  return parts.join(' · ');
});
</script>

<template>
  <article v-if="table" class="attribute-table" :data-layer="layerId" @keydown="onTableKey">
    <header class="attribute-table-bar gev-profile-actions">
      <button type="button" :disabled="table.readOnly" @click="revealToolPane('add-field')"><span class="material-symbols-outlined" aria-hidden="true">playlist_add</span>{{ t('Add Field') }}</button>
      <button type="button" :disabled="table.readOnly" @click="revealToolPane('edit-field')"><span class="material-symbols-outlined" aria-hidden="true">edit_attributes</span>{{ t('Edit Field') }}</button>
      <button type="button" :disabled="table.readOnly" @click="revealToolPane('calculate-field')"><span class="material-symbols-outlined" aria-hidden="true">calculate</span>{{ t('Calculate Field') }}</button>
      <button type="button" @click="revealToolPane('field-statistics')"><span class="material-symbols-outlined" aria-hidden="true">bar_chart</span>{{ t('Statistics') }}</button>
      <button type="button" :title="t('Chart of the chosen columns (Ctrl+click on column headings chooses several)')" @click="act('openAttributeChart')"><span class="material-symbols-outlined" aria-hidden="true">insert_chart</span>{{ t('Visualize Statistics') }}</button>
      <span class="attribute-table-gap" aria-hidden="true"></span>
      <button type="button" class="is-icon" :disabled="!table.canUndo" :title="t('Undo')" :aria-label="t('Undo')" @click="act('undoAttributes')"><span class="material-symbols-outlined" aria-hidden="true">undo</span></button>
      <button type="button" class="is-icon" :disabled="!table.canRedo" :title="t('Redo')" :aria-label="t('Redo')" @click="act('redoAttributes')"><span class="material-symbols-outlined" aria-hidden="true">redo</span></button>
      <span class="attribute-table-gap" aria-hidden="true"></span>
      <button type="button" class="is-icon" :title="t('Select by attribute')" :aria-label="t('Select by attribute')" @click="revealToolPane('select-attributes')"><span class="material-symbols-outlined" aria-hidden="true">filter_alt</span></button>
      <button type="button" class="is-icon" :disabled="!table.selected.size" :title="t('Zoom to selection')" :aria-label="t('Zoom to selection')" @click="display.act('zoomToSelectedFeatures')"><span class="material-symbols-outlined" aria-hidden="true">zoom_in_map</span></button>
      <button type="button" class="is-icon" :disabled="!table.selected.size" :title="t('Deselect')" :aria-label="t('Deselect')" @click="display.act('deselectFeatures')"><span class="material-symbols-outlined" aria-hidden="true">deselect</span></button>
      <button type="button" class="is-icon" :disabled="!table.features.length" :title="table.selected.size ? t('Export the selected features') : t('Export')" :aria-label="t('Export')" @click="act('exportAttributes')"><span class="material-symbols-outlined" aria-hidden="true">download</span></button>
      <label class="attribute-table-search"><input v-model="search" type="search" :placeholder="t('Filter rows …')" :aria-label="t('Filter rows …')" /></label>
      <label class="attribute-table-check"><input v-model="onlySelected" type="checkbox" />{{ t('Only selected') }}</label>
    </header>
    <p v-if="table.message" class="attribute-table-message" role="status">{{ table.message.text }}</p>
    <div ref="scroller" class="attribute-table-scroll" role="grid" :aria-label="table.name" :aria-rowcount="rows.length + 1" aria-multiselectable="true" tabindex="0" @scroll.passive="top = $event.target.scrollTop">
      <div class="attribute-table-row is-head" role="row" :style="{ gridTemplateColumns: template }">
        <button type="button" role="columnheader" :aria-sort="ariaSort('#')" :title="t('Original order')" @click="sortBy('#')">#</button>
        <button v-for="col in table.columns" :key="col.name" type="button" role="columnheader" :class="{ 'is-active': table.chosen.includes(col.name), 'is-computed': col.computed }" :aria-sort="ariaSort(col.name)" :title="`${col.label}${col.note ? `\n${col.note}` : ''}\n${t('Click: sort and use this column in the field tools. Ctrl+click: choose several columns for the chart.')}`" @click="sortBy(col.name, $event)">
          <span translate="no">{{ col.label }}</span><span v-if="sort.field === col.name" class="material-symbols-outlined" aria-hidden="true">{{ sort.down ? 'arrow_downward' : 'arrow_upward' }}</span>
        </button>
      </div>
      <div class="attribute-table-body" role="rowgroup" :style="{ height: `${rows.length * ROW}px` }">
        <div
          v-for="(row, i) in visible"
          :key="row.feature.id"
          class="attribute-table-row"
          role="row"
          :class="{ 'is-selected': table.selected.has(row.feature.id) }"
          :aria-selected="String(table.selected.has(row.feature.id))"
          :aria-rowindex="first + i + 2"
          :style="{ gridTemplateColumns: template, transform: `translateY(${(first + i) * ROW}px)` }"
          @click="pick($event, row, first + i)"
        >
          <span role="rowheader">{{ row.number }}</span>
          <template v-for="col in table.columns" :key="col.name">
            <select v-if="isEditing(row, col) && col.type === 'boolean'" class="attribute-table-input" :value="String(valueOf(row.feature, col) ?? '')" @click.stop @change="finish($event, row, col)" @blur="editing = null" @keydown="onKey($event, row, col, first + i)">
              <option value="">{{ t('(empty)') }}</option>
              <option value="true">{{ t('Yes') }}</option>
              <option value="false">{{ t('No') }}</option>
            </select>
            <input v-else-if="isEditing(row, col)" class="attribute-table-input" type="text" :value="cellText(col, valueOf(row.feature, col))" spellcheck="false" :aria-label="col.label" @click.stop @blur="finish($event, row, col)" @keydown="onKey($event, row, col, first + i)" />
            <span v-else role="gridcell" :class="{ 'is-number': isNumberType(col.type), 'is-computed': col.computed }" :title="show(row.feature, col)" translate="no" @dblclick="edit(row, col)">{{ show(row.feature, col) }}</span>
          </template>
        </div>
      </div>
      <p v-if="!rows.length" class="gev-workspace-empty">{{ table.features.length ? t('No row matches the filter.') : t('The layer has no features yet.') }}</p>
    </div>
    <footer class="attribute-table-foot">
      <span>{{ summary }}</span>
      <span>{{ table.readOnly ? t('Calculated layer, read-only: "Start Editing" makes a copy you can edit.') : t('Double-click a cell to change it; changes apply to this session, save them with Export.') }}</span>
    </footer>
  </article>
  <p v-else class="gev-workspace-empty">{{ t('This tab has no content any more.') }}</p>
</template>
