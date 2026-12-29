<script setup>
import { storeToRefs } from 'pinia';
import { computed, ref } from 'vue';
import { formatDate, formatNumber, t } from '../../../i18n/index.js';
import { LOCALE_NAMES, OFFERED_LOCALES } from '../../../i18n/locale.js';
import { EXAGGERATION_RANGE } from '../../../settings/appSettings.js';
import { hemisphereDegrees } from '../../../coordinates/cursorReadout.js';
import { lv95Text } from '../../../coordinates/lv95Format.js';
import RailPanel from '../../rail/RailPanel.vue';
import UiSegmented from '../../kit/UiSegmented.vue';
import UiSlider from '../../kit/UiSlider.js';
import { StyleParameterRows } from '../../styleParameters.js';
import { useDisplayStore } from '../../stores/display.js';
import { useLocaleStore } from '../../stores/locale.js';
import { useProviderSettingsStore } from '../../stores/providerSettings.js';

// Register "Einstellungen" (dritter Tab links, Layout Tell’s Auge): die
// Einstellungen nach Zweck, jede Kategorie aufklappbar, die wichtigsten
// zuerst und in einfacher Sprache:
// Allgemein · Leistung & Bildqualität (eine Wahl, Details aufklappbar) ·
// Gelände, Licht & Himmel · Koordinaten · Daten & Cache · Effekte (erweitert).
// Besitzer der Werte:
// - Sprache: Locale-Store (applicationShell), API-Schlüssel: keySetup.js
//   (früher beide rechts in der Registerzeile unter dem Ribbon);
// - Leistung, Gelände, Koordinaten, Daten: settings/settingsController.js;
// - Effekte: VisualSettings über den Display-Store (früher das Register
//   "Anzeige" rechts).
// Die Darstellung der Layer steht im Register "Symbology" (SymbologyPanel.vue).
// HUD-Layout und Sonar fehlen bewusst: das HUD-Layout würde Tell’s Auge
// verlassen, das Sonar gibt es nur im Cyber-Stil.
const display = useDisplayStore();
const { view, models3d, parameters, appSettings } = storeToRefs(display);
const { picker } = storeToRefs(useLocaleStore());
const provider = useProviderSettingsStore();
const { view: keyView, controls: keyControls } = storeToRefs(provider);
const act = (name, ...args) => display.act(name, ...args);
const set = (key, value) => act('setAppSetting', key, value);
const pct = (value) => `${value}%`;

const settings = computed(() => appSettings.value?.settings ?? null);
const index = computed(() => appSettings.value?.flightIndex ?? null);
const busy = computed(() => appSettings.value?.busy ?? null);


// ── Kategorien: offen/zu je Kategorie, im Browser gemerkt ──
const OPEN_KEY = 'gev:settings-open:v1';
const readOpen = () => {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(OPEN_KEY) || 'null');
    return Array.isArray(stored) ? stored : ['general', 'performance'];
  } catch {
    return ['general', 'performance'];
  }
};
const open = ref(new Set(readOpen()));
function toggleCategory(id, event) {
  const next = new Set(open.value);
  if (event.target.open) next.add(id);
  else next.delete(id);
  open.value = next;
  try {
    globalThis.localStorage?.setItem(OPEN_KEY, JSON.stringify([...next]));
  } catch {
    /* ohne Speicher: gilt für die Sitzung */
  }
}
const CATEGORIES = computed(() => [
  { id: 'general', icon: 'tune', title: t('General') },
  { id: 'performance', icon: 'bolt', title: t('Performance & image quality') },
  { id: 'scene', icon: 'landscape', title: t('Terrain, light & sky') },
  { id: 'coordinates', icon: 'my_location', title: t('Coordinates') },
  { id: 'data', icon: 'database', title: t('Data & cache') },
  { id: 'effects', icon: 'auto_awesome', title: t('Effects (advanced)') },
]);

