<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useArcgisTheme } from '../../arcgisTheme.js';
import { useLayerPanesStore } from '../../stores/layerPanes.js';
import { basemapSources, layerSources } from '../../../probe/layerSources.js';

// Register "Kontext" (Layout ArcGIS Pro): der Kontext der gewählten Layer,
// in der Reihenfolge des Contents Pane – zuerst die Basemap, dann jeder
// eingeschaltete Layer mit seinem Namen als Überschrift. Stand und Quelle
// kommen aus denselben Zeilen wie im Contents Pane (ui/layerPanel.js) und
// aus den Quellenangaben von Data-Info (probe/layerSources.js).
const { view } = storeToRefs(useLayerPanesStore());
const arcgis = useArcgisTheme();

const basemap = computed(() => {
  const state = view.value?.basemap;
  const active = state?.options?.find((option) => option.selected);
  if (!active) return null;
  const source = basemapSources(active.id);
  return {
    name: active.label,
    meta: active.meta,
    dark: Boolean(state.darkCanvas),
    source: source.text,
    links: source.links,
  };
});

const layers = computed(() =>
  (view.value?.layers || []).map((layer) => {
    const { texts, links } = layerSources(layer.id);
    return {
      id: layer.id,
      name: layer.name,
      meta: layer.meta,
      count: layer.count && !layer.count.empty ? layer.count.text : '',
      legend: layer.controls?.legend || [],
      info: layer.controls?.info?.text || '',
      source: texts.join(' · '),
      links: links.slice(0, 4),
    };
  }),
);
</script>

<template>
  <section v-if="arcgis && view" id="layer-context" class="layer-context" :aria-label="t('Context of the selected layers')">
    <h3 class="layer-context-heading">{{ t('Context of the selected layers') }}</h3>
    <article v-if="basemap" class="layer-context-item" data-context-layer="basemap">
      <h4><span class="layer-context-kind">{{ t('Basemap', { context: 'layer group' }) }}</span>{{ basemap.name }}</h4>
      <p v-if="basemap.meta" class="layer-context-meta">{{ basemap.meta }}</p>
      <p v-if="basemap.dark" class="layer-context-meta">{{ t('Dark Canvas is on: the basemap is shown in dark greyscale.') }}</p>
      <p v-if="basemap.source" class="layer-context-source">{{ t('Source') }}: {{ basemap.source }}</p>
      <ul v-if="basemap.links.length" class="layer-context-links">
        <li v-for="link in basemap.links" :key="link.href"><a :href="link.href" target="_blank" rel="noopener noreferrer">{{ link.label }}</a></li>
      </ul>
    </article>
    <article v-for="layer in layers" :key="layer.id" class="layer-context-item" :data-context-layer="layer.id">
      <h4>{{ layer.name }}</h4>
      <p v-if="layer.meta" class="layer-context-meta">{{ layer.meta }}</p>
      <p v-if="layer.count" class="layer-context-meta">{{ t('Shown') }}: {{ layer.count }}</p>
      <p v-if="layer.info" class="layer-context-meta">{{ layer.info }}</p>
      <ul v-if="layer.legend.length" class="layer-context-legend">
        <li v-for="(entry, index) in layer.legend" :key="index"><span class="layer-context-swatch" :style="{ background: entry.color }"></span>{{ entry.text }}</li>
      </ul>
      <p v-if="layer.source" class="layer-context-source">{{ t('Source') }}: {{ layer.source }}</p>
      <ul v-if="layer.links.length" class="layer-context-links">
        <li v-for="link in layer.links" :key="link.href"><a :href="link.href" target="_blank" rel="noopener noreferrer">{{ link.label }}</a></li>
      </ul>
    </article>
    <p v-if="!layers.length" class="layer-context-empty">{{ t('No layer is switched on. Only the basemap is shown.') }}</p>
  </section>
</template>
