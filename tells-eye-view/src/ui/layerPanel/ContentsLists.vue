<script setup>
import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../i18n/index.js';
import { layerSources } from '../../probe/layerSources.js';
import { useDisplayStore } from '../stores/display.js';
import { useLayerPanesStore } from '../stores/layerPanes.js';
import { contents, hubIdOf, openMenu, rowKey, showSymbology } from './contentsState.js';

// Die übrigen Register des Contents Pane: Layer nach Quelle, und je
// Vektor-Layer eine Checkbox für Auswahl, Editieren, Fangen, Beschriften.
const display = useDisplayStore();
const { view } = storeToRefs(useLayerPanesStore());
const act = (name, ...args) => display.act(name, ...args);
const matches = (name) => name.toLowerCase().includes(contents.search.trim().toLowerCase());
const vectors = computed(() => (contents.tab === 'drawing' || contents.tab === 'source' ? [] : (display.contents?.layers ?? []).filter((layer) => matches(layer.name))));
const session = computed(() => display.features?.session?.layerId ?? null);

const MODES = {
  selection: { title: () => t('Selection'), option: 'selectable', label: () => t('Can be selected on the map'), hint: () => t('Ticked layers can be selected on the map.') },
  editing: { title: () => t('Editing'), option: 'locked', invert: true, label: () => t('Editable'), hint: () => t('Ticked layers can be edited. The pencil starts and ends editing.') },
  snapping: { title: () => t('Snapping'), option: 'snappable', label: () => t('Snap to this layer'), hint: () => t('While drawing and editing, the pointer snaps to vertices and edges of the ticked layers.') },
  labeling: { title: () => t('Labeling'), option: 'label', label: () => t('Show labels'), hint: () => t('Ticked layers are labelled with the chosen field.') },
};
const mode = computed(() => MODES[contents.tab]);
const list = computed(() => (contents.tab === 'editing' ? vectors.value.filter((layer) => layer.editable) : contents.tab === 'labeling' ? vectors.value.filter((layer) => layer.kind !== 'result') : vectors.value));
const checked = (layer) => (mode.value.invert ? !layer[mode.value.option] : layer[mode.value.option]);
function set(layer, on) {
  if (contents.tab === 'labeling') act('setLayerLabels', layer.id, { label: on });
  else act('setLayerOption', layer.id, mode.value.option, mode.value.invert ? !on : on);
}
function choose(layer) {
  contents.selected = layer.id;
  act('chooseContentsLayer', layer.id);
}

/** Eingeschaltete Layer und ihre Teile nach Herkunft. */
const sources = computed(() => {
  if (contents.tab !== 'source') return [];
  const groups = new Map();
  const add = (place, icon, entry) => {
    if (!matches(entry.name)) return;
    if (!groups.has(place)) groups.set(place, { place, icon, entries: [] });
    groups.get(place).entries.push(entry);
  };
  const host = (url) => {
    try {
      return new URL(url).host;
    } catch {
      return '';
    }
  };
  for (const layer of view.value?.layers ?? []) {
    const subs = layer.controls?.sublayers;
    if (subs) {
      for (const sub of subs) {
        const entry = { key: rowKey(layer.id, sub.id), layerId: layer.id, sub, item: layer, name: sub.name, path: sub.source?.path || '' };
        if (sub.source?.place === 'online') add(host(sub.source.path) || t('Online'), 'public', entry);
        else if (sub.source?.place === 'local') add(t('Files on this computer'), 'folder_open', entry);
        else add(t('Temporary (this session or project file)'), 'layers', entry);
      }
      continue;
    }
    const { links, texts } = layerSources(layer.id);
    add(host(links[0]?.href) || t('Other sources'), 'public', { key: layer.id, layerId: layer.id, sub: null, item: layer, name: layer.name, path: texts.join(' · ') });
  }
  return [...groups.values()];
});
const call = computed(() => {
  const actions = view.value?.actions ?? {};
  return { toggle: actions.toggle, zoom: actions.zoom, sublayer: actions.sublayer, remove: actions.remove, move: () => {} };
});
function menu(event, entry) {
  openMenu(event, { layerId: entry.layerId, subId: entry.sub?.id ?? null, item: entry.item, sub: entry.sub, key: entry.key, movable: false, call: call.value });
}
function chooseEntry(entry) {
  contents.selected = entry.key;
  const id = hubIdOf(entry.layerId, entry.sub?.id);
  if (id) act('chooseContentsLayer', id);
}
</script>

