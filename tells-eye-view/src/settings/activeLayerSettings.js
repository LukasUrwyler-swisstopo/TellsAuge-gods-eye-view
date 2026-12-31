import { formatNumber, msg, t } from '../i18n/index.js';
import { IMPORTED_LAYERS_ID } from '../import/importedLayers.js';
import { createEyeDomeLighting } from '../layers/swissSpecialFlights/eyeDomeLighting.js';
import { rampCss } from '../data/colorRamps.js';
import { cssColor, rgbHex, schemeLegend } from '../geoprocessing/diffClasses.js';
import { styleFromControl, vectorItems } from '../features/symbologyItems.js';
import { TIN_PARTS, tinControls } from '../gisTools/tinStyle.js';
import { SCENE_KINDS } from '../gisTools/sceneKinds.js';
import { sceneControls } from '../gisTools/sceneStyle.js';
import { layerNameForId, localizeLayerName } from '../ui/layerNames.js';

/**
 * @file Register "Symbology" (rechts neben "Kontext"): je eingeschaltetem
 * Layer die Regler seiner Art, beschrieben hier (SymbologyPanel.vue zeigt sie
 * nur an):
 * - Vektoren (Zeichnungen, Feature-Layer, lokale Dateien): Symbole,
 *   Klassierung und Beschriftung (features/symbologyItems.js).
 * - Rechenergebnisse: Farbverlauf und Wertebereich bzw. Linienfarbe, -breite
 *   und Beschriftung der Höhenlinien.
 * - TIN: Punkte, Höhenlinien, Kanten und Oberfläche, je mit Klassen und
 *   Klassengrenzen (gisTools/tinStyle.js).
 * - 3D-Splatting, 3D-Kantenmodell, 3D-BRep: Farben, Grösse bzw. Breite, Weichheit,
 *   Knick, verdeckte Kanten (gisTools/sceneStyle.js).
 * - Alle übrigen: Transparenz und die Regler ihrer Zeile im Contents Pane.
 * - Punktwolken (Spezialbefliegungen, importierte COPC): Farbton,
 *   Punktgrösse, Ausdünnung, Schattierung (Eye-Dome-Lighting wie Potree; eine
 *   Nachbearbeitung der ganzen Szene, es gilt die stärkste Einstellung).
 * - DSM-Raster der Spezialbefliegungen: Farbverlauf, Umkehren, Streckung,
 *   Schattierung (Hillshade über den Farben).
 * - swissALTI3D und swissSURFACE3D (Raster): ebenso, gestreckt über den
 *   Kartenausschnitt oder die ganze Schweiz.
 * - Importierte Raster (COG): Farbverlauf (ein Band), Umkehren, Streckung,
 *   DRA, Gamma.
 * Spezialbefliegungen gehen über `dataManager.setLayerParams` (bleibt im
 * Link), Importe direkt an ihre Ebene.
 * @module settings/activeLayerSettings
 */

const RAMPS = Object.freeze([
  ['height', msg('Heights (DSM)')],
  ['terrain', msg('Terrain')],
  ['spectral', msg('Spectral')],
  ['aspect', msg('Aspect (circular)')],
  ['viridis', null],
  ['magma', null],
  ['rdylgn', msg('Red – yellow – green')],
  ['blues', msg('Blues')],
  ['gray', msg('Grey')],
]);
// Viridis und Magma sind Eigennamen der Verläufe.
const PROPER = { viridis: 'Viridis', magma: 'Magma' }; // i18n-ignore: colour ramp names
const rampOptions = () => RAMPS.map(([value, name]) => ({ value, label: PROPER[value] || t(name) }));
const pct = (v) => (v > 0 ? `${Math.round(v * 100)} %` : t('off'));

