<script setup>
import { storeToRefs } from 'pinia';
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';

// Das Pop-up der Abfrage-Werkzeuge "Koordinaten" und "Data-Info"
// (probe/mapProbeTools.js): ein schwebendes Fenster beim angeklickten Punkt,
// an der Kopfzeile verschiebbar. Es zeigt Abschnitte mit Wertezeilen,
// Verweisen (in neuem Tab) und einem Knopf zum Kopieren der Koordinaten.
const display = useDisplayStore();
const { probe } = storeToRefs(display);
const popup = computed(() => probe.value?.popup ?? null);

const box = ref(null);
// Wohin das Fenster gezogen wurde; null = beim Klickpunkt.
const dragged = shallowRef(null);
const placed = shallowRef({ left: 0, top: 0 });
const MARGIN = 12;

function place() {
  const element = box.value;
  const anchor = popup.value?.anchor;
  if (!element || !anchor) return;
  const { offsetWidth: width, offsetHeight: height } = element;
  const maxLeft = Math.max(MARGIN, window.innerWidth - width - MARGIN);
  const maxTop = Math.max(MARGIN, window.innerHeight - height - MARGIN);
  const wanted = dragged.value ?? {
    // Rechts neben dem Punkt, sonst links davon.
    left:
      anchor.x + 18 + width <= window.innerWidth - MARGIN
        ? anchor.x + 18
        : anchor.x - 18 - width,
    top: anchor.y - 24,
  };
  placed.value = {
    left: Math.min(maxLeft, Math.max(MARGIN, wanted.left)),
    top: Math.min(maxTop, Math.max(MARGIN, wanted.top)),
  };
}
// Data-Info: Abschnitte auf- und zuklappbar. Vorgabe aus dem Modell
// (`collapsed`: mehrere Treffer zu, ein einzelner offen); die Wahl des
// Nutzers gilt, bis ein neuer Klick kommt, auch wenn Ergebnisse nachkommen.
const collapsible = computed(() => popup.value?.collapsible === true);
const choices = ref({});
const sectionKey = (section) =>
  `${section.kind || ''}|${section.layerId || ''}|${section.title}|${section.subtitle || ''}`;
const isOpen = (section) => {
  if (!collapsible.value) return true;
  const key = sectionKey(section);
  return Object.hasOwn(choices.value, key) ? choices.value[key] : !section.collapsed;
};
function toggle(section) {
  choices.value = { ...choices.value, [sectionKey(section)]: !isOpen(section) };
}
function setAll(open) {
  choices.value = Object.fromEntries((popup.value?.sections || []).map((section) => [sectionKey(section), open]));
}

// Ein neuer Klick setzt das Fenster wieder zum Punkt; neuer Inhalt (das
// verfeinerte Ergebnis) hält es, wo es ist, und passt es nur ins Bild ein.
watch(
  () => popup.value?.anchor,
  () => {
    dragged.value = null;
    choices.value = {};
  },
);
watch(choices, () => nextTick(place), { flush: 'post' });
watch(popup, () => nextTick(place), { flush: 'post' });

let grip = null;
function startDrag(event) {
  if (event.button > 0 || event.target.closest('button, a')) return;
  grip = {
    x: event.clientX - placed.value.left,
    y: event.clientY - placed.value.top,
  };
  event.currentTarget.setPointerCapture?.(event.pointerId);
}
function drag(event) {
  if (!grip) return;
  dragged.value = { left: event.clientX - grip.x, top: event.clientY - grip.y };
  place();
}
function endDrag() {
  grip = null;
}

// Kopieren: kurze Rückmeldung am Knopf.
const copied = shallowRef(null);
async function copy(section, index) {
  try {
    await navigator.clipboard.writeText(section.copy);
    copied.value = index;
    setTimeout(() => {
      if (copied.value === index) copied.value = null;
    }, 1500);
  } catch {
    copied.value = null;
  }
}
</script>

