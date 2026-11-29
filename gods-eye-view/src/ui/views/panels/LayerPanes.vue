<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import RailPanel from '../../rail/RailPanel.vue';
import RailChips from '../../rail/RailChips.vue';
import RailRowList from '../../rail/RailRowList.vue';
import RowSlider from '../../layerPanel/RowSlider.vue';
import RowSwitch from '../../layerPanel/RowSwitch.vue';
import RowSublayers from '../../layerPanel/RowSublayers.vue';
import { useArcgisTheme } from '../../arcgisTheme.js';
import { useLayerPanesStore } from '../../stores/layerPanes.js';

// Ein eigenes, eingeklapptes Register je eingeschaltetem Layer (Layout
// ArcGIS Pro), nach "Anzeige" und "Kontext", in der Reihenfolge des Contents
// Pane. Es bündelt, was der Layer schon an Einstellungen hat (getRowControls
// der Layer-Module: Auswahl, Schalter, Schieberegler, Legende, Info, Liste)
// und dieselben Aktionen wie seine Zeile im Contents Pane (ui/layerPanel.js);
// neue Parameter gibt es keine. Die Werte liegen im Layer-Zustand und
// bleiben deshalb erhalten, wenn der Layer später wieder eingeschaltet wird.
const { view } = storeToRefs(useLayerPanesStore());
const arcgis = useArcgisTheme();
const act = (name, ...args) => view.value?.actions?.[name]?.(...args);

const hasSettings = (controls) =>
  Boolean(
    controls &&
      (controls.chips?.length ||
        controls.segmented ||
        controls.slider ||
        controls.sublayers?.length ||
        controls.legend?.length ||
        controls.info?.text ||
        controls.list?.items?.length),
  );
</script>

<template>
  <template v-if="arcgis">
    <RailPanel
      v-for="layer in view?.layers || []"
      :id="`layer-pane-${layer.id}`"
      :key="layer.id"
      class="layer-pane"
      start-collapsed
      :title="layer.name"
      sideways
      scroll
      rail-scroller
    >
      <div class="layer-pane-body ui-scroll" data-rail-scroller>
        <label class="layer-pane-visible">
          <input type="checkbox" checked :disabled="layer.toggle?.ariaDisabled" @change="act('toggle', layer.id)" />
          <span>{{ t('Visible') }}</span>
        </label>
        <p class="layer-pane-meta">{{ layer.meta }}</p>
        <p v-if="layer.count && !layer.count.empty" class="layer-pane-meta">{{ t('Shown') }}: {{ layer.count.text }}</p>
        <template v-if="hasSettings(layer.controls)">
          <h4 class="layer-pane-heading">{{ t('Settings') }}</h4>
          <div class="data-toggle-controls layer-pane-controls">
            <RailChips :chips="layer.controls.chips" :on-select="(chip) => act('chip', layer.id, chip.id)" />
            <RowSwitch v-if="layer.controls.segmented" :segmented="layer.controls.segmented" :on-select="(optionId) => act('chip', layer.id, optionId)" />
            <RowSlider v-if="layer.controls.slider" :slider="layer.controls.slider" :on-input="(value) => act('slider', layer.id, layer.controls.slider.id, value)" />
            <RowSublayers v-if="layer.controls.sublayers" :sublayers="layer.controls.sublayers" :on-action="(subId, action, value) => act('sublayer', layer.id, subId, action, value)" />
            <span v-for="(entry, index) in layer.controls.legend" :key="index" class="data-toggle-legend-item" :title="entry.blurb || undefined"
              ><span class="data-toggle-legend-swatch" :style="{ background: entry.color }"></span><span>{{ entry.text }}</span></span
            >
            <div v-if="layer.controls.info?.text" class="data-toggle-controls-info" :title="layer.controls.info.title">{{ layer.controls.info.text }}</div>
          </div>
          <RailRowList :list="layer.controls.list" :on-select="(entry) => act('listItem', layer.id, entry.id)" />
        </template>
        <p v-else class="layer-pane-empty">{{ t('This layer has no further settings: it can be switched on and off.') }}</p>
      </div>
    </RailPanel>
  </template>
</template>
