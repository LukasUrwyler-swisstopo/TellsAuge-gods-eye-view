<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Ribbon ▸ Projekt ▸ Projekt schliessen: vor dem Beenden fragen, ob das
// Projekt gespeichert werden soll (project/projectTools.js).
const display = useDisplayStore();
const closing = computed(() => display.project?.closing ?? null);
const primary = ref(null);
watch(closing, async (now, before) => {
  if (!now || before) return;
  await nextTick();
  primary.value?.focus();
});
</script>

<template>
  <Teleport to="body">
    <section v-if="closing === 'ask'" id="close-project" class="draw-export" role="alertdialog" aria-labelledby="close-project-title" aria-describedby="close-project-text" @keydown.esc.stop="display.act('cancelCloseProject')">
      <header class="draw-export-head">
        <span class="material-symbols-outlined" aria-hidden="true">logout</span>
        <strong id="close-project-title">{{ t('Close project') }}</strong>
      </header>
      <div class="draw-export-body">
        <p id="close-project-text">{{ display.project.name ? t('Tell’s Auge will be closed. Save the project "{name}" first?', { name: display.project.name }) : t('Tell’s Auge will be closed. Save the project first?') }}</p>
        <p class="draw-export-note">{{ t('Without saving, temporary layers, drawings and imported files are lost.') }}</p>
      </div>
      <footer class="draw-export-foot">
        <button type="button" :disabled="Boolean(display.project.busy)" @click="display.act('cancelCloseProject')">{{ t('Cancel') }}</button>
        <button type="button" :disabled="Boolean(display.project.busy)" @click="display.act('quitWithoutSaving')">{{ t('Do not save') }}</button>
        <button ref="primary" type="button" class="is-primary" :disabled="Boolean(display.project.busy)" @click="display.act('saveAndQuit')">{{ t('Save and close') }}</button>
      </footer>
    </section>
    <div v-else-if="closing === 'closed'" class="app-closed" role="status">
      <strong>{{ t('Tell’s Auge is closed.') }}</strong>
      <span>{{ t('You can close this window (Alt+F4).') }}</span>
    </div>
  </Teleport>
</template>
