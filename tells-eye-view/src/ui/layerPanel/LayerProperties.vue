<script setup>
import { storeToRefs } from 'pinia';
import { computed, ref, watch } from 'vue';
import { formatNumber, t } from '../../i18n/index.js';
import CheckChoice from '../kit/CheckChoice.vue';
import { useDisplayStore } from '../stores/display.js';
import { useLayerPanesStore } from '../stores/layerPanes.js';
import { applyQuery, MAX_CLAUSES } from '../../features/layerQuery.js';
import { hubIdOf } from './contentsState.js';

// Pop-up "Layer-Eigenschaften" (rechte Maustaste im Contents Pane): Allgemein,
// Quelle und bei Vektor-Layern die Definitionsabfrage.
const display = useDisplayStore();
const { view } = storeToRefs(useLayerPanesStore());
const act = (name, ...args) => display.act(name, ...args);
const dialog = computed(() => display.contents?.properties ?? null);
const item = computed(() => view.value?.layers.find((layer) => layer.id === dialog.value?.layerId) ?? null);
const sub = computed(() => item.value?.controls?.sublayers?.find((entry) => entry.id === dialog.value?.subId) ?? null);
const hubId = computed(() => (dialog.value ? hubIdOf(dialog.value.layerId, dialog.value.subId) : null));
const vector = computed(() => (hubId.value ? display.contents.layers.find((layer) => layer.id === hubId.value) ?? null : null));
const name = computed(() => sub.value?.name ?? vector.value?.name ?? item.value?.name ?? dialog.value?.name ?? '');
const slider = computed(() => sub.value?.slider ?? item.value?.controls?.slider ?? null);
/** Register aus features/layerDetails.js: Quelle, Ausdehnung, Koordinatensystem … */
const details = computed(() => dialog.value?.details ?? []);
const tabs = computed(() => [
  { id: 'general', label: t('General') },
  ...details.value,
  ...(vector.value && vector.value.kind !== 'result' ? [{ id: 'query', label: t('Definition query') }] : []),
]);
const tab = computed(() => (tabs.value.some(({ id }) => id === dialog.value?.tab) ? dialog.value.tab : 'general'));
const detail = computed(() => details.value.find(({ id }) => id === tab.value) ?? null);
/** Pfeiltasten wechseln das Register (WAI-ARIA "tabs"). */
function onTabKey(event) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  const at = tabs.value.findIndex(({ id }) => id === tab.value);
  const next = tabs.value[(at + step + tabs.value.length) % tabs.value.length].id;
  act('setLayerPropertiesTab', next);
  event.currentTarget.querySelector(`[data-properties-tab="${next}"]`)?.focus();
  event.preventDefault();
}
function zoom() {
  if (sub.value) view.value.actions.sublayer(dialog.value.layerId, dialog.value.subId, 'zoom');
  else view.value.actions.zoom(dialog.value.layerId);
}

function rename(value) {
  const next = value.trim();
  if (next && next !== name.value) view.value.actions.sublayer(dialog.value.layerId, dialog.value.subId, 'rename', next);
}
function setTransparency(value) {
  if (sub.value) view.value.actions.sublayer(dialog.value.layerId, dialog.value.subId, 'slider', value);
  else view.value.actions.slider(dialog.value.layerId, slider.value.id, value);
}
const visible = computed(() => (sub.value ? sub.value.visible : Boolean(item.value?.toggle?.classes?.active)));
function setVisible() {
  if (sub.value) view.value.actions.sublayer(dialog.value.layerId, dialog.value.subId, 'toggle');
  else view.value.actions.toggle(dialog.value.layerId);
}

