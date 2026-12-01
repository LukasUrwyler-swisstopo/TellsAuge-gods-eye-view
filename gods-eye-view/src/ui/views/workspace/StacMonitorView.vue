<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import { assetTypeLabel, itemCheckKind, selectionState } from '../../../stacMonitor/stacMonitorTool.js';

// Register "STAC - Item/Asset N" (stacMonitor/stacMonitorTool.js), aufgebaut wie
// das Tkinter-GUI: 1 Verbindung, 2 Filter, STAC-Funktionen, Item/Asset-Baum,
// Statistik und Log. Die Arbeit macht die lokale Python-Brücke. Jedes
// Register hat seinen eigenen Monitor; die Aktionen nennen seine Id.
const props = defineProps({ tabId: { type: String, required: true } });
const display = useDisplayStore();
const { stacMonitor } = storeToRefs(display);
const view = computed(() => stacMonitor.value?.instances?.[props.tabId] ?? null);
const act = (name, ...args) => display.act(name, props.tabId, ...args);

const glyph = { none: '☐', some: '◩', all: '☑' };
const itemGlyph = (item) => glyph[selectionState(item, view.value.selected)];
const assetId = (item, asset) => `${item.id}::${asset.key}`;
// Nach der Prüfung: Item grün, wenn alle Assets in Ordnung sind, rot bei Fehlern.
const itemKind = (item) => itemCheckKind(item);
// Items sind immer aufgeklappt, ausser von Hand zugeklappt.
const isOpen = (item) => !view.value.collapsed.has(item.id);
// Noch ohne Prüfung (HEAD) steht statt "–" ein Klartext.
const assetStatus = (asset) => (asset.kind === 'none' ? t('Asset not checked') : asset.status);
const progress = computed(() => {
  const job = view.value?.job;
  if (!job || !job.total) return null;
  return Math.round((job.done / job.total) * 100);
});
const jobLabel = computed(() => {
  const job = view.value?.job;
  if (!job) return '';
  const base = { load: t('Loading the item list …'), check: t('Checking assets …'), download: t('Downloading …') }[job.kind] || '';
  const count = job.total ? ` ${job.done} / ${job.total}` : '';
  return `${base}${count}${job.current?.text ? ` · ${job.current.text}` : ''}`;
});
const extOn = (exts) => exts.every((ext) => view.value.filters.exts.includes(ext));

function openLink(url) {
  if (url) window.open(url, '_blank', 'noopener');
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* ohne Zwischenablage: das Feld lässt sich markieren */
  }
}
</script>

