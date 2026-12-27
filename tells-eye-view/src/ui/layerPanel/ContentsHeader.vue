<script setup>
import { computed } from 'vue';
import { t } from '../../i18n/index.js';
import { useDisplayStore } from '../stores/display.js';
import { contents } from './contentsState.js';

// Kopf des Contents Pane wie in ArcGIS Pro: zuoberst die Schalter, Suche und die Register
// "Darstellungsreihenfolge", "Quelle", "Auswahl", "Editieren", "Fangen",
// "Beschriften". Der Inhalt der übrigen Register: ContentsLists.vue.
const display = useDisplayStore();
const tabs = computed(() => [
  { id: 'drawing', icon: 'account_tree', label: t('List by drawing order') },
  { id: 'source', icon: 'database', label: t('List by data source') },
  { id: 'selection', icon: 'highlight_alt', label: t('List by selection'), count: display.features?.selected || 0 },
  { id: 'editing', icon: 'edit', label: t('List by editing'), on: Boolean(display.features?.session) },
  { id: 'snapping', icon: 'join_inner', label: t('List by snapping') },
  { id: 'labeling', icon: 'title', label: t('List by labeling') },
]);
function onKey(event) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  const list = tabs.value;
  const next = list[(list.findIndex((tab) => tab.id === contents.tab) + step + list.length) % list.length];
  contents.tab = next.id;
  event.currentTarget.querySelector(`[data-contents-tab="${next.id}"]`)?.focus();
  event.preventDefault();
}
</script>

<template>
  <div class="contents-head">
    <!-- "Dark Canvas" und "Datenebenen ausschalten" (LayerRows.vue). -->
    <div id="contents-quick"></div>
    <label class="contents-search">
      <span class="material-symbols-outlined" aria-hidden="true">search</span>
      <input v-model="contents.search" type="text" spellcheck="false" autocomplete="off" :placeholder="t('Search layers')" :aria-label="t('Search layers')" @keydown.stop @keydown.esc="contents.search = ''" />
      <button v-if="contents.search" type="button" :aria-label="t('Clear the search')" :title="t('Clear the search')" @click="contents.search = ''"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
    </label>
    <div class="contents-tabs" role="tablist" :aria-label="t('Contents views')" @keydown="onKey">
      <button v-for="tab in tabs" :key="tab.id" type="button" role="tab" :data-contents-tab="tab.id" :aria-selected="String(contents.tab === tab.id)" :tabindex="contents.tab === tab.id ? 0 : -1" :title="tab.label" :aria-label="tab.label" @click="contents.tab = tab.id">
        <span class="material-symbols-outlined" aria-hidden="true">{{ tab.icon }}</span>
        <span v-if="tab.count" class="contents-tab-count">{{ tab.count }}</span>
        <span v-else-if="tab.on" class="contents-tab-count is-dot"></span>
      </button>
    </div>
  </div>
</template>
