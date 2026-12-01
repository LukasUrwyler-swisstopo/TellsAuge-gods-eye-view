<script setup>
import { storeToRefs } from 'pinia';
import { computed, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { useArcgisTheme } from '../../arcgisTheme.js';
import { useLayerPanesStore } from '../../stores/layerPanes.js';
import { useRibbonTools } from '../../ribbonTools.js';
import { basemapSources, layerSources } from '../../../probe/layerSources.js';
import { LIVE_CONTEXT_TEXT, basemapContextFacts, contextIcon, layerContextFacts } from '../../layerContextFacts.js';

// Register "Kontext" (Layout ArcGIS Pro): je eingeschaltetem Layer ein
// aufklappbarer Abschnitt, in der Reihenfolge des Contents Pane, zuerst die
// Basemap. Inhalt: Kurzbeschrieb, aktueller Stand (dieselben Zeilen wie im
// Contents Pane, ui/layerPanel.js), Legende, Steckbrief
// (ui/layerContextFacts.js), passende Werkzeuge (dieselben Aktionen wie im
// Ribbon), weitere Kontexte und die Quelle (probe/layerSources.js).
const { view } = storeToRefs(useLayerPanesStore());
const arcgis = useArcgisTheme();
const ribbon = useRibbonTools();

// Auf-/zugeklappt: die Wahl des Nutzers je Abschnitt bleibt im Browser. Ohne
// Wahl ist nur der zuletzt eingeschaltete Layer offen, damit mehrere Layer
// übersichtlich bleiben.
const OPEN_KEY = 'gev:context-open:v1';
function readChoices() {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(OPEN_KEY) ?? 'null');
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
}
const choices = ref(readChoices());
const newest = ref(null);
function storeChoices(next) {
  choices.value = next;
  try {
    globalThis.localStorage?.setItem(OPEN_KEY, JSON.stringify(next));
  } catch {
    /* ohne Speicher gilt die Wahl nur bis zum Neuladen */
  }
}
const isOpen = (id) => choices.value[id] ?? id === newest.value;
function onToggle(id, event) {
  const open = Boolean(event.target?.open);
  if (open !== isOpen(id)) storeChoices({ ...choices.value, [id]: open });
}

// Neu eingeschaltete Layer: offen (eine frühere Wahl "zu" gilt nicht mehr).
let known = null;
watch(
  () => (view.value?.layers || []).map((layer) => layer.id),
  (ids) => {
    if (known) {
      const added = ids.filter((id) => !known.has(id));
      if (added.length) {
        newest.value = added.at(-1);
        const next = { ...choices.value };
        for (const id of added) delete next[id];
        storeChoices(next);
      }
    }
    if (ids.length) known = new Set(ids);
  },
  { immediate: true },
);

const toolsById = computed(() => {
  const map = new Map();
  for (const group of Object.values(ribbon)) for (const tool of group.value || []) map.set(tool.id, tool);
  return map;
});

const factRows = (facts) =>
  facts.map((fact) => ({ label: t(fact.label), value: fact.code ? fact.value : t(fact.value), code: fact.code }));

/** Was der Layer gerade zeigt: Auswahl (z. B. Bänder) und Regler (z. B. Transparenz). */
function currentSettings(controls) {
  const rows = [];
  const segmented = controls?.segmented;
  const active = segmented?.options?.find((option) => option.active);
  if (active) rows.push({ label: segmented.label || t('Selection'), value: active.label });
  const slider = controls?.slider;
  if (slider?.valueText) rows.push({ label: slider.label || t('Value'), value: slider.valueText });
  const chips = (controls?.chips || []).filter((chip) => chip.active).map((chip) => chip.label);
  if (chips.length) rows.push({ label: t('Selection'), value: chips.join(', ') });
  return rows;
}

const basemap = computed(() => {
  const state = view.value?.basemap;
  const active = state?.options?.find((option) => option.selected);
  if (!active) return null;
  const source = basemapSources(active.id);
  return {
    name: active.label,
    meta: active.meta,
    dark: Boolean(state.darkCanvas),
    facts: factRows(basemapContextFacts(active.id)),
    source: source.text,
    links: source.links,
  };
});

