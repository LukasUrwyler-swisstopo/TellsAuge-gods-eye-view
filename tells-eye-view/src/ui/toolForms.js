import { formatNumber, t } from '../i18n/index.js';
import { transparencyField } from '../gisTools/environment.js';

/**
 * @file Messen, Swipe, Höhenprofil und DSM-Differenz in der Beschreibung, die
 * auch die Werkzeuge in gisTools/ abgeben: So zeigt ToolFormPanel.vue alle
 * Werkzeuge mit demselben Formular (Beschreibung, Abschnitte, Erklärungen,
 * Meldung, Kennzahlen, Knöpfe, Liste). Die Werkzeuge selbst (geoprocessing/)
 * bleiben, wie sie sind; hier steht nur ihre Darstellung.
 * @module ui/toolForms
 */

const message = (text, kind = 'info') => (text ? { kind, text } : null);
const metres = (value) => `${formatNumber(Math.round(value))} m`;

/** Messen (geoprocessing/measureTool.js). */
export function measureForm(view) {
  if (!view?.open) return { open: false, icon: 'straighten', startLabel: t('Measure') };
  return {
    open: true,
    note: t('Measures a distance or an area on the map. Every value names its reference system.'),
    fields: [{ id: 'mode', type: 'segmented', label: t('What is measured'), value: view.mode, options: [{ value: 'line', label: t('Distance') }, { value: 'polygon', label: t('Area') }] }],
    message: message(view.note, view.kind),
    rows: view.rows.map(({ label, hint, value }) => ({ label, value, sub: hint })),
    actions: [
      { id: 'close', label: t('Close') },
      { id: 'restart', label: view.measuring ? t('Restart') : t('Measure again'), primary: true },
    ],
  };
}

/** Swipe (geoprocessing/swipeTool.js): je Seite die Layer und ein Einzelbild. */
export function swipeForm(view) {
  if (!view?.open) return { open: false, icon: 'compare', startLabel: 'Swipe' };
  const side = (id, heading) => [
    ...(view.live.length ? [{ id: `${id}Layers`, type: 'checks', heading, label: t('Layers'), options: view.live.map((layer) => ({ value: layer.id, label: layer.label, checked: layer[id] })) }] : []),
    { id, type: 'select', pick: true, ...(view.live.length ? {} : { heading }), label: t('Single image'), value: view[id], options: view.options.map((option) => ({ value: option.id, label: option.label })) },
  ];
  return {
    open: true,
    note: t('Compares two states: left and right of a dividing line in the map, each side with its own layers or a single image.'),
    fields: [...side('left', t('Left of the line')), ...side('right', t('Right of the line'))],
    message: message(view.loading ? t('Reading flight index …') : view.message),
    actions: [
      { id: 'close', label: t('Close') },
      { id: 'swap', label: t('Swap sides'), icon: 'swap_horiz' },
    ],
  };
}

/** Karte erstellen (print/mapLayout.js). `maps`: die erstellten Karten, je ein Register. */
export function mapLayoutForm(tool, active = null) {
  const view = tool?.dialog ?? null;
  const list = {
    title: t('Created maps'),
    empty: t('None yet: each map opens as a tab above the map.'),
    items: (tool?.maps ?? []).map((map) => ({
      id: map.id,
      title: map.label,
      subtitle: map.subtitle,
      hint: t('Show the tab'),
      click: 'show',
      active: active === map.id,
      buttons: [
        { id: 'edit', icon: 'edit', label: t('Change title, paper or scale; the map is taken again from the current view') },
        { id: 'remove', icon: 'delete', danger: true, label: t('Delete {name}', { name: map.label }) },
      ],
    })),
  };
  if (!view?.open) return { open: false, icon: 'map', startLabel: t('New map'), list };
  const busy = view.stage === 'busy';
  return {
    open: true,
    busy,
    note: t('The layout shows the current view from straight above, like a map: north up (in Switzerland LV95 grid north), with a coordinate frame. All layers that are switched on appear on the map and in the legend.'),
    fields: [
      { id: 'title', type: 'text', label: t('Title'), value: view.title, placeholder: t('Map') },
      { id: 'paper', type: 'segmented', label: t('Paper'), value: view.paper, options: ['A4', 'A3'].map((value) => ({ value, label: value })) },
      { id: 'orientation', type: 'segmented', label: t('Orientation'), value: view.orientation, options: [{ value: 'landscape', label: t('landscape') }, { value: 'portrait', label: t('portrait') }] },
      { id: 'scale', type: 'select', label: t('Scale'), value: view.scale, options: view.scales.map(({ id, label }) => ({ value: id, label })) },
    ],
    message: message(view.message, busy ? 'info' : 'error'),
    actions: [
      { id: 'close', label: t('Close'), disabled: busy },
      { id: 'create', label: busy ? t('Creating…') : view.editing ? t('Update map') : t('Create map'), primary: true, disabled: busy },
    ],
    list,
  };
}