/** Regler je Layer-Art: Art des Reglers, Grenzen, Vorgabe, Anzeige. */
export const LAYER_CONTROLS = Object.freeze({
  pointcloud: [
    { param: 'hue', type: 'slider', label: msg('Hue'), min: -180, max: 180, step: 10, fallback: 0, text: (v) => `${v > 0 ? '+' : ''}${formatNumber(v)}°` },
    { param: 'pointSize', type: 'slider', label: msg('Point size'), title: msg('Size of each point on screen'), min: 1, max: 8, step: 0.5, fallback: 2, text: (v) => `${formatNumber(v, { maximumFractionDigits: 1 })} px` },
    { param: 'thinning', type: 'slider', label: msg('Thinning'), title: msg('Spacing of the points on screen before finer levels load: larger = fewer points, faster'), min: 1, max: 8, step: 0.1, fallback: 1, text: (v) => `${formatNumber(v, { maximumFractionDigits: 1 })} px` },
    { param: 'edl', type: 'slider', label: msg('Shading (EDL)'), title: msg('Darkens points behind nearer ones, so shapes stand out (Eye-Dome Lighting, as in Potree); 0 = off'), min: 0, max: 2, step: 0.1, fallback: 1, text: (v) => (v > 0 ? formatNumber(v, { maximumFractionDigits: 1 }) : t('off')) },
  ],
  dsmRaster: [
    { param: 'ramp', type: 'select', label: msg('Colour ramp'), options: rampOptions, fallback: 'height' },
    { param: 'invert', type: 'check', label: msg('Invert colour ramp'), fallback: false },
    { param: 'stretch', type: 'select', label: msg('Stretch'), options: () => [{ value: 'percent', label: t('Percent clip 2 – 98 %') }, { value: 'minmax', label: t('Minimum – maximum') }], fallback: 'minmax' },
    { param: 'shade', type: 'slider', label: msg('Shading (hillshade)'), title: msg('Relief shading over the colours (light from the north-west, 45°)'), min: 0, max: 1, step: 0.05, fallback: 0.45, text: pct },
  ],
  heightMosaic: [
    { param: 'ramp', type: 'select', label: msg('Colour ramp'), options: rampOptions, fallback: 'height' },
    { param: 'invert', type: 'check', label: msg('Invert colour ramp'), fallback: false },
    { param: 'stretch', type: 'select', label: msg('Stretch'), options: () => [{ value: 'view', label: t('Map view (follows the camera)') }, { value: 'country', label: t('All of Switzerland (190 – 4640 m)') }], fallback: 'view' },
    { param: 'shade', type: 'slider', label: msg('Shading (hillshade)'), title: msg('Relief shading over the colours (light from the north-west, 45°)'), min: 0, max: 1, step: 0.05, fallback: 0.45, text: pct },
  ],
  importRaster: [
    { param: 'ramp', type: 'select', label: msg('Colour ramp'), options: rampOptions, fallback: 'gray', single: true },
    { param: 'invert', type: 'check', label: msg('Invert colour ramp'), fallback: false, single: true },
    {
      param: 'stretch',
      type: 'select',
      label: msg('Stretch'),
      options: () => [
        { value: 'none', label: t('None (value range of the data type)') },
        { value: 'minmax', label: t('Minimum – maximum') },
        { value: 'percent', label: t('Percent clip 2 – 98 %') },
        { value: 'stddev', label: t('Standard deviation ±2σ') },
      ],
      fallback: 'percent',
    },
    { param: 'dra', type: 'check', label: msg('DRA: stretch from the map view (follows the camera)'), fallback: false },
    { param: 'gamma', type: 'slider', label: msg('Gamma'), min: 0.2, max: 3, step: 0.1, fallback: 1, text: (v) => formatNumber(v, { maximumFractionDigits: 1 }) },
  ],
});

/** Die Regler eines Layers mit seinen aktuellen Werten (übersetzt). */
function controlsFor(kind, params, { single = true } = {}) {
  return LAYER_CONTROLS[kind]
    .filter((spec) => !spec.single || single)
    .map((spec) => {
      const raw = params?.[spec.param];
      const value =
        spec.type === 'slider' ? (Number.isFinite(Number(raw)) ? Number(raw) : spec.fallback) : spec.type === 'check' ? Boolean(raw ?? spec.fallback) : (raw ?? spec.fallback);
      return {
        param: spec.param,
        type: spec.type,
        label: t(spec.label),
        title: spec.title ? t(spec.title) : '',
        min: spec.min,
        max: spec.max,
        step: spec.step,
        options: spec.options?.(),
        value,
        text: spec.text ? spec.text(value) : '',
      };
    });
}