// ── Definitionsabfrage: ein Entwurf, der erst mit "Anwenden" gilt ──
const OPERATORS = computed(() => [
  ['=', t('is equal to')], ['!=', t('is not equal to')], ['>', t('is greater than')], ['>=', t('is at least')], ['<', t('is less than')], ['<=', t('is at most')], ['contains', t('contains the text')], ['empty', t('is empty')],
]);
const draft = ref({ match: 'all', clauses: [] });
const blank = () => ({ field: vector.value?.fields.find(({ value }) => !value.startsWith('@'))?.value ?? '@name', operator: '=', value: '' });
watch(
  () => [hubId.value, vector.value?.query],
  () => {
    const query = vector.value?.query;
    draft.value = query ? { match: query.match, clauses: query.clauses.map((clause) => ({ ...clause })) } : { match: 'all', clauses: [] };
    if (!query && vector.value) draft.value.clauses.push(blank());
  },
  { immediate: true },
);
const complete = computed(() => draft.value.clauses.filter((clause) => clause.operator === 'empty' || String(clause.value).trim() !== ''));
const sql = computed(() => vector.value?.queryText || '');
/** Vorhandene Werte je Feld zum Auswählen. */
const choices = (field) => (hubId.value && !['@area', '@length'].includes(field) ? act('layerFieldChoices', hubId.value, field) ?? [] : []);
const hits = computed(() => (vector.value ? applyQuery(act('layerFeatures', hubId.value) ?? [], complete.value.length ? { ...draft.value, clauses: complete.value } : null).length : 0));
</script>