<template>
  <Teleport to="body">
    <section
      v-if="popup"
      ref="box"
      class="probe-popup"
      :class="{ 'is-busy': popup.busy }"
      :style="{ left: `${placed.left}px`, top: `${placed.top}px` }"
      role="dialog"
      :aria-label="popup.title"
      :data-probe-tool="popup.tool"
    >
      <header
        class="probe-popup-head"
        @pointerdown="startDrag"
        @pointermove="drag"
        @pointerup="endDrag"
        @pointercancel="endDrag"
      >
        <span class="material-symbols-outlined" aria-hidden="true">{{ popup.tool === 'coordinates' ? 'my_location' : 'info' }}</span>
        <div class="probe-popup-titles">
          <strong>{{ popup.title }}</strong>
          <span v-if="popup.subtitle">{{ popup.subtitle }}</span>
        </div>
        <button type="button" class="probe-popup-close" :aria-label="t('Close')" :title="t('Close')" @click="display.act('closeProbePopup')">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="probe-popup-body ui-scroll">
        <p v-if="popup.busy" class="probe-popup-busy" role="status">{{ t('loading...') }}</p>
        <div v-if="collapsible && popup.sections?.length > 1" class="probe-popup-bar">
          <button type="button" class="probe-bar-button" @click="setAll(true)">
            <span class="material-symbols-outlined" aria-hidden="true">unfold_more</span>{{ t('Expand all') }}
          </button>
          <button type="button" class="probe-bar-button" @click="setAll(false)">
            <span class="material-symbols-outlined" aria-hidden="true">unfold_less</span>{{ t('Collapse all') }}
          </button>
        </div>
        <section
          v-for="(section, index) in popup.sections"
          :key="index"
          class="probe-section"
          :class="{ 'probe-section--accent': section.accent, 'probe-section--collapsible': collapsible, 'is-open': isOpen(section) }"
          :data-section-kind="section.kind"
        >
          <h4>
            <!-- Data-Info: die Kopfzeile klappt den Abschnitt auf und zu;
                 zugeklappt steht die Kennung (z.B. Item, Name) daneben. -->
            <button v-if="collapsible" type="button" class="probe-section-toggle" :aria-expanded="String(isOpen(section))" @click="toggle(section)">
              <span class="material-symbols-outlined probe-section-chevron" aria-hidden="true">expand_more</span>
              <span class="probe-section-heading">
                <span>{{ section.title }}</span>
                <small v-if="section.subtitle && !isOpen(section)" class="probe-section-peek" translate="no">{{ section.subtitle }}</small>
              </span>
              <span v-if="section.action?.active && !isOpen(section)" class="material-symbols-outlined probe-section-front" aria-hidden="true">flip_to_front</span>
            </button>
            <span v-else>{{ section.title }}</span>
            <button v-if="section.copy" type="button" class="probe-copy" :title="t('Copy the values (tab-separated)')" @click="copy(section, index)">
              <span class="material-symbols-outlined" aria-hidden="true">content_copy</span>{{ copied === index ? t('Copied') : t('Copy') }}
            </button>
          </h4>
          <div v-show="isOpen(section)" class="probe-section-body">
            <!-- "Asset in den Vordergrund"; beim obersten Asset aktiv und
                 "Asset aktuell im Vordergrund". -->
            <button
              v-if="section.action"
              type="button"
              class="probe-action"
              :class="{ 'is-active': section.action.active }"
              :aria-pressed="String(!!section.action.active)"
              :title="section.action.active ? undefined : section.action.title || section.action.label"
              @click="!section.action.active && display.act('runProbeSectionAction', index)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">flip_to_front</span>{{ section.action.active ? section.action.activeLabel || section.action.label : section.action.label }}
            </button>
            <p v-if="section.subtitle" class="probe-item" translate="no">{{ section.subtitle }}</p>
            <!-- Wichtige Links zuoberst (STAC-Assets: STAC Browser, Datei). -->
            <ul v-if="section.linksFirst && section.links?.length" class="probe-links probe-links--first">
              <li v-for="link in section.links" :key="link.href">
                <a :href="link.href" target="_blank" rel="noopener noreferrer">{{ link.label }}<span class="material-symbols-outlined" aria-hidden="true">open_in_new</span></a>
              </li>
            </ul>
            <dl v-if="section.rows?.length">
              <template v-for="row in section.rows" :key="row.label">
                <dt>{{ row.label }}<small v-if="row.hint">{{ row.hint }}</small></dt>
                <dd><span translate="no">{{ row.value }}</span><small v-if="row.crs" translate="no">{{ row.crs }}</small></dd>
              </template>
            </dl>
            <p v-if="section.note" class="probe-note">{{ section.note }}</p>
            <ul v-if="section.list?.length" class="probe-list">
              <li v-for="entry in section.list" :key="entry">{{ entry }}</li>
            </ul>
            <ul v-if="!section.linksFirst && section.links?.length" class="probe-links">
              <li v-for="link in section.links" :key="link.href">
                <a :href="link.href" target="_blank" rel="noopener noreferrer">{{ link.label }}<span class="material-symbols-outlined" aria-hidden="true">open_in_new</span></a>
              </li>
            </ul>
          </div>
        </section>
      </div>
    </section>
  </Teleport>
</template>
