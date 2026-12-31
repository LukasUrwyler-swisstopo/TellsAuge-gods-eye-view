import { formatNumber, t } from '../i18n/index.js';
import { kindOf } from './geometry.js';
import { DASHES, DEFAULT_STYLE, FILL_PATTERNS, METHODS, MODES, PLACEMENTS, POINT_SHAPES, VIRTUAL_FIELDS, resolveStyle } from './style.js';

/**
 * @file Regler der Symbologie eines Vektor-Layers (Zeichnungen, Feature-Layer,
 * lokale Dateien) für das Register "Symbology": Symbol je Geometrie,
 * Klassierung nach Attribut, Beschriftung, Legende. Beschrieben wie die
 * Regler der Raster (settings/activeLayerSettings.js); gesetzt wird über
 * den Hub.
 * @module features/symbologyItems
 */

const named = (names) => Object.entries(names).map(([value, label]) => ({ value, label: t(label) }));
const percent = (share) => `${Math.round(share * 100)} %`;
const px = (v) => `${formatNumber(v, { maximumFractionDigits: 1 })} px`;

/** Transparenz statt Deckkraft (0 % = deckend), wie überall in der App. */
const transparency = (param, label, value) => ({ param, type: 'slider', label, min: 0, max: 100, step: 5, value: Math.round((1 - value) * 100), text: percent(1 - value) });
/** Wert eines Reglers → Stil. */
export function styleFromControl(param, value) {
  if (['opacity', 'fillOpacity', 'strokeOpacity'].includes(param)) return { [param]: 1 - Number(value) / 100 };
  return { [param]: value };
}

/**
 * @param {object} hub featureHub.js
 * @param {Map<string, string>} scopes Layer-Id → 'selection', wenn nur die Auswahl symbolisiert wird
 * @param {Array<{value: string, label: string}>} ramps Farbverläufe
 */