<template>
  <Teleport to="body">
    <section v-if="dialog" class="draw-export layer-properties" role="dialog" aria-labelledby="layer-properties-title" @keydown.esc.stop="act('closeLayerProperties')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">info</span>
        <strong id="layer-properties-title">{{ t('Layer properties: {name}', { name }) }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="act('closeLayerProperties')"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
      </header>
      <div class="layer-properties-tabs" role="tablist" @keydown="onTabKey">
        <button v-for="entry in tabs" :key="entry.id" type="button" role="tab" :data-properties-tab="entry.id" :tabindex="tab === entry.id ? 0 : -1" :aria-selected="String(tab === entry.id)" @click="act('setLayerPropertiesTab', entry.id)">{{ entry.label }}</button>
      </div>
      <div class="draw-export-body ui-scroll">
        <template v-if="tab === 'general'">
          <label class="draw-export-field">
            <span>{{ t('Layer name') }}</span>
            <input type="text" maxlength="120" :value="name" :readonly="!sub?.renamable" @change="rename($event.target.value)" />
          </label>
          <label v-if="item" class="layer-properties-check"><input type="checkbox" :checked="visible" @change="setVisible()" /><span>{{ t('Visible on the map') }}</span></label>
          <label v-if="slider" class="draw-export-field">
            <span>{{ slider.label }}: {{ slider.valueText }}</span>
            <input type="range" :min="slider.min" :max="slider.max" :step="slider.step" :value="slider.value" @input="setTransparency($event.target.value)" />
          </label>
          <template v-if="vector">
            <label class="layer-properties-check"><input type="checkbox" :checked="vector.selectable" @change="act('setLayerOption', vector.id, 'selectable', $event.target.checked)" /><span>{{ t('Can be selected on the map') }}</span></label>
            <label v-if="vector.editable" class="layer-properties-check"><input type="checkbox" :checked="!vector.locked" @change="act('setLayerOption', vector.id, 'locked', !$event.target.checked)" /><span>{{ t('Editable') }}</span></label>
            <label class="layer-properties-check"><input type="checkbox" :checked="vector.snappable" @change="act('setLayerOption', vector.id, 'snappable', $event.target.checked)" /><span>{{ t('Snap to this layer') }}</span></label>
          </template>
        </template>
        <template v-else-if="detail">
          <section v-for="section in detail.sections" :key="section.title" class="layer-properties-section">
            <h3>{{ section.title }}</h3>
            <p v-if="section.text" class="layer-properties-text">{{ section.text }}</p>
            <code v-if="section.code" class="layer-properties-code" translate="no">{{ section.code }}</code>
            <dl v-if="section.rows" class="layer-properties-facts">
              <template v-for="fact in section.rows" :key="fact.label"><dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd></template>
            </dl>
          </section>
          <p v-if="tab === 'extent' && !detail.sections.length" class="draw-export-note">{{ t('The extent is unknown.') }}</p>
          <p v-if="detail.note" class="draw-export-note">{{ detail.note }}</p>
          <button v-if="tab === 'extent' && detail.sections.length && (sub ? sub.zoomable : item?.zoomLabel)" type="button" class="layer-query-add" @click="zoom()"><span class="material-symbols-outlined" aria-hidden="true">zoom_in_map</span>{{ t('Zoom to layer') }}</button>
          <div v-if="detail.table" class="layer-properties-table">
            <table v-if="detail.table.length">
              <thead><tr><th>{{ t('Field') }}</th><th>{{ t('Type') }}</th><th>{{ t('Filled') }}</th><th>{{ t('Values') }}</th></tr></thead>
              <tbody><tr v-for="field in detail.table" :key="field.name"><td translate="no">{{ field.name }}</td><td>{{ field.type }}</td><td>{{ field.filled }}</td><td>{{ field.range }}</td></tr></tbody>
            </table>
            <p v-else class="draw-export-note">{{ t('This layer has no attribute fields.') }}</p>
          </div>
          <section v-if="detail.links?.length" class="layer-properties-section">
            <h3>{{ t('Links') }}</h3>
            <p v-for="link in detail.links" :key="link.href" class="layer-properties-link"><a :href="link.href" target="_blank" rel="noopener noreferrer">{{ link.label || link.href }}</a></p>
          </section>
        </template>
        <template v-else>
          <p class="draw-export-note">{{ t('Only features that meet the conditions belong to the layer: on the map, in the attribute table, for selection, labels and export. The data stay unchanged.') }}</p>
          <CheckChoice v-if="draft.clauses.length > 1" :label="t('Conditions')" :options="[{ value: 'all', label: t('All conditions apply (AND)') }, { value: 'any', label: t('At least one applies (OR)') }]" :model-value="draft.match" @update:model-value="draft.match = $event" />
          <div v-for="(clause, i) in draft.clauses" :key="i" class="layer-query-clause">
            <select v-model="clause.field" :aria-label="t('Field')" @change="clause.value = ''"><option v-for="field in vector.fields" :key="field.value" :value="field.value">{{ field.label }}</option></select>
            <select v-model="clause.operator" :aria-label="t('Condition')"><option v-for="[value, label] in OPERATORS" :key="value" :value="value">{{ label }}</option></select>
            <button type="button" class="draw-export-close" :aria-label="t('Remove the condition')" :title="t('Remove the condition')" @click="draft.clauses.splice(i, 1)"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>
            <template v-if="clause.operator !== 'empty'">
              <input v-model="clause.value" type="text" spellcheck="false" :placeholder="t('Value')" :aria-label="t('Value')" @keydown.enter="act('setLayerQuery', vector.id, { ...draft, clauses: complete })" />
              <select v-if="choices(clause.field).length" :value="choices(clause.field).includes(clause.value) ? clause.value : ''" :aria-label="t('Existing values')" @change="clause.value = $event.target.value"><option value="">{{ t('Choose a value …') }}</option><option v-for="value in choices(clause.field)" :key="value" :value="value">{{ value }}</option></select>
            </template>
          </div>
          <button type="button" class="layer-query-add" :disabled="draft.clauses.length >= MAX_CLAUSES" @click="draft.clauses.push(blank())"><span class="material-symbols-outlined" aria-hidden="true">add</span>{{ t('Add a condition') }}</button>
          <p class="layer-query-result" role="status">{{ t('{shown} of {count} features meet the conditions.', { shown: formatNumber(hits), count: formatNumber(vector.count) }) }}</p>
          <p v-if="sql" class="layer-query-sql"><strong>{{ t('Active:') }}</strong> <code translate="no">{{ sql }}</code></p>
        </template>
      </div>
      <footer v-if="tab === 'query'" class="draw-export-foot">
        <button type="button" :disabled="!vector.query" @click="act('setLayerQuery', vector.id, null)">{{ t('Remove the query') }}</button>
        <button type="button" class="is-primary" :disabled="!complete.length" @click="act('setLayerQuery', vector.id, { ...draft, clauses: complete })">{{ t('Apply') }}</button>
      </footer>
    </section>
  </Teleport>
</template>
