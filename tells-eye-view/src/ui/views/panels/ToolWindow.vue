<script setup>
import { computed, onBeforeUnmount, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Pop-up eines Werkzeugs (Symbol links neben dem Namen im Bereich
// "Werkzeuge"): dieselben Einstellungen wie im Pane, mit mehr Platz
// (Register "Parameter" und "Umgebungen", wie in ArcGIS Pro).
// Verschiebbar an der Titelzeile, in der Grösse ziehbar; die Karte bleibt bedienbar.
const props = defineProps({
  tool: { type: Object, required: true },
  component: { type: Object, required: true },
});
const emit = defineEmits(['close']);

// Zeichnet das Werkzeug gerade in die Karte, wird das Pop-up durchsichtig und
// lässt die Klicks durch; stehen bleibt der Hinweis mit "Abbrechen".
const display = useDisplayStore();
const sketching = computed(() => display.gisTools?.[props.tool.id]?.sketching ?? null);

const root = ref(null);
const place = ref(null);
const style = computed(() => (place.value ? { left: `${place.value.x}px`, top: `${place.value.y}px`, transform: 'none' } : {}));
let drag = null;
function onDown(event) {
  if (event.button !== 0 || event.target.closest('button')) return;
  const box = root.value.getBoundingClientRect();
  drag = { dx: event.clientX - box.left, dy: event.clientY - box.top };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp, { once: true });
  event.preventDefault();
}
function onMove(event) {
  // Die Titelzeile bleibt immer erreichbar.
  place.value = {
    x: Math.min(window.innerWidth - 80, Math.max(80 - root.value.offsetWidth, event.clientX - drag.dx)),
    y: Math.min(window.innerHeight - 40, Math.max(0, event.clientY - drag.dy)),
  };
}
function onUp() {
  window.removeEventListener('pointermove', onMove);
}
onBeforeUnmount(() => {
  onUp();
  window.removeEventListener('pointerup', onUp);
});
</script>

<template>
  <Teleport to="body">
    <section ref="root" class="draw-export tool-window" :class="{ 'is-sketching': sketching }" :style="style" role="dialog" aria-labelledby="tool-window-title" :data-tool-window="tool.id" @keydown.esc.stop="emit('close')">
      <header class="draw-export-head tool-window-head" @pointerdown="onDown">
        <span class="material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>
        <strong id="tool-window-title">{{ tool.label }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close the window')" :title="t('Close the window')" @click="emit('close')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <p v-if="sketching" class="tool-window-sketch" role="status">
        <span>{{ sketching.hint }}</span>
        <button type="button" @click="display.act('gisToolAction', tool.id, sketching.cancel)">{{ t('Cancel') }}</button>
      </p>
      <div class="draw-export-body tool-window-body ui-scroll">
        <h4 class="tool-title"><span class="material-symbols-outlined" aria-hidden="true">{{ tool.icon }}</span>{{ tool.label }}</h4>
        <component :is="component" embedded />
      </div>
    </section>
  </Teleport>
</template>
