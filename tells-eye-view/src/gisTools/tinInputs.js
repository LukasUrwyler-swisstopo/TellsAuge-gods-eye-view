import { formatNumber, msg, t } from '../i18n/index.js';
import { DRAWINGS_ID } from '../features/featureHub.js';
import { allPoints, kindOf, partsOf } from '../features/geometry.js';
import { DRAW_CLIP } from './clipAreas.js';
import { advanced, numberOrNull } from './environment.js';
import { TIN_OPERATIONS } from './tinEdit.js';
import { metres } from './tinFields.js';

/**
 * @file Punkte, Linien und Polygone für ein TIN: woher sie kommen (Layer des
 * Contents Pane, Auswahl, Zeichnung) und woher ihre Höhe. In 3D gilt die Höhe der
 * Stützpunkte, in 2D eine eingegebene Zahl, ein Attributfeld oder das TIN selbst.
 * `createTinAdditions` ist der Teil "TIN verbessern" aller drei Werkzeuge: TIN aus
 * Raster, TIN aus Punktwolke und Edit TIN.
 * @module gisTools/tinInputs
 */

const DRAW = DRAW_CLIP;
/** Einzelne Zeichnungen höchstens in der Liste. */
const MAX_DRAWINGS = 200;
/** Eingaben (Linien, Punkte, Polygone) höchstens zugleich. */
const MAX_ADDITIONS = 12;
const count = (value) => formatNumber(value, { maximumFractionDigits: 0 });

const HEIGHTS = Object.freeze({
  given: msg('Z of the geometry'),
  constant: msg('Constant height'),
  offset: msg('TIN surface plus a value'),
  surface: msg('On the TIN surface'),
  lowest: msg('Lowest height along the outline'),
});
const LINE_HEIGHTS = ['given', 'constant', 'surface', 'offset'];
/** Höhenquellen je Bearbeitung, die naheliegendste zuerst (`given` nur mit Z in der Geometrie). */
const HEIGHTS_OF = Object.freeze({ 'mass-points': ['given', 'constant', 'offset'], 'node-height': ['given', 'constant', 'offset'], line: LINE_HEIGHTS, outline: LINE_HEIGHTS, replace: ['given', 'constant', 'lowest', 'offset'] });
const OFFSET_LABELS = Object.freeze({ 'node-height': msg('Height of the node plus a value'), replace: msg('Lowest height along the outline plus a value') });
const HINTS = Object.freeze({
  'mass-points': msg('Every point becomes a node with its height.'),
  line: msg('The line becomes triangle edges, e.g. a ridge, a road edge or a river bank.'),
  outline: msg('The outline becomes triangle edges with the heights of its vertices; the terrain inside stays.'),
  replace: msg('Everything inside gets one height, e.g. a lake.'),
  erase: msg('No data inside the polygon.'),
  clip: msg('No data outside the polygons.'),
  'node-height': msg('The node nearest to each point gets the new height.'),
  'delete-nodes': msg('The node nearest to each point is removed; the triangles around it are rebuilt.'),
  tag: msg('Triangles inside get the tag value, e.g. for land cover; Symbology ▸ Surface ▸ "Tag values" shows it.'),
  'delete-inside': msg('Removes all nodes inside, e.g. trees or cars; the surface closes over them.'),
});

// ── Geometrien ──────────────────────────────────────────────────────────────
const flatness = new WeakMap();
/** Ob eine Geometrie keine Höhen hat; nur Nullen gelten als 2D. */
function isFlat(geometry) {
  if (!flatness.has(geometry)) flatness.set(geometry, !allPoints(geometry).some(([, , z]) => Number.isFinite(z) && z !== 0));
  return flatness.get(geometry);
}

/**
 * Lage [Länge, Breite, z?] eines Features als Formen für `applyEdit`.
 * @param {(feature: object) => number} [z] Höhe aus einem Feld; geht vor, NaN: keine
 * @param {number} [fallback] Höhe für Stützpunkte ohne eigene
 */
