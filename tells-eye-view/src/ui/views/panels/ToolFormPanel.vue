<script setup>
import { storeToRefs } from 'pinia';
import { computed, inject, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import CheckChoice from '../../kit/CheckChoice.vue';
import { useDisplayStore } from '../../stores/display.js';
import { useWorkspaceStore } from '../../stores/workspace.js';
import { activateTool } from '../../toolExclusivity.js';
import AssetPickButton from './AssetPickButton.vue';
import HoverSelect from './HoverSelect.vue';

// Bereich "Werkzeuge" ▸ die Raster- und Punktwolken-Funktionen und die
// STAC-Suche (gisTools/): ein Panel für alle, beschrieben vom Werkzeug selbst
// (Felder, Knöpfe, Meldung, Kennzahlen, Diagramm, Liste). So sehen die neuen
// Werkzeuge gleich aus wie Höhenprofil und DSM-Differenz.
// Mit `source`, `onField` und `onAction` zeigt dasselbe Formular eine andere
// Beschreibung (Pop-up "Export-Eigenschaften", ExportPropertiesDialog.vue).
const props = defineProps({
  toolId: { type: String, default: '' },
  embedded: { type: Boolean, default: false },
  source: { type: Object, default: null },
  onField: { type: Function, default: null },
  onAction: { type: Function, default: null },
});
const display = useDisplayStore();
const workspace = useWorkspaceStore();
const { gisTools } = storeToRefs(display);
const view = computed(() => props.source ?? gisTools.value?.[props.toolId] ?? null);
const open = computed(() => Boolean(view.value?.open));
const act = (action, payload) => (props.onAction ? props.onAction(action, payload) : display.act('gisToolAction', props.toolId, action, payload));
const setField = (field, value) => (props.onField ? props.onField(field, value) : display.act('gisToolField', props.toolId, field, value));
const start = () => activateTool(props.toolId, () => display.act('openGisTool', props.toolId), { display, workspace });
// Im Pop-up (ToolWindow.vue) alle Felder, in den Registern "Parameter" und
// "Umgebungen"; im Pane nur die häufigen, mit Hinweis auf geänderte übrige.
const inWindow = inject('toolWindow', false);
const openWindow = inject('openToolWindow', null);
const tab = ref('parameter');
const allFields = computed(() => view.value?.fields ?? []);
const hasEnvironment = computed(() => inWindow && allFields.value.some((field) => field.section === 'environment'));
const fields = computed(() => {
  if (!inWindow) return allFields.value.filter((field) => !field.advanced);
  if (!hasEnvironment.value) return allFields.value;
  return allFields.value.filter((field) => (field.section === 'environment') === (tab.value === 'environment'));
});
const hiddenChanges = computed(() => (inWindow ? 0 : allFields.value.filter((field) => field.advanced && field.changed).length));
const numberOf = (event) => Number(event.target.value);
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
      <div v-if="hasEnvironment" class="gis-tool-segmented tool-window-tabs" role="tablist">
        <button type="button" role="tab" :aria-selected="String(tab === 'parameter')" :class="{ active: tab === 'parameter' }" @click="tab = 'parameter'">{{ t('Parameters') }}</button>
        <button type="button" role="tab" :aria-selected="String(tab === 'environment')" :class="{ active: tab === 'environment' }" @click="tab = 'environment'">{{ t('Environments') }}</button>
      </div>
      <template v-for="(field, i) in fields" :key="field.id">
        <h4 v-if="inWindow && field.advanced && tab === 'parameter' && !fields[i - 1]?.advanced" class="tool-window-heading">{{ t('Advanced settings') }}</h4>
        <!-- Feld mit `heading`: beginnt einen Abschnitt des Formulars. -->
        <template v-if="field.heading">
          <h4 class="tool-window-heading">{{ field.heading }}</h4>
          <p v-if="field.headingHint" class="tool-pane-note">{{ field.headingHint }}</p>
        </template>
        <!-- Auswahl mit `hover`: die Aktion erhält den Eintrag unter dem Zeiger (null = keiner). -->
        <div v-if="field.type === 'select' && field.hover" class="draw-export-field">
          <span>{{ field.label }}</span>
          <HoverSelect :value="field.value ?? ''" :blocks="optionBlocks(field.options)" :label="field.label" :disabled="Boolean(view.busy || field.disabled)" @change="setField(field.id, $event)" @hover="act(field.hover, $event)" />
        </div>
        <!-- Feld mit `pick`: Asset auch durch Klick in die Karte wählbar, der Knopf steht vor der Auswahl. -->
        <component :is="field.pick ? AssetPickButton : 'label'" v-else-if="field.type === 'select'" v-bind="field.pick ? { target: `${toolId}:${field.id}`, label: field.label, disabled: Boolean(view.busy) } : { class: 'draw-export-field', title: field.title || undefined }">
          <span v-if="!field.pick">{{ field.label }}</span>
          <select :aria-label="field.label" :value="field.value ?? ''" :title="field.title || field.options?.find((option) => option.value === field.value)?.hint || undefined" :disabled="view.busy || field.disabled || !field.options?.length" @change="setField(field.id, $event.target.value)">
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
        <label v-else-if="field.type === 'text'" class="draw-export-field" :title="field.title || undefined">
          <span>{{ field.label }}</span>
          <input type="text" :value="field.value" :placeholder="field.placeholder" spellcheck="false" :disabled="view.busy" @input="field.lazy || setField(field.id, $event.target.value)" @change="field.lazy && setField(field.id, $event.target.value)" @keydown.enter="field.submit && act(field.submit)" />
        </label>
        <!-- Schieberegler (Zeit einer Simulation), auch während der Rechnung sichtbar. -->
        <label v-else-if="field.type === 'range'" class="tool-pane-range">
          <span>{{ field.label }}<output translate="no">{{ field.output }}</output></span>
          <input type="range" :value="field.value" :min="field.min" :max="field.max" :step="field.step" :disabled="view.busy" @input="setField(field.id, numberOf($event))" />
        </label>
        <!-- Datum in Schweizer Schreibweise (13.03.2023), getippt oder aus dem Kalender. -->
        <div v-else-if="field.type === 'date'" class="draw-export-field">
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
        <label v-else-if="field.type === 'search'" class="draw-export-field">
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
        <label v-else-if="field.type === 'check'" class="geo-tool-check" :title="field.title || undefined">
          <input type="checkbox" :checked="Boolean(field.value)" :disabled="view.busy || field.disabled" @change="setField(field.id, $event.target.checked)" />
          {{ field.label }}
        </label>
        <!-- Knopf zum Feld, direkt darunter (Zonenstatistik: "Fläche zeichnen"). -->
        <div v-if="field.action" class="tool-pane-actions">
          <button type="button" :disabled="view.busy || field.action.disabled" @click="act(field.action.id)">
            <span v-if="field.action.icon" class="material-symbols-outlined" aria-hidden="true">{{ field.action.icon }}</span>{{ field.action.label }}
          </button>
        </div>
        <p v-if="field.hint" class="tool-pane-note">{{ field.hint }}</p>
      </template>
      <p v-if="hiddenChanges" class="draw-export-status is-warn">
        {{ t('{n} advanced settings are changed.', { n: hiddenChanges }) }}
        <button v-if="openWindow" type="button" class="tool-window-link" @click="openWindow(toolId)">{{ t('Show') }}</button>
      </p>
      <div v-if="view.busy && view.progress != null" class="geo-tool-progress" role="progressbar" :aria-valuenow="Math.round(view.progress * 100)" aria-valuemin="0" aria-valuemax="100">
        <span :style="{ width: `${Math.round(view.progress * 100)}%` }"></span>
      </div>
      <p v-if="view.message" class="draw-export-status" :class="`is-${view.message.kind || 'info'}`" role="status">{{ view.message.text }}</p>
      <dl v-if="view.rows?.length" class="geo-tool-summary">
        <template v-for="row in view.rows" :key="row.label">
          <dt :title="row.hint || undefined">{{ row.label }}</dt>
          <dd translate="no">{{ row.value }}</dd>
        </template>
      </dl>
      <!-- Diagramm (vom Werkzeug als SVG gebaut, nur aus eigenen Zahlen) -->
      <div v-if="view.svg" class="gis-tool-chart" v-html="view.svg"></div>
      <div class="tool-pane-actions tool-pane-actions--end">
        <button
          v-for="action in view.actions || []"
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
      <section v-if="view.list" class="tool-pane-list" :aria-label="view.list.title">
        <h4>{{ view.list.title }}</h4>
        <p v-if="!view.list.items.length" class="tool-pane-note is-empty">{{ view.list.empty }}</p>
        <ul v-else>
          <li v-for="item in view.list.items" :key="item.id" class="tool-pane-list-layer">
            <div class="tool-pane-list-row">
              <button type="button" class="tool-pane-list-name" :title="item.subtitle || item.title" @mouseenter="item.hover && act(item.hover, item.id)" @mouseleave="item.hover && act(item.hover, null)" @focus="item.hover && act(item.hover, item.id)" @blur="item.hover && act(item.hover, null)" @click="item.click && act(item.click, item.id)">
                <span translate="no">{{ item.title }}</span>
                <small v-if="item.subtitle" translate="no">{{ item.subtitle }}</small>
              </button>
              <button
                v-for="button in item.buttons || []"
                :key="button.id"
                type="button"
                class="tool-pane-icon"
                :aria-label="button.label"
                :title="button.label"
                :disabled="button.disabled"
                @click="act(button.id, item.id)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">{{ button.icon }}</span>
              </button>
            </div>
          </li>
        </ul>
      </section>
    </template>
    <div v-else class="tool-pane-actions">
      <button type="button" class="is-primary" @click="start">
        <span class="material-symbols-outlined" aria-hidden="true">{{ view?.icon || 'play_arrow' }}</span>{{ view?.startLabel || t('Start') }}
      </button>
    </div>
  </div>
</template>
