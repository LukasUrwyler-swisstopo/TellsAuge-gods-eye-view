<script setup>
import RailChips from '../rail/RailChips.vue';
import RailRowList from '../rail/RailRowList.vue';
import RowSlider from './RowSlider.vue';
import RowSublayers from './RowSublayers.vue';
import RowSwitch from './RowSwitch.vue';
import RowText from './RowText.vue';
import { computed, nextTick, onMounted, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { vClassToggle } from '../rail/classToggle.js';
import { t } from '../../i18n/index.js';
import { useGlobeActionsStore } from '../stores/globeActions.js';
import { applicationPinia } from '../vueRuntime.js';
import { BASEMAP_OPEN, openGroups, toggleGroup } from './groupState.js';
import { closedRows, contents, hubIdOf, openMenu, rowKey, toggleRow } from './contentsState.js';
import { useDisplayStore } from '../stores/display.js';

// The data layer rows under their group headings. LayerPanel presents every
// value; clicks reach it with the layer id, and it re-reads the live
// descriptor before acting.
const props = defineProps({
  items: { type: Array, required: true },
  onToggle: { type: Function, default: () => {} },
  // Zoom auf Layer (Symbol rechts neben der Checkbox).
  onZoom: { type: Function, default: () => {} },
  onChip: { type: Function, default: () => {} },
  onListItem: { type: Function, default: () => {} },
  onSlider: { type: Function, default: () => {} },
  // Unterzeilen (DSM-DIFF): (layerId, subId, 'toggle'|'remove'|'slider', value).
  onSublayer: { type: Function, default: () => {} },
  // Rechte Maustaste ▸ "Layer entfernen"; `removed`: so viele Katalog-Layer sind
  // entfernt (removedLayers.js), `onRestore` fügt sie wieder ein.
  onRemove: { type: Function, default: () => {} },
  removed: { type: Number, default: 0 },
  onRestore: { type: Function, default: () => {} },
  // Basemap-Auswahl zuunterst ("Hintergrund Modelle", maps/basemapControl.js): die
  // wählbaren Karten; der Schalter "Dark Canvas" steht über der Suche. Fehlt
  // sie, entfällt der Abschnitt.
  basemap: { type: Object, default: null },
  onBasemap: { type: Function, default: () => {} },
  onDarkCanvas: { type: Function, default: () => {} },
  // Darstellungsreihenfolge (drawOrder.js): (key, Zielgeschwister, 'before'|'after')
  // nach Ziehen und Ablegen; (key, −1|+1) mit Alt+↑/↓.
  onMove: { type: Function, default: () => {} },
  onMoveBy: { type: Function, default: () => {} },
});

// "Dark Canvas" und "Datenebenen ausschalten" stehen zuoberst im Contents Pane,
// über der Suche (Platz in ContentsHeader.vue; Vorgabe von Lukas, 2026-12-27).
const quickPlace = ref(null);
onMounted(() => {
  quickPlace.value = globalThis.document?.getElementById('contents-quick') ?? null;
});

// "Datenebenen ausschalten": dieselbe Aktion wie früher im Ribbon
// (Globus-Aktionen, ui/clearLayersControl.js), samt "läuft"-Zustand.
const globe = useGlobeActionsStore(applicationPinia());
const { clearBusy } = storeToRefs(globe);

// Gruppen lassen sich wie Gruppenlayer ein- und ausklappen und sind
// standardmässig eingeklappt, der Basemap-Abschnitt ebenso; der Zustand liegt
// in groupState.js, damit eine Ansicht ihn setzen kann.
const basemapOpen = computed(() => openGroups.has(BASEMAP_OPEN));
// Die gewählte Karte, beschrieben unter der Überschrift "Hintergrund Modelle".
const activeBasemap = computed(
  () => props.basemap?.options?.find((option) => option.selected) || null,
);
// Beschreibung zu Dark Canvas: im ArcGIS-Layout nur als Tooltip am Namen, die
// Zeile darunter ist ausgeblendet (arcgis.css .data-toggle-meta).
const darkCanvasNote = computed(() =>
  props.basemap?.darkCanvasAuto
    ? t('On for Zoom to Asset · goes off with its layers')
    : t('Basemap dark / layers in colour'),
);
// `toggle.classes` ist ein Objekt { active, 'feed-…' } (layerPanel.js).
const isActive = (item) => Boolean(item.toggle?.classes?.active);
// Gruppen beliebiger Tiefe (Schweiz › swisstopo › Spezialbefliegungen - swisstopo › …): ein
// Stapel der offenen Überschriften. Eine Zeile ist versteckt, sobald eine
// ihrer Gruppen zu ist; jede Überschrift zählt die eingeschalteten Ebenen
// darunter, damit eine eingeklappte Gruppe nichts versteckt.
/** Suche: der Name des Layers, einer Unterzeile oder einer seiner Gruppen. */
const wanted = computed(() => contents.search.trim().toLowerCase());
const found = (name) => String(name || '').toLowerCase().includes(wanted.value);
const itemFound = (item) => found(item.name) || Boolean(item.controls?.sublayers?.some((sub) => found(sub.name)));
const entries = computed(() => {
  const list = [];
  const stack = [];
  for (const item of props.items) {
    if (item.heading) {
      stack.length = Math.min(stack.length, item.level || 0);
      const heading = {
        item,
        open: Boolean(wanted.value) || openGroups.has(item.key),
        active: 0,
        activeIds: [],
        hidden: stack.some((parent) => !parent.open),
      };
      stack.push(heading);
      list.push(heading);
    } else {
      if (isActive(item))
        for (const heading of stack) {
          heading.active += 1;
          heading.activeIds.push(item.key);
        }
      list.push({
        item,
        depth: stack.length,
        hidden: stack.some((heading) => !heading.open),
      });
    }
  }
  if (wanted.value) {
    // Gesucht: nur Treffer und ihre Gruppen; eine gefundene Gruppe zeigt alles darunter.
    const path = [];
    for (const entry of list) {
      if (entry.item.heading) {
        path.length = Math.min(path.length, entry.item.level || 0);
        entry.hidden = !(found(entry.item.heading) || path.some((parent) => found(parent.item.heading)));
        path.push(entry);
      } else {
        path.length = Math.min(path.length, entry.depth);
        entry.hidden = !(itemFound(entry.item) || path.some((parent) => found(parent.item.heading)));
        if (!entry.hidden) for (const parent of path) parent.hidden = false;
      }
    }
  }
  // Block eines Group Layers: bis vor die nächste Überschrift gleicher oder
  // höherer Stufe; sein letzter sichtbarer Eintrag trägt die Ablagelinie
  // "dahinter" (zugeklappt: die Überschrift selbst).
  list.forEach((entry, index) => {
    entry.blockEnd = entry.item.key;
    if (!entry.item.heading) return;
    const level = entry.item.level || 0;
    for (let next = index + 1; next < list.length; next += 1) {
      const other = list[next];
      if (other.item.heading ? (other.item.level || 0) <= level : other.depth <= level) break;
      if (!other.hidden) entry.blockEnd = other.item.key;
    }
  });
  return list;
});

// ── Auswahl und Menü der rechten Maustaste (LayerMenu.vue) ──
const display = useDisplayStore(applicationPinia());
const call = { toggle: (id) => props.onToggle(id), zoom: (id) => props.onZoom(id), sublayer: (...args) => props.onSublayer(...args), remove: (key) => props.onRemove(key), move: (key, delta) => props.onMoveBy(key, delta) };
function choose(layerId, subId = null, key = null) {
  contents.selected = key ?? rowKey(layerId, subId);
  const id = hubIdOf(layerId, subId);
  if (id) display.act('chooseContentsLayer', id);
}
const layerMenu = (event, item) => openMenu(event, { layerId: item.id, subId: null, item, sub: null, key: item.key, movable: Boolean(item.parent), call });
const subMenu = (event, item, sub) => openMenu(event, { layerId: item.id, subId: sub.id, item, sub, key: item.key, movable: false, call });
const groupMenu = (event, entry) => openMenu(event, { layerId: null, subId: null, heading: entry.item.heading, key: entry.item.key, open: entry.open, active: entry.active, activeIds: entry.activeIds, movable: Boolean(entry.item.parent), call });
const hasDetails = (item) => Boolean(item.controls && !item.controls.hidden);

// ── Darstellungsreihenfolge: Ziehen und Ablegen unter Geschwistern ──
const dragging = ref(null);
const drop = ref(null);
const parentOf = computed(() => new Map(props.items.map((item) => [item.key, item.parent])));
const blockEndOf = computed(() => new Map(entries.value.map((entry) => [entry.item.key, entry.blockEnd])));
/** Das Geschwister des gezogenen Eintrags, über dem der Zeiger steht (oder ein Vorfahr davon). */
function siblingFor(key, parent) {
  let current = key;
  for (let guard = 0; current && guard < 12; guard += 1) {
    if (parentOf.value.get(current) === parent) return current;
    current = parentOf.value.get(current);
  }
  return null;
}
const selectorFor = (key) => `[data-order-key="${String(key).replace(/["\\]/g, '\\$&')}"]`;
function dragStart(event, item) {
  if (!item.parent) return;
  dragging.value = { key: item.key, parent: item.parent };
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    try {
      event.dataTransfer.setData('text/plain', item.key);
    } catch {
      /* manche Browser erlauben nur bestimmte Typen */
    }
  }
}
function dragOver(event, item) {
  const from = dragging.value;
  if (!from) return;
  const target = siblingFor(item.key, from.parent);
  if (!target || target === from.key) {
    drop.value = null;
    return;
  }
  // Nur hier ablegbar: unter Geschwistern im selben Group Layer.
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  const scope = event.currentTarget?.parentElement;
  const top = scope?.querySelector(selectorFor(target))?.getBoundingClientRect();
  const end = blockEndOf.value.get(target) || target;
  const bottom = scope?.querySelector(selectorFor(end))?.getBoundingClientRect();
  const middle = top && bottom ? (top.top + bottom.bottom) / 2 : 0;
  const place = event.clientY < middle ? 'before' : 'after';
  drop.value = { key: target, place, mark: place === 'after' ? end : target };
}
function dragEnd() {
  dragging.value = null;
  drop.value = null;
}
function onDrop(event) {
  const from = dragging.value;
  const target = drop.value;
  event.preventDefault();
  dragEnd();
  if (from && target) props.onMove(from.key, target.key, target.place);
}
const dropClass = (key) => ({
  'is-drop-before': drop.value?.mark === key && drop.value.place === 'before',
  'is-drop-after': drop.value?.mark === key && drop.value.place === 'after',
  'is-dragging': dragging.value?.key === key,
});
/** Alt+↑/↓: ein Geschwister nach oben/unten; der Fokus bleibt auf dem Eintrag. */
function moveBy(event, item, delta) {
  if (!item.parent) return;
  event.preventDefault();
  const scope = event.currentTarget?.parentElement;
  props.onMoveBy(item.key, delta);
  void nextTick(() => {
    const element = scope?.querySelector(selectorFor(item.key));
    (element?.matches?.('h3') ? element : element?.querySelector?.('.data-toggle-btn'))?.focus?.();
  });
}
</script>

