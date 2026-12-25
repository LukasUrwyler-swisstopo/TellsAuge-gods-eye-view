import { formatNumber, msg, t } from '../i18n/index.js';
import { IMPORTED_LAYERS_ID } from '../import/importedLayers.js';
import { createEyeDomeLighting } from '../layers/swissSpecialFlights/eyeDomeLighting.js';

/**
 * @file Einstellungen ▸ "Darstellung der aktiven Layer": je eingeschaltetem
 * Layer die Regler seiner Art, beschrieben hier (SettingsPanel.vue zeigt sie
 * nur an):
 * - Punktwolken (Spezialbefliegungen, importierte COPC): Farbton,
 *   Punktgrösse, Ausdünnung, Schattierung (Eye-Dome-Lighting wie Potree; eine
 *   Nachbearbeitung der ganzen Szene, es gilt die stärkste Einstellung).
 * - DSM-Raster der Spezialbefliegungen: Farbverlauf, Umkehren, Streckung,
 *   Schattierung (Hillshade über den Farben).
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

/** Die eingeschalteten Layer mit Reglern. */
export function activeLayerItems(dataManager) {
  const items = [];
  for (const [id, entry] of dataManager?.layers ?? []) {
    const module = entry?.module;
    const kind = module?.settingsKind;
    if (!LAYER_CONTROLS[kind] || !dataManager.isEnabled?.(id)) continue;
    items.push({ key: `layer:${id}`, kind, name: module.descriptor?.name || module.name || id, controls: controlsFor(kind, module.getParams?.()) });
  }
  const imports = dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module;
  if (imports && dataManager.isEnabled?.(IMPORTED_LAYERS_ID)) {
    for (const cloud of imports.pointClouds?.() ?? [])
      items.push({ key: `import:${cloud.id}`, kind: 'pointcloud', name: cloud.name, controls: controlsFor('pointcloud', cloud.module.getParams?.()) });
    for (const item of imports.list?.() ?? []) {
      if (item.kind !== 'cog' || !item.visible) continue;
      const source = imports.sourceOf?.(item.id);
      if (!source?.style) continue;
      items.push({ key: `raster:${item.id}`, kind: 'importRaster', name: item.name, controls: controlsFor('importRaster', source.style, { single: source.style.mode !== 'rgb' }) });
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
export function initActiveLayerSettings({ viewer = null, dataManager, publish, connect, edlFactory = createEyeDomeLighting }) {
  const edl = viewer ? edlFactory(viewer) : null;

  function present() {
    const items = activeLayerItems(dataManager);
    // Schattierung der Punktwolken: die stärkste der eingeschalteten.
    const strongest = items
      .filter((item) => item.kind === 'pointcloud')
      .reduce((max, item) => Math.max(max, item.controls.find((control) => control.param === 'edl')?.value ?? 0), 0);
    edl?.set(strongest);
    publish({ items });
  }

  function setParam(key, param, value) {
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
      disconnect?.();
      edl?.destroy();
    },
  };
}
