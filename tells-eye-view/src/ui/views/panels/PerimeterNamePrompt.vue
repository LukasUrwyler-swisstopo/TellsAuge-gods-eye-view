<script setup>
import { storeToRefs } from 'pinia';
import { nextTick, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Nach dem Zeichnen eines Perimeters in einem Werkzeug: wie soll er heissen?
// (gisTools/perimeterName.js). Esc und Schliessen behalten den Vorschlag, die
// Zeichnung geht nie verloren.
const display = useDisplayStore();
const { perimeterName: view } = storeToRefs(display);
const input = ref(null);
const name = ref('');
watch(view, async (next) => {
  if (!next) return;
  name.value = next.suggestion;
  await nextTick();
  input.value?.focus();
  input.value?.select();
});
const keep = () => display.act('namePerimeter', '');
</script>

<template>
  <Teleport to="body">
    <section v-if="view" id="perimeter-name-prompt" class="draw-export" role="dialog" aria-labelledby="perimeter-name-title" @keydown.stop @keydown.esc="keep">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">edit</span>
        <strong id="perimeter-name-title">{{ view.kind === 'line' ? t('Name the line') : t('Name the perimeter') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Close')" :title="t('Close')" @click="keep">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <form class="draw-export-body" @submit.prevent="display.act('namePerimeter', name)">
        <label class="draw-export-field">
          <span>{{ view.kind === 'line' ? t('Name') : t('Perimeter name') }}</span>
          <input ref="input" v-model="name" type="text" maxlength="80" :placeholder="view.suggestion" spellcheck="false" autocomplete="off" />
        </label>
        <p class="draw-export-note">{{ view.kind === 'line' ? t('The line is listed under Temporary layers › Drawings. There you can rename, edit and export it.') : t('The perimeter is listed under Temporary layers › Drawings. There you can rename, edit and export it.') }}</p>
        <footer class="draw-export-foot">
          <button type="submit" class="is-primary">{{ t('OK') }}</button>
        </footer>
      </form>
    </section>
  </Teleport>
</template>