export function shapesOf(features, forward, z = () => Number.NaN, fallback = Number.NaN) {
  const out = { point: [], line: [], polygon: [] };
  for (const feature of features) {
    const own = z(feature);
    const flat = isFlat(feature.geometry);
    const place = ([lon, lat, height]) => {
      const [x, y] = forward(lon, lat);
      const level = [own, flat ? Number.NaN : height, fallback].find(Number.isFinite);
      return level === undefined ? [x, y] : [x, y, level];
    };
    const { points, lines, polygons } = partsOf(feature.geometry);
    out.point.push(...points.map(place));
    out.line.push(...lines.filter((line) => line.length > 1).map((line) => line.map(place)));
    // Ringe ohne den Schlusspunkt.
    out.polygon.push(...polygons.map((rings) => rings.map((ring) => ring.slice(0, -1).map(place)).filter((ring) => ring.length > 2)).filter((rings) => rings.length));
  }
  return out;
}

const counted = new WeakMap();
/** Anzahl Features je Geometrieart, je Stand eines Layers einmal gezählt. */
function countOf(features, shape) {
  if (!counted.has(features)) {
    const sums = { point: 0, line: 0, polygon: 0 };
    for (const feature of features) if (!feature.hidden && kindOf(feature.geometry)) sums[kindOf(feature.geometry)] += 1;
    counted.set(features, sums);
  }
  return counted.get(features)[shape];
}

/** Sichtbare Layer und Zeichnungen mit Geometrien der Art `shape` als Optionen. */
function listInputs(hub, shape) {
  const list = [];
  for (const entry of hub?.layers() ?? []) {
    // Ergebnisse (Höhenlinien, das TIN selbst) sind keine Eingaben.
    if (!entry.visible || entry.kind === 'result') continue;
    const features = hub.shownOf(entry.id);
    const n = countOf(features, shape);
    if (!n) continue;
    if (entry.id === DRAWINGS_ID)
      for (const feature of features.filter((item) => !item.hidden && kindOf(item.geometry) === shape).slice(-MAX_DRAWINGS).reverse())
        list.push({ value: `mark:${feature.id}`, label: feature.name || feature.autoLabel || feature.id, group: t('Drawings') });
    if (entry.id !== DRAWINGS_ID || n > 1) list.unshift({ value: `layer:${entry.id}`, label: `${hub.nameOf(entry)} (${count(n)})`, group: t('Layers of the Contents Pane') });
  }
  return list;
}

/** Die Features einer Quelle (`mark:…`, `layer:…`): eine Zeichnung, ein Layer oder seine Auswahl. */
function inputFeatures(hub, source, shape, onlySelected = true) {
  if (hub && source.startsWith('mark:')) {
    const ids = new Set(source.slice(5).split(','));
    return { features: hub.featuresOf(DRAWINGS_ID).filter(({ id }) => ids.has(id)), selected: 0 };
  }
  if (!hub || !source.startsWith('layer:')) return { features: [], selected: 0 };
  const layerId = source.slice(6);
  const all = hub.shownOf(layerId).filter((feature) => !feature.hidden && kindOf(feature.geometry) === shape);
  const picked = new Set(hub.selectedIds(layerId));
  const selected = all.filter(({ id }) => picked.has(id));
  return { features: onlySelected && selected.length ? selected : all, selected: selected.length };
}

/** Zeichnen lassen; `onDone(source)` erhält das Gezeichnete als Quelle, `onEnd` folgt immer. */
function drawInput(areas, owner, shape, { onDone, onEnd }) {
  // Der Hub kennt eine neue Zeichnung erst nach dem Ablegen.
  const options = { onDone: (ids) => onDone(`mark:${[ids].flat().join(',')}`), onEnd };
  if (shape === 'polygon') areas?.draw?.(owner, options);
  else areas?.drawShape?.(owner, shape, options);
}
const drawLabel = (shape) => ({ point: t('Draw points …'), line: t('Draw line …'), polygon: t('Draw polygon …') })[shape];
const drawHint = (shape) => (shape === 'point' ? t('Click the points; double-click or Enter finishes, Esc cancels.') : t('Click the vertices; double-click or Enter finishes, Esc cancels.'));

// ── Höhen ───────────────────────────────────────────────────────────────────
/** Zahlenfelder der Features (Höhe aus einem Attribut). */
function numberFields(features) {
  const names = new Map();
  for (const { properties } of features.slice(0, 200))
    for (const [name, value] of Object.entries(properties ?? {})) {
      const good = value === null || value === '' ? null : Number.isFinite(numberOrNull(value));
      if (good !== null) names.set(name, (names.get(name) ?? true) && good);
    }
  return [...names].filter(([, good]) => good).map(([name]) => name);
}
const fieldOf = (height) => (height.startsWith('field:') ? height.slice(6) : null);

