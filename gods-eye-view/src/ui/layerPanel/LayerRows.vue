<script setup>
import RailChips from '../rail/RailChips.vue';
import RailRowList from '../rail/RailRowList.vue';
import RowSlider from './RowSlider.vue';
import RowSublayers from './RowSublayers.vue';
import RowSwitch from './RowSwitch.vue';
import RowText from './RowText.vue';
import { computed } from 'vue';
import { vClassToggle } from '../rail/classToggle.js';
import { t } from '../../i18n/index.js';
import { BASEMAP_OPEN, openGroups, toggleGroup } from './groupState.js';

// The data layer rows under their group headings. LayerPanel presents every
// value; clicks reach it with the layer id, and it re-reads the live
// descriptor before acting.
const props = defineProps({
  items: { type: Array, required: true },
  onToggle: { type: Function, default: () => {} },
  onChip: { type: Function, default: () => {} },
  onListItem: { type: Function, default: () => {} },
  onSlider: { type: Function, default: () => {} },
  // Unterzeilen (DSM-DIFF): (layerId, subId, 'toggle'|'remove'|'slider', value).
  onSublayer: { type: Function, default: () => {} },
  // Basemap-Auswahl zuunterst ("Hintergrund Modelle", maps/basemapControl.js): die
  // wählbaren Karten, darunter eigenständig der Schalter "Dark Canvas". Fehlt
  // sie, entfällt der Abschnitt.
  basemap: { type: Object, default: null },
  onBasemap: { type: Function, default: () => {} },
  onDarkCanvas: { type: Function, default: () => {} },
});

// Gruppen lassen sich wie Gruppenlayer ein- und ausklappen und sind
// standardmässig eingeklappt, der Basemap-Abschnitt ebenso; der Zustand liegt
// in groupState.js, damit eine Ansicht ihn setzen kann.
const basemapOpen = computed(() => openGroups.has(BASEMAP_OPEN));
// Die gewählte Karte, beschrieben unter der Überschrift "Hintergrund Modelle".
const activeBasemap = computed(
  () => props.basemap?.options?.find((option) => option.selected) || null,
);
// `toggle.classes` ist ein Objekt { active, 'feed-…' } (layerPanel.js).
const isActive = (item) => Boolean(item.toggle?.classes?.active);
// Gruppen beliebiger Tiefe (Schweiz › swisstopo › Spezialbefliegungen - GLAMOS): ein
// Stapel der offenen Überschriften. Eine Zeile ist versteckt, sobald eine
// ihrer Gruppen zu ist; jede Überschrift zählt die eingeschalteten Ebenen
// darunter, damit eine eingeklappte Gruppe nichts versteckt.
const entries = computed(() => {
  const list = [];
  const stack = [];
  for (const item of props.items) {
    if (item.heading) {
      stack.length = Math.min(stack.length, item.level || 0);
      const heading = {
        item,
        open: openGroups.has(item.key),
        active: 0,
        hidden: stack.some((parent) => !parent.open),
      };
      stack.push(heading);
      list.push(heading);
    } else {
      if (isActive(item)) for (const heading of stack) heading.active += 1;
      list.push({
        item,
        depth: stack.length,
        hidden: stack.some((heading) => !heading.open),
      });
    }
  }
  return list;
});
</script>

<template>
  <template
    v-for="{ item, open, active, hidden, depth } in entries"
    :key="item.key"
    ><h3
      v-if="item.heading"
      v-show="!hidden"
      class="data-layer-group-heading"
      :class="{
        'is-collapsed': !open,
        'data-layer-group-heading--sub': item.level > 0,
      }"
      :style="{ '--group-level': item.level || 0 }"
      role="button"
      tabindex="0"
      :aria-expanded="String(open)"
      @click="toggleGroup(item.key)"
      @keydown.enter.prevent="toggleGroup(item.key)"
      @keydown.space.prevent="toggleGroup(item.key)"
      >{{ item.heading
      }}<span v-if="active" class="data-layer-group-count">{{ active }}</span></h3
    ><div
      v-else
      v-show="!hidden"
      class="data-toggle-row"
      v-class-toggle="{
        'data-toggle-row--count-line': item.count?.countLine,
        'data-toggle-row--nested': depth > 1,
      }"
      :style="{ '--row-depth': depth || 0 }"
      :data-layer-id="item.id"
      :data-layer-name="item.englishName"
      ><div class="data-toggle-top"
        ><div class="data-toggle-left"
          ><RowText class="data-name" :text="item.name" /></div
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
            @click="onToggle(item.id)"
            >{{ item.toggle.text }}</button
          ></div
        ></div
      ><RowText tag="div" class="data-toggle-meta" :text="item.meta" /><template
        v-if="item.controls"
        ><div class="data-toggle-controls" :hidden="item.controls.hidden"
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
          ><span class="data-name" translate="no">{{ option.label }}</span></div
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
    ><!-- Dark Canvas eigenständig unter den Hintergrund Modellen, immer
      sichtbar: schnell ein- und ausschalten. --><div
      class="data-layer-divider data-layer-divider--minor"
      role="separator"
    ></div
    ><div
      class="data-toggle-row basemap-row data-toggle-row--top"
      data-basemap-id="dark-canvas"
      ><div class="data-toggle-top"
        ><div class="data-toggle-left"
          ><span class="data-name">{{ t('Dark Canvas') }}</span></div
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
      ><div class="data-toggle-meta">{{
        basemap.darkCanvasAuto
          ? t('On for Zoom to Asset · goes off with its layers')
          : t('Basemap dark / layers in colour')
      }}</div></div
    ></template
  >
</template>
