import * as Cesium from 'cesium';
import { formatNumber, msg, t, tn } from '../i18n/index.js';
import { claimPointer, releasePointer } from '../data/inputOwnership.js';
import {
  GeometryError, allPoints, bboxOf, boxesWithin, cutHole, explodeGeometry, insertVertex, intersects, kindOf, localPlane, measureGeometry, mergeGeometries,
  midpointsOf, moveVertex, nearestOnSegment, partsOf, problemOf, removeVertex, reshapeGeometry, splitGeometry, distanceBetween, translate, verticesOf,
} from './geometry.js';
import { DRAWINGS_ID } from './featureHub.js';
import { typed } from './attributes.js';
import { screenLine, tracePath } from './overlay.js';
import { SELECTION_COLOR } from './painters.js';
import { DEFAULT_TOLERANCE, MIN_TOLERANCE } from './relate.js';
import { byAttribute, byLocation, fieldChoices } from './selection.js';
import { VIRTUAL_FIELDS } from './style.js';
import { parseCoordinates } from '../coordinates/coordinateInput.js';
import { inSwissPerimeter, wgs84ToLv95 } from '../data/lv95.js';

/**
 * @file Ribbon ▸ Selection und Edit Features: Features mit Rechteck oder Klick,
 * nach Lagebezug und nach Attribut selektieren; einen Vektor-Layer zum
 * Editieren wählen und seine Features erstellen, verschieben, umformen,
 * lochen, teilen, zusammenführen, löschen, mit Fangen und Rückgängig.
 *
 * Die Werkzeuge arbeiten in Bildschirm-Koordinaten der aktuellen Ansicht
 * (surface.js: Globus oder 2D-Karte) und ändern nur den Hub (featureHub.js).
 * Solange eines aktiv ist, gehört ihm der Zeiger (data/inputOwnership.js);
 * Klicks setzen Punkte, Ziehen mit der linken Taste verschiebt beim Skizzieren
 * weiter die Karte.
 * @module features/editController
 */

const OWNER = 'feature-edit';
const CLICK_PX = 5;
const GRAB_PX = 11;
const SNAP_PX = 12;
const HISTORY = 100;
/** So viele Felder zeigt "Start Editing"; die übrigen stehen in der Attributtabelle. */
const MAX_ATTRIBUTES = 40;
/** Grösste Lagetoleranz (m) der Selektion nach Lagebezug. */
const MAX_TOLERANCE = 1;
/** Grösste Kopie eines Linien-Ergebnisses zum Editieren. */
const MAX_COPY_FEATURES = 4000;
const MAX_COPY_POINTS = 200_000;
/** Mehr Stützpunkte zeigt der Vertex-Editor nicht auf einmal (die nächsten zuerst sichtbaren). */
const MAX_HANDLES = 3000;
/** Zeilen je Seite im Vertex Editor (Liste der Koordinaten). */
const VERTEX_PAGE = 100;
/** Koordinatensysteme des Vertex Editors: Achsen und Nachkommastellen (cm bzw. ~1 cm). */
const VERTEX_SYSTEMS = Object.freeze({
  lv95: { label: 'LV95 (EPSG:2056)', axes: [['east', 'E (m)'], ['north', 'N (m)']], digits: 2, of: ([lon, lat]) => wgs84ToLv95(lon, lat).slice(0, 2) },
  wgs84: { label: 'WGS 84 (EPSG:4326)', axes: [['lat', msg('Latitude (°)')], ['lon', msg('Longitude (°)')]], digits: 7, of: ([lon, lat]) => [lat, lon] },
});

export const CREATE_SHAPES = Object.freeze({ polygon: msg('Polygon'), rectangle: msg('Rectangle'), circle: msg('Circle'), line: msg('Line'), point: msg('Point') });
/** Feature-Klassen eines neuen Layers und die Formen, die "Draw" darin zeichnet. */
export const FEATURE_CLASSES = Object.freeze({ polygon: msg('Polygon'), line: msg('Line'), point: msg('Point') });
const CLASS_SHAPES = Object.freeze({ polygon: ['polygon', 'rectangle', 'circle'], line: ['line'], point: ['point'] });
const SKETCH_TOOLS = Object.freeze({ create: null, reshape: 'line', hole: 'polygon', split: 'line' });
export const EDIT_TOOLS = Object.freeze(['create', 'vertices', 'move', 'reshape', 'hole', 'split']);

const boxes = new WeakMap();
const boxOf = (geometry) => {
  if (!boxes.has(geometry)) boxes.set(geometry, bboxOf(geometry));
  return boxes.get(geometry);
};

/** Fehlertexte der Geometrie-Werkzeuge (geometry.js). */
function geometryMessage(error) {
  const words = {
    'no-overlap': t('The hole lies outside the polygon.'),
    empty: t('Nothing would remain of the feature.'),
    'no-split': t('The line does not cut through the feature: draw it from one side across to the other.'),
    'no-crossing': t('The line must cross the edge of the feature at least twice.'),
    mixed: t('Only features of the same kind can be merged (polygons, lines or points).'),
  };
  if (!(error instanceof GeometryError)) console.warn('[Features] geometry failed:', error);
  return words[error?.message] || t('That did not work with this geometry.');
}

/**
 * @param {object} options
 * @param {object} options.viewer
 * @param {object} options.hub featureHub.js
 * @param {object} options.overlay overlay.js
 * @param {(view: object) => void} options.publish
 * @param {(actions: object) => () => void} options.connect
 * @param {(layer: object) => void} [options.ensureVisible] den Layer im Contents Pane einschalten
 * @param {(box: number[]) => void} [options.zoomTo]
 */