<template>
  <div v-if="contents.tab !== 'drawing'" class="contents-list ui-scroll" role="tabpanel" :data-contents-list="contents.tab">
    <template v-if="contents.tab === 'source'">
      <h3 class="contents-list-title">{{ t('Data source') }}</h3>
      <p v-if="!sources.length" class="contents-list-hint">{{ t('No layer is switched on.') }}</p>
      <section v-for="group in sources" :key="group.place" class="contents-source">
        <h4><span class="material-symbols-outlined" aria-hidden="true">{{ group.icon }}</span><span translate="no">{{ group.place }}</span></h4>
        <button v-for="entry in group.entries" :key="entry.key" type="button" class="contents-source-row" :class="{ 'is-selected': contents.selected === entry.key }" :title="[entry.name, entry.path].filter(Boolean).join('\n')" @click="chooseEntry(entry)" @contextmenu="menu($event, entry)">
          <span class="contents-row-name" translate="no">{{ entry.name }}</span>
          <small v-if="entry.path" translate="no">{{ entry.path }}</small>
        </button>
      </section>
    </template>
    <template v-else>
      <h3 class="contents-list-title">{{ mode.title() }}</h3>
      <p class="contents-list-hint">{{ list.length ? mode.hint() : t('There is no vector layer yet: draw something or add a file.') }}</p>
      <label v-if="contents.tab === 'snapping'" class="contents-row is-main">
        <input type="checkbox" :checked="display.features?.snapping" @change="act('featurePaneField', 'start-edit', 'snapping', $event.target.checked)" />
        <span class="contents-row-name">{{ t('Snapping on') }}</span>
      </label>
      <div v-for="layer in list" :key="layer.id" class="contents-row" :class="{ 'is-selected': contents.selected === layer.id }" :data-contents-row="layer.id">
        <input type="checkbox" :checked="checked(layer)" :aria-label="`${layer.name} · ${mode.label()}`" :title="mode.label()" @change="set(layer, $event.target.checked)" />
        <button type="button" class="contents-row-name" :title="layer.name" translate="no" @click="choose(layer)">{{ layer.name }}</button>
        <small v-if="contents.tab === 'selection'" :title="t('Selected / shown')">{{ layer.selected }} / {{ layer.shown }}</small>
        <button v-else-if="contents.tab === 'editing'" type="button" class="contents-row-act" :disabled="layer.locked" :aria-pressed="String(session === layer.id)" :title="session === layer.id ? t('Finish editing') : t('Start editing {name}', { name: layer.name })" :aria-label="session === layer.id ? t('Finish editing') : t('Start editing {name}', { name: layer.name })" @click="session === layer.id ? act('stopFeatureEdit', true) : act('startFeatureEdit', layer.id)">
          <span class="material-symbols-outlined" aria-hidden="true">edit_note</span>
        </button>
        <template v-else-if="contents.tab === 'labeling'">
          <select :value="layer.labelField" :aria-label="`${layer.name} · ${t('Field')}`" @change="act('setLayerLabels', layer.id, { labelField: $event.target.value, label: true })">
            <option v-for="field in layer.fields" :key="field.value" :value="field.value">{{ field.label }}</option>
          </select>
          <button type="button" class="contents-row-act" :title="t('Label settings in Symbology')" :aria-label="t('Label settings in Symbology')" @click="showSymbology(`vector:${layer.id}`)"><span class="material-symbols-outlined" aria-hidden="true">tune</span></button>
        </template>
      </div>
      <div v-if="contents.tab === 'selection' && list.length" class="contents-list-foot">
        <button type="button" @click="act('selectAllFeatures')">{{ t('Select all') }}</button>
        <button type="button" :disabled="!display.features?.selected" @click="act('zoomToSelectedFeatures')">{{ t('Zoom to selection') }}</button>
        <button type="button" :disabled="!display.features?.selected" @click="act('deselectFeatures')">{{ t('Clear selection') }}</button>
      </div>
    </template>
  </div>
</template>