/** Angaben zur Höhe und zum Kantentyp einer Eingabe. */
const heightDefaults = () => ({ height: '', heightPicked: false, value: '', fallback: '', type: 'hard' });

/**
 * Felder für die Höhe; setzt `state.height` auf die naheliegendste Quelle, solange keine
 * von Hand gewählt ist: Z der Geometrie, in 2D die Eingabe einer Höhe.
 */
function heightFields(state, kind, features, prefix = '') {
  const modes = HEIGHTS_OF[kind];
  if (!modes) return [];
  const flat = features.reduce((sum, { geometry }) => sum + (isFlat(geometry) ? 1 : 0), 0);
  const options = [
    ...modes.filter((mode) => mode !== 'given' || flat < features.length).map((mode) => ({ value: mode, label: t(mode === 'offset' ? (OFFSET_LABELS[kind] ?? HEIGHTS.offset) : HEIGHTS[mode]) })),
    ...numberFields(features).map((name) => ({ value: `field:${name}`, label: name, group: t('Field') })),
  ];
  if (!(state.heightPicked && options.some(({ value }) => value === state.height))) state.height = options[0].value;
  const { height } = state;
  const field = fieldOf(height);
  // Im selben Layer kann es 2D und 3D geben, und leere Attribute.
  const bare = height === 'given' ? flat : field ? features.filter(({ geometry, properties }) => numberOrNull(properties?.[field]) === null && isFlat(geometry)).length : 0;
  const plain = (id, label, placeholder, hint = '') => ({ id: `${prefix}${id}`, type: 'text', lazy: true, label, value: state[id], placeholder, hint });
  return [
    { id: `${prefix}height`, type: 'select', label: t('Height from'), value: height, options, hint: features.length && flat === features.length ? t('The geometry is 2D: enter a height or choose another source.') : '' },
    ...(height === 'constant' ? [plain('value', t('Height (m)'), '558.2')] : []),
    ...(height === 'offset' ? [plain('value', t('Value added to the height (m, also negative)'), '-0.5')] : []),
    ...(bare ? [plain('fallback', t('Height for the {n} features without one (m)', { n: count(bare) }), '558.2', t('Empty: they are left out.'))] : []),
  ];
}
const edgeField = (state, prefix = '') => ({
  id: `${prefix}type`,
  type: 'segmented',
  label: t('Edge type'),
  value: state.type,
  options: [
    { value: 'hard', label: t('Hard'), title: t('Sharp break of the slope: river bank, road edge, wall, shoreline') },
    { value: 'soft', label: t('Soft'), title: t('No break of the slope: edge of an area, boundary') },
  ],
  hint: state.type === 'hard' ? t('Hard: a sharp break of the slope (bank, road edge, wall).') : t('Soft: an edge without a break of the slope (boundary). The heights are the same as with a hard edge.'),
});
/** Ein Feld der Höhe oder des Kantentyps übernehmen; false, wenn es keines ist. */
function setHeightField(state, id, value) {
  if (id === 'height') Object.assign(state, { height: String(value), heightPicked: true });
  else if (id === 'type') state.type = value === 'soft' ? 'soft' : 'hard';
  else if (id === 'value' || id === 'fallback') state[id] = String(value).slice(0, 20);
  else return false;
  return true;
}

/**
 * Der Auftrag für `applyEdit` mit Lagen in Metern; wirft mit Text.
 * @param {(lon: number, lat: number) => number[]} forward ins Bezugssystem des TIN
 */
function editOf(state, kind, features, forward) {
  const op = { kind, soft: state.type === 'soft', step: 0 };
  let field = null;
  let fallback = Number.NaN;
  if (HEIGHTS_OF[kind]) {
    field = fieldOf(state.height);
    op.height = { mode: field ? 'given' : state.height };
    if (state.height === 'constant' || state.height === 'offset') {
      op.height.value = numberOrNull(state.value);
      if (op.height.value === null) throw new Error(t('Enter the height in metres.'));
    } else if (op.height.mode === 'given' && state.fallback.trim()) {
      fallback = numberOrNull(state.fallback);
      if (fallback === null) throw new Error(t('Enter the height in metres.'));
    }
  }
  if (kind === 'tag') {
    op.tag = numberOrNull(state.tag);
    if (!Number.isInteger(op.tag) || Math.abs(op.tag) > 2 ** 31 - 1) throw new Error(t('The tag value must be a whole number.'));
  }
  // Ein leeres Attribut ist keine Höhe 0.
  op.shapes = shapesOf(features, forward, field ? ({ properties }) => numberOrNull(properties?.[field]) ?? Number.NaN : undefined, fallback)[TIN_OPERATIONS[kind]];
  return op;
}