/** Höhenprofil (geoprocessing/profileTool.js). `active`: das offene Register. */
export function profileForm(tool, active = null) {
  const view = tool?.dialog ?? null;
  const profiles = tool?.profiles ?? [];
  const list = {
    title: t('Open elevation profiles'),
    empty: t('None yet: they open as tabs above the map.'),
    items: profiles.map((profile) => ({
      id: profile.id,
      title: profile.name,
      subtitle: metres(profile.length),
      hint: t('Show the tab'),
      click: 'show',
      active: active === profile.id,
      off: !profile.lineVisible,
      toggle: { id: 'toggleLine', label: profile.lineVisible ? t('Hide the line on the map') : t('Show the line on the map') },
      buttons: [{ id: 'remove', icon: 'delete', danger: true, label: t('Delete the profile (closes its tab and removes its line)') }],
    })),
  };
  if (!view?.open) return { open: false, icon: 'show_chart', startLabel: t('New elevation profile'), list };
  const busy = view.stage === 'computing';
  const anyLine = view.draft || profiles.some((profile) => profile.lineVisible);
  const ready = view.stage === 'ready' || busy;
  const partial = (choice) => (choice.partial === null ? '' : ` · ${choice.partial ? t('part of the line (≈ {percent} %)', { percent: choice.partial }) : t('part of the line')}`);
  return {
    open: true,
    busy,
    progress: view.progress,
    note: t('Elevation profile along a line: heights of the terrain and of several height models in one figure, with key figures and export as PDF and CSV. It opens in its own tab.'),
    fields: [
      {
        id: 'line',
        type: 'info',
        label: t('Elevation line'),
        value: view.length ? `${metres(view.length)} · ${view.vertices} ${t('vertices')}${view.draft ? ` · ${t('draft')}` : ''}` : t('No line yet'),
        empty: !view.length,
        actions: [
          { id: 'draw', icon: 'draw', label: view.length ? t('Draw a new line') : t('Draw line'), primary: !view.length && !view.drawing, disabled: view.drawing, title: t('Click the vertices on the map; double-click or Enter finishes, Esc cancels, Backspace removes the last one.') },
          view.editing
            ? { id: 'finishEdit', icon: 'check', label: t('Finish editing'), primary: true }
            : { id: 'edit', icon: 'edit', label: t('Edit line'), disabled: !view.vertices || view.drawing, title: t('Move the vertices of the line with the mouse') },
          { id: 'clear', icon: 'delete', label: t('Remove lines'), danger: true, disabled: !anyLine, title: t('Removes the elevation lines from the map; the profile tabs stay open. Then draw a new line.') },
        ],
      },
      ...(ready
        ? [
            {
              id: 'sources',
              type: 'checks',
              label: t('Sources'),
              options: [
                ...(view.swiss ? [{ value: 'terrain', label: t('Terrain swissALTI3D (swisstopo profile service, LN02)'), checked: view.terrain }] : []),
                ...view.choices.map((choice) => ({ value: choice.id, label: `${choice.label}${partial(choice)}`, checked: choice.checked, hint: choice.partial === null ? '' : t('Covers only part of the line: its curve starts and ends where the raster has data.') })),
              ],
              hint: view.choices.length ? '' : t('No imported elevation raster and no DSM-Raster of the special flights along this line.'),
            },
          ]
        : []),
      { id: 'name', type: 'text', label: t('Name of the new profile'), value: view.name },
    ],
    message: message(view.message, view.messageKind),
    actions: [
      { id: 'close', label: t('Close') },
      ...(busy ? [{ id: 'cancel', label: t('Cancel') }] : []),
      { id: 'compute', label: t('Calculate'), primary: true, disabled: !view.canCompute || view.editing },
    ],
    list,
  };
}