<template>
  <template
    v-for="{ item, open, active, activeIds, hidden, depth } in entries"
    :key="item.key"
    ><h3
      v-if="item.heading"
      v-show="!hidden"
      class="data-layer-group-heading"
      :class="{
        'is-collapsed': !open,
        'data-layer-group-heading--sub': item.level > 0,
        ...dropClass(item.key),
      }"
      :style="{ '--group-level': item.level || 0 }"
      role="button"
      tabindex="0"
      :aria-expanded="String(open)"
      :data-order-key="item.key"
      :draggable="item.parent ? 'true' : undefined"
      :title="item.parent ? t('Drag to change the drawing order (Alt+↑/↓)') : undefined"
      @click="toggleGroup(item.key)"
      @contextmenu="groupMenu($event, { item, open, active, activeIds })"
      @keydown.enter.prevent="toggleGroup(item.key)"
      @keydown.space.prevent="toggleGroup(item.key)"
      @keydown.alt.up="moveBy($event, item, -1)"
      @keydown.alt.down="moveBy($event, item, 1)"
      @dragstart="dragStart($event, item)"
      @dragover="dragOver($event, item)"
      @drop="onDrop"
      @dragend="dragEnd"
      >{{ item.heading
      }}</h3
    ><div
      v-else
      v-show="!hidden"
      class="data-toggle-row"
      v-class-toggle="{
        'data-toggle-row--count-line': item.count?.countLine,
        'data-toggle-row--nested': depth > 1,
        'is-selected': contents.selected === item.key,
        'is-group-layer': Boolean(item.controls?.sublayers?.length),
        ...dropClass(item.key),
      }"
      :style="{ '--row-depth': depth || 0 }"
      :data-layer-id="item.id"
      :data-layer-name="item.englishName"
      :data-order-key="item.key"
      @keydown.alt.up="moveBy($event, item, -1)"
      @keydown.alt.down="moveBy($event, item, 1)"
      @contextmenu="layerMenu($event, item)"
      @dragover="dragOver($event, item)"
      @drop="onDrop"
      ><div
        class="data-toggle-top"
        :draggable="item.parent ? 'true' : undefined"
        @dragstart="dragStart($event, item)"
        @dragend="dragEnd"
        @click="choose(item.id, null, item.key)"
        ><button
          v-if="hasDetails(item)"
          type="button"
          class="data-row-caret"
          :aria-expanded="String(!closedRows.has(item.key))"
          :aria-label="closedRows.has(item.key) ? t('Expand {name}', { name: item.name }) : t('Collapse {name}', { name: item.name })"
          @click.stop="toggleRow(item.key)"
        ></button
        ><div class="data-toggle-left"
          ><RowText
            class="data-name"
            :text="item.name"
            :title="item.meta || undefined"
          /></div
        ><div class="data-toggle-right"
          ><RowText
            v-if="item.count"
            :class="['data-count', { 'data-count-empty': item.count.empty }]"
            :text="item.count.text"
          /><button
            type="button"
            :class="['data-toggle-btn', item.toggle.classes]"
            :data-feed-state="item.toggle.feedState"
            :aria-disabled="String(item.toggle.ariaDisabled)"
            :aria-busy="String(item.toggle.ariaBusy)"
            :title="item.toggle.title"
            :aria-label="item.toggle.ariaLabel"
            @click="onToggle(item.key)"
            >{{ item.toggle.text }}</button
          ><button
            v-if="item.zoomLabel"
            type="button"
            class="data-zoom-btn"
            :title="item.zoomLabel"
            :aria-label="item.zoomLabel"
            @click="onZoom(item.key)"
            ><span class="material-symbols-outlined" aria-hidden="true">zoom_in_map</span></button
          ></div
        ></div
      ><RowText tag="div" class="data-toggle-meta" :text="item.meta" /><template
        v-if="item.controls"
        ><div class="data-toggle-controls" :hidden="item.controls.hidden || closedRows.has(item.key)"
          ><RailChips
            :chips="item.controls.chips"
            :on-select="(chip) => onChip(item.id, chip.id)"
          /><RowSwitch
            v-if="item.controls.segmented"
            :segmented="item.controls.segmented"
            :on-select="(optionId) => onChip(item.id, optionId)"
          /><RowSlider
            v-if="item.controls.slider"
            :slider="item.controls.slider"
            :on-input="
              (value) => onSlider(item.id, item.controls.slider.id, value)
            "
          /><RowSublayers
            v-if="item.controls.sublayers"
            :sublayers="item.controls.sublayers"
            :layer-id="item.id"
            :on-choose="(subId) => choose(item.id, subId)"
            :on-menu="(event, sub) => subMenu(event, item, sub)"
            :on-action="
              (subId, action, value) => onSublayer(item.id, subId, action, value)
            "
          /><span
            v-for="(entry, index) in item.controls.legend"
            :key="index"
            class="data-toggle-legend-item"
            :title="entry.blurb || undefined"
            ><span
              class="data-toggle-legend-swatch"
              :style="{ background: entry.color }"
            ></span
            ><span>{{ entry.text }}</span></span
          ><div
            v-if="item.controls.info"
            class="data-toggle-controls-info"
            :title="item.controls.info.title"
            :hidden="!item.controls.info.text"
            >{{ item.controls.info.text }}</div
          ></div
        ><RailRowList
          :list="item.controls.list"
          :on-select="
            (entry) => onListItem(item.id, entry.id)
          " /></template></div
  ></template
  ><template v-if="basemap"
    ><!-- Feine Linie zwischen den Gruppenlayern und den Hintergrund Modellen. --><div
      class="data-layer-divider"
      role="separator"
    ></div
    ><h3
      class="data-layer-group-heading data-layer-group-heading--basemap"
      :class="{ 'is-collapsed': !basemapOpen }"
      role="button"
      tabindex="0"
      :aria-expanded="String(basemapOpen)"
      @click="toggleGroup(BASEMAP_OPEN)"
      @keydown.enter.prevent="toggleGroup(BASEMAP_OPEN)"
      @keydown.space.prevent="toggleGroup(BASEMAP_OPEN)"
      >{{ t('Basemap', { context: 'layer group' }) }}</h3
    ><!-- Welches Modell gerade aktiv ist, auch bei zugeklappter Gruppe. --><div
      v-if="activeBasemap"
      class="basemap-active"
      :title="activeBasemap.meta || activeBasemap.label"
      ><span class="basemap-active-name" translate="no">{{ activeBasemap.label }}</span
      ><span v-if="activeBasemap.meta" class="basemap-active-meta">{{ activeBasemap.meta }}</span></div
    ><div
      v-for="option in basemap.options"
      v-show="basemapOpen"
      :key="`basemap:${option.id}`"
      class="data-toggle-row basemap-row"
      :class="{ 'is-unavailable': !option.available }"
      :data-basemap-id="option.id"
      ><div class="data-toggle-top"
        ><div class="data-toggle-left"
          ><span
            class="data-name"
            translate="no"
            :title="option.meta || undefined"
            >{{ option.label }}</span
          ></div
        ><div class="data-toggle-right"
          ><button
            type="button"
            role="radio"
            class="data-toggle-btn basemap-radio"
            :class="{ active: option.selected }"
            :aria-checked="String(option.selected)"
            :aria-disabled="String(!option.available)"
            :aria-label="option.label"
            :title="option.meta || option.label"
            @click="option.available && onBasemap(option.id)"
            >{{ option.selected ? t('ON') : t('OFF') }}</button
          ></div
        ></div
      ><div v-if="option.meta" class="data-toggle-meta">{{ option.meta }}</div></div
    ><!-- Immer sichtbar, über der Suche. --><Teleport :to="quickPlace" :disabled="!quickPlace"
    ><div
      class="data-toggle-row basemap-row data-toggle-row--top"
      data-basemap-id="dark-canvas"
      ><div class="data-toggle-top"
        ><div class="data-toggle-left"
          ><span class="data-name" :title="darkCanvasNote">{{
            t('Dark Canvas')
          }}</span></div
        ><div class="data-toggle-right"
          ><button
            type="button"
            role="switch"
            class="data-toggle-btn"
            :class="{ active: basemap.darkCanvas }"
            :aria-checked="String(basemap.darkCanvas)"
            :aria-label="t('Dark Canvas')"
            @click="onDarkCanvas(!basemap.darkCanvas)"
            >{{ basemap.darkCanvas ? t('ON') : t('OFF') }}</button
          ></div
        ></div
      ><div class="data-toggle-meta">{{ darkCanvasNote }}</div></div
    ></Teleport
    ><!-- Zuunterst, unter den Hintergrund Modellen (Vorgabe von Lukas, 2026-12-27): alle eingeschalteten Datenebenen aus. --><div class="data-layer-divider" role="separator"></div
    ><div class="data-toggle-row basemap-row data-toggle-row--top data-clear-row"
      ><button
        id="contents-clear-layers"
        type="button"
        class="data-clear-btn"
        :aria-busy="clearBusy == null ? undefined : String(clearBusy)"
        :aria-disabled="clearBusy == null ? undefined : String(clearBusy)"
        :title="t('Turn off all selected data layers')"
        @click="!clearBusy && globe.act('clear')"
        ><span class="material-symbols-outlined" aria-hidden="true">layers_clear</span
        ><span class="data-name">{{
          clearBusy ? t('Clearing selected data layers') : t('Clear selected data layers')
        }}</span></button
      ></div
    ></template
  ><div v-if="removed" class="data-toggle-row basemap-row data-toggle-row--top data-clear-row"
    ><button
      id="contents-restore-layers"
      type="button"
      class="data-clear-btn"
      :title="t('Put the layers removed with the right mouse button back into the list')"
      @click="onRestore()"
      ><span class="material-symbols-outlined" aria-hidden="true">playlist_add</span
      ><span class="data-name">{{ t('Put removed layers back ({n})', { n: removed }) }}</span></button
    ></div
  >
</template>
