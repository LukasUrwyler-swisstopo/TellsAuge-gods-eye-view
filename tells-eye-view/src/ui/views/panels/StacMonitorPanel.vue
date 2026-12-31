<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import { useWorkspaceStore } from '../../stores/workspace.js';
import { activateTool } from '../../toolExclusivity.js';

// Bereich "Werkzeuge" ▸ STAC - Item/Asset (stacMonitor/stacMonitorTool.js):
// weitere Register öffnen (STAC - Item/Asset 1, 2 …), die offenen auflisten
// (Klick zeigt das Register, × schliesst es) und alle schliessen.
defineProps({ embedded: { type: Boolean, default: false } });
const display = useDisplayStore();
const workspace = useWorkspaceStore();
const { stacMonitor } = storeToRefs(display);
const { active } = storeToRefs(workspace);
const monitors = computed(() => stacMonitor.value?.monitors ?? []);
const act = (name, ...args) => display.act(name, ...args);
const openNew = () => activateTool('stac-monitor', () => act('newStacMonitor'), { display, workspace });
const show = (id) => activateTool('stac-monitor', () => act('showStacMonitor', id), { display, workspace });
const status = (monitor) =>
  monitor.busy ? t('working …') : monitor.itemsLoaded ? t('items loaded') : t('no items loaded yet');
</script>

<template>
  <div class="tool-pane" data-tool-pane="stac-monitor">
    <p class="tool-pane-note">{{ t('Lists all items and assets of the special flights (GLAMOS, Rapid Mapping) in a tab of its own: filter, check, preview and download. Several tabs can be open side by side.') }}</p>
    <div class="tool-pane-actions">
      <button type="button" class="is-primary" :title="t('Opens another STAC - Item/Asset tab with its own filters and selection')" @click="openNew">
        <span class="material-symbols-outlined" aria-hidden="true">add</span>{{ t('Open new STAC - Item/Asset') }}
      </button>
    </div>
    <section class="tool-pane-list" :aria-label="t('Open STAC - Item/Asset tabs')">
      <h4>{{ t('Open STAC - Item/Asset tabs') }}</h4>
      <p v-if="!monitors.length" class="tool-pane-note is-empty">{{ t('None open.') }}</p>
      <ul v-else>
        <li v-for="monitor in monitors" :key="monitor.id" :class="{ active: active === monitor.id }">
          <button type="button" class="tool-pane-list-name" :title="t('Show the tab')" @click="show(monitor.id)">
            <span class="material-symbols-outlined" aria-hidden="true">monitoring</span>
            <span>{{ monitor.title }}</span>
            <small>{{ status(monitor) }}</small>
          </button>
          <button type="button" class="tool-pane-icon is-danger" :aria-label="t('Close tab {name}', { name: monitor.title })" :title="t('Close tab {name}', { name: monitor.title })" @click="act('closeStacMonitor', monitor.id)">
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </li>
      </ul>
    </section>
    <div class="tool-pane-actions">
      <button type="button" :disabled="!monitors.length" @click="act('closeAllStacMonitors')">
        <span class="material-symbols-outlined" aria-hidden="true">close</span>{{ t('Close all tabs') }}
      </button>
    </div>
  </div>
</template>
