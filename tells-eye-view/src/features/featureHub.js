import { t } from '../i18n/index.js';
import { LAYER_COLOR } from '../data/layerColor.js';
import { DRAW_COLOR_CSS, drawMarkFallbackName, drawMarkGeometry } from '../annotations/drawMarks.js';
import { bboxOf, explodeGeometry, kindOf } from './geometry.js';
import { classesOf, cleanStyle, resolveStyle } from './style.js';
import { cleanField, inferField } from './attributes.js';
import { applyQuery, cleanQuery } from './layerQuery.js';

/**
 * @file Alle Vektor-Layer der Karte an einer Stelle: die Zeichnungen
 * (Whiteboard, annotations/annotationEngine.js), eigene Feature-Layer, die
 * lokalen Dateien (ui/geoFileImport.js) und Linien-Ergebnisse (Höhenlinien,
 * gisTools/analysisLayer.js). Symbologie, Selektion und Editieren
 * (features/) arbeiten nur gegen diesen Hub.
 *
 * Ein Feature: `{id, name, geometry (GeoJSON, WGS 84), properties, style?,
 * hidden?}`; es wird nie verändert, nur ersetzt. So genügt für Rückgängig die
 * alte Liste.
 *
 * Lokale Dateien zeichnet zuerst ihre eigene Datenquelle; mit der ersten
 * Änderung (Stil oder Geometrie) übernimmt der Hub das Zeichnen (`adopted`).
 * Linien-Ergebnisse sind nur lesbar; zum Editieren entsteht eine Kopie.
 *
 * `featuresOf` sind alle Features (Editieren, Speichern), `shownOf` jene, die
 * die Definitionsabfrage des Layers erfüllen (Karte, Tabelle, Auswahl, Export).
 * @module features/featureHub
 */

export const DRAWINGS_ID = 'drawings';

/** Feature einer Zeichnung des Whiteboards, oder null (leer, über die Datumsgrenze). */
export function markFeature(mark) {
  const geometry =
    mark.type === 'pin'
      ? Number.isFinite(mark.anchor?.lon) && Number.isFinite(mark.anchor?.lat)
        ? { type: 'Point', coordinates: [mark.anchor.lon, mark.anchor.lat] }
        : null
      : drawMarkGeometry(mark);
  if (!geometry) return null;
  return {
    id: mark.id,
    name: mark.name || '',
    // Eine Linie ohne Namen zeigt wie bisher ihre Länge.
    autoLabel: mark.type === 'route' ? mark.label || '' : '',
    title: mark.name || drawMarkFallbackName(mark),
    geometry,
    properties: mark.properties || {},
    style: mark.symbol || null,
    baseColor: DRAW_COLOR_CSS[mark.color] || DRAW_COLOR_CSS.primary,
    hidden: Boolean(mark.hidden),
  };
}

const markKey = (mark) => [mark.name, mark.label, mark.color, mark.hidden].join('|');

const layerName = (geometry, count) =>
  geometry === 'polygon' ? t('Polygon layer {count}', { count }) : geometry === 'line' ? t('Line layer {count}', { count }) : geometry === 'point' ? t('Point layer {count}', { count }) : t('Feature layer {count}', { count });