// ── Allgemein ──
// Nur Deutsch und Englisch (OFFERED_LOCALES).
const locales = computed(() => OFFERED_LOCALES.map((code) => ({ code, name: LOCALE_NAMES[code] ?? code })));
const keysAvailable = computed(() => keyView.value?.available !== false && Boolean(keyControls.value));
const keyCounts = computed(() => {
  const rows = keyView.value?.rows ?? [];
  return rows.length ? { set: rows.filter((row) => row.set).length, total: rows.length } : null;
});

// ── Leistung & Bildqualität: eine Wahl für Detailstufe und Auflösung ──
const PRESETS = Object.freeze({
  fast: { quality: 'low', resolution: 'fast' },
  balanced: { quality: 'normal', resolution: 'standard' },
  best: { quality: 'high', resolution: 'sharp' },
});
const preset = computed(() => {
  const quality = settings.value?.quality ?? 'high';
  const resolution = settings.value?.resolution ?? 'sharp';
  return Object.keys(PRESETS).find((id) => PRESETS[id].quality === quality && PRESETS[id].resolution === resolution) ?? 'custom';
});
const presetOptions = computed(() => [
  { value: 'fast', label: t('Fast') },
  { value: 'balanced', label: t('Balanced') },
  { value: 'best', label: t('Best quality') },
]);
const presetHint = computed(
  () =>
    ({
      fast: t('Smooth on weak graphics and slow connections; terrain and 3D tiles coarser.'),
      balanced: t('Good detail at moderate load: the standard of the 3D engine.'),
      best: t('Sharpest picture for a strong graphics card and a fast connection.'),
      custom: t('Own combination: see the details below.'),
    })[preset.value],
);
function choosePreset(id) {
  const next = PRESETS[id];
  if (!next) return;
  set('quality', next.quality);
  set('resolution', next.resolution);
}

// ── Detailstufe und Auflösung einzeln (Details) ──
const qualityOptions = computed(() => [
  { value: 'low', label: t('Low'), attrs: { title: t('Coarser terrain and 3D tiles: faster, less data') } },
  { value: 'normal', label: t('Normal'), attrs: { title: t('Cesium standard detail') } },
  { value: 'high', label: t('High'), attrs: { title: t('Finer terrain and 3D tiles: sharper, slower, more data') } },
]);
const resolutionOptions = computed(() => [
  { value: 'fast', label: t('Fast'), attrs: { title: t('75 % of the screen pixels: smoother on weak graphics') } },
  { value: 'standard', label: t('Standard'), attrs: { title: t('As the browser recommends') } },
  { value: 'sharp', label: t('Sharp (HiDPI)'), attrs: { title: t('Full device resolution: sharpest, needs a strong graphics card') } },
]);
const exaggerationText = computed(() => `${formatNumber(settings.value?.exaggeration ?? 1, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}×`);

// ── Koordinaten ──
const formatOptions = computed(() => [
  { value: 'dd', label: t('Decimal degrees') },
  { value: 'dms', label: t('Deg. min. sec.') },
]);
// Beispiel: Bundeshaus Bern.
const formatSample = computed(() => {
  const format = settings.value?.coordinateFormat ?? 'dd';
  return `${hemisphereDegrees(46.94654, 'N', 'S', 5, format)} ${hemisphereDegrees(7.44412, 'E', 'W', 5, format)}`;
});
const digitOptions = computed(() => [
  { value: '0', label: '0', attrs: { title: '1 m' } },
  { value: '1', label: '1', attrs: { title: '0.1 m' } },
  { value: '2', label: '2', attrs: { title: '0.01 m' } },
  { value: '3', label: '3', attrs: { title: '0.001 m' } },
]);
const separatorOptions = computed(() => [
  { value: 'apostrophe', label: t('Apostrophe') },
  { value: 'space', label: t('Space') },
  { value: 'none', label: t('None') },
]);
const lv95Sample = (key, fallback) => {
  const options = { digits: Number(settings.value?.[key] ?? fallback), separator: settings.value?.lv95Separator ?? 'apostrophe' };
  return `E ${lv95Text(2600670.512, options)} N ${lv95Text(1199667.348, options)}`;
};

