<script setup>
import { t } from '../../../i18n/index.js';
import { useGlobeActionsStore } from '../../stores/globeActions.js';

// Ribbon-Gruppe "Teilen" (Layout ArcGIS Pro): derselbe Link wie der Knopf
// unter "Navigieren" (GlobeActions.vue, dort im ArcGIS-Layout ausgeblendet).
// Die Shell erstellt den Link der aktuellen Ansicht, teilt oder kopiert ihn
// und meldet das Ergebnis. In den anderen Layouts blendet das Stylesheet die
// Gruppe aus.
const globe = useGlobeActionsStore();
</script>

<template>
  <div id="share-ribbon" role="toolbar" :aria-label="t('Share')">
    <button
      id="share-ribbon-link"
      type="button"
      class="analysis-tool"
      :title="t('Create a link to this view and copy it')"
      @click="globe.act('share')"
    >
      <span class="material-symbols-outlined" aria-hidden="true">link</span>
      <span class="analysis-tool-label">{{ t('Copy link') }}</span>
    </button>
  </div>
</template>
