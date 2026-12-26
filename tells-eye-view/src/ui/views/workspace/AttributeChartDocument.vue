<script setup>
import { storeToRefs } from 'pinia';
import { computed, ref, watch } from 'vue';
import { CHART_STATS, CHART_TYPES, chartTables } from '../../../features/charts.js';
import { formatNumber, t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Register "Grafik - LAYER" (Ribbon ▸ Attributtabelle ▸ Visualize Statistics):
// links Felder und Diagrammart, rechts die Grafik. Mit der Maus erscheinen die
// Werte, ein Klick auf Balken oder Punkt selektiert die Features.
const MAX_ROWS = 200;
const display = useDisplayStore();
const { attributes } = storeToRefs(display);
const view = computed(() => attributes.value?.chart ?? null);
const chart = computed(() => view.value?.chart ?? null);
const set = (field, value) => display.act('setAttributeChart', field, value);
const showTable = ref(false);
const tables = computed(() => (showTable.value && chart.value ? chartTables(chart.value) : []));
const cell = (value) => (typeof value === 'number' ? formatNumber(value, { maximumFractionDigits: 4 }) : value);
const needsStat = computed(() => chart.value?.type === 'bar' && view.value.fields.some((field) => field.on && field.numeric));

const tip = ref(null);
watch(chart, () => (tip.value = null));
/** Form unter dem Zeiger; im Streudiagramm der nächste Punkt. */
function markAt(event) {
  const host = event.currentTarget;
  const index = event.target.closest?.('[data-mark]')?.dataset.mark;
  if (index !== undefined) return chart.value.marks[index];
  const svg = host.querySelector('svg');
  if (chart.value?.type !== 'scatter' || !svg) return null;
  const box = svg.getBoundingClientRect();
  const scale = chart.value.width / box.width;
  const [x, y] = [(event.clientX - box.left) * scale, (event.clientY - box.top) * scale];
  const panel = chart.value.panels.find(({ area: [a, b, c, d] }) => x >= a && x <= c && y >= b && y <= d);
  let best = -1;
  let distance = 24 ** 2;
  panel?.pixels.forEach(([px, py], i) => {
    const d = (px - x) ** 2 + (py - y) ** 2;
    if (d < distance) [best, distance] = [i, d];
  });
  if (best < 0) return null;
  const point = panel.points[best];
  return { tip: [`${cell(point.x)} / ${cell(point.y)}`, point.name || `${panel.x} / ${panel.y}`], ids: [point.id] };
}
function onMove(event) {
  const mark = markAt(event);
  const box = event.currentTarget.getBoundingClientRect();
  tip.value = mark && { lines: mark.tip, x: event.clientX - box.left + event.currentTarget.scrollLeft, y: event.clientY - box.top + event.currentTarget.scrollTop, flip: event.clientX - box.left > box.width - 240 };
}
/** Tastatur: dieselben Werte beim Fokus auf eine Form. */
function onFocus(event) {
  const mark = chart.value?.marks[event.target.closest?.('[data-mark]')?.dataset.mark];
  if (!mark) return;
  const host = event.currentTarget.getBoundingClientRect();
  const box = event.target.getBoundingClientRect();
  tip.value = { lines: mark.tip, x: box.left - host.left + Math.min(box.width, 200) / 2 + event.currentTarget.scrollLeft, y: box.top - host.top + event.currentTarget.scrollTop + 12, flip: false };
}
function onPick(event) {
  const mark = event.type === 'keydown' ? chart.value?.marks[event.target.closest?.('[data-mark]')?.dataset.mark] : markAt(event);
  if (mark?.ids?.length) display.act('selectChartMark', mark.ids, event.shiftKey ? 'add' : 'new');
}
</script>

<template>
  <article v-if="view" class="attribute-table attribute-chart">
    <aside class="attribute-chart-side">
      <label>{{ t('Layer') }}
        <select :value="view.layer" :disabled="!view.layers.length" @change="set('layer', $event.target.value)">
          <option v-for="layer in view.layers" :key="layer.value" :value="layer.value" translate="no">{{ layer.label }}</option>
        </select>
      </label>
      <fieldset>
        <legend>{{ t('Fields (up to 6)') }}</legend>
        <label v-for="field in view.fields" :key="field.name" class="attribute-table-check" :title="field.note">
          <input type="checkbox" :checked="field.on" :disabled="view.full && !field.on" @change="set('field', field.name)" />
          <span translate="no">{{ field.label }}</span>
          <span class="material-symbols-outlined" aria-hidden="true">{{ field.numeric ? 'tag' : 'title' }}</span>
        </label>
        <p v-if="!view.fields.length" class="tool-pane-note">{{ t('There is no vector layer yet: "Create new Feature" makes one, or add a file with "Add Data".') }}</p>
      </fieldset>
      <label>{{ t('Chart type') }}
        <select :value="view.type" @change="set('type', $event.target.value)">
          <option v-for="(label, value) in CHART_TYPES" :key="value" :value="value">{{ t(label) }}{{ value === 'auto' && chart ? `: ${t(CHART_TYPES[chart.type])}` : '' }}</option>
        </select>
      </label>
      <label v-if="chart?.type === 'bar' || chart?.type === 'box' || view.group || view.type === 'auto'">{{ t('Group by') }}
        <select :value="view.group" @change="set('group', $event.target.value)">
          <option value="">{{ t('No grouping') }}</option>
          <option v-for="field in view.fields" :key="field.name" :value="field.name" translate="no">{{ field.label }}</option>
        </select>
      </label>
      <label v-if="needsStat">{{ t('Bars show') }}
        <select :value="view.stat" @change="set('stat', $event.target.value)">
          <option v-for="(label, value) in CHART_STATS" :key="value" :value="value">{{ t(label) }}</option>
        </select>
      </label>
      <label v-if="view.selectedCount" class="attribute-table-check"><input type="checkbox" :checked="view.selected" @change="set('selected', $event.target.checked)" />{{ t('Only the selected features ({count})', { count: formatNumber(view.selectedCount) }) }}</label>
      <div class="gev-profile-actions attribute-chart-actions">
        <button type="button" :disabled="!chart?.svg" @click="display.act('exportAttributeChart', 'png')"><span class="material-symbols-outlined" aria-hidden="true">download</span>PNG</button>
        <button type="button" :disabled="!chart?.svg" @click="display.act('exportAttributeChart', 'csv')"><span class="material-symbols-outlined" aria-hidden="true">download</span>CSV</button>
      </div>
    </aside>
    <div class="attribute-chart-main">
      <p v-if="chart?.message" class="gev-workspace-empty">{{ chart.message }}</p>
      <template v-else>
        <!-- eslint-disable-next-line vue/no-v-html -- eigenes SVG, Texte maskiert (features/charts.js) -->
        <div class="attribute-chart-plot" @pointermove="onMove" @pointerleave="tip = null" @click="onPick" @focusin="onFocus" @focusout="tip = null" @keydown.enter="onPick">
          <div v-html="chart.svg"></div>
          <div v-if="tip" class="attribute-chart-tip" :class="{ 'is-flipped': tip.flip }" :style="{ left: `${tip.x}px`, top: `${tip.y}px` }" role="status" translate="no">
            <strong>{{ tip.lines[0] }}</strong><span v-for="(line, i) in tip.lines.slice(1)" :key="i">{{ line }}</span>
          </div>
        </div>
        <p v-if="chart.note" class="attribute-chart-note">{{ chart.note }}</p>
        <p class="attribute-chart-note">{{ t('Click a bar or point to select its features in the map and the table; Shift adds.') }}</p>
        <label class="attribute-table-check attribute-chart-note"><input v-model="showTable" type="checkbox" />{{ t('Show the values as a table') }}</label>
        <table v-for="(table, i) in tables" :key="i" class="attribute-chart-values">
          <caption translate="no">{{ table.title }}</caption>
          <thead><tr><th v-for="(name, c) in table.head" :key="c" scope="col">{{ name }}</th></tr></thead>
          <tbody><tr v-for="(row, r) in table.rows.slice(0, MAX_ROWS)" :key="r"><td v-for="(value, c) in row" :key="c" :class="{ 'is-number': typeof value === 'number' }" translate="no">{{ cell(value) }}</td></tr></tbody>
          <tfoot v-if="table.rows.length > MAX_ROWS"><tr><td :colspan="table.head.length">{{ t('The first {n} rows; the CSV export holds all.', { n: formatNumber(MAX_ROWS) }) }}</td></tr></tfoot>
        </table>
      </template>
    </div>
  </article>
</template>