/** Was eine Bearbeitung bewirkt hat, als Text. */
export const reportText = ({ done, outside, noHeight, kept, failed }) =>
  [
    t('{n} applied', { n: count(done) }),
    outside ? t('{n} outside the TIN', { n: count(outside) }) : '',
    noHeight ? t('{n} without a height', { n: count(noHeight) }) : '',
    kept ? t('{n} nodes on the edge or on a breakline kept', { n: count(kept) }) : '',
    failed ? t('{n} line pieces could not be inserted', { n: count(failed) }) : '',
  ].filter(Boolean).join(' · ');
export const levelText = (levels) => (levels.length ? [Math.min, Math.max].map((pick) => metres(levels.reduce((a, b) => pick(a, b)))).filter((text, i, all) => all.indexOf(text) === i).join(' – ') : '');

// ── TIN verbessern: Linien, Punkte und Polygone ─────────────────────────────
const SHAPES = Object.freeze({
  line: { name: msg('Lines'), label: msg('Lines as breaklines'), more: msg('More lines') },
  point: { name: msg('Points'), label: msg('Points as further nodes'), more: msg('More points') },
  polygon: { name: msg('Polygons'), label: msg('Polygons for corrections (lake, erase, clip)'), more: msg('More polygons') },
});
const ROLE_NAMES = Object.freeze({
  'mass-points': msg('Add points (mass points)'),
  'node-height': msg('Change the height of nodes'),
  'delete-nodes': msg('Delete nodes'),
  line: msg('Add breaklines'),
  replace: msg('Replace: constant height (water surface)'),
  erase: msg('Erase: cut a hole'),
  clip: msg('Clip: keep only the inside'),
  outline: msg('Outline as a breakline'),
  tag: msg('Set tag value'),
  'delete-inside': msg('Delete the nodes inside'),
});
/** Was die Geometrien bewirken können, die Vorgabe zuerst: beim Erstellen eines TIN … */
export const CREATE_ROLES = Object.freeze({ line: ['line'], point: ['mass-points'], polygon: ['replace', 'erase', 'clip', 'outline'] });
/** … und beim Bearbeiten. */
export const EDIT_ROLES = Object.freeze({ line: ['line'], point: ['mass-points', 'node-height', 'delete-nodes'], polygon: ['replace', 'erase', 'clip', 'outline', 'tag', 'delete-inside'] });
const RESULT_NAMES = Object.freeze({ ...ROLE_NAMES, 'mass-points': msg('Further nodes'), line: msg('Breaklines'), replace: msg('Constant height'), erase: 'Erase', clip: 'Clip' });
/** Reihenfolge der Anwendung: erst aufräumen, Wasser über Bruchkanten, Löcher und Zuschnitt zuletzt. */
const ORDER = ['delete-inside', 'delete-nodes', 'node-height', 'mass-points', 'line', 'outline', 'replace', 'tag', 'erase', 'clip'];
/** Bearbeitungen, die Kanten hinterlassen (hart oder weich). */
export const TYPED = new Set(['line', 'outline', 'replace', 'erase', 'clip', 'tag']);

/** Unterschied der Höhen in einem Polygon, ab dem sein Umriss als Bruchkante gemeint ist (m). */
const SLOPING = 0.5;
const isSloping = ({ geometry }) => {
  if (isFlat(geometry)) return false;
  const levels = allPoints(geometry).map(([, , z]) => z).filter(Number.isFinite);
  return levels.reduce((a, b) => Math.max(a, b)) - levels.reduce((a, b) => Math.min(a, b)) > SLOPING;
};

/**
 * Der Teil "TIN verbessern" der TIN-Werkzeuge: je ein Feld für Linien, Punkte und Polygone,
 * alle, einzelne oder keines gewählt; ist eines gewählt, folgt das Feld für weitere.
 * @param {object} ctx Werkzeug-Kontext (`hub`, `annotations`)
 * @param {string} owner Id des Werkzeugs
 * @param {() => void} present
 * @param {{roles?: object, heading?: string, hint?: string, typeAlways?: boolean}} [options]
 *   `typeAlways`: hart/weich immer zeigen, sonst nur unter den erweiterten Einstellungen
 */
