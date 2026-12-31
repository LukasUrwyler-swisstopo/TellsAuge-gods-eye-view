<script setup>
import { storeToRefs } from 'pinia';
import { computed, nextTick, ref, watch } from 'vue';
import { arrangeFields } from '../../../gisTools/fieldGuide.js';
import { t, tn } from '../../../i18n/index.js';
import CheckChoice from '../../kit/CheckChoice.vue';
import { useDisplayStore } from '../../stores/display.js';
import { useWorkspaceStore } from '../../stores/workspace.js';
import { activateTool } from '../../toolExclusivity.js';
import { changedIn, sectionOpen, sectionsOf, toggleSection } from '../../toolSections.js';
import AssetPickButton from './AssetPickButton.vue';
import HoverSelect from './HoverSelect.vue';

// Bereich "Werkzeuge" ▸ die Raster- und Punktwolken-Funktionen und die
// STAC-Suche (gisTools/): ein Panel für alle, beschrieben vom Werkzeug selbst
// (Felder, Knöpfe, Meldung, Kennzahlen, Diagramm, Liste). So sehen die neuen
// Werkzeuge gleich aus wie Höhenprofil und DSM-Differenz.
// Mit `source`, `onField` und `onAction` zeigt dasselbe Formular eine andere
// Beschreibung (Pop-up "Export-Eigenschaften", ExportPropertiesDialog.vue).
// Reihenfolge, Abschnitte und Erklärungen der Einstellungen: gisTools/fieldGuide.js.
const props = defineProps({
  toolId: { type: String, default: '' },
  /** Werkzeug, dessen Erklärungen gelten, wenn das Formular nur ein Teil davon ist. */
  guide: { type: String, default: '' },
  embedded: { type: Boolean, default: false },
  source: { type: Object, default: null },
  onField: { type: Function, default: null },
  onAction: { type: Function, default: null },
  /** Werkzeug mit eigener Beschreibung (toolForms.js): wie die übrigen in Abschnitte geteilt. */
  sections: { type: Boolean, default: false },
  /** Starten, wenn das Werkzeug noch zu ist (Vorgabe: `openGisTool`). */
  onStart: { type: Function, default: null },
});
const display = useDisplayStore();
const workspace = useWorkspaceStore();
const { gisTools } = storeToRefs(display);
const view = computed(() => props.source ?? gisTools.value?.[props.toolId] ?? null);
const open = computed(() => Boolean(view.value?.open));
const act = (action, payload) => (props.onAction ? props.onAction(action, payload) : display.act('gisToolAction', props.toolId, action, payload));
const setField = (field, value) => (props.onField ? props.onField(field, value) : display.act('gisToolField', props.toolId, field, value));
const start = () => activateTool(props.toolId, props.onStart ?? (() => display.act('openGisTool', props.toolId)), { display, workspace });
// Pane und Pop-up (ToolWindow.vue) zeigen dieselben, also alle Einstellungen
// (Vorgabe von Lukas), in den Registern "Parameter" und "Umgebungen".
const tab = ref('parameter');
const allFields = computed(() => view.value?.fields ?? []);
const hasEnvironment = computed(() => allFields.value.some((field) => field.section === 'environment'));
const fields = computed(() => {
  const environment = hasEnvironment.value && tab.value === 'environment';
  const own = allFields.value.filter((field) => (field.section === 'environment') === environment);
  const tool = props.guide || props.toolId;
  return tool ? arrangeFields(tool, own, { sections: (props.sections || !props.source) && !environment }) : own;
});
const guideId = computed(() => props.guide || props.toolId || 'form');
const sections = computed(() => sectionsOf(fields.value));
// Neue Kennzahlen ins Bild holen: Sie stehen unter den Einstellungen.
const results = ref(null);
const foot = ref(null);
watch(
  () => Boolean(view.value?.rows?.length && !view.value.busy),
  async (ready, before) => {
    if (!ready || before !== false) return;
    await nextTick();
    if (!results.value) return;
    // Die feste Fussleiste verdeckt den unteren Rand: so viel Abstand halten.
    results.value.style.scrollMarginBottom = `${(foot.value?.offsetHeight ?? 0) + 8}px`;
    results.value.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  },
);
const numberOf = (event) => Number(event.target.value);
const hasChoice = (field) => Boolean(field.options?.some((option) => option.value === (field.value ?? '')));
/** Optionen in Blöcke gleicher Gruppe (Reihenfolge bleibt). */
function optionBlocks(options = []) {
  const blocks = [];
  for (const option of options || []) {
    const group = option.group || '';
    const last = blocks.at(-1);
    if (last && last.group === group) last.options.push(option);
    else blocks.push({ key: `${blocks.length}:${group}`, group, options: [option] });
  }
  return blocks;
}
</script>