const ANALYSIS_ID = 'analysis-results';
const transparencyControl = (opacity, param = 'opacity') => {
  const value = Math.round((1 - opacity) * 100);
  return { param, type: 'slider', label: t('Transparency'), title: '', min: 0, max: 95, step: 5, value, text: `${value} %` };
};
const optionsWithNames = () => [...rampOptions(), { value: 'rdbu', label: t('Red – white – blue') }];

/** Rechenergebnisse (gisTools/analysisLayer.js): Raster, Höhenlinien und TIN. `parts`: gewählter Teil je TIN. */
function resultItems(module, parts) {
  return (module?.styles?.() ?? []).map((entry) => {
    const controls = [];
    if (entry.kind === 'tin') {
      const part = parts.get(entry.id) ?? 'surface';
      controls.push(
        { param: '@part', type: 'segmented', stacked: true, label: t('Symbology using'), value: part, options: Object.entries(TIN_PARTS).map(([value, label]) => ({ value, label: `${entry.symbology[value].on ? '● ' : ''}${t(label)}`, title: entry.symbology[value].on ? t('Shown on the map') : t('Not shown') })) },
        ...tinControls(entry.symbology, entry.look, part, optionsWithNames()),
      );
    } else if (Object.hasOwn(SCENE_KINDS, entry.kind)) controls.push(...sceneControls(entry, optionsWithNames()));
    else if (entry.kind === 'lines') {
      controls.push(
        { param: 'color', type: 'color', label: t('Line colour'), value: entry.color },
        { param: 'lineWidth', type: 'slider', label: t('Line width'), min: 0.5, max: 6, step: 0.5, value: entry.lineWidth, text: `${formatNumber(entry.lineWidth)} px` },
        ...(entry.mesh || entry.arrows ? [] : [{ param: 'labels', type: 'check', label: t('Show labels'), value: entry.labels !== false }]),
      );
      if (!entry.mesh && !entry.arrows && entry.labels !== false) controls.push({ param: 'labelSize', type: 'slider', label: t('Font size'), min: 8, max: 24, step: 1, value: entry.labelSize, text: `${formatNumber(entry.labelSize)} px` });
    } else if (!entry.photo) {
      const options = optionsWithNames();
      // Eigene Verläufe eines Werkzeugs (z.B. Exposition) bleiben wählbar.
      if (entry.ramp && !options.some((option) => option.value === entry.ramp)) options.unshift({ value: entry.ramp, label: t('Ramp of the tool') });
      controls.push(
        { param: 'ramp', type: 'select', label: t('Colour ramp'), value: entry.ramp, options, preview: rampCss(entry.ramp, entry.invert) },
        { param: 'invert', type: 'check', label: t('Invert colour ramp'), value: Boolean(entry.invert) },
      );
      if (entry.range?.every?.(Number.isFinite)) {
        const step = Math.max(0.01, 10 ** Math.floor(Math.log10(Math.max(1e-6, entry.range[1] - entry.range[0]) / 20)));
        const unit = entry.unit ? ` (${entry.unit})` : '';
        const round = (v) => Math.round(v * 100) / 100;
        controls.push(
          { param: 'min', type: 'number', label: `${t('Lowest colour at')}${unit}`, value: round(entry.range[0]), step },
          { param: 'max', type: 'number', label: `${t('Highest colour at')}${unit}`, value: round(entry.range[1]), step },
        );
      }
    }
    controls.push(transparencyControl(entry.opacity ?? 1));
    return { key: `result:${entry.id}`, kind: 'result', name: entry.name, group: t('Temporary layers'), icon: entry.icon ? entry.icon : entry.mesh || entry.kind === 'tin' ? 'change_history' : entry.arrows ? 'trending_flat' : entry.kind === 'lines' ? 'waves' : 'grid_on', controls };
  });
}

const rowControls = (module) => {
  try {
    return module?.getRowControls?.() || null;
  } catch {
    return null;
  }
};

