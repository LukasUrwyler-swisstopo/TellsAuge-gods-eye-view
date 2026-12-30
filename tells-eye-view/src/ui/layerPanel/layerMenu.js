import { t } from '../../i18n/index.js';

/**
 * @file Menü der rechten Maustaste im Contents Pane, wie in ArcGIS Pro. Je
 * nach Art des Eintrags stehen nur Befehle darin, die es dafür gibt.
 *
 * Ein Eintrag: `{id, label, icon, run, disabled?, checked?, items?}` (`items`:
 * Untermenü) oder `{separator: true}`.
 * @module ui/layerPanel/layerMenu
 */

const line = { separator: true };
/** Ohne Trennlinien am Rand oder hintereinander. */
export function tidy(items) {
  return items.filter(Boolean).filter((item, i, list) => !item.separator || (i > 0 && i < list.length - 1 && !list[i - 1].separator));
}

/**
 * @param {object} target `{layerId, subId, item, sub, heading, open}`; item und sub wie in LayerRows.vue
 * @param {object} context
 * @param {object|null} context.vector Angaben des Vektor-Layers (features/contentsController.js)
 * @param {boolean} context.editing der Layer ist in Bearbeitung
 * @param {Array} [context.rasterTools] Werkzeuge für das Raster `{id, label, icon}`
 * @param {boolean} [context.exportable] der Layer hat Daten zum Exportieren (Kartendienste nicht)
 * @param {object} context.run die Befehle
 */
export function layerMenu(target, { vector = null, editing = false, rasterTools = [], symbologyKey = null, exportable = false, run }) {
  const { sub, item, heading } = target;
  if (heading)
    return tidy([
      { id: 'toggle', label: target.open ? t('Collapse') : t('Expand'), icon: target.open ? 'unfold_less' : 'unfold_more', run: run.toggleGroup },
      target.active > 0 && { id: 'group-off', label: t('Turn off the layers of this group'), icon: 'layers_clear', run: run.groupOff },
      line,
      ...order(run, target),
    ]);
  const feature = sub && target.layerId === 'drawings';
  const symbology = symbologyKey && { id: 'symbology', label: t('Symbology'), icon: 'palette', run: run.symbology };
  const properties = { id: 'properties', label: t('Layer properties …'), icon: 'info', run: () => run.properties('general') };
  // Öffnet das Werkzeug Daten ▸ Exportieren mit diesem Layer (Vorgabe von Lukas, 2026-12-27).
  const exportData = { id: 'export', label: t('Export Data …'), icon: 'download', disabled: !exportable, run: run.export };
  const vectorItems = vector && !feature ? vectorPart(vector, editing, run) : [];
  // Eine einzelne Zeichnung ist kein Layer.
  const remove = { id: 'remove', label: feature ? t('Remove') : t('Remove layer'), icon: 'delete', run: run.remove };

  if (!sub)
    return tidy([
      { id: 'visible', label: item.toggle?.classes?.active ? t('Turn off') : t('Turn on'), icon: item.toggle?.classes?.active ? 'visibility_off' : 'visibility', disabled: Boolean(item.toggle?.ariaDisabled), run: run.toggle },
      { ...remove, disabled: Boolean(item.toggle?.ariaBusy) },
      line,
      ...vectorItems.slice(0, 2),
      line,
      item.zoomLabel && { id: 'zoom', label: t('Zoom to layer'), icon: 'zoom_in_map', run: run.zoom },
      line,
      ...vectorItems.slice(2),
      line,
      symbology,
      item.toggle?.classes?.active && !vector && { id: 'swipe', label: t('Compare with Swipe'), icon: 'compare', run: () => run.tool('swipe') },
      line,
      ...order(run, target),
      line,
      exportData,
      properties,
    ]);

  return tidy([
    (vector && !feature) || sub.copyable ? { id: 'copy', label: t('Copy'), icon: 'content_copy', run: run.copy } : null,
    remove,
    sub.renamable && { id: 'rename', label: t('Rename'), icon: 'edit', run: run.rename },
    line,
    feature && { id: 'select-feature', label: t('Select', { context: 'verb' }), icon: 'highlight_alt', disabled: !sub.visible, run: run.selectFeature },
    feature && { id: 'table', label: t('Attribute table'), icon: 'table', run: run.table },
    feature && vector?.editable && { id: 'edit', label: editing ? t('Finish editing') : t('Start Editing'), icon: 'edit_note', disabled: vector.locked || !sub.visible, run: run.edit },
    ...vectorItems.slice(0, 2),
    line,
    sub.zoomable && { id: 'zoom', label: t('Zoom to layer'), icon: 'zoom_in_map', run: run.zoom },
    line,
    ...vectorItems.slice(2),
    rasterTools.length > 0 && { id: 'raster-tools', label: t('DEM raster tools'), icon: 'landscape', items: rasterTools.map((tool) => ({ ...tool, run: () => run.rasterTool(tool.id) })) },
    line,
    symbology,
    line,
    sub.exportable && exportData,
    properties,
  ]);
}

const order = (run, target) =>
  target.movable
    ? [
        { id: 'up', label: t('Move up'), icon: 'arrow_upward', run: () => run.move(-1) },
        { id: 'down', label: t('Move down'), icon: 'arrow_downward', run: () => run.move(1) },
      ]
    : [];

/** Befehle der Vektor-Layer; die ersten zwei stehen vor "Auf Layer zoomen". */
function vectorPart(vector, editing, run) {
  const some = vector.selected > 0;
  const none = vector.shown === 0;
  return [
    { id: 'table', label: t('Attribute table'), icon: 'table', run: run.table },
    { id: 'chart', label: t('Create chart'), icon: 'bar_chart', disabled: none, run: run.chart },
    {
      id: 'selection',
      label: t('Selection', { context: 'tool group' }),
      icon: 'highlight_alt',
      items: tidy([
        { id: 'select-zoom', label: t('Zoom to selection'), icon: 'zoom_in_map', disabled: !some, run: run.zoomSelection },
        line,
        { id: 'select-clear', label: t('Clear selection'), icon: 'deselect', disabled: !some, run: () => run.select('clear') },
        { id: 'select-switch', label: t('Switch selection'), icon: 'swap_horiz', disabled: none, run: () => run.select('switch') },
        { id: 'select-all', label: t('Select all'), icon: 'select_all', disabled: none, run: () => run.select('all') },
        { id: 'select-by', label: t('Select by attributes …'), icon: 'filter_alt', disabled: none, run: () => run.tool('select-attributes') },
        line,
        { id: 'select-layer', label: t('Make layer from selected features'), icon: 'layers', disabled: !some, run: run.layerFromSelection },
        { id: 'select-only', label: t('Make this the only selectable layer'), icon: 'check', run: run.onlySelectable },
      ]),
    },
    vector.editable && { id: 'edit', label: editing ? t('Finish editing') : t('Start Editing'), icon: 'edit_note', disabled: vector.locked, run: run.edit },
    line,
    vector.kind !== 'result' && { id: 'label', label: t('Labels'), icon: 'title', checked: vector.label, run: run.label },
    vector.kind !== 'result' && { id: 'query', label: t('Definition query …'), icon: 'filter_alt', checked: Boolean(vector.query), run: () => run.properties('query') },
  ].filter(Boolean);
}