<template>
  <div v-if="view" class="stac-monitor" :class="{ 'is-busy': view.busy }">
    <!-- Ladehinweis wie beim Laden der Layer: blau, unter dem Ribbon. -->
    <div v-if="view.loadingHint" class="stac-loading-hint" role="status" aria-live="polite">
      <span class="stac-loading-spinner" aria-hidden="true"></span>
      <span>{{ view.loadingHint.label }}</span>
      <span v-if="view.loadingHint.detail" class="stac-loading-detail">{{ view.loadingHint.detail }}</span>
    </div>
    <!-- Überschrift: welche Collection das Register zeigt (immer PROD, ohne Anmeldung). -->
    <header class="stac-monitor-title">
      <span class="material-symbols-outlined" aria-hidden="true">monitoring</span>
      <div class="stac-monitor-heading">
        <h2>{{ t('STAC collection') }}: <span translate="no">{{ view.status?.collection || 'ch.swisstopo.spezialbefliegungen' }}</span></h2>
        <p>{{ t('Items and assets of the special flights of swisstopo (GLAMOS, Rapid Mapping) · PROD, data.geo.admin.ch') }}</p>
      </div>
      <span class="stac-monitor-bridge" :class="view.ready ? 'is-ok' : 'is-off'">
        {{ view.connecting ? t('Connecting to the local bridge …') : view.ready ? t('Local bridge connected') : t('Local bridge not available') }}
      </span>
    </header>

    <!-- 1 Verbindung: die ITEM-Liste lädt die Brücke schon beim Start; "Neu laden" holt den neusten Stand. -->
    <section class="stac-monitor-section">
      <h3>1&nbsp;&nbsp;{{ t('Connection') }}</h3>
      <div class="stac-monitor-row">
        <button type="button" :disabled="!view.status?.collectionBrowser" @click="openLink(view.status?.collectionBrowser)">
          <span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>{{ t('Open STAC Browser') }}
        </button>
        <button type="button" :title="t('Reload the ITEM list from STAC (e.g. after a new upload)')" :disabled="view.busy || !view.ready" @click="act('stacLoadItems')">
          <span class="material-symbols-outlined" aria-hidden="true">refresh</span>{{ t('Reload') }}
        </button>
      </div>
    </section>

    <!-- 2 Filter -->
    <section class="stac-monitor-section">
      <h3>2&nbsp;&nbsp;{{ t('Filter') }}</h3>
      <div class="stac-monitor-row">
        <span>{{ t('Order type') }}:</span>
        <label v-for="[label, prefix] in view.status?.auftragstypen || []" :key="label" class="stac-monitor-radio">
          <input type="radio" name="stac-typ" :value="prefix" :checked="view.typ === prefix" @change="act('stacSetFilter', { typ: prefix })" />{{ label }}
        </label>
      </div>
      <div class="stac-monitor-grid">
        <label><span>{{ t('Year') }} <small>[{{ t('optional') }}]</small></span><input type="text" inputmode="numeric" maxlength="4" :value="view.filters.year" @input="act('stacSetFilter', { year: $event.target.value })" /></label>
        <label><span>{{ t('Area', { context: 'stac' }) }} <small>[{{ t('optional') }}]</small></span><input type="text" :value="view.filters.area" @input="act('stacSetFilter', { area: $event.target.value })" /></label>
        <label class="is-wide"><span>{{ t('Item ID / search') }} <small>[{{ t('optional') }}]</small></span><input type="text" spellcheck="false" :value="view.filters.search" @input="act('stacSetFilter', { search: $event.target.value })" /><small>{{ t('A substring is enough (for a direct lookup: the full ID)') }}</small></label>
        <label class="is-wide"><span>{{ t('Asset key') }} <small>[{{ t('optional') }}]</small></span><input type="text" spellcheck="false" :value="view.filters.term" @input="act('stacSetFilter', { term: $event.target.value })" /><small>{{ t('Substring in the key or file name, e.g. "nrgb" or "16bit"') }}</small></label>
      </div>
      <div class="stac-monitor-row">
        <span>{{ t('File extension') }}:</span>
        <label v-for="[label, exts] in view.status?.extPresets || []" :key="label" class="stac-monitor-radio">
          <input type="checkbox" :checked="extOn(exts)" @change="act('stacSetFilter', { ext: label })" />{{ label }}
        </label>
      </div>
    </section>

    <!-- STAC-Funktionen -->
    <section class="stac-monitor-functions" :aria-label="t('STAC functions')">
      <div class="stac-monitor-group">
        <small>{{ t('Quality check') }}</small>
        <div>
          <!-- Grün: geprüft, alles in Ordnung; orange: geprüft, es gibt Fehler. -->
          <button type="button" :class="{ 'is-todo': view.checkedOnce && view.faulty }" :disabled="view.busy || !view.items.length" @click="act('stacCheckAssets')">{{ t('Check assets (HEAD)') }}</button>
          <!-- Nur aktiv, wenn es fehlerhafte Assets gibt (bzw. zum Zurückschalten). -->
          <button type="button" :class="{ 'is-todo': view.faulty || view.filters.errors }" :disabled="view.busy || !(view.faulty || view.filters.errors)" @click="act('stacSetFilter', { toggle: 'errors' })">{{ view.filters.errors ? t('Show all assets again') : t('Show faulty') }}</button>
          <button v-if="view.ram" type="button" :class="{ 'is-todo': view.filters.noThumb }" :disabled="view.busy || !view.collectionCount" @click="act('stacSetFilter', { toggle: 'noThumb' })">{{ view.filters.noThumb ? t('Show all assets again') : t('Items without thumbnail') }}</button>
        </div>
      </div>
      <div class="stac-monitor-group">
        <small>{{ t('Export links') }}</small>
        <div>
          <button type="button" :disabled="!view.selectedCount" @click="act('stacExport', 'browser')">STAC-Browser</button>
          <button type="button" :disabled="!view.selectedCount" @click="act('stacExport', 'json')">STAC-JSON</button>
          <button type="button" :disabled="!view.selectedCount" @click="act('stacExport', 'download')">{{ t('Asset download') }}</button>
        </div>
      </div>
      <div class="stac-monitor-group">
        <small>{{ t('Direct download') }}</small>
        <div class="stac-monitor-folder">
          <input type="text" spellcheck="false" :value="view.folder" :aria-label="t('Folder')" :disabled="view.busy" @change="act('stacSetFolder', $event.target.value)" />
          <button type="button" :title="t('Choose folder…')" :disabled="view.busy || !view.ready" @click="act('stacChooseFolder')"><span class="material-symbols-outlined" aria-hidden="true">folder_open</span></button>
          <button type="button" class="is-primary" :disabled="view.busy || !view.selectedCount" @click="act('stacDownload')">{{ t('Download assets') }}</button>
        </div>
      </div>
      <div class="stac-monitor-group">
        <small>{{ t('Asset viewer') }}</small>
        <div>
          <!-- Grün, sobald genau ein Asset gewählt ist. -->
          <!-- Nur Fotos (JPG) gewählt: bis zu 6, je eines als Register "Einzelphoto - EBO/EBN". -->
          <button type="button" :class="{ 'is-done': view.selectedCount === 1 || (view.photoCount > 0 && view.photoCount <= 6) }" :disabled="view.busy" :title="view.photoCount ? t('Opens each photo in its own tab (up to 6), without georeference: the STAC item has only a point, no image extent') : t('Turns on the layer of the selected asset, sets the timeline to its flight, brings it to the foreground and zooms to it')" @click="act('stacZoomToAsset')"><span class="material-symbols-outlined" aria-hidden="true">{{ view.photoCount ? 'visibility' : 'zoom_in_map' }}</span>{{ view.photoCount > 1 ? t('Show {count} single photos', { count: view.photoCount }) : view.photoCount ? t('Show single photo') : t('Zoom to Asset') }}</button>
          <!-- Hinweis direkt neben dem Knopf: mehrere Assets oder mehr als 6 Fotos gewählt. -->
          <span v-if="view.zoomNote" class="stac-monitor-zoom-note" role="status">{{ view.zoomNote }}</span>
        </div>
      </div>
    </section>

    <div v-if="view.busy" class="stac-monitor-job" role="status">
      <span>{{ jobLabel }}</span>
      <span v-if="progress !== null" class="geo-tool-progress"><span :style="{ width: `${progress}%` }"></span></span>
      <button type="button" @click="act('stacCancel')">{{ t('Cancel') }}</button>
    </div>
    <p v-if="view.message" class="stac-monitor-message" :class="`is-${view.messageKind}`" role="status">{{ view.message }}</p>

    <!-- Item/Asset-Baum -->
    <div class="stac-monitor-treebar">
      <button type="button" :class="{ 'is-todo': view.selectedCount > 0 }" :disabled="!view.items.length" @click="act('stacSelect', { all: view.selectedCount === 0 })">{{ view.selectedCount ? t('Select none') : t('Select all') }}</button>
      <button type="button" :disabled="!view.items.length" @click="act('stacExpand', { all: !view.allExpanded })">{{ view.allExpanded ? t('Collapse all') : t('Expand all') }}</button>
      <span>{{ t('{count} selected', { count: view.selectedCount }) }}</span>
    </div>
    <div class="stac-monitor-tree ui-scroll" role="tree" :aria-label="t('Items and assets')">
      <!-- Spalten: Area | Item / Asset | Typ | Grösse | Status | Geändert -->
      <div class="stac-monitor-head" aria-hidden="true">
        <span>{{ t('Area', { context: 'stac' }) }}</span><span>{{ t('Item / asset') }}</span><span>{{ t('Type') }}</span><span>{{ t('Size') }}</span><span>{{ t('Status') }}</span><span>{{ t('Modified') }}</span>
      </div>
      <p v-if="!view.items.length" class="stac-monitor-empty">{{ view.collectionCount ? t('No items for the current filter.') : t('No items loaded yet.') }}</p>
      <!-- Je Item eine Gruppe (Item-Zeile + Assets), mit Abstand zur nächsten. -->
      <div v-for="item in view.visibleItems" :key="item.id" class="stac-monitor-block" role="group" :aria-label="item.display">
        <div class="stac-monitor-item" :class="itemKind(item) && `is-${itemKind(item)}`" role="treeitem" :aria-expanded="String(isOpen(item))">
          <span translate="no">{{ item.area }}</span>
          <span class="stac-monitor-name">
            <button type="button" class="stac-monitor-check" :aria-label="t('Select item')" @click="act('stacSelect', { item: item.id })">{{ itemGlyph(item) }}</button>
            <button type="button" class="stac-monitor-twisty" :aria-label="t('Expand')" @click="act('stacExpand', { item: item.id })">{{ isOpen(item) ? '▾' : '▸' }}</button>
            <strong class="stac-monitor-item-id" translate="no">{{ item.display }}</strong>
            <small v-if="item.date" translate="no">{{ item.date }}</small>
            <button type="button" class="stac-monitor-link" :title="t('Item JSON')" @click="act('stacShowDetail', item.id)">JSON</button>
            <button type="button" class="stac-monitor-link stac-monitor-browser" :title="t('Open item in STAC Browser')" @click="openLink(item.browser)"><span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>{{ t('Open item in STAC Browser') }}</button>
          </span>
          <span>{{ t('{count} assets', { count: item.assets.length }) }}</span>
          <span></span>
          <span class="stac-monitor-status">{{ itemKind(item) === 'ok' ? '✓ OK' : itemKind(item) === 'err' ? `✗ ${t('Errors')}` : '' }}</span>
          <span></span>
        </div>
        <template v-if="isOpen(item)">
          <div v-for="asset in item.assets" :key="asset.key" class="stac-monitor-asset" :class="[`is-${asset.kind}`, { 'is-selected': view.selected.has(assetId(item, asset)) }]" role="treeitem">
            <span translate="no">{{ asset.area }}</span>
            <span class="stac-monitor-name">
              <button type="button" class="stac-monitor-check" :aria-label="t('Select asset')" @click="act('stacSelect', { asset: assetId(item, asset) })">{{ view.selected.has(assetId(item, asset)) ? '☑' : '☐' }}</button>
              <span class="stac-monitor-asset-key" translate="no">{{ asset.key }}</span>
              <small v-if="asset.download" :class="`is-dl-${asset.download}`">{{ asset.download === 'ok' ? '↓ ✓' : asset.download === 'skipped' ? '↓ ⏭' : '↓ ✗' }}</small>
            </span>
            <span translate="no">{{ assetTypeLabel(asset) }}</span>
            <span translate="no">{{ asset.size }}</span>
            <span class="stac-monitor-status" :class="{ 'is-unchecked': asset.kind === 'none' }">{{ assetStatus(asset) }}</span>
            <span translate="no">{{ asset.modified }}</span>
          </div>
        </template>
      </div>
      <button v-if="view.more" type="button" class="stac-monitor-more" @click="act('stacShowMore')">{{ t('Show {count} more items', { count: Math.min(view.more, 250) }) }}</button>
    </div>
    <footer class="stac-monitor-stats">
      <span>{{ view.stats }}</span>
      <button type="button" @click="act('stacToggleLog')">{{ view.logOpen ? t('Hide log') : t('Show log') }}</button>
    </footer>
    <pre v-if="view.logOpen" class="stac-monitor-log ui-scroll" translate="no">{{ view.log.join('\n') }}</pre>

    <!-- Vorschau eines Exports bzw. Item-JSON -->
    <div v-if="view.preview || view.detail" class="stac-monitor-overlay" role="dialog" aria-modal="true" @keydown.esc.stop="act('stacCloseOverlay')">
      <div class="stac-monitor-sheet">
        <header>
          <strong translate="no">{{ view.preview ? view.preview.filename : view.detail.id }}</strong>
          <span v-if="view.preview">{{ view.preview.message }}</span>
          <button type="button" class="draw-export-close" :aria-label="t('Close')" @click="act('stacCloseOverlay')"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
        </header>
        <textarea readonly spellcheck="false" translate="no" :value="view.preview ? view.preview.content : view.detail.json"></textarea>
        <footer>
          <span v-if="view.preview?.status" role="status">{{ view.preview.status }}</span>
          <button type="button" @click="copy(view.preview ? view.preview.content : view.detail.json)"><span class="material-symbols-outlined" aria-hidden="true">content_copy</span>{{ t('Copy') }}</button>
          <button v-if="view.preview" type="button" class="is-primary" @click="act('stacSavePreview')"><span class="material-symbols-outlined" aria-hidden="true">download</span>{{ t('Save') }}</button>
        </footer>
      </div>
    </div>
  </div>
</template>