export function createFeatureHub() {
  const layers = new Map();
  const listeners = new Set();
  /** Selektierte Features: Layer-Id → Ids. */
  let selection = new Map();
  let board = null;
  let offBoard = () => {};
  let files = null;
  let results = null;
  let offResults = () => {};
  let counter = 0;
  let featureCounter = 0;
  let featureLayersOn = true;
  let batch = 0;
  let pending = null;
  const markCache = new Map();

  /** Änderungen melden: `what` ist 'data', 'style' oder 'selection'. */
  function changed(what, layerId = null) {
    if (batch) {
      pending = pending && pending.what !== 'selection' ? pending : { what, layerId: null };
      return;
    }
    for (const listener of [...listeners]) {
      try {
        listener({ what, layerId });
      } catch (error) {
        console.warn('[Features] listener failed:', error);
      }
    }
  }
  function together(run) {
    batch += 1;
    try {
      return run();
    } finally {
      batch -= 1;
      if (!batch && pending) {
        const { what, layerId } = pending;
        pending = null;
        changed(what, layerId);
      }
    }
  }

  const add = (record) => {
    const layer = { adopted: true, editable: true, visible: true, style: {}, features: [], ...record };
    layers.set(layer.id, layer);
    return layer;
  };
  const drawings = add({ id: DRAWINGS_ID, kind: 'drawings', name: '', style: { label: true, strokeWidth: 3 }, visible: true });

  /** Klassen je Layer, bis sich Daten oder Stil ändern. */
  function classes(layer) {
    if (layer.classFeatures !== layer.features || layer.classStyle !== layer.style || layer.classQuery !== layer.query) {
      layer.classFeatures = layer.features;
      layer.classQuery = layer.query;
      layer.classStyle = layer.style;
      layer.classList = classesOf({ ...cleanStyle({ mode: 'single' }), ramp: 'viridis', method: 'quantile', classes: 5, ...layer.style }, shownOf(layer));
    }
    return layer.classList;
  }

  /** Die Features eines Layers; bei Dateien und Ergebnissen erst beim ersten Zugriff gelesen. */
  function featuresOf(layer) {
    if (!layer.features && layer.load) {
      try {
        layer.features = layer.load() || [];
      } catch (error) {
        console.warn('[Features] could not read', layer.id, error);
        layer.features = [];
      }
    }
    return layer.features || [];
  }

  /** Die Features, die der Layer gerade zeigt (Definitionsabfrage). */
  function shownOf(layer) {
    const features = featuresOf(layer);
    if (!layer.query) return features;
    if (layer.shownFeatures !== features || layer.shownQuery !== layer.query) {
      layer.shownFeatures = features;
      layer.shownQuery = layer.query;
      layer.shownList = applyQuery(features, layer.query);
    }
    return layer.shownList;
  }

  function prune() {
    let dropped = false;
    for (const [id, set] of selection) {
      const layer = layers.get(id);
      const ids = layer?.visible ? new Set(shownOf(layer).filter((f) => !f.hidden).map((f) => f.id)) : new Set();
      for (const fid of set) if (!ids.has(fid)) dropped = set.delete(fid);
      if (!set.size) selection.delete(id);
    }
    return dropped;
  }

  // ── Zeichnungen ──
  function syncBoard() {
    const seen = new Set();
    const next = [];
    for (const mark of board?.list?.() || []) {
      if (mark?.manual !== true) continue;
      seen.add(mark.id);
      const cached = markCache.get(mark.id);
      const key = markKey(mark);
      const refs = [mark.ring, mark.path, mark.polygons, mark.anchor, mark.symbol, mark.properties];
      if (cached && cached.key === key && cached.refs.every((ref, i) => ref === refs[i])) {
        if (cached.feature) next.push(cached.feature);
        continue;
      }
      const feature = markFeature(mark);
      markCache.set(mark.id, { key, refs, feature });
      if (feature) next.push(feature);
    }
    for (const id of [...markCache.keys()]) if (!seen.has(id)) markCache.delete(id);
    if (next.length === drawings.features.length && next.every((feature, i) => feature === drawings.features[i])) return;
    drawings.features = next;
    prune();
    changed('data', DRAWINGS_ID);
  }

  function writeBoard(next) {
    const before = new Map(drawings.features.map((feature) => [feature.id, feature]));
    const keep = new Set(next.map((feature) => feature.id));
    for (const id of before.keys()) if (!keep.has(id)) board?.remove?.(id);
    for (const feature of next) {
      if (before.get(feature.id) === feature) continue;
      // Das Whiteboard kennt keine mehrteiligen Linien und Punkte: je Teil eine Form.
      const parts = /^Multi(Point|LineString)$/.test(feature.geometry.type) ? explodeGeometry(feature.geometry) : [feature.geometry];
      parts.forEach((geometry, i) => board?.putManual?.({ ...feature, geometry, id: i ? newFeatureId() : feature.id }));
    }
    syncBoard();
  }

  /** Klassierung oder Beschriftung nach einem gelöschten Feld zurücksetzen. */
  function dropMissingFields(layer) {
    const names = new Set(hub.fieldsOf(layer.id));
    const gone = (field) => Boolean(field) && !field.startsWith('@') && !names.has(field);
    if (gone(layer.style.field)) layer.style = { ...layer.style, mode: 'single', field: '' };
    if (gone(layer.style.labelField)) layer.style = { ...layer.style, labelField: '@name' };
    // Eine Bedingung auf ein gelöschtes Feld versteckte sonst alles.
    if (layer.query?.clauses.some((clause) => gone(clause.field))) layer.query = cleanQuery({ ...layer.query, clauses: layer.query.clauses.filter((clause) => !gone(clause.field)) });
  }

  const newFeatureId = () => `feature-${(featureCounter += 1)}`;

  /** Der Hub übernimmt das Zeichnen einer lokalen Datei. */
  function adopt(layer) {
    if (layer.adopted) return;
    featuresOf(layer);
    layer.adopted = true;
    layer.onAdopt?.(true);
  }

  const hub = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    together,
    newFeatureId,

    /** Alle Vektor-Layer, auch ausgeblendete (oberster zuerst). */
    layers: () => [...layers.values()].filter((layer) => layer !== drawings || drawings.features.length).reverse(),
    get: (id) => layers.get(id) ?? null,
    nameOf: (layer) => (layer?.id === DRAWINGS_ID ? t('Drawings') : layer?.name || ''),
    featuresOf: (id) => {
      const layer = typeof id === 'string' ? layers.get(id) : id;
      return layer ? featuresOf(layer) : [];
    },
    shownOf: (id) => {
      const layer = typeof id === 'string' ? layers.get(id) : id;
      return layer ? shownOf(layer) : [];
    },
    feature: (layerId, featureId) => hub.featuresOf(layerId).find((feature) => feature.id === featureId) ?? null,
    /**
     * Sichtbare Features, die der Hub zeichnet, mit ihrem wirksamen Stil;
     * `all`: auch die unveränderten lokalen Dateien (2D-Karte, die deren
     * Datenquelle nicht zeigt).
     */
    drawn: ({ all = false } = {}) =>
      [...layers.values()]
        .filter((layer) => layer.visible && (layer.adopted || (all && layer.kind === 'import')))
        .map((layer) => {
          const list = classes(layer);
          return {
            layer,
            items: shownOf(layer)
              .filter((feature) => !feature.hidden)
              .map((feature) => ({ feature, style: resolveStyle(layer.style, list, feature) })),
          };
        }),
    classes: (id) => {
      const layer = layers.get(id);
      return layer ? classes(layer) : [];
    },
    /** Feature-Klasse eines Layers: festgelegt, sonst die einzige vorhandene; null = gemischt. */
    geometryOf(id) {
      const layer = layers.get(id);
      if (!layer || layer === drawings) return null;
      if (layer.geometry) return layer.geometry;
      const list = featuresOf(layer);
      const kind = list.length ? kindOf(list[0].geometry) : null;
      return kind && list.every((feature) => kindOf(feature.geometry) === kind) ? kind : null;
    },
    /** Attributfelder eines Layers: festgelegte zuerst, dann in der Reihenfolge ihres Auftretens. */
    fieldsOf(id) {
      const names = new Set((layers.get(id)?.fields || []).map((field) => field.name));
      for (const feature of hub.featuresOf(id)) for (const key of Object.keys(feature.properties || {})) names.add(key);
      return [...names];
    },
    /**
     * Felder mit Typ: `{name, type, length?, precision?, scale?, typed}`;
     * `typed` false = aus den Werten erkannt (Dateien), nicht festgelegt.
     */
    fieldDefs(id) {
      const layer = layers.get(id);
      if (!layer) return [];
      const features = featuresOf(layer);
      if (layer.defFeatures !== features || layer.defFields !== layer.fields) {
        const fixed = new Map((layer.fields || []).filter((field) => field.type).map((field) => [field.name, field]));
        layer.defs = hub.fieldsOf(id).map((name) =>
          fixed.has(name) ? { name, ...cleanField(fixed.get(name)), typed: true } : { name, ...inferField(features.map((feature) => feature.properties?.[name])), typed: false },
        );
        layer.defFeatures = features;
        layer.defFields = layer.fields;
      }
      return layer.defs;
    },
    /** Stand der Attribute und Geometrien für Rückgängig; `restore` stellt ihn wieder her. */
    snapshot(id) {
      const layer = layers.get(id);
      const { mode, field, labelField } = layer?.style || {};
      return { features: hub.featuresOf(id).slice(), fields: layer?.fields || null, style: { mode, field, labelField } };
    },
    restore(id, { features, fields, style }) {
      const layer = layers.get(id);
      if (!layer) return;
      hub.replaceFeatures(id, features, { fields: fields || [] });
      // Klassierung und Beschriftung zeigen nicht auf ein Feld, das es nicht mehr gibt.
      const names = hub.fieldsOf(id);
      const next = { ...layer.style };
      if (names.includes(style.field) && !names.includes(next.field)) Object.assign(next, { field: style.field, mode: style.mode });
      if (names.includes(style.labelField) && !names.includes(next.labelField)) next.labelField = style.labelField;
      layer.style = next;
      dropMissingFields(layer);
      changed('style', id);
    },
    bbox(id) {
      const boxes = hub.featuresOf(id).map((feature) => bboxOf(feature.geometry)).filter(Boolean);
      if (!boxes.length) return null;
      return boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
    },

    // ── Ändern ──
    /** `geometry`: Feature-Klasse ('polygon', 'line', 'point'); der Layer nimmt nur diese auf. */
    createLayer({ name = '', geometry = null, features = [], style = {}, sourceId = null, fields = [] } = {}) {
      counter += 1;
      const color = LAYER_COLOR;
      const layer = add({
        id: `features-${counter}`,
        kind: 'feature',
        geometry,
        name: String(name).slice(0, 120) || layerName(geometry, counter),
        style: { fillColor: color, strokeColor: color, pointColor: color, ...cleanStyle(style) },
        features: features.slice(),
        fields: fields.slice(),
        sourceId,
      });
      layer.on = true;
      layer.visible = featureLayersOn;
      changed('data', layer.id);
      return layer;
    },
    removeLayer(id) {
      const layer = layers.get(id);
      if (layer?.kind !== 'feature') return false;
      layers.delete(id);
      prune();
      changed('data', id);
      return true;
    },
    renameLayer(id, name) {
      const layer = layers.get(id);
      const text = String(name || '').trim().slice(0, 120);
      if (layer?.kind !== 'feature' || !text) return false;
      layer.name = text;
      changed('data', id);
      return true;
    },
    /** Ob sich die Features eines Layers gerade ändern lassen. */
    canEdit: (id) => {
      const layer = typeof id === 'string' ? layers.get(id) : id;
      return Boolean(layer?.editable && !layer.locked);
    },
    /** Was das Contents Pane je Layer festlegt (auch für die Projektdatei). */
    optionsOf(id) {
      const { query = null, selectable = true, snappable = true, locked = false } = layers.get(id) || {};
      return { query, selectable, snappable, locked };
    },
    /**
     * @param {{query?: object|null, selectable?: boolean, snappable?: boolean, locked?: boolean}} patch
     *   Definitionsabfrage; auf der Karte wählbar; Ziel beim Fangen; gegen Bearbeiten gesperrt
     */
    setOptions(id, patch = {}) {
      const layer = layers.get(id);
      if (!layer) return false;
      for (const key of ['selectable', 'snappable', 'locked']) if (typeof patch[key] === 'boolean') layer[key] = patch[key];
      // Linien-Ergebnisse zeichnet ihr eigener Layer: ohne Abfrage.
      if ('query' in patch && layer.kind !== 'result') {
        layer.query = cleanQuery(patch.query);
        if (layer.query) adopt(layer);
        prune();
      }
      changed('style', id);
      return true;
    },
    setLayerVisible(id, visible) {
      const layer = layers.get(id);
      if (layer?.kind !== 'feature') return false;
      layer.on = Boolean(visible);
      layer.visible = layer.on && featureLayersOn;
      prune();
      changed('data', id);
      return true;
    },
    /** Der Layer "Feature-Layer" im Contents Pane geht an oder aus. */
    setFeatureLayersOn(on) {
      featureLayersOn = Boolean(on);
      for (const layer of layers.values()) if (layer.kind === 'feature') layer.visible = layer.on && featureLayersOn;
      prune();
      changed('data');
    },
    setDrawingsVisible(on) {
      if (drawings.visible === Boolean(on)) return;
      drawings.visible = Boolean(on);
      prune();
      changed('data', DRAWINGS_ID);
    },
    /**
     * Die Features eines Layers ersetzen (Editieren, Rückgängig). `fields`:
     * dazu die ganze Feldliste; `renamed`: [alter, neuer] Feldname, damit die
     * Symbologie dem Feld folgt.
     */
    replaceFeatures(id, next, { fields = null, renamed = null } = {}) {
      const layer = layers.get(id);
      if (!layer?.editable) return false;
      if (fields) layer.fields = fields.slice();
      if (renamed) {
        const [from, to] = renamed;
        for (const key of ['field', 'labelField']) if (layer.style[key] === from) layer.style = { ...layer.style, [key]: to };
        if (layer.query) layer.query = { ...layer.query, clauses: layer.query.clauses.map((clause) => (clause.field === from ? { ...clause, field: to } : clause)) };
      }
      if (layer === drawings) {
        together(() => {
          writeBoard(next);
          if (fields) dropMissingFields(layer);
          if (fields) changed('data', id);
        });
        return true;
      }
      adopt(layer);
      layer.features = next.slice();
      if (fields) dropMissingFields(layer);
      prune();
      changed('data', id);
      return true;
    },
    /** Eine lokale Datei nach verworfenem Editieren wieder ihrer Datenquelle überlassen. */
    release(id) {
      const layer = layers.get(id);
      if (layer?.kind !== 'import' || !layer.original) return;
      layer.features = layer.original;
      const keys = new Set([...Object.keys(layer.style), ...Object.keys(layer.initialStyle)]);
      if (!layer.query && [...keys].every((key) => layer.style[key] === layer.initialStyle[key])) {
        layer.adopted = false;
        layer.onAdopt?.(false);
      }
      changed('data', id);
    },
    /**
     * Stil ändern: für den ganzen Layer (Ausnahmen einzelner Features in
     * diesen Eigenschaften fallen weg) oder nur für `featureIds`.
     */
    setStyle(id, patch, featureIds = null) {
      const layer = layers.get(id);
      const clean = cleanStyle(patch);
      const keys = Object.keys(clean);
      if (!layer || !keys.length || layer.kind === 'result') return false;
      adopt(layer);
      const chosen = featureIds && new Set(featureIds);
      const COLORS = ['fillColor', 'strokeColor', 'pointColor'];
      const colors = keys.filter((key) => COLORS.includes(key));
      // Klassierung: Farben einzelner Features weichen den Klassenfarben.
      const classed = !featureIds && clean.mode && clean.mode !== 'single';
      const next = featuresOf(layer).map((feature) => {
        if (chosen) return chosen.has(feature.id) ? { ...feature, style: { ...feature.style, ...clean } } : feature;
        const style = { ...feature.style };
        for (const key of classed ? [...keys, ...COLORS] : keys) delete style[key];
        // Zeichnungen tragen ihre eigene Farbe: die Layerfarbe je Form setzen.
        if (layer === drawings) for (const key of colors) style[key] = clean[key];
        const same = Object.keys(style).length === Object.keys(feature.style || {}).length && Object.entries(style).every(([k, v]) => feature.style?.[k] === v);
        return same ? feature : { ...feature, style: Object.keys(style).length ? style : null };
      });
      if (!chosen) layer.style = { ...layer.style, ...clean };
      if (layer === drawings) together(() => writeBoard(next));
      else if (next.some((feature, i) => feature !== layer.features[i])) layer.features = next;
      changed('style', id);
      return true;
    },
    /** Einen ganzen Stil und die Ausnahmen je Feature zurücksetzen. */
    resetStyle(id) {
      const layer = layers.get(id);
      if (!layer || layer.kind === 'result') return;
      if (layer.kind === 'import') {
        // Zurück zur Darstellung der Datei, ausser sie wurde editiert.
        layer.style = { ...layer.initialStyle };
        if (layer.features === layer.original && !layer.query) {
          layer.adopted = false;
          layer.onAdopt?.(false);
        } else layer.features = featuresOf(layer).map((feature) => (feature.style ? { ...feature, style: null } : feature));
        changed('style', id);
        return;
      }
      const { fillColor, strokeColor, pointColor } = layer.style;
      layer.style = layer === drawings ? { label: true, strokeWidth: 3 } : { fillColor, strokeColor, pointColor };
      const next = featuresOf(layer).map((feature) => (feature.style ? { ...feature, style: null } : feature));
      if (layer === drawings) together(() => writeBoard(next));
      else layer.features = next;
      changed('style', id);
    },

    // ── Selektion ──
    selection: () => new Map([...selection].map(([id, set]) => [id, [...set]])),
    selectedIds: (layerId) => [...(selection.get(layerId) || [])],
    isSelected: (layerId, featureId) => Boolean(selection.get(layerId)?.has(featureId)),
    selectionCount: () => [...selection.values()].reduce((sum, set) => sum + set.size, 0),
    /** Selektieren: `mode` 'new', 'add', 'remove' oder 'toggle'. @param {Array<[string, string]>} pairs */
    select(pairs, mode = 'new') {
      const next = mode === 'new' ? new Map() : new Map([...selection].map(([id, set]) => [id, new Set(set)]));
      for (const [layerId, featureId] of pairs) {
        const set = next.get(layerId) || new Set();
        if (mode === 'remove' || (mode === 'toggle' && set.has(featureId))) set.delete(featureId);
        else set.add(featureId);
        if (set.size) next.set(layerId, set);
        else next.delete(layerId);
      }
      selection = next;
      changed('selection');
    },
    clearSelection() {
      if (!selection.size) return;
      selection = new Map();
      changed('selection');
    },

    // ── Quellen ──
    /** Das Whiteboard (annotationEngine) mit den Zeichnungen. */
    attachBoard(next) {
      offBoard();
      board = next;
      const off = board?.onChange?.(syncBoard);
      offBoard = typeof off === 'function' ? off : () => {};
      syncBoard();
    },
    /**
     * Lokale Dateien nachführen. `api`: `list()`, `vector(id)` (Features),
     * `setReplaced(id, on)`.
     */
    syncFiles(api) {
      files = api;
      const rows = files?.list?.() || [];
      const ids = new Set(rows.map((row) => row.id));
      let touched = false;
      for (const [id, layer] of layers)
        if (layer.kind === 'import' && !ids.has(id)) {
          layers.delete(id);
          touched = true;
        }
      for (const row of rows) {
        const layer = layers.get(row.id);
        if (layer) {
          if (layer.visible !== row.visible) {
            layer.visible = row.visible;
            touched = true;
          }
          if (layer.name !== row.name) {
            layer.name = row.name;
            touched = true;
          }
          continue;
        }
        const color = row.color || '#39d0ff';
        const initialStyle = { fillColor: color, strokeColor: color, pointColor: color, strokeWidth: 3 };
        const created = add({ id: row.id, kind: 'import', name: row.name, visible: row.visible, adopted: false, features: null, initialStyle, style: { ...initialStyle } });
        created.load = () => (created.original = files?.vector?.(row.id) || []);
        created.onAdopt = (on) => files?.setReplaced?.(row.id, on);
        touched = true;
      }
      if (!touched) return;
      prune();
      changed('data');
    },
    /** Linien-Ergebnisse (Höhenlinien). `module`: `lineResults()`, `subscribe`. */
    attachResults(module) {
      offResults();
      results = module;
      const sync = () => {
        const list = results?.lineResults?.() || [];
        const ids = new Set(list.map((entry) => entry.id));
        let touched = false;
        for (const [id, layer] of layers)
          if (layer.kind === 'result' && !ids.has(id)) {
            layers.delete(id);
            touched = true;
          }
        for (const entry of list) {
          const layer = layers.get(entry.id);
          if (!layer) add({ id: entry.id, kind: 'result', name: entry.name, visible: entry.visible, version: entry.version, adopted: false, editable: false, features: null, load: entry.features });
          else if (layer.version !== entry.version) Object.assign(layer, { visible: entry.visible, name: entry.name, version: entry.version, features: null, load: entry.features });
          else if (layer.visible === entry.visible && layer.name === entry.name) continue;
          else Object.assign(layer, { visible: entry.visible, name: entry.name });
          touched = true;
        }
        if (!touched) return;
        prune();
        changed('data');
      };
      const off = results?.subscribe?.(sync);
      offResults = typeof off === 'function' ? off : () => {};
      sync();
    },
    /** Ein Linien-Ergebnis aus- oder einblenden (beim Editieren seiner Kopie). */
    setResultVisible: (id, visible) => results?.updateResult?.(id, { visible }),

    /**
     * Polygone der Feature-Layer und lokalen Dateien als "gezeichnete Polygone"
     * für die Raster- und Punktwolken-Werkzeuge (gisTools/rasterSources.js).
     */
    polygonMarks(limit = 200) {
      const out = [];
      for (const layer of layers.values()) {
        if (!layer.visible || !['feature', 'import'].includes(layer.kind)) continue;
        shownOf(layer).forEach((feature, i) => {
          if (out.length >= limit || feature.hidden || kindOf(feature.geometry) !== 'polygon') return;
          const { type, coordinates } = feature.geometry;
          out.push({ id: `${layer.id}|${feature.id}`, manual: true, type: 'area', polygons: type === 'Polygon' ? [coordinates] : coordinates, name: `${hub.nameOf(layer)} · ${feature.name || i + 1}` });
        });
      }
      return out;
    },

    /** Sichtbare Linien der Zeichnungen, Feature-Layer und Dateien (Querprofil), WGS 84; Gezeichnetes zuletzt. */
    lineMarks(limit = 200) {
      const out = [];
      for (const layer of [...layers.values()].filter((entry) => entry !== drawings).concat(drawings)) {
        if (!layer.visible || layer.kind === 'result') continue;
        shownOf(layer).forEach((feature, i) => {
          if (feature.hidden || kindOf(feature.geometry) !== 'line') return;
          const parts = feature.geometry.type === 'LineString' ? [feature.geometry.coordinates] : feature.geometry.coordinates;
          parts.forEach((coordinates, part) => {
            if (out.length < limit && coordinates.length > 1)
              out.push({ id: `${layer.id}|${feature.id}|${part}`, name: `${hub.nameOf(layer)} · ${feature.name || `${t('Line')} ${i + 1}`}${part ? ` (${part + 1})` : ''}`, coordinates });
          });
        });
      }
      return out;
    },

    /** Sichtbare Punkte aller Layer (Sichtbarkeit, Einzugsgebiet), WGS 84; Gezeichnetes zuletzt. */
    pointMarks(limit = 500) {
      const out = [];
      for (const layer of [...layers.values()].filter((entry) => entry !== drawings).concat(drawings)) {
        if (!layer.visible || layer.kind === 'result') continue;
        shownOf(layer).forEach((feature, i) => {
          if (feature.hidden || kindOf(feature.geometry) !== 'point') return;
          const parts = feature.geometry.type === 'Point' ? [feature.geometry.coordinates] : feature.geometry.coordinates;
          parts.forEach((coordinates, part) => {
            if (out.length < limit) out.push({ id: `${layer.id}|${feature.id}|${part}`, layerId: layer.id, layerName: hub.nameOf(layer), name: `${feature.name || `${t('Point')} ${i + 1}`}${part ? ` (${part + 1})` : ''}`, coordinates });
          });
        });
      }
      return out;
    },

    /** Beschreibung für das Pop-up "Export-Eigenschaften" (export/exportDialog.js). */
    exportDescriptor(id, featureIds = null) {
      const layer = layers.get(id);
      if (!layer) return null;
      const chosen = featureIds && new Set(featureIds);
      const list = classes(layer);
      const features = shownOf(layer)
        .filter((feature) => !chosen || chosen.has(feature.id))
        .flatMap((feature) => {
          const kind = kindOf(feature.geometry);
          const style = resolveStyle(layer.style, list, feature);
          const color = kind === 'point' ? style.pointColor : style.strokeColor;
          const parts = /^Multi(Point|LineString)$/.test(feature.geometry.type) ? explodeGeometry(feature.geometry) : [feature.geometry];
          return parts.map((geometry, i) => ({ id: i ? `${feature.id}-${i + 1}` : feature.id, featureId: feature.id, name: feature.name || feature.title || '', kind, color, geometry, properties: feature.properties }));
        });
      const boxes = features.map((feature) => bboxOf(feature.geometry)).filter(Boolean);
      return {
        kind: 'vector',
        title: hub.nameOf(layer),
        baseName: hub.nameOf(layer),
        bbox: boxes.length ? boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]) : null,
        sourceEpsg: 4326,
        vector: { features, layerId: id, only: chosen ? [...chosen] : null },
      };
    },
    destroy() {
      offBoard();
      offResults();
      listeners.clear();
      layers.clear();
      selection = new Map();
    },
  };
  return hub;
}