const layers = computed(() =>
  (view.value?.layers || []).map((layer) => {
    const { texts, links } = layerSources(layer.id);
    const facts = layerContextFacts(layer.id);
    return {
      id: layer.id,
      name: layer.name,
      group: layer.group || '',
      icon: contextIcon(layer.id, layer.icon || ''),
      meta: layer.meta,
      count: layer.count && !layer.count.empty ? layer.count.text : '',
      // Spezialbefliegungen: Anzahl Befliegungen des Jahres (ui/layerPanel.js).
      flights: layer.flightCount
        ? t('{count} in {year}', { count: layer.flightCount.count, year: String(layer.flightCount.year) })
        : '',
      legend: layer.controls?.legend || [],
      info: layer.controls?.info?.text || '',
      settings: currentSettings(layer.controls),
      about: facts.about ? t(facts.about) : '',
      order: facts.order ? t(facts.order) : '',
      facts: factRows(facts.facts),
      tools: facts.tools.map((id) => toolsById.value.get(id)).filter(Boolean),
      live: facts.live ? t(LIVE_CONTEXT_TEXT[facts.live]) : '',
      source: texts.join(' · '),
      longSource: texts.join(' · ').length > 180,
      links: links.slice(0, 4),
    };
  }),
);

const sectionIds = computed(() => [...(basemap.value ? ['basemap'] : []), ...layers.value.map((layer) => layer.id)]);
function setAll(open) {
  storeChoices({ ...choices.value, ...Object.fromEntries(sectionIds.value.map((id) => [id, open])) });
}

/** Das Register des Layers (Einstellungen) rechts öffnen. */
function openLayerPane(id) {
  globalThis.document?.querySelector(`.ui-rail [data-rail-item="layer-pane-${CSS.escape(id)}"]`)?.click();
}
</script>