/** Regler, die jeder Layer mitbringt: Deckkraft, Umschalter und Regler seiner Zeile. */
function genericControls(module) {
  const out = [];
  const row = rowControls(module);
  const params = module.getParams?.() || {};
  if (row?.segmented?.options?.length)
    out.push({
      param: '@segmented',
      type: 'segmented',
      label: row.segmented.label,
      value: row.segmented.options.find((option) => option.active)?.id ?? '',
      options: row.segmented.options.map((option) => ({ value: option.id, label: option.label, title: option.title || '', disabled: Boolean(option.disabled) })),
    });
  for (const chip of row?.chips || [])
    if (chip.params) out.push({ param: `@chip:${chip.id}`, type: 'check', label: chip.label, title: chip.title || '', value: Boolean(chip.active), disabled: Boolean(chip.disabled) });
  const slider = row?.slider;
  const opacity = Number(params.opacity);
  const ownTransparency = slider?.id === 'transparency';
  if (slider && !ownTransparency) out.push({ param: '@slider', type: 'slider', label: slider.label, title: slider.ariaLabel || '', min: slider.min, max: slider.max, step: slider.step ?? 1, value: slider.value, text: slider.valueText || '' });
  if (params.opacity !== undefined && Number.isFinite(opacity)) out.push(transparencyControl(opacity));
  return { controls: out, legend: (row?.legend || []).map(({ label, color }) => ({ label, color })) };
}

const subSlider = (slider) => ({ param: '@slider', type: 'slider', label: slider.label, title: '', min: slider.min, max: slider.max, step: slider.step ?? 1, value: slider.value, text: slider.valueText || '' });

/** DSM-DIFF: welche und wie viele Farbstufen, und ihre Farben (geoprocessing/diffClasses.js). */
function diffControls({ method, count, threshold, custom, palette, invert, scheme }) {
  const adaptive = method === 'quantile' || method === 'equal';
  return [
    {
      param: 'sym:method',
      type: 'select',
      label: t('Classes'),
      value: method,
      options: [
        { value: 'fixed', label: t('Fixed (1, 2, 3, 5, 7, 10, 20, 50 m)') },
        { value: 'quantile', label: t('Adapted to the values (equal area)') },
        { value: 'equal', label: t('Equal intervals') },
        { value: 'custom', label: t('Own class limits') },
      ],
    },
    ...(adaptive
      ? [
          { param: 'sym:count', type: 'slider', label: t('Classes per side'), title: t('Classes for lower and for higher each'), min: 2, max: 12, step: 1, value: count, text: String(count) },
          { param: 'sym:threshold', type: 'number', label: t('Transparent below ± (m)'), value: threshold, min: 0, step: 0.1 },
        ]
      : []),
    ...(method === 'custom' ? [{ param: 'sym:custom', type: 'text', label: t('Class limits (m)'), title: t('E.g. -30, -25, -20, -15, -1, 1, 5; the class around 0 stays transparent'), value: custom }] : []),
    {
      param: 'sym:palette',
      type: 'select',
      label: t('Colours'),
      value: palette,
      options: [
        { value: 'red-green', label: t('Red – green') },
        { value: 'red-blue', label: t('Red – blue') },
        { value: 'heat-green', label: t('Yellow-red-violet – green') },
        { value: 'heat-blue', label: t('Yellow-red-violet – blue') },
        { value: 'orange-purple', label: t('Orange – violet') },
      ],
      preview: `linear-gradient(90deg, ${scheme.colors.map((color, i, all) => `${cssColor(color)} ${(100 * i) / all.length}% ${(100 * (i + 1)) / all.length}%`).join(', ')})`,
    },
    { param: 'sym:invert', type: 'check', label: t('Invert colours'), value: Boolean(invert) },
    { type: 'heading', label: t('Colour per class') },
    ...schemeLegend(scheme).flatMap(({ label }, i) => (scheme.colors[i] ? [{ param: `sym:color:${i}`, type: 'color', label, value: rgbHex(scheme.colors[i]) }] : [])),
  ];
}

/** Raster mit eigener Farbtabelle (z.B. Pixelkarten): sie steht zuoberst in der Farbwahl. */
const withPalette = (controls, cog) =>
  cog?.palette ? controls.map((control) => (control.param === 'ramp' ? { ...control, options: [{ value: 'palette', label: t('Colours of the file') }, ...control.options] } : control)) : controls;