/** DSM-Differenz (geoprocessing/dsmDiffTool.js). */
export function dsmDiffForm(tool) {
  const results = tool?.results ?? [];
  const list = {
    title: t('Temporary layers'),
    empty: t('None yet: each calculation adds one (also under Temporary layers in Data Layers).'),
    items: results.map((entry) => ({
      id: entry.id,
      title: entry.name,
      subtitle: entry.summary,
      hint: `${entry.summary} · ${t('Fly to the result')}`,
      click: 'zoom',
      active: Boolean(tool.resultId) && tool.resultId === entry.id,
      off: !entry.visible,
      toggle: { id: 'toggleResult', label: t('Show {name} on the map', { name: entry.name }) },
      buttons: [
        { id: 'export', icon: 'download', label: t('Export {name}', { name: entry.name }) },
        { id: 'remove', icon: 'delete', danger: true, label: t('Delete {name}', { name: entry.name }) },
      ],
      range: entry.visible ? { id: 'resultTransparency', label: t('Transparency'), value: entry.transparency, min: 0, max: 95, step: 5, output: `${entry.transparency} %` } : null,
    })),
  };
  if (!tool?.open) return { open: false, icon: 'difference', startLabel: t('New DSM difference'), list };
  const busy = tool.stage === 'busy';
  const assets = tool.assets.map((asset) => ({ value: asset.id, label: asset.label }));
  return {
    open: true,
    batch: true,
    busy,
    progress: tool.progress,
    note: t('Height change between two states: DSM-1 minus DSM-2, cell by cell. Positive = DSM-1 is higher, negative = lower. Offered are your own height rasters (any coordinate system) and the DSM-Rasters of all special flights in the map view.'),
    fields: [
      { id: 'aId', type: 'select', pick: true, label: t('DSM-1 (newer state)'), value: tool.aId, options: assets, hint: tool.loading ? t('Reading flight index …') : '' },
      { id: 'bId', type: 'select', pick: true, label: t('DSM-2 (older state)'), value: tool.bId, options: assets, warning: tool.aId && tool.aId === tool.bId ? t('Choose two different DSM-Rasters.') : '' },
      tool.clipping,
      { id: 'clip', type: 'check', label: t('Only the current map view (otherwise the whole overlap)'), value: tool.clip && !tool.clipping.value, disabled: Boolean(tool.clipping.value) },
      { id: 'resolution', type: 'select', label: t('Cell size'), value: tool.resolution, options: tool.resolutions.map(({ id, label, disabled }) => ({ value: id, label, disabled })), hint: tool.areaText, warning: busy ? '' : tool.limitHint },
      { id: 'name', type: 'text', label: t('Output name (temporary layer)'), value: tool.outputName },
      transparencyField(tool),
      ...tool.advanced,
    ],
    message: message(tool.message, tool.messageKind),
    rows: tool.stage === 'result' ? tool.summary : null,
    actions: [
      { id: 'close', label: t('Close') },
      ...(tool.stage === 'result' ? [{ id: 'export', label: t('Export'), icon: 'download' }] : []),
      ...(busy ? [{ id: 'cancel', label: t('Cancel') }] : []),
      { id: 'compute', label: t('Calculate'), primary: true, disabled: !tool.canCompute },
    ],
    list,
  };
}
