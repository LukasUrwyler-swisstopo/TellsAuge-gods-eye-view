<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { t } from '../../i18n/index.js';
import { contents, hubIdOf, showSymbology } from './contentsState.js';
import { layerMenu } from './layerMenu.js';
import { SPECIAL_FLIGHT_LAYERS } from '../../layers/swissSpecialFlights/model.js';
import { toggleGroup } from './groupState.js';
import { activateTool } from '../toolExclusivity.js';
import { useDisplayStore } from '../stores/display.js';
import { useWorkspaceStore } from '../stores/workspace.js';
import { openToolGroup, revealToolPane } from '../stores/toolPane.js';

// Menü der rechten Maustaste im Contents Pane (layerMenu.js sagt, was darin
// steht). Pfeiltasten, Enter und Esc wie in einem Menü (WAI-ARIA "menu").
const display = useDisplayStore();
const context = { display, workspace: useWorkspaceStore() };
const root = ref(null);
const place = ref({ left: '0px', top: '0px' });
const openSub = ref(null);
const target = computed(() => contents.menu?.target ?? null);
const vector = computed(() => {
  const id = target.value && !target.value.heading ? hubIdOf(target.value.layerId, target.value.subId) : null;
  return id ? display.contents?.layers.find((layer) => layer.id === id) ?? null : null;
});

/** Der Eintrag im Register "Symbology" zu dieser Zeile. */
const symbologyKey = computed(() => {
  const { layerId, subId } = target.value || {};
  if (!layerId) return null;
  const id = String(subId ?? '').replace(/^file:/, '');
  const keys = subId ? [`vector:${id}`, `raster:${id}`, `import:${id}`, `result:${id}`, `sub:${layerId}|${id}`] : [`layer:${layerId}`];
  if (layerId === 'drawings') keys.unshift('vector:drawings');
  return keys.find((key) => display.activeLayers?.items?.some((item) => item.key === key)) ?? null;
});

/** Werkzeuge, die dieses Höhenraster als Eingang nehmen. */
const TOOLS = ['hillshade', 'slope-aspect', 'contours', 'zonal-stats'];
const rasterTools = computed(() => {
  const { sub } = target.value || {};
  if (!sub?.heights) return [];
  const names = { hillshade: [t('Hillshade'), 'landscape'], 'slope-aspect': [t('Slope & aspect'), 'elevation'], contours: [t('Contour lines'), 'waves'], 'zonal-stats': [t('Zonal statistics'), 'monitoring'] };
  return TOOLS.map((id) => ({ id, label: names[id][0], icon: names[id][1] }));
});

/** Hat der Eintrag Daten zum Exportieren? Befliegungen nur eingeschaltet, Kartendienste nie. */
const exportable = computed(() => {
  const { sub: row, item, layerId } = target.value || {};
  if (row) return Boolean(row.exportable);
  if (item?.controls?.sublayers?.some((entry) => entry.exportable)) return true;
  return Boolean(item?.toggle?.classes?.active) && SPECIAL_FLIGHT_LAYERS.some(({ id }) => id === layerId);
});

const act = (name, ...args) => display.act(name, ...args);
const run = {
  // Der Schlüssel der Zeile: ein Layer kann in mehrere Zeilen geteilt sein.
  toggle: () => target.value.call.toggle(target.value.item?.key ?? target.value.layerId),
  zoom: () => (target.value.subId ? sub('zoom') : target.value.call.zoom(target.value.item?.key ?? target.value.layerId)),
  move: (delta) => target.value.call.move(target.value.key, delta),
  toggleGroup: () => toggleGroup(target.value.key),
  groupOff: () => target.value.activeIds.forEach((id) => target.value.call.toggle(id)),
  copy: () => (vector.value ? act('copyVectorLayer', vector.value.id) : act('copyImportedLayer', target.value.subId)),
  remove: () => (target.value.subId ? sub('remove') : target.value.call.remove(target.value.item?.key ?? target.value.layerId)),
  rename: () => (contents.renaming = `${target.value.layerId}/${target.value.subId}`),
  export() {
    const { layerId, subId, item } = target.value;
    // Eine Gruppe von Ergebnissen: nur die eigenen vorwählen.
    const subIds = !subId && item?.key !== layerId ? (item?.controls?.sublayers?.map((entry) => entry.id) ?? null) : null;
    const preset = { layerId, subId: subId ?? null, subIds, onlySelected: vector.value?.selected > 0 };
    activateTool('export', () => act('openAssetExport', preset), context);
  },
  table() {
    act('openAttributeTable', vector.value.id);
    if (target.value.layerId === 'drawings' && target.value.subId) act('selectOneFeature', 'drawings', target.value.subId);
    // Die Werkzeuge der Attributtabelle stehen gleich daneben bereit.
    openToolGroup('attributes');
  },
  chart: () => {
    act('openAttributeChart', vector.value.id);
    openToolGroup('attributes');
  },
  selectFeature: () => act('selectOneFeature', 'drawings', target.value.subId),
  select: (what) => act('selectInLayer', vector.value.id, what),
  zoomSelection: () => act('zoomToSelectedFeatures', vector.value.id),
  layerFromSelection: () => act('layerFromSelection', vector.value.id),
  onlySelectable: () => act('onlySelectable', vector.value.id),
  edit() {
    if (display.features?.session?.layerId === vector.value.id) act('stopFeatureEdit', true);
    else {
      act('startFeatureEdit', vector.value.id);
      // Eine einzelne Zeichnung (z.B. ein Perimeter) ist gleich ausgewählt.
      if (target.value.layerId === 'drawings' && target.value.subId) act('selectOneFeature', 'drawings', target.value.subId);
      openToolGroup('createFeatures');
    }
  },
  label: () => act('setLayerLabels', vector.value.id, { label: !vector.value.label }),
  symbology: () => showSymbology(symbologyKey.value),
  properties: (tab) => act('openLayerProperties', { layerId: target.value.layerId, subId: target.value.subId ?? null, hubId: vector.value?.id ?? null, tab }),
  tool(id) {
    if (id === 'swipe') activateTool('swipe', () => act('openSwipe'), context);
    revealToolPane(id);
  },
  rasterTool(id) {
    const asset = `import:${target.value.subId}`;
    activateTool(id, () => act('openGisTool', id), context);
    revealToolPane(id);
    // Das Raster dieses Layers gleich als Eingang, sobald das Werkzeug es listet.
    const field = 'source';
    let tries = 0;
    const set = () => {
      const own = display.gisTools?.[id]?.fields?.find((entry) => entry.id === field);
      if (own?.options?.some((option) => option.value === asset)) act('gisToolField', id, own.id, asset);
      else if ((tries += 1) < 40) setTimeout(set, 250);
    };
    set();
  },
};
function sub(action, value) {
  target.value.call.sublayer(target.value.layerId, target.value.subId, action, value);
}

