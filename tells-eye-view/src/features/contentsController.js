import { t } from '../i18n/index.js';
import { kindOf } from './geometry.js';
import { fieldChoices } from './selection.js';
import { VIRTUAL_FIELDS } from './style.js';
import { FIELD_TYPES } from './attributes.js';
import { cleanQuery, queryText } from './layerQuery.js';
import { layerDetailTabs } from './layerDetails.js';
import { resolveAbout } from '../export/layerMetadata.js';

/**
 * @file Die Vektor-Layer für das Contents Pane (ui/layerPanel/): Angaben für
 * seine Register (Auswahl, Editieren, Fangen, Beschriften), für die Symbole
 * unter den Namen und für das Menü der rechten Maustaste, samt dessen
 * Aktionen. Gerechnet wird erst, wenn eine Ansicht die Liste liest.
 * @module features/contentsController
 */

/**
 * @param {object} options
 * @param {object} options.hub featureHub.js
 * @param {(view: object) => void} options.publish
 * @param {(actions: object) => () => void} options.connect
 * @param {(layerId: string) => void} [options.choose] der Layer für die Werkzeuge (Attributtabelle, Auswahl nach Attributen)
 * @param {(layer: object) => void} [options.ensureVisible]
 * @param {(id: string) => Promise<string|null>} [options.copyImport] ein importiertes Raster / eine Punktwolke kopieren
 * @param {(target: {layerId: string, subId: string|null}) => object|null} [options.describeSource] Angaben eines Layers (`descriptor`, layerDetails.js)
 * @param {() => object|null} [options.session] die Editier-Sitzung
 */
