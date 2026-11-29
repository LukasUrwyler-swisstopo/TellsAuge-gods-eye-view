<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import { revealToolPane } from '../../stores/toolPane.js';

// Register "Karte - TITEL" (print/mapLayout.js): die fertige Kartenseite,
// mit "Ändern" (Dialog für diese Karte) und Drucken bzw. als PDF speichern
// über den Druckdialog des Browsers.
defineProps({ map: { type: Object, required: true } });
const display = useDisplayStore();
const frame = ref(null);

// Die Seite in die Fläche einpassen (nur Bildschirm; gedruckt wird 100 %).
// Von hier aus, weil die Sicherheitsrichtlinie der App Skripte im iframe
// nicht zulässt.
function fit() {
  const doc = frame.value?.contentDocument;
  const page = doc?.querySelector('.page');
  if (!page) return;
  page.style.setProperty('--fit', '1');
  const win = doc.defaultView;
  const scale = Math.min(1, (win.innerWidth - 24) / page.offsetWidth, (win.innerHeight - 32) / page.offsetHeight);
  page.style.setProperty('--fit', String(Math.max(0.2, scale)));
}
onMounted(() => window.addEventListener('resize', fit));
onBeforeUnmount(() => window.removeEventListener('resize', fit));

function print() {
  const target = frame.value?.contentWindow;
  if (!target) return;
  target.focus();
  target.print();
}
</script>

<template>
  <article class="gev-map-doc" :aria-label="map.label">
    <header class="gev-profile-head">
      <div>
        <h2>{{ map.label }}</h2>
        <p>{{ map.subtitle }} · {{ t('In the print dialog choose "Save as PDF" for a PDF file.') }}</p>
      </div>
      <div class="gev-profile-actions">
        <button type="button" :title="t('Change title, paper or scale; the map is taken again from the current view')" @click="display.act('openMapLayout', map.id); revealToolPane('map-layout')">
          <span class="material-symbols-outlined" aria-hidden="true">tune</span>{{ t('Change') }}
        </button>
        <button type="button" class="is-primary" @click="print">
          <span class="material-symbols-outlined" aria-hidden="true">print</span>{{ t('Print / save as PDF') }}
        </button>
      </div>
    </header>
    <p v-if="map.message" class="gev-profile-status is-warn" role="status">{{ map.message }}</p>
    <iframe ref="frame" class="map-layout-frame" :title="map.label" :srcdoc="map.html" @load="fit"></iframe>
  </article>
</template>