export function createTinAdditions(ctx, owner, present, { roles = CREATE_ROLES, heading = msg('Improve the TIN (optional)'), hint = msg('Choose all, some or none of them. 3D geometry brings its heights, for 2D enter one.'), typeAlways = false } = {}) {
  const pen = `${owner}+`;
  let items = [];
  let serial = 0;
  /** Die laufende Zeichnung: {shape}. */
  let drawing = null;
  let off = null;

  const featuresOf = (item) => inputFeatures(ctx.hub, item.source, item.shape, item.onlySelected);
  const exists = ({ source, fresh }) => fresh || (source.startsWith('layer:') ? ctx.hub.layers().some(({ id }) => `layer:${id}` === source) : featuresOf({ source }).features.length > 0);
  const isDrawing = () => Boolean(drawing && ctx.annotations?.drawing?.(pen));
  const purge = () => (items = ctx.hub ? items.filter(exists) : []);
  function add(shape, source, fresh = false) {
    if (items.length >= MAX_ADDITIONS) return;
    const item = { key: (serial += 1), shape, kind: roles[shape][0], source, onlySelected: true, fresh, tag: '1', ...heightDefaults() };
    // Ein Polygon mit verschieden hohen Stützpunkten ist kein Wasserspiegel.
    if (shape === 'polygon' && !fresh && featuresOf(item).features.slice(0, 200).some(isSloping)) item.kind = 'outline';
    items.push(item);
  }
  function nameOf(item) {
    const known = listInputs(ctx.hub, item.shape).find(({ value }) => value === item.source);
    if (known) return known.label;
    if (item.source.startsWith('layer:')) return ctx.hub.nameOf(ctx.hub.layers().find(({ id }) => `layer:${id}` === item.source));
    const { features } = featuresOf(item);
    return features.length > 1 ? t('{n} drawn points', { n: count(features.length) }) : features[0]?.name || t(SHAPES[item.shape].name);
  }
  const unused = () => ({ value: '', label: t('Not used') });

  function itemFields(item, first) {
    const prefix = `add:${item.key}:`;
    const sources = listInputs(ctx.hub, item.shape);
    if (!sources.some(({ value }) => value === item.source)) sources.unshift({ value: item.source, label: nameOf(item) });
    const { features, selected } = featuresOf(item);
    const kinds = roles[item.shape];
    const edge = edgeField(item, prefix);
    return [
      { id: `${prefix}source`, type: 'select', label: t(SHAPES[item.shape][first ? 'label' : 'more']), value: item.source, options: [unused(), ...sources], hint: kinds.length > 1 ? '' : t(HINTS[item.kind]) },
      ...(selected ? [{ id: `${prefix}onlySelected`, type: 'check', label: t('Only selected features ({n})', { n: count(selected) }), value: item.onlySelected }] : []),
      ...(kinds.length > 1 ? [{ id: `${prefix}kind`, type: 'select', label: item.shape === 'polygon' ? t('Polygons act as') : t('Points: operation'), value: item.kind, options: kinds.map((value) => ({ value, label: t(ROLE_NAMES[value]) })), hint: t(HINTS[item.kind]) }] : []),
      ...heightFields(item, item.kind, features, prefix),
      ...(item.kind === 'tag' ? [{ id: `${prefix}tag`, type: 'text', lazy: true, label: t('Tag value (whole number)'), value: item.tag, placeholder: '1' }] : []),
      ...(!TYPED.has(item.kind) ? [] : [typeAlways ? edge : advanced(edge, 'hard')]),
    ];
  }
  /** Das Feld einer Geometrieart, in dem noch nichts gewählt ist. */
  function emptyField(shape, first) {
    const busy = isDrawing() && drawing.shape === shape;
    return {
      id: `add:${shape}`,
      type: 'select',
      label: t(SHAPES[shape][first ? 'label' : 'more']),
      value: busy ? DRAW : '',
      options: [unused(), { value: DRAW, label: drawLabel(shape), strong: true }, ...listInputs(ctx.hub, shape)],
      hint: busy ? drawHint(shape) : '',
    };
  }

  function draw(shape) {
    const own = { shape };
    drawing = own;
    drawInput(ctx.annotations, pen, shape, {
      onDone: (made) => off && add(shape, made, true),
      onEnd: () => {
        for (const item of items) item.fresh = false;
        // Eine schon begonnene nächste Zeichnung läuft weiter.
        if (drawing === own) drawing = null;
        if (off) present();
      },
    });
  }

  return {
    /** Die Felder; leer ohne Contents Pane. */
    fields() {
      if (!ctx.hub) return [];
      purge();
      const list = Object.keys(SHAPES).flatMap((shape) => {
        const own = items.filter((item) => item.shape === shape);
        return [...own.flatMap((item, i) => itemFields(item, !i)), ...(items.length < MAX_ADDITIONS || !own.length ? [emptyField(shape, !own.length)] : [])];
      });
      return list.map((field, i) => (i ? field : { ...field, heading: t(heading), headingHint: t(hint) }));
    },
    /** Ein Feld `add:…` übernehmen; false, wenn es keines ist. */
    set(id, value) {
      if (!id.startsWith('add:')) return false;
      const [, key, name] = id.split(':');
      if (SHAPES[key]) {
        if (value === DRAW) draw(key);
        else if (value) add(key, String(value));
        return true;
      }
      const item = items.find((entry) => entry.key === Number(key));
      if (!item) return true;
      if (name === 'source') {
        if (value) item.source = String(value);
        else items = items.filter((entry) => entry !== item);
      } else if (name === 'kind' && roles[item.shape].includes(value)) Object.assign(item, { kind: value, heightPicked: false });
      else if (name === 'onlySelected') item.onlySelected = Boolean(value);
      else if (name === 'tag') item.tag = String(value).slice(0, 20);
      else setHeightField(item, name, value);
      return true;
    },
    isDrawing,
    /** Die gewählten Eingaben; `kinds()` nennt, was sie bewirken. */
    chosen: () => [...purge()],
    kinds: () => new Set(items.map(({ kind }) => kind)),
    /** Angewendete Eingaben abwählen, nach "Rückgängig" wieder wählen. */
    drop: (list) => (items = items.filter((item) => !list.includes(item))),
    restore: (list) => items.length || (items = [...list]),
    /** Die Aufträge im Bezugssystem des TIN, in der Reihenfolge der Anwendung; wirft mit Text. */
    edits(forward) {
      return purge()
        .map((item) => {
          const { features } = featuresOf(item);
          // Setzt auch die Höhenquelle, falls sich der Layer seit der Anzeige geändert hat.
          heightFields(item, item.kind, features);
          try {
            return { name: nameOf(item), op: editOf(item, item.kind, features, forward) };
          } catch (error) {
            throw new Error(`${nameOf(item)}: ${error.message}`, { cause: error });
          }
        })
        .filter(({ op }) => op.shapes.length)
        .sort((a, b) => ORDER.indexOf(a.op.kind) - ORDER.indexOf(b.op.kind));
    },
    open() {
      off ??= ctx.hub?.subscribe?.(({ what } = {}) => what !== 'style' && present()) ?? (() => {});
    },
    close() {
      off?.();
      off = null;
      items = [];
      drawing = null;
      ctx.annotations?.release?.(pen);
    },
  };
}