export function initContentsController({ hub, publish, connect, choose = () => {}, ensureVisible = () => {}, copyImport = async () => null, describeSource = () => null, session = () => null, stopEdit = () => {}, toast = () => {} }) {
  let destroyed = false;
  /** Pop-up "Layer-Eigenschaften": `{layerId, subId, tab}` oder null. */
  let properties = null;
  let descriptor = null;

  /** Die Register des Pop-ups; Vektor-Layer ergänzen Geometrie und Felder. */
  function detailsOf({ hubId }) {
    // `about` ist zuerst die Funktion, die es holt (completeProperties).
    const known = descriptor && { ...descriptor, about: typeof descriptor.about === 'function' ? null : descriptor.about };
    const layer = hubId && hub.get(hubId);
    if (!layer) return known ? layerDetailTabs(known) : [];
    const fields = hub.fieldDefs(layer.id).map((field) => ({ ...field, type: FIELD_TYPES[field.type] ? t(FIELD_TYPES[field.type].label) : field.type }));
    return layerDetailTabs({
      source: [
        { label: t('Data type'), value: layer.kind === 'import' ? t('Vector file') : t('Vector layer of this session') },
        ...(properties.path ? [{ label: t('File'), value: properties.path }] : []),
      ],
      epsg: 4326,
      bbox: hub.bbox(layer.id),
      ...known,
      vector: { features: hub.featuresOf(layer), shown: hub.shownOf(layer).length, fields },
    });
  }
  /** Was erst geholt werden muss (Ausdehnung, Lizenz, Collection), kommt nach. */
  async function completeProperties(target) {
    const own = descriptor;
    if (!own) return;
    const [about, extent, stac] = await Promise.all([resolveAbout(own.about), own.extent?.() ?? null, own.stacLater?.().catch(() => null) ?? null]);
    if (destroyed || properties?.layerId !== target.layerId || properties?.subId !== target.subId) return;
    descriptor = { ...own, about, ...(extent ? { bbox: extent } : {}), ...(stac ? { stac } : {}) };
    present();
  }

  function symbolsOf(layer, shown) {
    const classes = hub.classes(layer.id);
    if (layer.style.mode && layer.style.mode !== 'single' && classes.length) return classes.map(({ label, color, count }) => ({ label, color, count, kind: null }));
    const kinds = [...new Set(shown.map((feature) => kindOf(feature.geometry)))];
    const { fillColor, strokeColor, pointColor } = layer.style;
    // Zeichnungen haben je Form eine Farbe; sie steht dort vor dem Namen.
    if (layer.kind === 'drawings' || layer.kind === 'result') return [];
    return (kinds.length ? kinds : [layer.geometry]).filter(Boolean).map((kind) => ({ label: '', color: kind === 'point' ? pointColor : fillColor, outline: kind === 'polygon' ? strokeColor : null, line: kind === 'line' ? strokeColor : null, kind }));
  }

  function describe(layer) {
    const all = hub.featuresOf(layer);
    const shown = hub.shownOf(layer);
    const fields = hub.fieldsOf(layer.id);
    const kinds = new Set(all.map((feature) => kindOf(feature.geometry)));
    const virtual = Object.entries(VIRTUAL_FIELDS).filter(([id]) => id === '@name' || (id === '@area' && kinds.has('polygon')) || (id === '@length' && (kinds.has('polygon') || kinds.has('line'))));
    return {
      id: layer.id,
      name: hub.nameOf(layer),
      kind: layer.kind,
      group: layer.kind === 'import' ? t('Imported layers') : t('Temporary layers'),
      visible: Boolean(layer.visible),
      count: all.length,
      shown: shown.length,
      selected: hub.selectedIds(layer.id).length,
      selectable: layer.selectable !== false,
      snappable: layer.snappable !== false,
      // Linien-Ergebnisse sind nur lesbar (Bearbeiten macht eine Kopie).
      editable: Boolean(layer.editable),
      locked: Boolean(layer.locked),
      label: Boolean(layer.style.label),
      labelField: layer.style.labelField || '@name',
      fields: [...virtual.map(([value, label]) => ({ value, label: t(label) })), ...fields.map((name) => ({ value: name, label: name }))],
      query: layer.query || null,
      queryText: queryText(layer.query),
      symbols: symbolsOf(layer, shown),
    };
  }

  function present() {
    if (destroyed) return;
    let list = null;
    let details = null;
    publish({
      get layers() {
        list ??= hub.layers().map(describe);
        return list;
      },
      properties: properties && {
        ...properties,
        get details() {
          details ??= detailsOf(properties);
          return details;
        },
      },
    });
  }

  /** Eine Kopie als eigener Feature-Layer, auch nur mit den gewählten Features. */
  function copyLayer(id, onlySelected = false) {
    const layer = hub.get(id);
    if (!layer) return null;
    const chosen = onlySelected ? new Set(hub.selectedIds(id)) : null;
    const list = hub.shownOf(layer).filter((feature) => !chosen || chosen.has(feature.id));
    if (onlySelected && !list.length) return null;
    const name = onlySelected ? t('{name} (selection)', { name: hub.nameOf(layer) }) : t('{name} (copy)', { name: hub.nameOf(layer) });
    const copy = hub.createLayer({
      name,
      geometry: hub.geometryOf(id),
      style: layer.style,
      fields: layer.fields || [],
      features: list.map(({ baseColor, hidden: _hidden, title: _title, autoLabel: _auto, ...feature }) => ({
        ...feature,
        id: hub.newFeatureId(),
        // Zeichnungen: ihre eigene Farbe bleibt.
        style: baseColor ? { fillColor: baseColor, strokeColor: baseColor, pointColor: baseColor, ...feature.style } : feature.style,
      })),
    });
    ensureVisible(copy);
    toast(t('"{name}" is listed under Temporary layers.', { name }));
    return copy.id;
  }

  const pairs = (id, list) => list.map((feature) => [id, feature.id]);
  function select(id, what) {
    const layer = hub.get(id);
    if (!layer) return;
    const list = hub.shownOf(layer).filter((feature) => !feature.hidden);
    if (what === 'clear') hub.select(pairs(id, hub.featuresOf(layer)), 'remove');
    else {
      // Nur dieser Layer ändert sich, die Auswahl der anderen bleibt.
      const wanted = what === 'switch' ? list.filter((feature) => !hub.isSelected(id, feature.id)) : list;
      hub.together(() => {
        hub.select(pairs(id, hub.featuresOf(layer)), 'remove');
        hub.select(pairs(id, wanted), 'add');
      });
    }
  }

  const offHub = hub.subscribe(present);
  const disconnect = connect({
    chooseContentsLayer: (id) => hub.get(id) && choose(id),
    setLayerOption(id, option, value) {
      if (option === 'locked' && value && session()?.layerId === id) stopEdit();
      hub.setOptions(id, { [option]: Boolean(value) });
    },
    /** Nur dieser Layer ist auf der Karte wählbar. */
    onlySelectable: (id) => hub.together(() => hub.layers().forEach((layer) => hub.setOptions(layer.id, { selectable: layer.id === id }))),
    setLayerLabels: (id, patch) => hub.setStyle(id, patch),
    setLayerQuery(id, query) {
      hub.setOptions(id, { query: cleanQuery(query) });
    },
    /** Zum Aufbau der Abfrage: alle Features, vorhandene Werte eines Felds. */
    layerFeatures: (id) => hub.featuresOf(id),
    layerFieldChoices: (id, field) => fieldChoices(hub.featuresOf(id), field),
    copyVectorLayer: (id) => copyLayer(id),
    layerFromSelection: (id) => copyLayer(id, true),
    selectInLayer: select,
    selectOneFeature: (layerId, featureId) => hub.select([[layerId, featureId]]),
    async copyImportedLayer(id) {
      try {
        const name = await copyImport(id);
        if (name) toast(t('"{name}" is listed under Imported layers.', { name }));
      } catch (error) {
        console.warn('[Contents] copy failed:', error);
        toast(t('The layer could not be copied.'));
      }
    },
    openLayerProperties(target) {
      properties = { tab: 'general', subId: null, ...target };
      const found = describeSource(properties);
      descriptor = found && { ...found };
      present();
      void completeProperties(properties);
    },
    setLayerPropertiesTab(tab) {
      if (!properties) return;
      properties = { ...properties, tab };
      present();
    },
    closeLayerProperties() {
      properties = null;
      present();
    },
  });
  present();

  return {
    destroy() {
      destroyed = true;
      offHub();
      disconnect?.();
    },
  };
}
