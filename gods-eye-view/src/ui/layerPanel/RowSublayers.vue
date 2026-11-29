<script setup>
import RowSlider from './RowSlider.vue';

// Unterzeilen eines Layers mit mehreren Ergebnissen (z.B. DSM-DIFF): je
// Auge (sichtbar), Name, Transparenz-Regler, Kennzahlen und Papierkorb.
// Klicks gehen mit der Id an LayerPanel, das den aktuellen Stand nachliest.
defineProps({
  sublayers: { type: Array, required: true },
  onAction: { type: Function, default: () => {} },
});
</script>

<template>
  <div class="data-row-sublayers"
    ><div
      v-for="sub in sublayers"
      :key="sub.id"
      class="data-row-sublayer"
      :class="{ 'is-off': !sub.visible }"
      :data-sublayer-id="sub.id"
      ><div class="data-row-sublayer-head"
        ><button
          type="button"
          class="data-row-sublayer-eye"
          :aria-pressed="String(sub.visible)"
          :aria-label="sub.visibleLabel"
          :title="sub.visibleLabel"
          @click="onAction(sub.id, 'toggle')"
          ><span class="material-symbols-outlined" aria-hidden="true">{{
            sub.visible ? 'visibility' : 'visibility_off'
          }}</span></button
        ><span class="data-row-sublayer-name" :title="sub.title">{{ sub.name }}</span
        ><button
          type="button"
          class="data-row-sublayer-remove"
          :aria-label="sub.removeLabel"
          :title="sub.removeLabel"
          @click="onAction(sub.id, 'remove')"
          ><span class="material-symbols-outlined" aria-hidden="true">delete</span></button
        ></div
      ><RowSlider
        v-if="sub.slider && sub.visible"
        :slider="sub.slider"
        :on-input="(value) => onAction(sub.id, 'slider', value)"
      /><div v-if="sub.info" class="data-toggle-controls-info">{{ sub.info }}</div></div
    ></div
  >
</template>