/** Die eingeschalteten Layer mit Reglern. */
export function activeLayerItems(dataManager, { hub = null, scopes = new Map(), parts = new Map() } = {}) {
  const items = [...vectorItems(hub, scopes, rampOptions()), ...resultItems(dataManager?.layers?.get(ANALYSIS_ID)?.module, parts)];
  for (const [id, entry] of dataManager?.layers ?? []) {
    const module = entry?.module;
    if (!module || id === ANALYSIS_ID || id === IMPORTED_LAYERS_ID || !dataManager.isEnabled?.(id)) continue;
    const kind = LAYER_CONTROLS[module.settingsKind] ? module.settingsKind : null;
    const { controls, legend } = genericControls(module);
    const name = kind ? module.descriptor?.name || module.name || id : layerNameForId(id) || localizeLayerName(module.name || id);
    const all = [...(kind ? controlsFor(kind, module.getParams?.()) : []), ...controls];
    if (all.length) items.push({ key: `layer:${id}`, kind: kind || 'layer', name, group: t('Layers of the Contents Pane'), icon: 'layers', controls: all, legend });
    // Unterzeilen mit Regler (DSM-DIFF: je Ergebnis die Transparenz).
    for (const sub of rowControls(module)?.sublayers || [])
      if (sub.visible && sub.slider)
        items.push({ key: `sub:${id}|${sub.id}`, kind: 'sub', name: sub.name, group: t('Temporary layers'), icon: 'difference', controls: [...(sub.symbology ? diffControls(sub.symbology) : []), subSlider(sub.slider)], legend: sub.legend ?? legend });
  }
  const imports = dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module;
  if (imports && dataManager.isEnabled?.(IMPORTED_LAYERS_ID)) {
    for (const cloud of imports.pointClouds?.() ?? [])
      items.push({ key: `import:${cloud.id}`, kind: 'pointcloud', name: cloud.name, group: t('Imported layers'), icon: 'scatter_plot', controls: controlsFor('pointcloud', cloud.module.getParams?.()) });
    for (const item of imports.list?.() ?? []) {
      if (item.kind !== 'cog' || !item.visible) continue;
      const source = imports.sourceOf?.(item.id);
      if (!source?.style) continue;
      items.push({ key: `raster:${item.id}`, kind: 'importRaster', name: item.name, group: t('Imported layers'), icon: 'grid_on', controls: [...withPalette(controlsFor('importRaster', source.style, { single: source.style.mode !== 'rgb' }), source.cog), ...(Number.isFinite(item.opacity) ? [transparencyControl(item.opacity)] : [])] });
    }
  }
  return items;
}

/** Nur die Punktwolken mit ihren Werten (für Abfragen und Tests). */
export const activePointClouds = (dataManager) =>
  activeLayerItems(dataManager)
    .filter((item) => item.kind === 'pointcloud')
    .map((item) => ({ key: item.key, name: item.name, ...Object.fromEntries(item.controls.map((control) => [control.param, control.value])) }));

/**
 * @param {{viewer?: object, dataManager: object, publish: (view: object) => void, connect: (actions: object) => () => void}} options
 */