/** Was die Linien, Punkte und Polygone bewirkt haben: Kennzahlen, Text für die Metadaten und Warnungen. */
export function additionsAbout(edits, reports = []) {
  const about = { rows: [], texts: [], method: '', warnings: [] };
  edits.forEach(({ name, op }, i) => {
    const report = reports[i];
    if (!report) return;
    const kind = t(RESULT_NAMES[op.kind]);
    const facts = [levelText(report.heights), TYPED.has(op.kind) ? (op.soft ? t('Soft') : t('Hard')) : ''].filter(Boolean);
    const label = `${kind}: ${name}`;
    const twins = about.rows.filter((row) => row.label === label || row.label.startsWith(`${label} · `)).length;
    about.rows.push({ label: twins ? `${label} · ${twins + 1}` : label, value: [count(report.done), ...facts].join(' · ') });
    // Was in einem Layer ausserhalb des Gebiets liegt, ist normal; alles ausserhalb nicht.
    if (!report.done || report.noHeight || report.failed) about.warnings.push(`${name}: ${reportText(report)}`);
    if (report.done) about.texts.push(`${label} (${[count(report.done), ...facts].join(', ')})`);
  });
  if (about.texts.length) about.method = `${t('TIN improved with')} ${about.texts.join('; ')}`;
  return about;
}
