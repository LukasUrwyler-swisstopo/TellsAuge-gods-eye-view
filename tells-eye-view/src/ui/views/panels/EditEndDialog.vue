<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// "Start Editing" abwählen (oder den Layer wechseln) mit Änderungen: speichern
// oder alles seit dem Beginn verwerfen (features/editController.js). Esc und
// Schliessen gehen zurück zum Editieren; der Hintergrund sperrt die Karte.
const display = useDisplayStore();
const ending = computed(() => display.features?.ending ?? null);
const primary = ref(null);
const answer = (choice) => display.act('answerFeatureEditEnd', choice);
watch(ending, async (now, before) => {
  if (!now || before) return;
  await nextTick();
  primary.value?.focus();
});
</script>

<template>
  <Teleport to="body">
    <div v-if="ending" class="edit-end-backdrop" aria-hidden="true"></div>
    <section v-if="ending" id="edit-end" class="draw-export" role="alertdialog" aria-modal="true" aria-labelledby="edit-end-title" aria-describedby="edit-end-text" @keydown.stop @keydown.esc="answer('cancel')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">edit_note</span>
        <strong id="edit-end-title">{{ t('Save edits?') }}</strong>
        <button type="button" class="draw-export-close" :aria-label="t('Continue editing')" :title="t('Continue editing')" @click="answer('cancel')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="draw-export-body">
        <p id="edit-end-text">{{ t('The layer "{name}" was changed. Keep the changes?', { name: ending.name }) }}</p>
        <p class="draw-export-note">{{ ending.fresh ? t('Discard removes the whole layer, because it was created in this edit session.') : t('Discard restores the layer as it was when editing started.') }}</p>
      </div>
      <footer class="draw-export-foot">
        <button type="button" @click="answer('discard')">{{ t('Discard') }}</button>
        <button ref="primary" type="button" class="is-primary" @click="answer('save')">{{ t('Save') }}</button>
      </footer>
    </section>
  </Teleport>
</template>