// ── Anzeige & Effekte (VisualSettings) ──
const scopeOn = computed(() => view.value?.scope.enabled ?? true);
const scopeFeather = computed(() => view.value?.scope.featherPct ?? 100);
const celestial = computed(() => view.value?.celestial ?? null);
const models3dOn = computed(() => models3d.value?.pressed ?? true);
const modelsOptions = computed(() => [
  { value: 'proximity', label: t('Proximity') },
  { value: 'all', label: t('All') },
]);
const detection = computed(() => view.value?.detection ?? null);

// ── Daten ──
const indexText = computed(() => {
  const summary = index.value;
  if (!summary) return '';
  if (summary.loading)
    return t('Reading flight index … ({pages} pages)', { pages: summary.pagesDone ?? 0 });
  if (!summary.count) return t('Not read yet: it is read when a special-flight layer is switched on.');
  return t('{count} flights · as of {date}', {
    count: formatNumber(summary.count),
    date: summary.builtAt
      ? formatDate(summary.builtAt, { dateStyle: 'medium', timeStyle: 'short' })
      : t('earlier version'),
  });
});
</script>

<template>
  <RailPanel id="settings-panel" start-collapsed :title="t('SETTINGS')" :hint="t('Settings by category')" scroll>
    <div class="settings-pane">
      <details v-for="category in CATEGORIES" :key="category.id" class="settings-category" :data-category="category.id" :open="open.has(category.id)" @toggle="toggleCategory(category.id, $event)">
        <summary class="settings-category-head">
          <span class="material-symbols-outlined settings-category-icon" aria-hidden="true">{{ category.icon }}</span>
          <span class="settings-category-title">{{ category.title }}</span>
          <span class="material-symbols-outlined settings-category-chevron" aria-hidden="true">expand_more</span>
        </summary>

        <!-- Allgemein: Sprache, Dienste & API-Schlüssel, Intro -->
        <div v-if="category.id === 'general'" class="settings-body">
          <label class="settings-row">
            <span class="settings-label">{{ t('Language') }}</span>
            <select class="settings-select" :value="picker?.current" :disabled="!picker" @change="picker?.onSelect($event.target.value)">
              <option v-for="locale in locales" :key="locale.code" :value="locale.code">{{ locale.name }}</option>
            </select>
          </label>
          <label class="settings-row">
            <span class="settings-label">{{ t('Appearance') }}</span>
            <select class="settings-select" :value="settings?.appearance ?? 'light'" @change="set('appearance', $event.target.value)">
              <option value="light">{{ t('Light mode') }}</option>
              <option value="dark">{{ t('Dark mode') }}</option>
            </select>
          </label>
          <div class="settings-row settings-row--stack">
            <span class="settings-label">{{ t('Services & API keys') }}</span>
            <template v-if="keysAvailable">
              <span class="settings-value">
                <span class="material-symbols-outlined settings-inline-icon" aria-hidden="true">bolt</span>
                {{ keyCounts ? t('{set} of {total} keys set', keyCounts) : keyView?.chip?.label ?? t('Checking …') }}
              </span>
              <button type="button" class="settings-button" @click="keyControls?.open()">{{ t('Manage keys …') }}</button>
            </template>
            <span v-else class="settings-hint">{{ t('Only with the local server (launcher): keys are set there.') }}</span>
          </div>
          <label class="settings-check">
            <input type="checkbox" :checked="settings?.intro ?? true" @change="set('intro', $event.target.checked)" />
            <span>{{ t('Intro animation at start') }}</span>
          </label>
          <p class="settings-hint">{{ t('Applies from the next start.') }}</p>
        </div>

        <!-- Leistung & Bildqualität: eine Wahl, die Einzelwerte als Details -->
        <div v-else-if="category.id === 'performance'" class="settings-body">
          <div class="settings-row settings-row--stack">
            <span class="settings-label">{{ t('Performance') }}</span>
            <UiSegmented class="settings-seg" item-class="settings-seg-item" keyboard="none" :label="t('Performance')" :options="presetOptions" :model-value="preset" @update:model-value="choosePreset" />
          </div>
          <p class="settings-hint">{{ presetHint }}</p>
          <details class="settings-details" :open="preset === 'custom'">
            <summary>{{ t('Details') }}</summary>
            <div class="settings-row settings-row--stack">
              <span class="settings-label">{{ t('Level of detail (terrain and 3D tiles)') }}</span>
              <UiSegmented class="settings-seg" item-class="settings-seg-item" keyboard="none" :label="t('Level of detail')" :options="qualityOptions" :model-value="settings?.quality ?? 'normal'" @update:model-value="set('quality', $event)" />
            </div>
            <div class="settings-row settings-row--stack">
              <span class="settings-label">{{ t('Render resolution (screen pixels)') }}</span>
              <UiSegmented class="settings-seg" item-class="settings-seg-item" keyboard="none" :label="t('Render resolution')" :options="resolutionOptions" :model-value="settings?.resolution ?? 'standard'" @update:model-value="set('resolution', $event)" />
            </div>
          </details>
        </div>

        <!-- Gelände, Licht & Himmel: was die 3D-Szene zeigt -->
        <div v-else-if="category.id === 'scene'" class="settings-body">
          <div class="settings-row">
            <span class="settings-label">{{ t('Terrain exaggeration') }}</span>
            <UiSlider class="settings-slider" :min="EXAGGERATION_RANGE.min" :max="EXAGGERATION_RANGE.max" :step="EXAGGERATION_RANGE.step" :model-value="settings?.exaggeration ?? 1" :aria-label="t('Terrain exaggeration')" @update:model-value="set('exaggeration', $event)" />
            <span class="settings-number">{{ exaggerationText }}</span>
          </div>
          <p class="settings-hint">{{ t('Terrain and 3D tiles; point clouds and drawings stay as they are.') }}</p>
          <label class="settings-check">
            <input type="checkbox" :checked="settings?.atmosphere ?? true" @change="set('atmosphere', $event.target.checked)" />
            <span>{{ t('Sky, atmosphere and haze') }}</span>
          </label>
          <label class="settings-check">
            <input type="checkbox" :checked="settings?.lighting ?? false" @change="set('lighting', $event.target.checked)" />
            <span>{{ t('Sunlight and cast shadows') }}</span>
          </label>
          <p class="settings-hint">{{ t('Sun position at the time of the timeline (insolation, shading).') }}</p>
          <label class="settings-check">
            <input type="checkbox" :checked="settings?.depthTest ?? false" @change="set('depthTest', $event.target.checked)" />
            <span>{{ t('Terrain hides objects behind it') }}</span>
          </label>
          <p class="settings-hint">{{ t('Off: point clouds and drawings stay visible even where the older terrain model lies above them (e.g. melted glaciers).') }}</p>
        </div>

        <!-- Koordinaten -->
        <div v-else-if="category.id === 'coordinates'" class="settings-body">
          <div class="settings-row settings-row--stack">
            <span class="settings-label">{{ t('WGS 84 in the status bar') }}</span>
            <UiSegmented class="settings-seg" item-class="settings-seg-item" keyboard="none" :label="t('WGS 84 in the status bar')" :options="formatOptions" :model-value="settings?.coordinateFormat ?? 'dd'" @update:model-value="set('coordinateFormat', $event)" />
          </div>
          <p class="settings-sample" translate="no">{{ formatSample }}</p>
          <div class="settings-row settings-row--stack">
            <span class="settings-label">{{ t('LV95 in the status bar: decimal places') }}</span>
            <UiSegmented class="settings-seg" item-class="settings-seg-item" keyboard="none" :label="t('LV95 in the status bar: decimal places')" :options="digitOptions" :model-value="settings?.lv95Digits ?? '1'" @update:model-value="set('lv95Digits', $event)" />
          </div>
          <p class="settings-sample" translate="no">{{ lv95Sample('lv95Digits', 1) }}</p>
          <div class="settings-row settings-row--stack">
            <span class="settings-label">{{ t('LV95 in the XYZ tool and when measuring: decimal places') }}</span>
            <UiSegmented class="settings-seg" item-class="settings-seg-item" keyboard="none" :label="t('LV95 in the XYZ tool and when measuring: decimal places')" :options="digitOptions" :model-value="settings?.lv95ToolDigits ?? '2'" @update:model-value="set('lv95ToolDigits', $event)" />
          </div>
          <p class="settings-sample" translate="no">{{ lv95Sample('lv95ToolDigits', 2) }}</p>
          <div class="settings-row settings-row--stack">
            <span class="settings-label">{{ t('LV95: thousands separator') }}</span>
            <UiSegmented class="settings-seg" item-class="settings-seg-item" keyboard="none" :label="t('LV95: thousands separator')" :options="separatorOptions" :model-value="settings?.lv95Separator ?? 'apostrophe'" @update:model-value="set('lv95Separator', $event)" />
          </div>
          <p class="settings-hint">{{ t('Only the display: calculations always use the full accuracy.') }}</p>
          <dl class="settings-facts">
            <dt>{{ t('Positions') }}</dt>
            <dd translate="no">CH1903+ / LV95 (EPSG:2056)</dd>
            <dt>{{ t('Heights') }}</dt>
            <dd translate="no">LN02 (EPSG:5728)</dd>
            <dt>{{ t('Globe') }}</dt>
            <dd translate="no">WGS 84 (EPSG:4326)</dd>
          </dl>
        </div>

        <!-- Effekte (erweitert; früher Register "Anzeige"): selten gebraucht -->
        <div v-else-if="category.id === 'effects'" class="settings-body">
          <p class="settings-hint">{{ t('Extras of the display; for work with data most of them stay off.') }}</p>
          <h4 class="settings-subhead">{{ t('Image enhancement') }}</h4>
          <label class="settings-check">
            <input type="checkbox" :checked="view?.sharpen.active ?? false" @change="act('toggleSharpen')" />
            <span>{{ t('Sharpen') }}</span>
          </label>
          <div v-if="view?.sharpen.active" class="settings-row settings-row--indent">
            <span class="settings-label">{{ t('Strength') }}</span>
            <UiSlider class="settings-slider" min="0" max="100" :model-value="view?.sharpen.intensity ?? 49" :aria-label="t('Sharpen intensity')" @update:model-value="act('setSharpenIntensity', $event)" />
            <span class="settings-number">{{ pct(view?.sharpen.intensity ?? 49) }}</span>
          </div>
          <label class="settings-check">
            <input type="checkbox" :checked="view?.bloom.active ?? false" @change="act('toggleBloom')" />
            <span>{{ t('Glow (bloom)') }}</span>
          </label>
          <div v-if="view?.bloom.active" class="settings-row settings-row--indent">
            <span class="settings-label">{{ t('Strength') }}</span>
            <UiSlider class="settings-slider" min="0" max="200" :model-value="view?.bloom.intensity ?? 0" :aria-label="t('Bloom intensity')" @update:model-value="act('setBloomIntensity', $event)" />
            <span class="settings-number">{{ pct(view?.bloom.intensity ?? 0) }}</span>
          </div>

          <h4 class="settings-subhead">{{ t('View') }}</h4>
          <label class="settings-check">
            <input type="checkbox" :checked="settings?.hourglass ?? true" @change="set('hourglass', $event.target.checked)" />
            <span>{{ t('Hourglass while assets load') }}</span>
          </label>
          <label class="settings-check">
            <input type="checkbox" :checked="scopeOn" @change="act('setScopeEnabled', $event.target.checked)" />
            <span>{{ t('Circular view mask (scope)') }}</span>
          </label>
          <div v-if="scopeOn" class="settings-row settings-row--indent">
            <span class="settings-label">{{ t('Edge') }}</span>
            <UiSlider class="settings-slider" min="0" max="200" :model-value="scopeFeather" :aria-label="t('Scope edge feather')" @update:model-value="act('setScopeFeather', $event)" />
            <span class="settings-number">{{ pct(scopeFeather) }}</span>
          </div>
          <label class="settings-check" :class="{ 'is-disabled': celestial && !celestial.supported }">
            <input type="checkbox" :checked="celestial?.active ?? false" :disabled="celestial ? !celestial.supported : false" @change="act('toggleCelestial')" />
            <span>{{ t('Celestial ring') }}</span>
          </label>

          <h4 class="settings-subhead">{{ t('Live objects (World)') }}</h4>
          <label class="settings-check">
            <input type="checkbox" :checked="models3dOn" @change="act('toggleModels')" />
            <span>{{ t('3D aircraft models') }}</span>
          </label>
          <div v-if="models3dOn" class="settings-row settings-row--indent">
            <UiSegmented class="settings-seg" item-class="settings-seg-item" keyboard="none" :label="t('3D model coverage')" :options="modelsOptions" :model-value="models3d?.mode ?? 'proximity'" @update:model-value="act('setModelsMode', $event)" />
          </div>
          <div class="settings-row">
            <span class="settings-label">{{ t('Detection overlay') }}</span>
            <button type="button" class="settings-button settings-button--small" :aria-pressed="String(detection?.button?.pressed ?? false)" @click="act('cycleDetection')">{{ detection?.button?.label ?? t('DETECT') }}</button>
          </div>
          <div v-if="detection?.rowsVisible" class="settings-row settings-row--indent">
            <span class="settings-label">{{ t('Density') }}</span>
            <UiSlider class="settings-slider" min="0" max="100" step="25" :model-value="detection?.densityPct ?? 50" :aria-label="t('Detection label density')" @update:model-value="act('setDensity', $event)" />
            <span class="settings-number">{{ pct(detection?.densityPct ?? 50) }}</span>
          </div>

          <template v-if="parameters">
            <h4 class="settings-subhead">{{ t('Style parameters') }}</h4>
            <div class="settings-params"><StyleParameterRows :key="parameters.style" :rows="parameters.rows" :on-input="(name, value) => act('setStyleParameter', name, value)" /></div>
          </template>
        </div>

        <!-- Daten & Cache -->
        <div v-else-if="category.id === 'data'" class="settings-body">
          <div class="settings-row settings-row--stack">
            <span class="settings-label">{{ t('Special flights index') }}</span>
            <span class="settings-value">{{ indexText }}</span>
            <button type="button" class="settings-button" :disabled="busy === 'refresh' || index?.loading" @click="act('refreshFlightIndex')">
              <span class="material-symbols-outlined settings-inline-icon" aria-hidden="true">sync</span>{{ busy === 'refresh' || index?.loading ? t('Reading …') : t('Read again') }}
            </button>
          </div>
          <div class="settings-row settings-row--stack">
            <span class="settings-label">{{ t('Tile cache') }}</span>
            <span class="settings-hint">{{ t('COG headers and decoded tiles of the special flights; clearing frees memory and reads changed files again.') }}</span>
            <button type="button" class="settings-button" @click="act('clearTileCaches')">
              <span class="material-symbols-outlined settings-inline-icon" aria-hidden="true">delete_sweep</span>{{ t('Clear cache') }}
            </button>
          </div>
        </div>
      </details>

      <div class="settings-footer">
        <button type="button" class="settings-button settings-button--quiet" @click="act('resetAppSettings')">
          <span class="material-symbols-outlined settings-inline-icon" aria-hidden="true">restart_alt</span>{{ t('Reset settings') }}
        </button>
      </div>
    </div>
  </RailPanel>
</template>