export function initFeatureEditor({ viewer, hub, overlay, publish, connect, toast = () => {}, ensureVisible = () => {}, zoomTo = () => {}, documentRef = globalThis.document }) {
  let tool = null;
  let lease = null;
  let shape = 'polygon';
  let snapping = true;
  let session = null;
  /** Offene Frage "Edits speichern?": {next}, was danach folgt; sonst null. */
  let ending = null;
  /** Skizze: Punkte [Länge, Breite] und der Punkt unter dem Zeiger. */
  let sketch = [];
  let cursor = null;
  let snapped = null;
  let press = null;
  let rectangle = null;
  /** Laufendes Ziehen im Vertex- oder Verschiebe-Werkzeug. */
  let drag = null;
  let activeVertex = null;
  let message = null;
  let lastClick = { time: -Infinity, x: 0, y: 0 };
  let savedClick = null;
  let savedDouble = null;
  let destroyed = false;
  const forms = {
    location: { target: 'all', relation: 'intersects', source: '', distance: 10, tolerance: DEFAULT_TOLERANCE, mode: 'new', message: null },
    attributes: { layer: '', field: '', operator: '=', value: '', mode: 'new', message: null },
    create: { geometry: '', name: '' },
    vertex: { system: null, page: 0, shownFor: null, active: null },
  };
  /** Zählt mit, damit eine abgelehnte Eingabe wieder den gültigen Wert zeigt. */
  let vertexRevision = 0;

  const container = viewer.container;
  const layerOf = () => (session ? hub.get(session.layerId) : null);
  const features = () => (session ? hub.featuresOf(session.layerId) : []);
  const chosen = () => {
    const ids = new Set(session ? hub.selectedIds(session.layerId) : []);
    return features().filter((feature) => ids.has(feature.id));
  };
  /** Formen, die der editierte Layer aufnimmt (Zeichnungen und gemischte Dateien: alle). */
  const allowedShapes = () => CLASS_SHAPES[hub.geometryOf(session?.layerId)] ?? Object.keys(CREATE_SHAPES);
  const fitShape = () => {
    if (!allowedShapes().includes(shape)) shape = allowedShapes()[0];
  };
  const say = (kind, text) => {
    message = text ? { kind, text } : null;
  };

  // ── Meldung an die Ansichten ──
  // Register "Auswahl" und "Fangen" im Contents Pane schränken die Layer ein.
  const selectableLayers = () => hub.layers().filter((layer) => layer.visible && layer.selectable !== false);
  const snapLayers = () => hub.layers().filter((layer) => layer.visible && layer.snappable !== false);
  const layerOptions = (list) => list.map((layer) => ({ value: layer.id, label: hub.nameOf(layer) }));
  const modeField = (value) => ({
    id: 'mode',
    type: 'select',
    label: t('Selection type'),
    value,
    options: [
      { value: 'new', label: t('New selection') },
      { value: 'add', label: t('Add to the selection') },
      { value: 'remove', label: t('Remove from the selection') },
    ],
  });

  function locationPane() {
    const list = selectableLayers();
    const form = forms.location;
    const sources = [...(hub.selectionCount() ? [{ value: '@selection', label: t('Selected features ({count})', { count: hub.selectionCount() }) }] : []), ...layerOptions(list)];
    if (!sources.some((option) => option.value === form.source)) form.source = sources[0]?.value ?? '';
    const targets = [{ value: 'all', label: t('All visible vector layers') }, ...layerOptions(list)];
    if (!targets.some((option) => option.value === form.target)) form.target = 'all';
    return {
      open: true,
      note: t('Selects the features of a layer by their position relative to other features.'),
      fields: [
        { id: 'target', type: 'select', label: t('Select features from'), value: form.target, options: targets },
        {
          id: 'relation',
          type: 'select',
          label: t('Relationship'),
          value: form.relation,
          options: [
            { value: 'intersects', label: t('intersect') },
            { value: 'touches', label: t('touch (boundaries only)') },
            { value: 'within', label: t('lie within (boundary included)') },
            { value: 'contains', label: t('contain (boundary included)') },
            { value: 'distance', label: t('are within a distance of') },
          ],
        },
        form.relation === 'distance'
          ? { id: 'distance', type: 'number', label: t('Distance (m)'), value: form.distance, min: 0, step: 'any' }
          : { id: 'tolerance', type: 'number', label: t('Tolerance (m)'), value: form.tolerance, min: 0, max: MAX_TOLERANCE, step: 'any', hint: t('Up to this distance, a gap or an overlap counts as a shared boundary.') },
        { id: 'source', type: 'select', label: t('Compared with the features of'), value: form.source, options: sources, hint: sources.length ? '' : t('No vector layer is switched on: draw something or add a file.') },
        modeField(form.mode),
      ],
      message: form.message,
      actions: [{ id: 'run', label: t('Select', { context: 'verb' }), icon: 'highlight_alt', primary: true, disabled: !sources.length }],
    };
  }

  function attributePane() {
    const list = selectableLayers();
    const form = forms.attributes;
    if (!list.some((layer) => layer.id === form.layer)) form.layer = (session && list.some((layer) => layer.id === session.layerId) ? session.layerId : list[0]?.id) ?? '';
    const fields = [...Object.entries(VIRTUAL_FIELDS).filter(([id]) => id !== '@coordinates').map(([value, label]) => ({ value, label: t(label) })), ...hub.fieldsOf(form.layer).map((name) => ({ value: name, label: name }))];
    if (!fields.some((option) => option.value === form.field)) form.field = fields.at(-1)?.value ?? '';
    const ready = form.operator === 'empty' || Boolean(String(form.value).trim());
    const choices = form.layer && !['@area', '@length'].includes(form.field) ? fieldChoices(hub.shownOf(form.layer), form.field) : [];
    return {
      open: true,
      note: t('Selects the features whose attribute meets the condition.'),
      fields: [
        { id: 'layer', type: 'select', label: t('Vector layer'), value: form.layer, options: layerOptions(list), hint: list.length ? '' : t('No vector layer is switched on: draw something or add a file.') },
        { id: 'field', type: 'select', label: t('Field'), value: form.field, options: fields },
        {
          id: 'operator',
          type: 'select',
          label: t('Condition'),
          value: form.operator,
          options: [
            ['=', t('is equal to')], ['!=', t('is not equal to')], ['>', t('is greater than')], ['>=', t('is at least')], ['<', t('is less than')], ['<=', t('is at most')], ['contains', t('contains the text')], ['empty', t('is empty')],
          ].map(([value, label]) => ({ value, label })),
        },
        ...(form.operator === 'empty'
          ? []
          : [
              { id: 'value', type: 'text', label: t('Value'), value: form.value, submit: 'run' },
              ...(choices.length ? [{ id: 'choice', type: 'select', label: t('Existing values'), value: choices.includes(form.value) ? form.value : '', options: [{ value: '', label: t('Choose a value …') }, ...choices.map((value) => ({ value, label: value }))] }] : []),
            ]),
        modeField(form.mode),
      ],
      message: form.message ?? (list.length && !ready ? { kind: 'info', text: t('Enter a value to compare with, or choose an existing one.') } : null),
      actions: [{ id: 'run', label: t('Select', { context: 'verb' }), icon: 'filter_alt', primary: true, disabled: !list.length || !ready }],
    };
  }

  /** "Create new Feature": Feature-Klasse wählen, ein neuer leerer Layer entsteht. */
  function createPane() {
    const form = forms.create;
    return {
      open: true,
      note: t('Creates a new, empty layer for one kind of geometry. It can be edited right away: "Draw" in "Create/Edit Features" adds features to it.'),
      fields: [
        { id: 'geometry', type: 'segmented', label: t('Feature class'), value: form.geometry, options: Object.entries(FEATURE_CLASSES).map(([value, label]) => ({ value, label: t(label) })) },
        { id: 'name', type: 'text', label: t('Layer name'), value: form.name, placeholder: t('Optional'), submit: 'create' },
      ],
      message: form.geometry ? null : { kind: 'info', text: t('Choose what the layer will contain: polygons, lines or points.') },
      actions: [{ id: 'create', label: t('Create layer'), icon: 'add', primary: true, disabled: !form.geometry }],
    };
  }
  function createFeatureLayer() {
    const { geometry, name } = forms.create;
    if (!(geometry in FEATURE_CLASSES)) return;
    if (session) {
      endEdit(createFeatureLayer);
      return;
    }
    if (!startEdit(hub.createLayer({ name: name.trim(), geometry }).id, { fresh: true })) return;
    forms.create = { geometry: '', name: '' };
    say('ok', t('"{name}" is ready for editing: choose "Draw" in "Create/Edit Features" to add features.', { name: hub.nameOf(layerOf()) }));
  }

  /** Dropdown "Layer": die vorhandenen Layer des Contents Pane, die sich editieren lassen. */
  function editTargets() {
    const list = hub.layers();
    const of = (kind) => list.filter((layer) => layer.kind === kind).map((layer) => ({ value: layer.id, label: hub.nameOf(layer) }));
    const temporary = t('Temporary layers');
    return [
      { value: '', label: t('Choose a layer …') },
      ...of('feature').map((option) => ({ ...option, group: temporary })),
      ...of('drawings').map((option) => ({ ...option, label: `${option.label}`, group: temporary })),
      ...of('import').map((option) => ({ ...option, group: t('Imported layers') })),
      ...of('result').map((option) => ({ ...option, label: t('{name} (edit a copy)', { name: option.label }), group: t('Calculated layers') })),
    ];
  }

  const COMMON = Symbol('verschieden');
  const common = (list, read) => (list.every((entry) => read(entry) === read(list[0])) ? read(list[0]) : COMMON);
  const shown = (value) => (value === COMMON || value === undefined || value === null ? '' : String(value));

  function editPane() {
    const layer = layerOf();
    const fields = [{ id: 'layer', type: 'select', label: t('Layer to edit'), value: session?.layerId ?? '', options: editTargets() }];
    if (fields[0].options.length < 2) fields[0].hint = t('There is no layer to edit yet: "Create new Feature" makes one, or add a file with "Add Data".');
    if (!session || !layer)
      return { open: true, note: t('Choose an existing layer of the Contents pane to make it editable (or click the pencil in its row there). Changes apply to this session; save them with Export.'), fields, message };
    if (layer.kind === 'feature') fields.push({ id: 'layerName', type: 'text', label: t('Layer name'), value: layer.name, lazy: true });
    if (tool === 'create' && allowedShapes().length > 1)
      fields.push({ id: 'shape', type: 'segmented', label: t('Shape to draw'), value: shape, options: allowedShapes().map((value) => ({ value, label: t(CREATE_SHAPES[value]) })) });
    fields.push({ id: 'snapping', type: 'check', label: t('Snap to vertices and edges'), value: snapping });
    const list = chosen();
    const featureClass = FEATURE_CLASSES[hub.geometryOf(layer.id)];
    const rows = [...(featureClass ? [{ label: t('Feature class'), value: t(featureClass) }] : []), { label: t('Features in the layer'), value: formatNumber(features().length) }, { label: t('Selected'), value: formatNumber(list.length) }];
    if (list.length) {
      const measures = list.length <= 500 ? list.map((feature) => measureGeometry(feature.geometry)) : [];
      const area = measures.reduce((sum, m) => sum + m.area, 0);
      const length = measures.reduce((sum, m) => sum + m.length, 0);
      if (area) rows.push({ label: t('Area'), value: area >= 1e6 ? `${formatNumber(area / 1e6, { maximumFractionDigits: 3 })} km²` : `${formatNumber(area, { maximumFractionDigits: 1 })} m²` });
      if (length) rows.push({ label: area ? t('Perimeter') : t('Length'), value: `${formatNumber(length, { maximumFractionDigits: 1 })} m` });
      if (list.length === 1 && measures.length) rows.push({ label: t('Vertices'), value: formatNumber(measures[0].vertices) });
      const mixed = t('(different values)');
      const name = common(list, (feature) => feature.name || '');
      fields.push({ id: 'attr:@name', type: 'text', label: t('Name'), value: shown(name), placeholder: name === COMMON ? mixed : '', lazy: true });
      const names = hub.fieldsOf(layer.id);
      for (const key of names.slice(0, MAX_ATTRIBUTES)) {
        const value = common(list, (feature) => feature.properties?.[key] ?? '');
        fields.push({ id: `attr:${key}`, type: 'text', label: key, value: shown(value), placeholder: value === COMMON ? mixed : '', lazy: true });
      }
      if (names.length > MAX_ATTRIBUTES) fields.at(-1).hint = t('The first {shown} of {count} fields; all of them are in the attribute table.', { shown: MAX_ATTRIBUTES, count: names.length });
    }
    return {
      open: true,
      note: hint(),
      fields,
      rows,
      message,
      actions: [
        ...(list.some((feature) => /^Multi/.test(feature.geometry.type)) ? [{ id: 'explode', label: t('Split multipart'), icon: 'call_split', title: t('Every part of the selected features becomes a feature of its own') }] : []),
        { id: 'discard', label: t('Discard changes'), icon: 'restart_alt', disabled: !session.undo.length && !session.fresh },
        { id: 'save', label: t('Save and finish'), icon: 'check', primary: true },
      ],
    };
  }

  // ── Vertex Editor: Liste der Koordinaten ──
  const samePath = (a, b) => Boolean(a && b) && a.length === b.length && a.every((v, i) => v === b[i]);
  const vertexSystem = (list) => {
    if (forms.vertex.system) return forms.vertex.system;
    return list.length && inSwissPerimeter(...VERTEX_SYSTEMS.lv95.of(list[0].coord)) ? 'lv95' : 'wgs84';
  };
  function vertexPart(type, path) {
    if (type === 'Polygon') return path[0] ? t('Hole {number}', { number: path[0] }) : t('Outer ring');
    if (type === 'MultiPolygon') return `${t('Part {number}', { number: path[0] + 1 })} · ${path[1] ? t('Hole {number}', { number: path[1] }) : t('Outer ring')}`;
    return type === 'MultiLineString' ? t('Part {number}', { number: path[0] + 1 }) : '';
  }
  function vertexEditor() {
    const feature = session && editTarget();
    if (!feature) return { hint: !session ? t('First create a layer with "Create new Feature" or choose one with "Start Editing"') : t('Click the feature whose vertices you want to edit.'), message };
    const form = forms.vertex;
    const list = verticesOf(feature.geometry);
    const pages = Math.max(1, Math.ceil(list.length / VERTEX_PAGE));
    if (form.shownFor !== feature.id) Object.assign(form, { shownFor: feature.id, page: 0, active: null });
    // Ein in der Karte gewählter Stützpunkt holt seine Seite nach vorn.
    const at = activeVertex ? list.findIndex((entry) => samePath(entry.path, activeVertex)) : -1;
    if (at >= 0 && form.active !== activeVertex) form.page = Math.floor(at / VERTEX_PAGE);
    form.active = activeVertex;
    form.page = Math.min(form.page, pages - 1);
    const id = vertexSystem(list);
    const system = VERTEX_SYSTEMS[id];
    const kind = kindOf(feature.geometry);
    const first = form.page * VERTEX_PAGE;
    return {
      hint: t('Type new coordinates and confirm with Enter. The number shows the vertex on the map.'),
      revision: vertexRevision,
      system: id,
      systems: Object.entries(VERTEX_SYSTEMS).map(([value, entry]) => ({ value, label: entry.label })),
      axes: system.axes.map(([axis, label]) => ({ id: axis, label: t(label) })),
      page: form.page,
      pages,
      rows: list.slice(first, first + VERTEX_PAGE).map(({ path, coord }, i) => {
        const index = first + i;
        const before = list[index - 1];
        const next = list[index + 1];
        const starts = !before || !samePath(before.path.slice(0, -1), path.slice(0, -1));
        const ends = !next || !samePath(next.path.slice(0, -1), path.slice(0, -1));
        return {
          index,
          number: (path.at(-1) ?? 0) + 1,
          heading: starts || !i ? vertexPart(feature.geometry.type, path) : '',
          values: system.of(coord).map((value) => value.toFixed(system.digits)),
          active: index === at,
          canInsert: kind === 'polygon' || (kind === 'line' && !ends),
          canDelete: feature.geometry.type !== 'Point',
        };
      }),
      message,
    };
  }
  /** Eine geänderte Geometrie aus der Liste übernehmen; der Stützpunkt bleibt gewählt. */
  function commitVertex(feature, geometry, path) {
    if (!accept(geometry)) return;
    commit(replaceIn(features(), new Map([[feature.id, [{ ...feature, geometry }]]])));
    activeVertex = path;
  }
  const vertexAt = (index) => {
    const feature = session && editTarget();
    const vertex = feature && verticesOf(feature.geometry)[index];
    return vertex ? { feature, ...vertex } : null;
  };
  function setVertexCoordinate(index, axis, text) {
    const vertex = vertexAt(index);
    if (!vertex) return;
    const id = vertexSystem(verticesOf(vertex.feature.geometry));
    const system = VERTEX_SYSTEMS[id];
    const exact = system.of(vertex.coord);
    // Unverändert (nur gerundet gezeigt): die Lage nicht auf die Anzeige runden.
    if (String(text).trim() === exact[axis].toFixed(system.digits)) return;
    const values = Object.fromEntries(system.axes.map(([name], i) => [name, i === axis ? text : exact[i].toFixed(10)]));
    const parsed = parseCoordinates(id, values);
    vertexRevision += 1;
    if (!parsed.ok) say('warn', t(parsed.message, parsed.params));
    else commitVertex(vertex.feature, moveVertex(vertex.feature.geometry, vertex.path, [parsed.lon, parsed.lat]), vertex.path);
    present();
  }
  function activateVertex(index) {
    const vertex = vertexAt(index);
    if (!vertex) return;
    if (tool !== 'vertices') setTool('vertices');
    activeVertex = vertex.path;
    present();
  }
  function insertVertexAfter(index) {
    const vertex = vertexAt(index);
    if (!vertex) return;
    const path = [...vertex.path.slice(0, -1), vertex.path.at(-1) + 1];
    const middle = midpointsOf(vertex.feature.geometry).find((entry) => samePath(entry.path, path));
    if (!middle) return;
    commitVertex(vertex.feature, insertVertex(vertex.feature.geometry, path, middle.coord), path);
    present();
  }
  function openVertexEditor() {
    if (!session) return;
    if (!chosen().length && features().length === 1) hub.select([[session.layerId, features()[0].id]]);
    if (tool !== 'vertices') setTool('vertices');
  }

  function hint() {
    const count = chosen().length;
    if (tool === 'select') return t('Drag a rectangle or click a feature. Shift adds, Ctrl removes; Esc ends.');
    if (tool === 'create') {
      if (shape === 'point') return t('Click where the point goes.');
      if (shape === 'rectangle') return sketch.length ? t('Click the opposite corner.') : t('Click the first corner.');
      if (shape === 'circle') return sketch.length ? t('Click a point on the circle.') : t('Click the centre.');
      return sketch.length ? t('Click the next vertex; double-click or Enter finishes, Backspace removes the last one, Esc cancels.') : t('Click the first vertex.');
    }
    if (tool === 'vertices')
      return count === 1
        ? t('Drag a vertex to move it, a small point on an edge to add one. Alt+click or Delete removes a vertex.')
        : t('Click the feature whose vertices you want to edit.');
    if (tool === 'move') return count ? t('Drag the selected features to their new position.') : t('Drag a feature to its new position.');
    if (tool === 'reshape') return t('Draw a line that crosses the edge of the feature twice; double-click finishes. The larger part remains.');
    if (tool === 'hole') return t('Draw the hole inside the polygon; double-click finishes.');
    if (tool === 'split') return t('Draw a line across the feature; double-click finishes.');
    return session ? t('The layer is editable: add features with "Draw", or select one and choose a tool in "Create/Edit Features".') : '';
  }

  function present() {
    if (destroyed) return;
    const inSession = chosen();
    publish({
      tool,
      shape,
      hint: tool ? hint() : '',
      message,
      sketching: tool in SKETCH_TOOLS && (tool !== 'create' || shape === 'polygon' || shape === 'line'),
      points: sketch.length,
      session: session && {
        layerId: session.layerId,
        name: hub.nameOf(layerOf()),
        canUndo: session.undo.length > 0,
        canRedo: session.redo.length > 0,
        selected: inSession.length,
        mergeable: inSession.length > 1 && new Set(inSession.map((feature) => kindOf(feature.geometry))).size === 1,
        shapeable: features().some((feature) => kindOf(feature.geometry) !== 'point'),
        polygons: features().some((feature) => kindOf(feature.geometry) === 'polygon'),
        count: features().length,
      },
      // Frage beim Beenden (EditEndDialog.vue).
      ending: ending && session ? { name: hub.nameOf(layerOf()), fresh: session.fresh } : null,
      // Layer mit Stift im Contents Pane (RowSublayers.vue).
      editable: hub.layers().filter((layer) => !layer.locked).map((layer) => layer.id),
      snapping,
      selected: hub.selectionCount(),
      selectable: selectableLayers().length > 0,
      // Vektor- und Tabellen-Layer im Contents Pane: ohne sie sind die Attribut-Werkzeuge aus.
      layerCount: hub.layers().length,
      vertexEditor: vertexEditor(),
      panes: { 'create-feature': createPane(), 'start-edit': editPane(), 'select-location': locationPane(), 'select-attributes': attributePane() },
    });
    overlay.refresh();
  }

  // ── Editieren: Beginn, Ende, Verlauf ──
  function startEdit(id, { fresh = false } = {}) {
    if (!id) {
      if (session) finishEdit(true);
      return false;
    }
    if (session?.layerId === id) return true;
    if (session) finishEdit(true);
    say(null);
    let layer = hub.get(id);
    if (layer?.locked) {
      say('warn', t('"{name}" is not editable: allow it in the Editing tab of the Contents pane.', { name: hub.nameOf(layer) }));
      present();
      return false;
    }
    let sourceId = null;
    if (layer?.kind === 'result') {
      const list = hub.featuresOf(layer);
      const points = list.reduce((sum, feature) => sum + allPoints(feature.geometry).length, 0);
      if (list.length > MAX_COPY_FEATURES || points > MAX_COPY_POINTS) {
        say('warn', t('This result is too large to edit ({count} lines). Calculate the contour lines for a smaller polygon or a larger interval.', { count: formatNumber(list.length) }));
        present();
        return false;
      }
      sourceId = layer.id;
      layer = hub.createLayer({ name: t('{name} (edited)', { name: layer.name }), features: list, sourceId, style: { strokeWidth: 2 } });
      hub.setResultVisible(sourceId, false);
      fresh = true;
    }
    if (!layer?.editable) return false;
    ensureVisible(layer);
    session = { layerId: layer.id, before: hub.snapshot(layer.id), wasAdopted: layer.adopted, undo: [], redo: [], fresh, sourceId };
    fitShape();
    present();
    return true;
  }

  function finishEdit(keep) {
    if (!session) return;
    const { layerId, before, wasAdopted, fresh, sourceId, undo } = session;
    if (EDIT_TOOLS.includes(tool)) setTool(null);
    session = null;
    ending = null;
    say(null);
    if (!keep) {
      if (fresh) {
        hub.removeLayer(layerId);
        if (sourceId) hub.setResultVisible(sourceId, true);
      } else if (undo.length) {
        hub.restore(layerId, before);
        if (!wasAdopted) hub.release(layerId);
      }
      toast(t('Changes discarded.'));
    }
    present();
  }

  /**
   * Von Hand beendet (Start Editing abgewählt, anderer Layer): Mit Änderungen
   * zuerst fragen, ob sie bleiben (EditEndDialog.vue). `next` folgt nach dem Ende.
   */
  function endEdit(next = null) {
    if (session?.undo.length) {
      cancelSketch();
      ending = { next };
      present();
      return;
    }
    finishEdit(true);
    next?.();
  }
  /** Antwort auf die Frage: 'save', 'discard' oder weiter editieren. */
  function answerEnd(choice) {
    if (!ending) return;
    const { next } = ending;
    ending = null;
    if (!session || !['save', 'discard'].includes(choice)) {
      present();
      return;
    }
    const name = hub.nameOf(layerOf());
    finishEdit(choice === 'save');
    if (choice === 'save') toast(t('Changes in "{name}" saved.', { name }));
    next?.();
  }
  /** Einen Layer zum Editieren wählen; ein anderer in Bearbeitung wird zuerst beendet. */
  const chooseEdit = (id) => (session && session.layerId !== id ? endEdit(id ? () => startEdit(id) : null) : startEdit(id));

  /** Eine Änderung ausführen und im Verlauf merken. */
  function commit(next, select = null, change = {}) {
    const layerId = session.layerId;
    session.undo.push({ before: hub.snapshot(layerId), selected: hub.selectedIds(layerId) });
    if (session.undo.length > HISTORY) session.undo.shift();
    session.redo = [];
    applyList(() => hub.replaceFeatures(layerId, next, change), select);
  }
  function applyList(write, select) {
    const layerId = session.layerId;
    hub.together(() => {
      write();
      if (select) hub.select(select.map((id) => [layerId, id]));
    });
    activeVertex = null;
    present();
  }
  function step(from, to) {
    if (!session?.[from].length) return;
    cancelSketch();
    const entry = session[from].pop();
    const { layerId } = session;
    session[to].push({ before: hub.snapshot(layerId), selected: hub.selectedIds(layerId) });
    say(null);
    applyList(() => hub.restore(layerId, entry.before), entry.selected);
  }

  const replaceIn = (list, changes) => list.flatMap((feature) => (changes.has(feature.id) ? changes.get(feature.id) : [feature]));

  /** Hinweis zu einer Geometrie, die nach OGC ungültig ist; false = nicht übernehmen. */
  function accept(geometry) {
    const problem = problemOf(geometry);
    if (problem === 'empty') {
      say('warn', t('The shape has no extent: set the points further apart.'));
      return false;
    }
    say(problem ? 'warn' : null, problem ? t('The polygon crosses itself: areas and overlays can be wrong. Move the vertices apart or undo.') : '');
    return true;
  }

  function addFeature(geometry) {
    if (!accept(geometry)) return present();
    const id = hub.newFeatureId();
    commit([...features(), { id, name: '', geometry, properties: {} }], [id]);
    if (!hub.shownOf(session.layerId).some((feature) => feature.id === id)) toast(t('The new feature does not meet the definition query of the layer and stays hidden until it does.'));
  }

  // ── Skizze ──
  function cancelSketch() {
    sketch = [];
    cursor = null;
    snapped = null;
  }

  const closed = (points) => [...points, [...points[0]]];
  function circleRing(centre, edge) {
    const plane = localPlane(centre);
    const [x, y] = plane.forward(edge);
    const r = Math.hypot(x, y);
    return Array.from({ length: 72 }, (_, i) => plane.inverse([r * Math.cos((i * Math.PI) / 36), r * Math.sin((i * Math.PI) / 36)]));
  }
  /** Ecken des Rechtecks aus zwei gegenüberliegenden Bildpunkten (parallel zum Bildschirm). */
  function rectangleRing(a, b) {
    const surface = overlay.surface();
    const p = surface.toScreen(a);
    const q = surface.toScreen(b);
    if (!p || !q) return null;
    const corners = [a, surface.toLonLat({ x: q.x, y: p.y }), b, surface.toLonLat({ x: p.x, y: q.y })];
    return corners.every(Boolean) ? corners : null;
  }

  function sketchClick(point) {
    if (tool === 'create' && shape === 'point') return addFeature({ type: 'Point', coordinates: point });
    if (tool === 'create' && (shape === 'rectangle' || shape === 'circle') && sketch.length) {
      const ring = shape === 'circle' ? circleRing(sketch[0], point) : rectangleRing(sketch[0], point);
      cancelSketch();
      if (ring) return addFeature({ type: 'Polygon', coordinates: [closed(ring)] });
      return present();
    }
    const last = sketch.at(-1);
    if (last && last[0] === point[0] && last[1] === point[1]) return undefined;
    sketch = [...sketch, point];
    say(null);
    return present();
  }

  /** Welche Features ein Schnitt trifft: die selektierten, sonst alle darunter. */
  function targetsFor(geometry, kinds) {
    const usable = (list) => list.filter((feature) => kinds.includes(kindOf(feature.geometry)));
    const selected = usable(chosen());
    return (selected.length ? selected : usable(hub.shownOf(session.layerId))).filter((feature) => !feature.hidden && intersects(feature.geometry, geometry));
  }

  function finishSketch() {
    if (!session || !(tool in SKETCH_TOOLS)) return;
    const wantsPolygon = tool === 'hole' || (tool === 'create' && shape === 'polygon');
    const needed = wantsPolygon ? 3 : 2;
    if (tool === 'create' && !['polygon', 'line'].includes(shape)) return;
    if (sketch.length < needed) {
      say('info', tn(needed - sketch.length, 'Click {count} more point.', 'Click {count} more points.'));
      return present();
    }
    const points = sketch;
    if (tool === 'create') {
      cancelSketch();
      return addFeature(shape === 'polygon' ? { type: 'Polygon', coordinates: [closed(points)] } : { type: 'LineString', coordinates: points });
    }
    const drawn = wantsPolygon ? { type: 'Polygon', coordinates: [closed(points)] } : { type: 'LineString', coordinates: points };
    const targets = targetsFor(drawn, tool === 'hole' ? ['polygon'] : ['polygon', 'line']);
    cancelSketch();
    if (!targets.length) {
      say('warn', chosen().length ? t('The sketch does not touch the selected feature.') : t('The sketch does not touch a feature of this layer.'));
      return present();
    }
    const changes = new Map();
    const select = [];
    let failure = null;
    for (const feature of targets) {
      try {
        if (tool === 'split') {
          const parts = splitGeometry(feature.geometry, points).map((geometry, i) => ({ ...feature, geometry, id: i ? hub.newFeatureId() : feature.id }));
          changes.set(feature.id, parts);
          select.push(...parts.map((part) => part.id));
        } else {
          const geometry = tool === 'hole' ? cutHole(feature.geometry, points) : reshapeGeometry(feature.geometry, points);
          changes.set(feature.id, [{ ...feature, geometry }]);
          select.push(feature.id);
          // Ohne Selektion formt Reshape nur ein Feature um, nicht auch die Nachbarn.
          if (tool === 'reshape' && !chosen().length) break;
        }
      } catch (error) {
        failure ||= error;
      }
    }
    if (!changes.size) {
      say('warn', geometryMessage(failure));
      return present();
    }
    say(null);
    return commit(replaceIn(features(), changes), select);
  }

  // ── Treffer und Fangen ──
  /** Meter je `px` Bildpunkte an einer Stelle. */
  function tolerance(at, lonLat, px) {
    const other = overlay.surface().toLonLat({ x: at.x + px, y: at.y });
    if (!other) return 0;
    const [x, y] = localPlane(lonLat).forward(other);
    return Math.hypot(x, y);
  }

  /** Oberstes sichtbares Feature unter dem Zeiger: [Layer-Id, Feature], oder null. */
  function hitAt(at, layerId = null) {
    const lonLat = overlay.surface().toLonLat(at);
    if (!lonLat) return null;
    const metres = tolerance(at, lonLat, 8);
    const point = { type: 'Point', coordinates: lonLat };
    const near = [lonLat[0], lonLat[1], lonLat[0], lonLat[1]];
    const rank = { point: 0, line: 1, polygon: 2 };
    let best = null;
    const list = hub.layers().filter((layer) => layer.visible && (layerId ? layer.id === layerId : layer.selectable !== false || layer.id === session?.layerId));
    // Beim Editieren kommt der bearbeitete Layer zuerst.
    list.sort((a, b) => Number(b.id === session?.layerId) - Number(a.id === session?.layerId));
    list.forEach((layer, order) => {
      for (const feature of [...hub.shownOf(layer)].reverse()) {
        const box = boxOf(feature.geometry);
        if (feature.hidden || !box || !boxesWithin(near, box, metres * 2)) continue;
        const distance = distanceBetween(point, feature.geometry);
        if (distance > metres) continue;
        const score = rank[kindOf(feature.geometry)] * 100 + order + distance / (metres || 1) / 10;
        if (!best || score < best.score) best = { score, layerId: layer.id, feature };
      }
    });
    return best;
  }

  /** Den Punkt auf den nächsten Stützpunkt, sonst auf die nächste Kante fangen. */
  function snap(at, lonLat, { skip = null } = {}) {
    snapped = null;
    if (!snapping || !lonLat) return lonLat;
    const metres = tolerance(at, lonLat, SNAP_PX);
    if (!metres) return lonLat;
    const plane = localPlane(lonLat);
    const here = [lonLat[0], lonLat[1], lonLat[0], lonLat[1]];
    let vertex = null;
    let edge = null;
    const visit = (geometry) => {
      const { points, lines, polygons } = partsOf(geometry);
      for (const p of points) {
        const [x, y] = plane.forward(p);
        const d = Math.hypot(x, y);
        if (d <= metres && (!vertex || d < vertex.d)) vertex = { d, point: p };
      }
      for (const line of [...lines, ...polygons.flat()]) {
        let before = null;
        for (const p of line) {
          const xy = plane.forward(p);
          const d = Math.hypot(xy[0], xy[1]);
          if (d <= metres && (!vertex || d < vertex.d)) vertex = { d, point: p };
          if (before) {
            const near = nearestOnSegment([0, 0], before, xy);
            if (near.distance <= metres && (!edge || near.distance < edge.d)) edge = { d: near.distance, point: plane.inverse(near.point) };
          }
          before = xy;
        }
      }
    };
    for (const layer of snapLayers())
      for (const feature of hub.shownOf(layer)) {
        if (feature.hidden || `${layer.id}|${feature.id}` === skip) continue;
        const box = boxOf(feature.geometry);
        if (box && boxesWithin(here, box, metres)) visit(feature.geometry);
      }
    // Auch auf den Anfang der eigenen Skizze.
    if (sketch.length > 2) visit({ type: 'Point', coordinates: sketch[0] });
    const hit = vertex || edge;
    if (!hit) return lonLat;
    snapped = { point: hit.point, kind: vertex ? 'vertex' : 'edge' };
    return [hit.point[0], hit.point[1]];
  }

  const editTarget = () => {
    const list = chosen();
    return list.length === 1 ? list[0] : null;
  };

  /** Griff (Stützpunkt vor Kantenmitte) unter dem Zeiger. */
  function handleAt(at, feature) {
    const surface = overlay.surface();
    const nearest = (list) => {
      let best = null;
      for (const entry of list) {
        const p = surface.toScreen(entry.coord);
        const d = p ? Math.hypot(p.x - at.x, p.y - at.y) : Infinity;
        if (d <= GRAB_PX && (!best || d < best.d)) best = { d, ...entry };
      }
      return best;
    };
    const vertex = nearest(verticesOf(feature.geometry));
    if (vertex) return { ...vertex, isNew: false };
    const middle = nearest(midpointsOf(feature.geometry));
    return middle ? { ...middle, isNew: true } : null;
  }

  function deleteVertex(feature, path) {
    const geometry = removeVertex(feature.geometry, path);
    if (!geometry) {
      say('warn', t('This feature has too few vertices to remove one; use Delete for the whole feature.'));
      return present();
    }
    if (!accept(geometry)) return present();
    return commit(replaceIn(features(), new Map([[feature.id, [{ ...feature, geometry }]]])));
  }

  // ── Zeiger ──
  const at = (event) => {
    const box = container.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const onMap = (event) => {
    const { element } = overlay.surface();
    return event.target === element || element.contains?.(event.target);
  };
  const swallow = (event) => {
    event.preventDefault();
    event.stopPropagation();
  };

  function onDown(event) {
    if (!tool || event.button !== 0 || !onMap(event)) return;
    // Ein Textfeld gibt die Tastatur ab (Enter, Esc, Delete gelten der Karte).
    if (documentRef.activeElement !== documentRef.body) documentRef.activeElement?.blur?.();
    const point = at(event);
    press = { ...point, consumed: false, shift: event.shiftKey, ctrl: event.ctrlKey || event.metaKey, alt: event.altKey };
    if (tool === 'select') press.consumed = true;
    else if (tool === 'vertices') {
      const feature = editTarget();
      const handle = feature && handleAt(point, feature);
      if (handle) {
        press.consumed = true;
        press.handle = handle;
        press.feature = feature;
      }
    } else if (tool === 'move') {
      const hit = hitAt(point, session.layerId);
      if (hit) {
        if (!hub.isSelected(session.layerId, hit.feature.id)) hub.select([[session.layerId, hit.feature.id]]);
        press.consumed = true;
        press.origin = overlay.surface().toLonLat(point);
      }
    }
    if (press.consumed) {
      swallow(event);
      globalThis.addEventListener('pointermove', onDragMove, true);
      globalThis.addEventListener('pointerup', onDragEnd, true);
      globalThis.addEventListener('pointercancel', onDragEnd, true);
    }
  }

  function onDragMove(event) {
    if (!press?.consumed) return;
    swallow(event);
    const point = at(event);
    if (!press.moved && Math.hypot(point.x - press.x, point.y - press.y) <= CLICK_PX) return;
    press.moved = true;
    if (tool === 'select') rectangle = [press.x, press.y, point.x, point.y];
    else {
      const raw = overlay.surface().toLonLat(point);
      if (!raw) return;
      if (tool === 'vertices' && press.handle) {
        const to = snap(point, raw, { skip: `${session.layerId}|${press.feature.id}` });
        const { path, isNew } = press.handle;
        drag = { geometries: new Map([[press.feature.id, isNew ? insertVertex(press.feature.geometry, path, to) : moveVertex(press.feature.geometry, path, to)]]) };
        activeVertex = path;
      } else if (tool === 'move' && press.origin) {
        const dLon = raw[0] - press.origin[0];
        const dLat = raw[1] - press.origin[1];
        drag = { geometries: new Map(chosen().map((feature) => [feature.id, translate(feature.geometry, dLon, dLat)])) };
      }
    }
    overlay.refresh();
  }

  function onDragEnd(event) {
    globalThis.removeEventListener('pointermove', onDragMove, true);
    globalThis.removeEventListener('pointerup', onDragEnd, true);
    globalThis.removeEventListener('pointercancel', onDragEnd, true);
    const own = press;
    press = null;
    if (!own?.consumed || !tool) return;
    swallow(event);
    const cancelled = event.type === 'pointercancel';
    if (tool === 'select') {
      const box = rectangle;
      rectangle = null;
      if (!cancelled) {
        const mode = own.ctrl ? 'remove' : own.shift ? 'add' : 'new';
        if (own.moved && box) selectRectangle(box, mode);
        else {
          const hit = hitAt(own);
          hub.select(hit ? [[hit.layerId, hit.feature.id]] : [], own.ctrl ? 'remove' : own.shift ? 'toggle' : 'new');
        }
      }
      present();
      return;
    }
    const moved = drag;
    drag = null;
    snapped = null;
    if (cancelled) {
      present();
      return;
    }
    if (tool === 'vertices' && !own.moved) {
      if (own.handle.isNew) {
        commit(replaceIn(features(), new Map([[own.feature.id, [{ ...own.feature, geometry: insertVertex(own.feature.geometry, own.handle.path, own.handle.coord) }]]])));
        activeVertex = own.handle.path;
        present();
      } else if (own.alt) deleteVertex(own.feature, own.handle.path);
      else {
        activeVertex = own.handle.path;
        present();
      }
      return;
    }
    if (!moved) {
      present();
      return;
    }
    const keepVertex = activeVertex;
    if ([...moved.geometries.values()].every(accept)) {
      const byId = new Map(features().map((feature) => [feature.id, feature]));
      commit(replaceIn(features(), new Map([...moved.geometries].map(([id, geometry]) => [id, [{ ...byId.get(id), geometry }]]))));
      if (tool === 'vertices') activeVertex = keepVertex;
    }
    present();
  }

  let hoverFrame = 0;
  function onMove(event) {
    if (!tool || press?.consumed || !onMap(event)) return;
    if (!(tool in SKETCH_TOOLS) && tool !== 'vertices') return;
    const point = at(event);
    // Höchstens einmal je Bild: das Ablesen der Oberfläche ist teuer.
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      if (destroyed || !tool) return;
      if (tool === 'vertices') {
        const feature = editTarget();
        container.style.setProperty('--feature-cursor', feature && handleAt(point, feature) ? 'grab' : 'default');
        return;
      }
      const raw = overlay.surface().toLonLat(point);
      cursor = raw && snap(point, raw);
      overlay.refresh();
    });
  }

  function onUp(event) {
    if (!tool || event.button !== 0 || !press || press.consumed) return;
    const own = press;
    press = null;
    const point = at(event);
    // Mit gedrückter Taste bewegt: die Karte wurde verschoben.
    if (Math.hypot(point.x - own.x, point.y - own.y) > CLICK_PX || !onMap(event)) return;
    const now = performance.now();
    const doubled = now - lastClick.time < 380 && Math.hypot(point.x - lastClick.x, point.y - lastClick.y) <= CLICK_PX;
    lastClick = doubled ? { time: -Infinity, x: 0, y: 0 } : { time: now, ...point };
    if (tool === 'vertices') {
      const hit = hitAt(point, session.layerId);
      hub.select(hit ? [[session.layerId, hit.feature.id]] : []);
      activeVertex = null;
      present();
      return;
    }
    if (!(tool in SKETCH_TOOLS)) return;
    const freehand = SKETCH_TOOLS[tool] || shape === 'polygon' || shape === 'line';
    if (doubled && freehand) {
      finishSketch();
      return;
    }
    const raw = overlay.surface().toLonLat(point);
    if (!raw) return;
    const to = snap(point, raw);
    // Klick auf den Anfang schliesst das Polygon.
    const wantsRing = tool === 'hole' || shape === 'polygon';
    if (wantsRing && freehand && sketch.length > 2 && to[0] === sketch[0][0] && to[1] === sketch[0][1]) {
      finishSketch();
      return;
    }
    sketchClick(to);
  }

  function selectRectangle([x0, y0, x1, y1], mode) {
    const surface = overlay.surface();
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const ring = [];
    // Kanten unterteilen: in der schrägen Ansicht ist das Rechteck am Boden keines.
    corners.forEach(([x, y], i) => {
      const [nx, ny] = corners[(i + 1) % 4];
      for (let k = 0; k < 6; k += 1) {
        const p = surface.toLonLat({ x: x + ((nx - x) * k) / 6, y: y + ((ny - y) * k) / 6 });
        if (p) ring.push(p);
      }
    });
    if (ring.length < 3) return;
    const area = { type: 'Polygon', coordinates: [closed(ring)] };
    const box = bboxOf(area);
    const pairs = [];
    for (const layer of selectableLayers())
      for (const feature of hub.shownOf(layer)) {
        const own = boxOf(feature.geometry);
        if (!feature.hidden && own && boxesWithin(own, box, 0) && intersects(feature.geometry, area)) pairs.push([layer.id, feature.id]);
      }
    hub.select(pairs, mode);
  }

  // ── Tastatur ──
  function onKey(event) {
    // Die Frage "Edits speichern?" hat die Tastatur.
    if (ending) return;
    if (event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    const control = event.ctrlKey || event.metaKey;
    if (session && control && !event.altKey && ['z', 'y'].includes(event.key.toLowerCase())) {
      swallow(event);
      if (event.key.toLowerCase() === 'y' || event.shiftKey) step('redo', 'undo');
      else step('undo', 'redo');
      return;
    }
    if (!tool) {
      if (event.key === 'Delete' && session && chosen().length) {
        swallow(event);
        removeSelected();
      }
      return;
    }
    if (event.key === 'Escape') {
      swallow(event);
      event.stopImmediatePropagation();
      if (press || drag || rectangle) {
        press = null;
        drag = null;
        rectangle = null;
        present();
      } else if (sketch.length) {
        cancelSketch();
        present();
      } else setTool(null);
    } else if (event.key === 'Enter' && tool in SKETCH_TOOLS && !event.target?.closest?.('button, a')) {
      swallow(event);
      finishSketch();
    } else if (event.key === 'Backspace' && sketch.length) {
      swallow(event);
      sketch = sketch.slice(0, -1);
      present();
    } else if (event.key === 'Delete' || (event.key === 'Backspace' && tool === 'vertices' && activeVertex)) {
      const feature = editTarget();
      if (tool === 'vertices' && activeVertex && feature) {
        swallow(event);
        deleteVertex(feature, activeVertex);
      } else if (session && event.key === 'Delete' && chosen().length) {
        swallow(event);
        removeSelected();
      }
    }
  }

  // ── Werkzeug an und ab ──
  function setTool(next) {
    if (next && !lease) {
      lease = claimPointer(OWNER);
      if (!lease) {
        toast(t('Another tool is using the pointer: close it first.'));
        return;
      }
      container.addEventListener('pointerdown', onDown, true);
      container.addEventListener('pointermove', onMove, true);
      container.addEventListener('pointerup', onUp, true);
      // Cesiums eigener Klick (Objekt wählen, verfolgen) ruht so lange.
      const stock = viewer.screenSpaceEventHandler;
      savedClick = stock?.getInputAction(Cesium.ScreenSpaceEventType.LEFT_CLICK) || null;
      savedDouble = stock?.getInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK) || null;
      stock?.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_CLICK);
      stock?.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
      documentRef.body?.classList.add('gev-feature-tool');
    }
    cancelSketch();
    drag = null;
    rectangle = null;
    press = null;
    activeVertex = null;
    if (tool !== next) say(null);
    if (next && next !== tool) {
      tool = next;
      if (tool === 'create') fitShape();
      toast(hint());
    }
    tool = next;
    container.style.removeProperty('--feature-cursor');
    if (documentRef.body) {
      if (next) documentRef.body.dataset.featureTool = next;
      else delete documentRef.body.dataset.featureTool;
    }
    overlay.surface().setZoomOnDoubleClick(!next);
    if (!next && lease) {
      container.removeEventListener('pointerdown', onDown, true);
      container.removeEventListener('pointermove', onMove, true);
      container.removeEventListener('pointerup', onUp, true);
      const stock = viewer.screenSpaceEventHandler;
      if (savedClick) stock?.setInputAction(savedClick, Cesium.ScreenSpaceEventType.LEFT_CLICK);
      if (savedDouble) stock?.setInputAction(savedDouble, Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
      savedClick = null;
      savedDouble = null;
      documentRef.body?.classList.remove('gev-feature-tool');
      releasePointer(lease);
      lease = null;
    }
    present();
  }

  // ── Befehle ohne Zeiger ──
  function removeSelected() {
    if (!session) return;
    const ids = new Set(hub.selectedIds(session.layerId));
    if (!ids.size) return;
    say(null);
    commit(features().filter((feature) => !ids.has(feature.id)), []);
  }
  function duplicateSelected() {
    const list = chosen();
    if (!list.length) return;
    const surface = overlay.surface();
    // Leicht versetzt (12 px), damit die Kopie sichtbar ist.
    const anchor = allPoints(list[0].geometry)[0];
    const p = surface.toScreen(anchor);
    const q = p && surface.toLonLat({ x: p.x + 12, y: p.y + 12 });
    const [dLon, dLat] = q && Math.abs(q[0] - anchor[0]) < 1 ? [q[0] - anchor[0], q[1] - anchor[1]] : [0.0001, -0.0001];
    const copies = list.map((feature) => ({ ...feature, id: hub.newFeatureId(), geometry: translate(feature.geometry, dLon, dLat) }));
    say('ok', t('Copied: drag the copy to its place with "Move".'));
    commit([...features(), ...copies], copies.map((feature) => feature.id));
  }
  function mergeSelected() {
    const list = chosen();
    if (list.length < 2) return;
    try {
      const geometry = mergeGeometries(list.map((feature) => feature.geometry));
      // Attribute und Id vom ersten Feature, fehlende von den weiteren.
      const properties = Object.assign({}, ...[...list].reverse().map((feature) => feature.properties));
      const merged = { ...list[0], geometry, properties, name: list.find((feature) => feature.name)?.name || '' };
      const gone = new Set(list.slice(1).map((feature) => feature.id));
      say(null);
      commit(features().filter((feature) => !gone.has(feature.id)).map((feature) => (feature.id === merged.id ? merged : feature)), [merged.id]);
    } catch (error) {
      say('warn', geometryMessage(error));
      present();
    }
  }
  function explodeSelected() {
    const changes = new Map();
    for (const feature of chosen()) if (/^Multi/.test(feature.geometry.type)) changes.set(feature.id, explodeGeometry(feature.geometry).map((geometry, i) => ({ ...feature, geometry, id: i ? hub.newFeatureId() : feature.id })));
    if (changes.size) commit(replaceIn(features(), changes), [...changes.values()].flat().map((feature) => feature.id));
  }

  function setAttribute(key, text) {
    const list = chosen();
    if (!list.length) return;
    const ids = new Set(list.map((feature) => feature.id));
    const def = hub.fieldDefs(session.layerId).find((field) => field.name === key);
    const parsed = key === '@name' ? { ok: true, value: String(text).trim().slice(0, 120) } : typed(def, text, features().map((feature) => feature.properties?.[key]));
    if (!parsed.ok) return say('warn', `${key}: ${parsed.error}`);
    const { value } = parsed;
    say(null);
    commit(
      features().map((feature) => {
        if (!ids.has(feature.id)) return feature;
        return key === '@name' ? { ...feature, name: value } : { ...feature, properties: { ...feature.properties, [key]: value } };
      }),
    );
  }

  function runLocation() {
    const form = forms.location;
    const sources =
      form.source === '@selection' ? [...hub.selection()].flatMap(([id, ids]) => ids.map((fid) => hub.feature(id, fid)).filter(Boolean)) : hub.shownOf(form.source).filter((feature) => !feature.hidden);
    const pairs = [];
    for (const layer of selectableLayers()) {
      if (form.target !== 'all' && layer.id !== form.target) continue;
      // Bei "alle Layer" zählen die Bezugsobjekte nicht zu ihrem eigenen Ergebnis.
      if (form.target === 'all' && layer.id === form.source) continue;
      for (const feature of byLocation(hub.shownOf(layer).filter((entry) => !entry.hidden), sources, form.relation, { distance: form.distance, tolerance: form.tolerance })) pairs.push([layer.id, feature.id]);
    }
    hub.select(pairs, form.mode);
    form.message = { kind: pairs.length ? 'ok' : 'warn', text: tn(pairs.length, '{count} feature meets the condition.', '{count} features meet the condition.', { count: formatNumber(pairs.length) }) };
  }
  function runAttributes() {
    const form = forms.attributes;
    const found = byAttribute(hub.shownOf(form.layer).filter((feature) => !feature.hidden), form.field, form.operator, form.value);
    hub.select(found.map((feature) => [form.layer, feature.id]), form.mode);
    form.message = { kind: found.length ? 'ok' : 'warn', text: tn(found.length, '{count} feature meets the condition.', '{count} features meet the condition.', { count: formatNumber(found.length) }) };
  }

  function setField(pane, field, value) {
    if (pane === 'select-location') {
      if (field === 'distance') forms.location.distance = Math.max(0, Number(value) || 0);
      else if (field === 'tolerance') forms.location.tolerance = Math.min(MAX_TOLERANCE, Math.max(MIN_TOLERANCE, Number(value) || 0));
      else forms.location[field] = value;
      forms.location.message = null;
    } else if (pane === 'select-attributes') {
      const form = forms.attributes;
      if (field === 'choice') form.value = value;
      else form[field] = value;
      if (field === 'layer' || field === 'field') form.value = '';
      form.message = null;
    } else if (pane === 'create-feature') {
      if (field === 'geometry' && value in FEATURE_CLASSES) forms.create.geometry = value;
      else if (field === 'name') forms.create.name = String(value).slice(0, 120);
    } else if (field === 'layer') {
      chooseEdit(value);
      return;
    } else if (field === 'layerName') hub.renameLayer(session?.layerId, value);
    else if (field === 'shape') chooseShape(value);
    else if (field === 'snapping') snapping = Boolean(value);
    else if (field.startsWith('attr:')) setAttribute(field.slice(5), value);
    present();
  }
  function runAction(pane, action) {
    if (pane === 'select-location' && action === 'run') runLocation();
    else if (pane === 'select-attributes' && action === 'run') runAttributes();
    else if (pane === 'create-feature') {
      if (action === 'create') createFeatureLayer();
    } else if (action === 'save') finishEdit(true);
    else if (action === 'discard') finishEdit(false);
    else if (action === 'explode') explodeSelected();
    present();
  }
  function chooseShape(next) {
    if (!allowedShapes().includes(next)) return;
    shape = next;
    cancelSketch();
    present();
  }

  function selectAll(invert) {
    const only = session?.layerId;
    const pairs = [];
    for (const layer of selectableLayers()) {
      if (only && layer.id !== only) continue;
      for (const feature of hub.shownOf(layer)) if (!feature.hidden && !(invert && hub.isSelected(layer.id, feature.id))) pairs.push([layer.id, feature.id]);
    }
    hub.select(pairs);
    present();
  }
  function zoomSelected(layerId = null) {
    const list = [...hub.selection()].filter(([id]) => !hub.get(layerId) || id === layerId).flatMap(([id, ids]) => ids.map((fid) => hub.feature(id, fid)).filter(Boolean));
    const all = list.map((feature) => bboxOf(feature.geometry)).filter(Boolean);
    if (all.length) zoomTo(all.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]));
  }

  // ── Malen: Rechteck, Skizze, Griffe, Vorschau ──
  const HANDLE = 9;
  function outline(context, surface, geometry, color = SELECTION_COLOR) {
    const { points, lines, polygons } = partsOf(geometry);
    const pieces = allPoints(geometry).length < 200 ? 6 : 1;
    context.beginPath();
    for (const line of [...lines, ...polygons.flat()]) tracePath(context, screenLine(surface, line, { pieces }));
    context.lineWidth = 4.5;
    context.strokeStyle = 'rgba(0, 0, 0, 0.5)';
    context.stroke();
    context.lineWidth = 2;
    context.strokeStyle = color;
    context.stroke();
    for (const p of points) {
      const s = surface.toScreen(p);
      if (!s) continue;
      context.beginPath();
      context.arc(s.x, s.y, 9, 0, Math.PI * 2);
      context.stroke();
    }
  }
  function square(context, { x, y }, size, fill, stroke = '#111') {
    context.fillStyle = fill;
    context.strokeStyle = stroke;
    context.lineWidth = 1.5;
    context.fillRect(x - size / 2, y - size / 2, size, size);
    context.strokeRect(x - size / 2, y - size / 2, size, size);
  }
  const offPainter = overlay.addPainter({
    active: () => Boolean(tool && (rectangle || sketch.length || cursor || drag || (tool === 'vertices' && editTarget()))),
    paint(context, surface, { width, height }) {
      context.lineJoin = 'round';
      if (rectangle) {
        const [x0, y0, x1, y1] = rectangle;
        context.fillStyle = 'rgba(0, 200, 255, 0.15)';
        context.strokeStyle = '#ffffff';
        context.lineWidth = 1.5;
        context.fillRect(x0, y0, x1 - x0, y1 - y0);
        context.setLineDash([6, 4]);
        context.strokeRect(x0, y0, x1 - x0, y1 - y0);
        context.setLineDash([]);
      }
      if (drag) for (const geometry of drag.geometries.values()) outline(context, surface, geometry, '#ffb547');
      if (tool === 'vertices') {
        const feature = editTarget();
        if (feature) {
          const geometry = drag?.geometries.get(feature.id) || feature.geometry;
          if (!drag) outline(context, surface, geometry);
          const visible = (coord) => {
            const s = surface.toScreen(coord);
            return s && s.x > -10 && s.y > -10 && s.x < width + 10 && s.y < height + 10 ? s : null;
          };
          let left = MAX_HANDLES;
          if (!drag)
            for (const { coord } of midpointsOf(geometry)) {
              const s = left > 0 && visible(coord);
              if (!s) continue;
              left -= 1;
              context.beginPath();
              context.arc(s.x, s.y, 3.5, 0, Math.PI * 2);
              context.fillStyle = 'rgba(255, 255, 255, 0.85)';
              context.fill();
              context.lineWidth = 1;
              context.strokeStyle = '#111';
              context.stroke();
            }
          left = MAX_HANDLES;
          for (const { path, coord } of verticesOf(geometry)) {
            const s = left > 0 && visible(coord);
            if (!s) continue;
            left -= 1;
            const on = activeVertex && path.length === activeVertex.length && path.every((v, i) => v === activeVertex[i]);
            square(context, s, on ? HANDLE + 3 : HANDLE, on ? '#ff5a3c' : '#5dff9f');
          }
        }
      }
      if (tool in SKETCH_TOOLS && (sketch.length || cursor)) {
        const ring = tool === 'hole' || (tool === 'create' && shape === 'polygon');
        let line = cursor && !(tool === 'create' && shape === 'point') ? [...sketch, cursor] : sketch;
        let isClosed = ring && line.length > 2;
        if (tool === 'create' && sketch.length && cursor && (shape === 'circle' || shape === 'rectangle')) {
          line = (shape === 'circle' ? circleRing(sketch[0], cursor) : rectangleRing(sketch[0], cursor)) || [];
          isClosed = line.length > 2;
        }
        if (line.length > 1) {
          context.beginPath();
          tracePath(context, screenLine(surface, line, { closed: isClosed, pieces: line.length < 100 ? 6 : 1 }));
          if (isClosed) {
            context.fillStyle = tool === 'hole' ? 'rgba(255, 107, 107, 0.25)' : 'rgba(0, 200, 255, 0.2)';
            context.fill();
          }
          context.lineWidth = 4;
          context.strokeStyle = 'rgba(0, 0, 0, 0.5)';
          context.stroke();
          context.lineWidth = 2;
          context.strokeStyle = tool === 'create' ? '#00d0ff' : '#ffb547';
          context.setLineDash([8, 5]);
          context.stroke();
          context.setLineDash([]);
        }
        for (const point of sketch) {
          const s = surface.toScreen(point);
          if (s) square(context, s, HANDLE, '#ffffff');
        }
      }
      if (snapped) {
        const s = surface.toScreen(snapped.point);
        if (s) {
          context.lineWidth = 2;
          context.strokeStyle = '#ff3df2';
          if (snapped.kind === 'vertex') context.strokeRect(s.x - 8, s.y - 8, 16, 16);
          else {
            context.beginPath();
            context.arc(s.x, s.y, 8, 0, Math.PI * 2);
            context.stroke();
          }
        }
      }
    },
  });

  documentRef.addEventListener('keydown', onKey, true);
  const offHub = hub.subscribe(() => {
    if (destroyed) return;
    // Der bearbeitete Layer wurde entfernt oder ausgeblendet.
    if (session && !hub.get(session.layerId)) {
      session = null;
      ending = null;
      if (EDIT_TOOLS.includes(tool)) {
        setTool(null);
        return;
      }
    }
    present();
  });

  const needsSession = (run) => (...args) => (session ? run(...args) : undefined);
  const disconnect = connect({
    startFeatureEdit: chooseEdit,
    endFeatureEdit: () => endEdit(),
    answerFeatureEditEnd: answerEnd,
    stopFeatureEdit: (keep = true) => finishEdit(keep),
    setFeatureTool(next) {
      if (next === tool) return setTool(null);
      if (EDIT_TOOLS.includes(next) && !session) return undefined;
      if (next !== 'select' && !EDIT_TOOLS.includes(next)) return undefined;
      return setTool(next);
    },
    stopFeatureTool: () => setTool(null),
    setCreateShape: chooseShape,
    finishFeatureSketch: finishSketch,
    cancelFeatureSketch: () => {
      if (sketch.length) {
        cancelSketch();
        present();
      } else setTool(null);
    },
    deselectFeatures: () => {
      hub.clearSelection();
      present();
    },
    selectAllFeatures: () => selectAll(false),
    invertFeatureSelection: () => selectAll(true),
    zoomToSelectedFeatures: zoomSelected,
    deleteFeatures: needsSession(removeSelected),
    duplicateFeatures: needsSession(duplicateSelected),
    mergeFeatures: needsSession(mergeSelected),
    openVertexEditor,
    activateVertex,
    setVertexCoordinate,
    insertVertexAfter,
    deleteVertexAt: (index) => {
      const vertex = vertexAt(index);
      if (vertex) deleteVertex(vertex.feature, vertex.path);
    },
    setVertexSystem: (id) => {
      if (id in VERTEX_SYSTEMS) forms.vertex.system = id;
      present();
    },
    setVertexPage: (page) => {
      forms.vertex.page = Math.max(0, Number(page) || 0);
      present();
    },
    undoFeatureEdit: () => step('undo', 'redo'),
    redoFeatureEdit: () => step('redo', 'undo'),
    featurePaneField: setField,
    featurePaneAction: runAction,
  });
  present();

  return {
    /** Layer für "Nach Attributen auswählen" (im Contents Pane gewählt). */
    setLayer(id) {
      if (forms.attributes.layer === id) return;
      Object.assign(forms.attributes, { layer: id, value: '', message: null });
      present();
    },
    /** Änderung der Attributtabelle am Layer in Bearbeitung: in dessen Verlauf aufnehmen. */
    commitTo(layerId, next, change) {
      if (session?.layerId !== layerId) return false;
      commit(next, null, change);
      return true;
    },
    undo: () => step('undo', 'redo'),
    redo: () => step('redo', 'undo'),
    get tool() {
      return tool;
    },
    get session() {
      return session && { layerId: session.layerId, undo: session.undo.length, redo: session.redo.length };
    },
    /** Schlüssel des Features, das der Vertex-Editor selbst zeigt. */
    editedKey: () => {
      const feature = tool === 'vertices' ? editTarget() : null;
      return feature ? `${session.layerId}|${feature.id}` : null;
    },
    present,
    /** Globus und 2D-Karte wechseln: der Doppelklick gehört weiter dem Werkzeug. */
    surfaceChanged() {
      cancelSketch();
      if (tool) overlay.surface().setZoomOnDoubleClick(false);
      overlay.refresh();
    },
    destroy() {
      if (destroyed) return;
      setTool(null);
      destroyed = true;
      cancelAnimationFrame(hoverFrame);
      offHub();
      offPainter();
      disconnect?.();
      documentRef.removeEventListener('keydown', onKey, true);
    },
  };
}
