<script setup>
import { storeToRefs } from 'pinia';
import { computed, nextTick, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import UiSegmented from '../../kit/UiSegmented.vue';
import UiSlider from '../../kit/UiSlider.js';
import { useDisplayStore } from '../../stores/display.js';
import { contents } from '../../layerPanel/contentsState.js';

// Register "Symbology" (rechts neben "Kontext"): die Darstellung aller
// eingeschalteten Layer, je Layer aufklappbar. Beschreibt und setzt die
// Werte: settings/activeLayerSettings.js, für Vektoren
// features/symbologyItems.js; hier nur die Anzeige.
const display = useDisplayStore();
const { activeLayers } = storeToRefs(display);
const items = computed(() => activeLayers.value?.items ?? []);
/** Blöcke gleicher Gruppe (temporär, importiert, übrige). */
const groups = computed(() => {
  const map = new Map();
  for (const item of items.value) {
    const name = item.group || t('Layers of the Contents Pane');
    if (!map.has(name)) map.set(name, []);
    map.get(name).push(item);
  }
  const order = [t('Temporary layers'), t('Imported layers')];
  const rank = (name) => (order.includes(name) ? order.indexOf(name) : order.length);
  return [...map].map(([name, list]) => ({ name, list })).sort((a, b) => rank(a.name) - rank(b.name));
});
// Von Hand auf- oder zugeklappt; sonst sind temporäre und wenige Layer offen.
const toggled = ref({});
const isOpen = (item) => toggled.value[item.key] ?? (items.value.length <= 3 || ['vector', 'result', 'sub'].includes(item.kind));
function onToggle(item, event) {
  if (event.target.open !== isOpen(item)) toggled.value = { ...toggled.value, [item.key]: event.target.open };
}
// Rechte Maustaste ▸ Symbology: nur dieser Layer offen, im Bild.
watch(
  () => contents.symbology,
  async (next) => {
    if (!next) return;
    toggled.value = Object.fromEntries(items.value.map((item) => [item.key, item.key === next.key]));
    await nextTick();
    document.querySelector(`[data-layer-setting="${CSS.escape(next.key)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  },
);
const set = (item, control, value) => display.act('setActiveLayerParam', item.key, control.param, value);
const nameOf = (item, control) => `${item.name} · ${control.label}`;
</script>

<template>
  <div class="symbology-pane">
    <p v-if="!items.length" class="symbology-hint">{{ t('Switch on a layer, draw something or add a file: its display settings appear here.') }}</p>
    <section v-for="group in groups" :key="group.name" class="symbology-group">
      <h3 class="symbology-group-title">{{ group.name }}</h3>
      <details v-for="item in group.list" :key="item.key" class="symbology-layer" :data-layer-setting="item.key" :open="isOpen(item)" @toggle="onToggle(item, $event)">
        <summary class="symbology-layer-head">
          <span class="material-symbols-outlined" aria-hidden="true">{{ item.icon || 'layers' }}</span>
          <span class="symbology-layer-name" :title="item.name" translate="no">{{ item.name }}</span>
          <span class="material-symbols-outlined symbology-chevron" aria-hidden="true">expand_more</span>
        </summary>
        <div class="symbology-body">
          <template v-for="(control, i) in item.controls" :key="`${control.param || control.type}:${control.param ? '' : i}`">
            <h4 v-if="control.type === 'heading'" class="symbology-subhead">{{ control.label }}</h4>
            <p v-else-if="control.type === 'note'" class="symbology-hint">{{ control.text }}</p>
            <div v-else-if="control.type === 'slider'" class="symbology-row" :title="control.title || undefined">
              <span class="symbology-label">{{ control.label }}</span>
              <UiSlider class="symbology-slider" :min="control.min" :max="control.max" :step="control.step" :model-value="control.value" :aria-label="nameOf(item, control)" @update:model-value="set(item, control, $event)" />
              <span class="symbology-number">{{ control.text }}</span>
            </div>
            <label v-else-if="control.type === 'select'" class="symbology-row" :title="control.title || undefined">
              <span class="symbology-label">{{ control.label }}</span>
              <select class="symbology-wide" :value="control.value" @change="set(item, control, $event.target.value)">
                <option v-for="option in control.options" :key="option.value" :value="option.value">{{ option.label }}</option>
              </select>
              <span v-if="control.preview" class="symbology-ramp" :style="{ background: control.preview }"></span>
            </label>
            <label v-else-if="control.type === 'color'" class="symbology-row" :title="control.title || undefined">
              <span class="symbology-label">{{ control.label }}</span>
              <span class="symbology-wide symbology-color">
                <input type="color" :value="control.value" :aria-label="nameOf(item, control)" @input="set(item, control, $event.target.value)" />
                <code translate="no">{{ control.value }}</code>
              </span>
            </label>
            <label v-else-if="control.type === 'number'" class="symbology-row" :title="control.title || undefined">
              <span class="symbology-label">{{ control.label }}</span>
              <input class="symbology-wide" type="number" :value="control.value" :step="control.step" :min="control.min" :max="control.max" @change="set(item, control, $event.target.value)" />
            </label>
            <label v-else-if="control.type === 'text'" class="symbology-row" :title="control.title || undefined">
              <span class="symbology-label">{{ control.label }}</span>
              <input class="symbology-wide" type="text" spellcheck="false" :value="control.value" @change="set(item, control, $event.target.value)" />
            </label>
            <label v-else-if="control.type === 'check'" class="symbology-check" :title="control.title || undefined">
              <input type="checkbox" :checked="control.value" :disabled="control.disabled" @change="set(item, control, $event.target.checked)" />
              <span>{{ control.label }}</span>
            </label>
            <div v-else-if="control.type === 'segmented'" class="symbology-row" :class="{ 'is-stacked': control.stacked }">
              <span class="symbology-label">{{ control.label }}</span>
              <UiSegmented class="symbology-seg symbology-wide" item-class="symbology-seg-item" keyboard="none" :label="nameOf(item, control)" :options="control.options" :model-value="control.value" @update:model-value="set(item, control, $event)" />
            </div>
            <!-- Klassengrenzen wie in ArcGIS Pro: Symbol, Obergrenze, Beschriftung -->
            <table v-else-if="control.type === 'breaks'" class="symbology-breaks" :aria-label="nameOf(item, control)">
              <caption>{{ control.label }}</caption>
              <thead>
                <tr>
                  <th scope="col">{{ t('Symbol') }}</th>
                  <th v-if="control.rows[0]?.upperParam" scope="col">{{ t('Upper value') }}</th>
                  <th scope="col">{{ t('Label') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in control.rows" :key="row.colorParam">
                  <td><input type="color" :value="row.color" :aria-label="`${row.label} · ${t('Colour')}`" @change="set(item, { param: row.colorParam }, $event.target.value)" /></td>
                  <td v-if="row.upperParam">
                    <span v-if="row.fixed">{{ row.upper }}</span>
                    <input v-else type="number" step="any" :value="row.upper" :aria-label="`${row.label} · ${t('Upper value')}`" @change="set(item, { param: row.upperParam }, $event.target.value)" />
                  </td>
                  <td translate="no">{{ row.label }}</td>
                </tr>
              </tbody>
            </table>
            <button v-else-if="control.type === 'button'" type="button" class="symbology-button" @click="set(item, control, null)">
              <span v-if="control.icon" class="material-symbols-outlined" aria-hidden="true">{{ control.icon }}</span>{{ control.label }}
            </button>
          </template>
          <ul v-if="item.legend?.length" class="symbology-legend" :aria-label="t('Legend')">
            <li v-for="(entry, i) in item.legend" :key="i">
              <span class="symbology-swatch" :style="{ background: entry.color }"></span>
              <span translate="no">{{ entry.label }}</span>
              <small v-if="entry.count">{{ entry.count }}</small>
            </li>
          </ul>
        </div>
      </details>
    </section>
    <p v-if="items.some((item) => item.kind === 'pointcloud')" class="symbology-hint">{{ t('Shading: like Potree (Eye-Dome Lighting); the strongest setting of the active point clouds applies to the whole view.') }}</p>
  </div>
</template>