<template>
  <div class="tool-pane" :data-tool-pane="toolId">
    <template v-if="open">
      <p v-if="view.note" class="tool-pane-note">{{ view.note }}</p>
      <!-- Dasselbe Werkzeug für viele Eingaben (gisTools/batch.js). -->
      <div v-if="view.batch" class="tool-pane-actions tool-pane-batch">
        <button type="button" :disabled="view.busy" :title="t('The same calculation for several inputs or polygons, one row each')" @click="display.act('openBatch', toolId, view.fields)">
          <span class="material-symbols-outlined" aria-hidden="true">table_view</span>{{ t('Batch processing') }}
        </button>
      </div>
      <div v-if="hasEnvironment" class="gis-tool-segmented tool-window-tabs" role="tablist">
        <button type="button" role="tab" :aria-selected="String(tab === 'parameter')" :class="{ active: tab === 'parameter' }" @click="tab = 'parameter'">{{ t('Parameters') }}</button>
        <button type="button" role="tab" :aria-selected="String(tab === 'environment')" :class="{ active: tab === 'environment' }" @click="tab = 'environment'">{{ t('Environments') }}</button>
      </div>
      <!-- Ein Feld mit `heading` beginnt einen Abschnitt; der Titel klappt ihn auf und zu. -->
      <template v-for="section in sections" :key="section.key">
        <h4 v-if="section.heading" class="tool-window-heading">
          <button type="button" class="tool-section-toggle" :aria-expanded="String(sectionOpen(guideId, section))" :title="sectionOpen(guideId, section) ? t('Hide this section') : t('Show this section')" @click="toggleSection(guideId, section)">
            <span class="material-symbols-outlined" aria-hidden="true">chevron_right</span>
            <span>{{ section.heading }}</span>
            <small v-if="!sectionOpen(guideId, section)">{{ changedIn(section) ? tn(section.fields.length, '{n} setting, {changed} changed', '{n} settings, {changed} changed', { n: section.fields.length, changed: changedIn(section) }) : tn(section.fields.length, '{n} setting', '{n} settings', { n: section.fields.length }) }}</small>
          </button>
        </h4>
        <template v-if="sectionOpen(guideId, section)">
        <p v-if="section.hint" class="tool-pane-note">{{ section.hint }}</p>
        <template v-for="field in section.fields" :key="field.id">
          <!-- Auswahl mit `hover`: die Aktion erhält den Eintrag unter dem Zeiger (null = keiner). -->
          <div v-if="field.type === 'select' && field.hover" class="draw-export-field" :title="field.title || undefined">
            <span>{{ field.label }}</span>
            <HoverSelect :value="field.value ?? ''" :blocks="optionBlocks(field.options)" :label="field.label" :disabled="Boolean(view.busy || field.disabled)" @change="setField(field.id, $event)" @hover="act(field.hover, $event)" />
          </div>
          <!-- Feld mit `pick`: Asset auch durch Klick in die Karte wählbar, der Knopf steht vor der Auswahl. -->
          <component :is="field.pick ? AssetPickButton : 'label'" v-else-if="field.type === 'select'" v-bind="field.pick ? { target: `${toolId}:${field.id}`, label: field.label, hint: field.title, disabled: Boolean(view.busy) } : { class: 'draw-export-field', title: field.title || undefined }">
            <span v-if="!field.pick">{{ field.label }}</span>
            <select :aria-label="field.label" :value="hasChoice(field) ? (field.value ?? '') : ''" :title="field.title || field.options?.find((option) => option.value === field.value)?.hint || undefined" :disabled="view.busy || field.disabled || !field.options?.length" @change="setField(field.id, $event.target.value)">
              <!-- Nie ein leeres Feld: sagen, dass nichts da oder nichts gewählt ist. -->
              <option v-if="!hasChoice(field)" value="" disabled selected>{{ field.options?.length ? t('Please choose …') : t('nothing available') }}</option>
              <!-- Optionen mit `group`: aufeinanderfolgende als <optgroup> (z.B. STAC-Anbieter). -->
              <template v-for="block in optionBlocks(field.options)" :key="block.key">
                <optgroup v-if="block.group" :label="block.group">
                  <option v-for="option in block.options" :key="option.value" :class="{ 'is-strong': option.strong }" :value="option.value" :disabled="option.disabled" :hidden="option.hidden" :title="option.hint || undefined" translate="no">{{ option.label }}</option>
                </optgroup>
                <template v-else>
                  <option v-for="option in block.options" :key="option.value" :class="{ 'is-strong': option.strong }" :value="option.value" :disabled="option.disabled" :hidden="option.hidden" :title="option.hint || undefined" translate="no">{{ option.label }}</option>
                </template>
              </template>
            </select>
          </component>
          <div v-else-if="field.type === 'segmented'" class="draw-export-field" :title="field.title || undefined">
            <span>{{ field.label }}</span>
            <CheckChoice :options="field.options || []" :model-value="field.value" :label="field.label" :disabled="Boolean(view.busy || field.disabled)" @update:model-value="setField(field.id, $event)" />
          </div>
          <label v-else-if="field.type === 'number'" class="draw-export-field" :title="field.title || undefined">
            <span>{{ field.label }}</span>
            <input type="number" :value="field.value" :min="field.min" :max="field.max" :step="field.step" :disabled="view.busy" @change="setField(field.id, numberOf($event))" />
          </label>
          <label v-else-if="field.type === 'color'" class="draw-export-field" :title="field.title || undefined">
            <span>{{ field.label }}</span>
            <input type="color" :value="field.value" :disabled="view.busy" @change="setField(field.id, $event.target.value)" />
          </label>
          <label v-else-if="field.type === 'text'" class="draw-export-field" :title="field.title || undefined">
            <span>{{ field.label }}</span>
            <input type="text" :value="field.value" :placeholder="field.placeholder" spellcheck="false" :disabled="view.busy" @input="field.lazy || setField(field.id, $event.target.value)" @change="field.lazy && setField(field.id, $event.target.value)" @keydown.enter="field.submit && act(field.submit)" />
          </label>
          <!-- Schieberegler (Zeit einer Simulation), auch während der Rechnung sichtbar. -->
          <label v-else-if="field.type === 'range'" class="tool-pane-range" :title="field.title || undefined">
            <span>{{ field.label }}<output translate="no">{{ field.output }}</output></span>
            <input type="range" :value="field.value" :min="field.min" :max="field.max" :step="field.step" :disabled="view.busy" @input="setField(field.id, numberOf($event))" />
          </label>
          <!-- Datum in Schweizer Schreibweise (13.03.2023), getippt oder aus dem Kalender. -->
          <div v-else-if="field.type === 'date'" class="draw-export-field" :title="field.title || undefined">
            <span>{{ field.label }}</span>
            <div class="tool-pane-date">
              <input type="text" inputmode="numeric" :aria-label="field.label" :value="field.value" :placeholder="field.placeholder" :disabled="view.busy" @input="setField(field.id, $event.target.value)" @change="setField(`${field.id}:done`, $event.target.value)" @keydown.enter="field.submit && (setField(`${field.id}:done`, $event.target.value), act(field.submit))" />
              <button type="button" class="tool-pane-icon" :aria-label="t('Open calendar')" :title="t('Open calendar')" :disabled="view.busy" @click="$event.currentTarget.nextElementSibling.showPicker?.()">
                <span class="material-symbols-outlined" aria-hidden="true">calendar_month</span>
              </button>
              <input type="date" tabindex="-1" aria-hidden="true" :value="field.iso" @change="setField(`${field.id}:done`, $event.target.value)" />
            </div>
          </div>
          <!-- Suche mit Vorschlägen (STAC-Anbieter, Collections): Tippen filtert, Wahl übernimmt. -->
          <label v-else-if="field.type === 'search'" class="draw-export-field" :title="field.title || undefined">
            <span>{{ field.label }}</span>
            <input
              type="search"
              :value="field.value"
              :placeholder="field.placeholder"
              :list="`suggest-${toolId || 'form'}-${field.id}`"
              spellcheck="false"
              autocomplete="off"
              :disabled="view.busy"
              @change="setField(field.id, $event.target.value)"
              @keydown.enter="setField(field.id, $event.target.value)"
            />
            <datalist :id="`suggest-${toolId || 'form'}-${field.id}`">
              <option v-for="option in field.options || []" :key="option.value" :value="option.label" translate="no">{{ option.hint || '' }}</option>
            </datalist>
          </label>
          <!-- Mehrere Angaben zugleich (Assets, Ergebnisse), in Blöcken je Gruppe; darüber Knöpfe für die Auswahl. -->
          <div v-else-if="field.type === 'checks'" class="draw-export-field tool-pane-checks" :title="field.title || undefined">
            <span>{{ field.label }}</span>
            <div v-if="field.buttons?.length" class="tool-pane-actions">
              <button v-for="button in field.buttons" :key="button.id" type="button" :title="button.hint || undefined" :disabled="view.busy" @click="act(button.id)">{{ button.label }}</button>
            </div>
            <div v-if="field.options.length" class="tool-pane-checks-list ui-scroll">
              <div v-for="block in optionBlocks(field.options)" :key="block.key" role="group" :aria-label="block.group || field.label">
                <strong v-if="block.group">{{ block.group }}</strong>
                <label v-for="option in block.options" :key="option.value" class="check-choice-item" :class="{ 'is-disabled': view.busy || option.disabled }" :title="option.hint || option.label">
                  <input type="checkbox" :checked="option.checked" :disabled="view.busy || option.disabled" @change="setField(field.id, { id: option.value, on: $event.target.checked })" />
                  <span translate="no">{{ option.label }}</span>
                </label>
              </div>
            </div>
          </div>
          <label v-else-if="field.type === 'check'" class="geo-tool-check" :title="field.title || undefined">
            <input type="checkbox" :checked="Boolean(field.value)" :disabled="view.busy || field.disabled" @change="setField(field.id, $event.target.checked)" />
            <span class="setting-name">{{ field.label }}</span>
          </label>
          <!-- Angabe ohne Eingabe (Höhenprofil: die gezeichnete Linie). -->
          <div v-else-if="field.type === 'info'" class="draw-export-field" :title="field.title || undefined">
            <span>{{ field.label }}</span>
            <p class="tool-pane-value" :class="{ 'is-empty': field.empty }" translate="no">{{ field.value }}</p>
          </div>
          <!-- Knöpfe zum Feld, direkt darunter (Zonenstatistik: "Fläche zeichnen"). -->
          <div v-if="field.action || field.actions?.length" class="tool-pane-actions">
            <button v-for="button in field.actions || [field.action]" :key="button.id" type="button" :class="{ 'is-primary': button.primary, 'is-danger': button.danger }" :title="button.title || undefined" :disabled="view.busy || button.disabled" @click="act(button.id)">
              <span v-if="button.icon" class="material-symbols-outlined" aria-hidden="true">{{ button.icon }}</span>{{ button.label }}
            </button>
          </div>
          <p v-if="field.hint" class="tool-pane-note">{{ field.hint }}</p>
          <p v-if="field.warning" class="draw-export-status is-warn" role="status">{{ field.warning }}</p>
        </template>
        </template>
      </template>
      <dl v-if="view.rows?.length" ref="results" class="geo-tool-summary">
        <template v-for="(row, index) in view.rows" :key="index">
          <!-- `sub`: Bezugssystem oder Verfahren unter dem Namen (Messen). -->
          <dt :title="row.hint || undefined">{{ row.label }}<small v-if="row.sub">{{ row.sub }}</small></dt>
          <dd translate="no">{{ row.value }}</dd>
        </template>
      </dl>
      <!-- Diagramm (vom Werkzeug als SVG gebaut, nur aus eigenen Zahlen) -->
      <div v-if="view.svg" class="gis-tool-chart" v-html="view.svg"></div>
      <!-- Fortschritt, Meldung und Knöpfe bleiben beim Scrollen unten stehen. -->
      <div v-if="view.actions?.length || view.message || view.busy" ref="foot" class="tool-pane-foot">
        <div v-if="view.busy && view.progress != null" class="geo-tool-progress" role="progressbar" :aria-valuenow="Math.round(view.progress * 100)" aria-valuemin="0" aria-valuemax="100">
          <span :style="{ width: `${Math.round(view.progress * 100)}%` }"></span>
        </div>
        <p v-if="view.message" class="draw-export-status" :class="`is-${view.message.kind || 'info'}`" role="status">{{ view.message.text }}</p>
        <div v-if="view.actions?.length" class="tool-pane-actions tool-pane-actions--end">
          <button
            v-for="action in view.actions"
            :key="action.id"
            type="button"
            :class="{ 'is-primary': action.primary }"
            :disabled="action.disabled"
            :title="action.title || undefined"
            @click="act(action.id)"
          >
            <span v-if="action.icon" class="material-symbols-outlined" aria-hidden="true">{{ action.icon }}</span>{{ action.label }}
          </button>
        </div>
      </div>
    </template>
    <div v-else class="tool-pane-actions">
      <button type="button" class="is-primary" @click="start">
        <span class="material-symbols-outlined" aria-hidden="true">{{ view?.icon || 'play_arrow' }}</span>{{ view?.startLabel || t('Start') }}
      </button>
    </div>
    <!-- Liste (Ergebnisse, Profile, Befliegungen): bei Werkzeugen, die sie behalten, auch geschlossen. -->
    <section v-if="view?.list" class="tool-pane-list" :aria-label="view.list.title">
      <h4>{{ view.list.title }}</h4>
      <p v-if="!view.list.items.length" class="tool-pane-note is-empty">{{ view.list.empty }}</p>
      <ul v-else>
        <li v-for="item in view.list.items" :key="item.id" class="tool-pane-list-layer" :class="{ 'is-off': item.off, active: item.active }">
          <div class="tool-pane-list-row">
            <button v-if="item.toggle" type="button" class="tool-pane-icon" :aria-pressed="String(!item.off)" :aria-label="item.toggle.label" :title="item.toggle.label" @click="act(item.toggle.id, item.id)">
              <span class="material-symbols-outlined" aria-hidden="true">{{ item.off ? 'visibility_off' : 'visibility' }}</span>
            </button>
            <button type="button" class="tool-pane-list-name" :title="item.hint || item.subtitle || item.title" @mouseenter="item.hover && act(item.hover, item.id)" @mouseleave="item.hover && act(item.hover, null)" @focus="item.hover && act(item.hover, item.id)" @blur="item.hover && act(item.hover, null)" @click="item.click && act(item.click, item.id)">
              <span translate="no">{{ item.title }}</span>
              <small v-if="item.subtitle" translate="no">{{ item.subtitle }}</small>
            </button>
            <button
              v-for="button in item.buttons || []"
              :key="button.id"
              type="button"
              class="tool-pane-icon"
              :class="{ 'is-danger': button.danger }"
              :aria-label="button.label"
              :title="button.label"
              :disabled="button.disabled"
              @click="act(button.id, item.id)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">{{ button.icon }}</span>
            </button>
          </div>
          <label v-if="item.range" class="tool-pane-range tool-pane-range--inline">
            <span>{{ item.range.label }}<output translate="no">{{ item.range.output }}</output></span>
            <input type="range" :min="item.range.min" :max="item.range.max" :step="item.range.step" :value="item.range.value" :aria-label="`${item.title} · ${item.range.label}`" @input="act(item.range.id, { id: item.id, value: numberOf($event) })" />
          </label>
        </li>
      </ul>
    </section>
  </div>
</template>