<template>
  <section v-if="arcgis && view" id="layer-context" class="layer-context" :aria-label="t('Context of the selected layers')">
    <p class="layer-context-intro">{{ t('Context explains what the map shows: for every layer that is switched on, its content, state, legend, reference system, source and the tools that fit it.') }}</p>
    <div v-if="sectionIds.length > 1" class="layer-context-bar">
      <button type="button" class="layer-context-bar-button" @click="setAll(true)">
        <span class="material-symbols-outlined" aria-hidden="true">unfold_more</span>{{ t('Expand all') }}
      </button>
      <button type="button" class="layer-context-bar-button" @click="setAll(false)">
        <span class="material-symbols-outlined" aria-hidden="true">unfold_less</span>{{ t('Collapse all') }}
      </button>
    </div>

    <details v-if="basemap" class="layer-context-item" data-context-layer="basemap" :open="isOpen('basemap')" @toggle="onToggle('basemap', $event)">
      <summary class="layer-context-head">
        <span class="material-symbols-outlined layer-context-glyph" aria-hidden="true">public</span>
        <span class="layer-context-title">
          <span class="layer-context-name">{{ basemap.name }}</span>
          <span class="layer-context-group">{{ t('Basemap', { context: 'layer group' }) }}</span>
        </span>
        <span class="material-symbols-outlined layer-context-chevron" aria-hidden="true">expand_more</span>
      </summary>
      <div class="layer-context-body">
        <p v-if="basemap.meta" class="layer-context-meta">{{ basemap.meta }}</p>
        <p v-if="basemap.dark" class="layer-context-meta">{{ t('Dark Canvas is on: the basemap is shown in dark greyscale.') }}</p>
        <dl v-if="basemap.facts.length" class="layer-context-facts">
          <template v-for="fact in basemap.facts" :key="fact.label"><dt>{{ fact.label }}</dt><dd :translate="fact.code ? 'no' : undefined">{{ fact.value }}</dd></template>
        </dl>
        <p v-if="basemap.source" class="layer-context-source">{{ t('Source') }}: {{ basemap.source }}</p>
        <ul v-if="basemap.links.length" class="layer-context-links">
          <li v-for="link in basemap.links" :key="link.href"><a :href="link.href" target="_blank" rel="noopener noreferrer">{{ link.label }}</a></li>
        </ul>
      </div>
    </details>

    <details v-for="layer in layers" :key="layer.id" class="layer-context-item" :data-context-layer="layer.id" :open="isOpen(layer.id)" @toggle="onToggle(layer.id, $event)">
      <summary class="layer-context-head">
        <span v-if="layer.icon.glyph" class="material-symbols-outlined layer-context-glyph" :class="{ 'layer-context-glyph--fill': layer.icon.fill }" aria-hidden="true">{{ layer.icon.glyph }}</span>
        <span v-else class="layer-context-glyph layer-context-emoji" aria-hidden="true">{{ layer.icon.text }}</span>
        <span class="layer-context-title">
          <span class="layer-context-name">{{ layer.name }}</span>
          <span v-if="layer.group" class="layer-context-group">{{ layer.group }}</span>
        </span>
        <span v-if="layer.count" class="layer-context-badge" :title="layer.flights ? `${t('Survey flights')}: ${layer.flights}` : t('Shown')">{{ layer.count }}</span>
        <span class="material-symbols-outlined layer-context-chevron" aria-hidden="true">expand_more</span>
      </summary>
      <div class="layer-context-body">
        <p v-if="layer.about" class="layer-context-about">{{ layer.about }}</p>
        <p v-if="layer.order" class="layer-context-meta">{{ layer.order }}</p>

        <h5 class="layer-context-subhead">{{ t('Current state') }}</h5>
        <dl class="layer-context-facts">
          <template v-if="layer.meta"><dt>{{ t('State') }}</dt><dd>{{ layer.meta }}</dd></template>
          <template v-if="layer.flights"><dt>{{ t('Survey flights') }}</dt><dd>{{ layer.flights }}</dd></template>
          <template v-else-if="layer.count"><dt>{{ t('Shown') }}</dt><dd>{{ layer.count }}</dd></template>
          <template v-for="row in layer.settings" :key="row.label"><dt>{{ row.label }}</dt><dd>{{ row.value }}</dd></template>
        </dl>
        <p v-if="layer.info" class="layer-context-meta">{{ layer.info }}</p>
        <ul v-if="layer.legend.length" class="layer-context-legend">
          <li v-for="(entry, index) in layer.legend" :key="index"><span class="layer-context-swatch" :style="{ background: entry.color }"></span>{{ entry.text }}</li>
        </ul>

        <template v-if="layer.facts.length">
          <h5 class="layer-context-subhead">{{ t('Fact sheet') }}</h5>
          <dl class="layer-context-facts">
            <template v-for="fact in layer.facts" :key="fact.label"><dt>{{ fact.label }}</dt><dd :translate="fact.code ? 'no' : undefined">{{ fact.value }}</dd></template>
          </dl>
        </template>

        <template v-if="layer.tools.length || layer.live">
          <h5 class="layer-context-subhead">{{ t('Tools and more context') }}</h5>
          <div v-if="layer.tools.length" class="layer-context-tools">
            <button v-for="tool in layer.tools" :key="tool.id" type="button" class="layer-context-tool" :class="{ active: tool.pressed }" :aria-pressed="String(Boolean(tool.pressed))" :title="tool.title" @click="tool.run()">
              <span class="material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>{{ tool.label }}
            </button>
          </div>
          <p v-if="layer.live" class="layer-context-meta layer-context-live">{{ layer.live }}</p>
        </template>

        <h5 class="layer-context-subhead">{{ t('Source') }}</h5>
        <details v-if="layer.longSource" class="layer-context-more">
          <summary>{{ layer.source.slice(0, 120) }}…</summary>
          <p class="layer-context-source">{{ layer.source }}</p>
        </details>
        <p v-else-if="layer.source" class="layer-context-source">{{ layer.source }}</p>
        <ul v-if="layer.links.length" class="layer-context-links">
          <li v-for="link in layer.links" :key="link.href"><a :href="link.href" target="_blank" rel="noopener noreferrer">{{ link.label }}</a></li>
        </ul>

        <button type="button" class="layer-context-settings" @click="openLayerPane(layer.id)">
          <span class="material-symbols-outlined" aria-hidden="true">tune</span>{{ t('Open the layer settings') }}
        </button>
      </div>
    </details>
    <p v-if="!layers.length" class="layer-context-empty">{{ t('No layer is switched on. Only the basemap is shown.') }}</p>
  </section>
</template>