export function vectorItems(hub, scopes, ramps) {
  const items = [];
  for (const layer of hub?.layers() || []) {
    if (!layer.visible || layer.kind === 'result') continue;
    const features = hub.shownOf(layer).filter((feature) => !feature.hidden);
    // Ein neuer leerer Layer lässt sich schon vor dem Zeichnen gestalten.
    if (!features.length && !layer.geometry) continue;
    const selected = new Set(hub.selectedIds(layer.id));
    const onlySelected = selected.size > 0 && scopes.get(layer.id) === 'selection';
    const shown = onlySelected ? features.filter((feature) => selected.has(feature.id)) : features;
    const kinds = new Set(shown.length ? shown.map((feature) => kindOf(feature.geometry)) : [layer.geometry]);
    const first = (kind) => shown.find((feature) => kindOf(feature.geometry) === kind);
    const classes = hub.classes(layer.id);
    const style = { ...DEFAULT_STYLE, ...layer.style };
    // Farben und Werte aus dem ersten Feature der Art (Zeichnungen haben je Form eine Farbe).
    const of = (kind) => {
      const feature = first(kind);
      if (!feature || (!onlySelected && layer.kind !== 'drawings')) return style;
      const resolved = resolveStyle({ ...layer.style, opacity: 1 }, onlySelected ? classes : [], feature);
      const own = feature.style?.opacity;
      return { ...resolved, opacity: onlySelected && own !== undefined ? own : style.opacity, ...(own !== undefined && own > 0 ? { fillOpacity: resolved.fillOpacity / own, strokeOpacity: resolved.strokeOpacity / own } : null) };
    };
    const controls = [];
    const add = (...list) => controls.push(...list);
    if (selected.size)
      add({
        param: '@scope',
        type: 'segmented',
        label: t('Apply to'),
        value: onlySelected ? 'selection' : 'layer',
        options: [
          { value: 'layer', label: t('Whole layer') },
          { value: 'selection', label: t('Selection ({count})', { count: formatNumber(selected.size) }) },
        ],
      });
    const fields = hub.fieldsOf(layer.id);
    const computed = Object.entries(VIRTUAL_FIELDS).filter(([id]) => (id === '@area' ? kinds.has('polygon') : id === '@length' ? kinds.has('line') || kinds.has('polygon') : true));
    const fieldOptions = (skip = []) => [...computed.filter(([id]) => !skip.includes(id)).map(([value, label]) => ({ value, label: t(label) })), ...fields.map((name) => ({ value: name, label: name }))];
    const classed = !onlySelected && style.mode !== 'single' && classes.length > 0;
    if (!onlySelected) {
      add({ param: 'mode', type: 'select', label: t('Symbology'), value: style.mode, options: named(MODES) });
      if (style.mode !== 'single') {
        add({ param: 'field', type: 'select', label: t('Field'), value: style.field, options: [{ value: '', label: t('Choose a field …') }, ...fieldOptions(style.mode === 'graduated' ? ['@name', '@coordinates'] : ['@coordinates'])] });
        if (style.mode === 'graduated')
          add(
            { param: 'ramp', type: 'select', label: t('Colour ramp'), value: style.ramp, options: ramps },
            { param: 'invert', type: 'check', label: t('Invert colour ramp'), value: style.invert },
            { param: 'method', type: 'select', label: t('Classification'), value: style.method, options: named(METHODS) },
            { param: 'classes', type: 'slider', label: t('Classes'), min: 2, max: 10, step: 1, value: style.classes, text: String(style.classes) },
          );
      }
    }
    const several = kinds.size > 1;
    // Wie bei der Füllung: zuerst die Art; ohne Umriss entfallen Farbe, Breite und Transparenz.
    const outline = (s, line) => [
      { param: 'strokeDash', type: 'select', label: line ? t('Line type') : t('Outline', { context: 'symbology' }), value: s.strokeDash, options: named(DASHES).filter((option) => !line || option.value !== 'none').map((option) => (option.value === 'none' ? { ...option, label: t('No outline') } : option)) },
      ...(!line && s.strokeDash === 'none' ? [] : strokeControls(s, line)),
    ];
    const strokeControls = (s, line) => [
      ...(line && classed ? [] : [{ param: 'strokeColor', type: 'color', label: line ? t('Line colour') : t('Outline colour'), value: s.strokeColor }]),
      { param: 'strokeWidth', type: 'slider', label: line ? t('Line width') : t('Outline width'), min: 0.5, max: 20, step: 0.5, value: s.strokeWidth, text: px(s.strokeWidth) },
      transparency('strokeOpacity', line ? t('Line transparency') : t('Outline transparency'), s.strokeOpacity),
    ];
    if (kinds.has('polygon')) {
      const s = of('polygon');
      add({ type: 'heading', label: t('Polygons') }, { param: 'fillPattern', type: 'select', label: t('Fill'), value: s.fillPattern, options: named(FILL_PATTERNS) });
      if (s.fillPattern !== 'none') {
        if (!classed) add({ param: 'fillColor', type: 'color', label: t('Fill colour'), value: s.fillColor });
        add(transparency('fillOpacity', t('Fill transparency'), s.fillOpacity));
      }
      add(...outline(s, false));
    }
    if (kinds.has('line')) {
      add({ type: 'heading', label: t('Lines') });
      // Mit Polygonen im selben Layer gelten deren Randeinstellungen auch für Linien.
      if (kinds.has('polygon')) add({ type: 'note', text: t('Lines use the colour, width and type of the outline above.') });
      else add(...outline(of('line'), true));
    }
    if (kinds.has('point')) {
      const s = of('point');
      add({ type: 'heading', label: t('Points') }, { param: 'pointShape', type: 'select', label: t('Symbol'), value: s.pointShape, options: named(POINT_SHAPES) });
      if (!classed) add({ param: 'pointColor', type: 'color', label: t('Colour'), value: s.pointColor });
      add(
        { param: 'pointSize', type: 'slider', label: t('Size'), min: 4, max: 60, step: 1, value: s.pointSize, text: px(s.pointSize) },
        { param: 'pointRotation', type: 'slider', label: t('Rotation'), min: -180, max: 180, step: 5, value: s.pointRotation, text: `${formatNumber(s.pointRotation)}°` },
        { param: 'pointOutlineColor', type: 'color', label: t('Outline colour'), value: s.pointOutlineColor },
        { param: 'pointOutlineWidth', type: 'slider', label: t('Outline width'), min: 0, max: 6, step: 0.5, value: s.pointOutlineWidth, text: px(s.pointOutlineWidth) },
      );
    }
    const s = of([...kinds][0]);
    if (several || !onlySelected) add({ type: 'heading', label: onlySelected ? t('Selected features') : t('Layer') });
    add(transparency('opacity', t('Transparency'), s.opacity));
    add({ type: 'heading', label: t('Labels') }, { param: 'label', type: 'check', label: t('Show labels'), value: s.label });
    if (s.label) {
      add(
        { param: 'labelField', type: 'select', label: t('Text'), value: s.labelField, options: fieldOptions() },
        { param: 'labelSize', type: 'slider', label: t('Font size'), min: 8, max: 40, step: 1, value: s.labelSize, text: px(s.labelSize) },
        { param: 'labelColor', type: 'color', label: t('Font colour'), value: s.labelColor },
        { param: 'labelBold', type: 'check', label: t('Bold'), value: s.labelBold },
        { param: 'labelHalo', type: 'check', label: t('Halo'), value: s.labelHalo },
      );
      if (s.labelHalo)
        add(
          { param: 'labelHaloColor', type: 'color', label: t('Halo colour'), value: s.labelHaloColor },
          { param: 'labelHaloWidth', type: 'slider', label: t('Halo width'), min: 1, max: 6, step: 0.5, value: s.labelHaloWidth, text: px(s.labelHaloWidth) },
        );
      add(
        { param: 'labelPlacement', type: 'select', label: t('Position'), value: s.labelPlacement, options: named(PLACEMENTS) },
        { param: 'labelOverlap', type: 'check', label: t('Also show overlapping labels'), value: s.labelOverlap },
      );
    }
    add({ param: '@reset', type: 'button', label: t('Reset symbology'), icon: 'restart_alt' });
    items.push({
      key: `vector:${layer.id}`,
      kind: 'vector',
      name: hub.nameOf(layer),
      group: layer.kind === 'import' ? t('Imported layers') : t('Temporary layers'),
      icon: kinds.has('polygon') ? 'pentagon' : kinds.has('line') ? 'timeline' : 'location_on',
      controls,
      legend: onlySelected ? [] : classes.map(({ label, color, count }) => ({ label, color, count: formatNumber(count) })),
    });
  }
  return items;
}
