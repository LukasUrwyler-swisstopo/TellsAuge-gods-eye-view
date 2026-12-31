<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import { useWorkspaceStore } from '../../stores/workspace.js';
import AttributeChartDocument from './AttributeChartDocument.vue';
import AttributeTableDocument from './AttributeTableDocument.vue';
import DataCubeDocument from './DataCubeDocument.vue';
import MapLayoutDocument from './MapLayoutDocument.vue';
import ProfileDocument from './ProfileDocument.vue';
import StacMonitorView from './StacMonitorView.vue';
import StacPhotoView from './StacPhotoView.vue';

// Fläche eines aktiven Registers (Höhenprofil, STAC-Monitor, Karte, Attributtabelle, Data Cube) über der
// Karte; "Normal" (oder Esc) zeigt wieder die Karte.
const workspace = useWorkspaceStore();
const { tabs, active } = storeToRefs(workspace);
const { profileTool, mapLayout } = storeToRefs(useDisplayStore());
const tab = computed(() => tabs.value.find((entry) => entry.id === active.value) || null);
const profile = computed(() =>
  tab.value?.kind === 'profile'
    ? profileTool.value?.profiles?.find((entry) => entry.id === tab.value.id) || null
    : null,
);
const map = computed(() =>
  tab.value?.kind === 'map-layout'
    ? mapLayout.value?.maps?.find((entry) => entry.id === tab.value.id) || null
    : null,
);
</script>

<template>
  <Teleport to="body">
    <section v-if="tab" id="gev-workspace" :data-kind="tab.kind" role="tabpanel" :aria-label="tab.title" @keydown.esc.self="workspace.activate(null)">
      <ProfileDocument v-if="profile" :profile="profile" />
      <StacMonitorView v-else-if="tab.kind === 'stac-monitor'" :key="tab.id" :tab-id="tab.id" />
      <AttributeTableDocument v-else-if="tab.kind === 'attribute-table'" :key="tab.id" :layer-id="tab.layerId" />
      <AttributeChartDocument v-else-if="tab.kind === 'attribute-chart'" :key="tab.id" />
      <MapLayoutDocument v-else-if="map" :map="map" />
      <DataCubeDocument v-else-if="tab.kind === 'data-cube'" :key="tab.id" :cube-id="tab.id" />
      <StacPhotoView v-else-if="tab.kind === 'stac-photo' && tab.photo" :key="tab.photo.href" :photo="tab.photo" :title="tab.title" />
      <p v-else class="gev-workspace-empty">{{ t('This tab has no content any more.') }}</p>
    </section>
  </Teleport>
</template>