const items = computed(() =>
  target.value
    ? layerMenu(target.value, {
        vector: vector.value,
        editing: Boolean(vector.value && display.features?.session?.layerId === vector.value.id),
        rasterTools: rasterTools.value,
        symbologyKey: symbologyKey.value,
        exportable: exportable.value,
        run,
      })
    : [],
);

function close(focus = false) {
  const from = contents.menu?.from;
  contents.menu = null;
  openSub.value = null;
  if (focus) from?.focus?.();
}
function choose(item) {
  if (item.disabled) return;
  if (item.items) {
    openSub.value = openSub.value === item.id ? null : item.id;
    return;
  }
  item.run();
  close(item.id !== 'rename');
}

const outside = (event) => {
  if (!root.value?.contains(event.target)) close();
};
watch(
  () => contents.menu,
  async (menu) => {
    window.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('blur', close);
    if (!menu) return;
    openSub.value = null;
    place.value = { left: `${menu.x}px`, top: `${menu.y}px` };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', close);
    await nextTick();
    const box = root.value?.getBoundingClientRect();
    if (!box) return;
    // Immer ganz im Fenster.
    place.value = { left: `${Math.max(4, Math.min(menu.x, window.innerWidth - box.width - 4))}px`, top: `${Math.max(4, Math.min(menu.y, window.innerHeight - box.height - 4))}px` };
    root.value.querySelector('button:not([disabled])')?.focus();
  },
);
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', outside, true);
  window.removeEventListener('blur', close);
});

function onKey(event) {
  event.stopPropagation();
  const own = event.target.closest('[role="menu"]');
  const buttons = [...own.querySelectorAll(':scope > li > button:not([disabled])')];
  const at = buttons.indexOf(event.target);
  const parent = own.closest('li')?.querySelector(':scope > button');
  if (event.key === 'ArrowDown') buttons[(at + 1) % buttons.length]?.focus();
  else if (event.key === 'ArrowUp') buttons[(at - 1 + buttons.length) % buttons.length]?.focus();
  else if (event.key === 'ArrowRight' && event.target.getAttribute('aria-haspopup')) {
    openSub.value = event.target.dataset.menuItem;
    void nextTick(() => event.target.closest('li').querySelector('ul button:not([disabled])')?.focus());
  } else if (event.key === 'ArrowLeft' && parent) {
    openSub.value = null;
    parent.focus();
  } else if (event.key === 'Escape') close(true);
  else if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Tab') return;
  else if (event.key === 'Tab') close();
  else return;
  event.preventDefault();
}
/** Das Untermenü links, wenn rechts kein Platz ist. */
const flip = computed(() => Number.parseFloat(place.value.left) + 500 > window.innerWidth);
</script>

<template>
  <Teleport to="body">
    <ul v-if="contents.menu" ref="root" class="layer-menu" :class="{ 'is-flipped': flip }" role="menu" :aria-label="t('Layer menu')" :style="place" @keydown="onKey" @contextmenu.prevent>
      <template v-for="(item, i) in items" :key="item.id ?? `line-${i}`">
        <li v-if="item.separator" role="separator"></li>
        <li v-else role="none" @pointerenter="openSub = item.items && !item.disabled ? item.id : null">
          <button type="button" :role="item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'" :aria-checked="item.checked === undefined ? undefined : String(item.checked)" :data-menu-item="item.id" :disabled="item.disabled" :aria-haspopup="item.items ? 'menu' : undefined" :aria-expanded="item.items ? String(openSub === item.id) : undefined" @click="choose(item)">
            <span class="material-symbols-outlined" aria-hidden="true">{{ item.icon }}</span>
            <span class="layer-menu-label">{{ item.label }}</span>
            <span v-if="item.checked" class="material-symbols-outlined" aria-hidden="true">check</span>
            <span v-if="item.items" class="material-symbols-outlined" aria-hidden="true">chevron_right</span>
          </button>
          <ul v-if="item.items && openSub === item.id" class="layer-menu" role="menu" :aria-label="item.label">
            <template v-for="(entry, k) in item.items" :key="entry.id ?? `line-${k}`">
              <li v-if="entry.separator" role="separator"></li>
              <li v-else role="none">
                <button type="button" role="menuitem" :data-menu-item="entry.id" :disabled="entry.disabled" @click="choose(entry)">
                  <span class="material-symbols-outlined" aria-hidden="true">{{ entry.icon }}</span>
                  <span class="layer-menu-label">{{ entry.label }}</span>
                </button>
              </li>
            </template>
          </ul>
        </li>
      </template>
    </ul>
  </Teleport>
</template>