export function initActiveLayerSettings({ viewer = null, dataManager, hub = null, publish, connect, edlFactory = createEyeDomeLighting }) {
  const edl = viewer ? edlFactory(viewer) : null;
  /** Vektor-Layer, bei denen die Regler nur für die Auswahl gelten. */
  const scopes = new Map();
  /** TIN: welcher Teil (Punkte, Höhenlinien, Kanten, Oberfläche) offen ist. */
  const parts = new Map();

  function present() {
    const items = activeLayerItems(dataManager, { hub, scopes, parts });
    // Schattierung der Punktwolken: die stärkste der eingeschalteten.
    const strongest = items
      .filter((item) => item.kind === 'pointcloud')
      .reduce((max, item) => Math.max(max, item.controls.find((control) => control.param === 'edl')?.value ?? 0), 0);
    edl?.set(strongest);
    publish({ items });
  }

  /** Layer mit eigenen Setzern; false = einer der Regler aus LAYER_CONTROLS. */
  function setOther(key, param, value) {
    const moduleOf = (id) => dataManager.layers.get(id)?.module;
    if (key.startsWith('vector:')) {
      const id = key.slice(7);
      if (param === '@scope') scopes.set(id, value);
      else if (param === '@reset') hub?.resetStyle(id);
      else {
        const selected = hub?.selectedIds(id) || [];
        hub?.setStyle(id, styleFromControl(param, value), scopes.get(id) === 'selection' && selected.length ? selected : null);
      }
      return true;
    }
    if (key.startsWith('result:')) {
      const id = key.slice(7);
      const module = moduleOf(ANALYSIS_ID);
      const range = module?.styles?.().find((entry) => entry.id === id)?.range;
      const number = Number(value);
      if (param === '@part') parts.set(id, value);
      else if (param.startsWith('style:')) module?.updateResult?.(id, { symbology: [param.slice(6), value] });
      else if (param.includes('.')) module?.updateResult?.(id, { symbology: [param, value] });
      else if (param === 'opacity') module?.updateResult?.(id, { opacity: 1 - number / 100 });
      else if (param === 'min' || param === 'max') {
        const next = param === 'min' ? [number, range?.[1]] : [range?.[0], number];
        if (next.every(Number.isFinite) && next[1] > next[0]) module?.updateResult?.(id, { range: next });
      } else module?.updateResult?.(id, { [param]: ['lineWidth', 'labelSize'].includes(param) ? number : value });
      return true;
    }
    if (key.startsWith('sub:')) {
      const [id, subId] = key.slice(4).split('|');
      const sub = rowControls(moduleOf(id))?.sublayers?.find((entry) => entry.id === subId);
      if (param.startsWith('sym:color:')) sub?.onSymbology?.({ colors: { ...sub.symbology.colors, [param.slice(10)]: value } });
      else if (param.startsWith('sym:')) sub?.onSymbology?.({ [param.slice(4)]: value });
      else sub?.onTransparency?.(Number(value));
      return true;
    }
    if (key.startsWith('raster:') && param === 'opacity') {
      moduleOf(IMPORTED_LAYERS_ID)?.updateImport?.(key.slice(7), { opacity: 1 - Number(value) / 100 });
      return true;
    }
    if (!key.startsWith('layer:') || !(param === 'opacity' || param.startsWith('@'))) return false;
    const id = key.slice(6);
    const row = rowControls(moduleOf(id));
    const chip = param.startsWith('@chip:') ? row?.chips?.find((entry) => entry.id === param.slice(6)) : null;
    const params =
      param === 'opacity'
        ? { opacity: 1 - Number(value) / 100 }
        : param === '@slider'
          ? row?.slider?.params?.(Number(value))
          : param === '@segmented'
            ? row?.segmented?.options.find((option) => option.id === value)?.params
            : chip?.params;
    if (params) dataManager.setLayerParams?.(id, params, { origin: 'user' });
    return true;
  }

  function setParam(key, param, value) {
    if (setOther(key, param, value)) {
      present();
      return;
    }
    const kind = key.startsWith('raster:') ? 'importRaster' : key.startsWith('import:') ? 'pointcloud' : dataManager.layers.get(key.slice(6))?.module?.settingsKind;
    const spec = LAYER_CONTROLS[kind]?.find((entry) => entry.param === param);
    if (!spec) return;
    let next = value;
    if (spec.type === 'slider') {
      next = Math.max(spec.min, Math.min(spec.max, Number(value)));
      if (!Number.isFinite(next)) return;
    } else if (spec.type === 'check') next = value === true || value === 'true';
    else if (!spec.options().some((option) => option.value === value)) return;
    const imports = dataManager.layers.get(IMPORTED_LAYERS_ID)?.module;
    if (key.startsWith('layer:')) dataManager.setLayerParams?.(key.slice(6), { [param]: next }, { origin: 'user' });
    else if (key.startsWith('import:')) imports?.pointClouds?.().find((cloud) => cloud.id === key.slice(7))?.module.setParams?.({ [param]: next });
    else if (key.startsWith('raster:')) void imports?.setStyle?.(key.slice(7), { [param]: next }).then(present, () => {});
    present();
  }

  const offLayers = dataManager?.subscribe?.(() => present()) || (() => {});
  const offImports = dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module?.subscribe?.(() => present()) || (() => {});
  const offHub = hub?.subscribe(() => present()) || (() => {});
  const offResults = dataManager?.layers?.get(ANALYSIS_ID)?.module?.subscribe?.(() => present()) || (() => {});
  const disconnect = connect({
    setActiveLayerParam: setParam,
    setActiveLayerHue: (key, value) => setParam(key, 'hue', value),
  });
  present();
  return {
    present,
    destroy() {
      offLayers();
      offImports();
      offHub();
      offResults();
      disconnect?.();
      edl?.destroy();
    },
  };
}
