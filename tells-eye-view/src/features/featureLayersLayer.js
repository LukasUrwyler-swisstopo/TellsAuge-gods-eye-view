import { t, tn } from '../i18n/index.js';
import { requestExport } from '../export/exportDialog.js';
import { unionBoxes, zoomToExtent } from '../ui/zoomToLayer.js';

/**
 * @file Temporärer Layer "Feature-Layer" im Contents Pane: je selbst
 * erstelltem oder zum Editieren kopiertem Vektor-Layer eine Unterzeile (Auge,
 * Farbe, Name, Export, Zoom, Papierkorb), wie die Zeichnungen. Die Daten
 * hält der Hub (featureHub.js); nur für die Sitzung.
 * @module features/featureLayersLayer
 */

export const FEATURE_LAYERS_ID = 'feature-layers';

/** Punkte und sehr kleine Objekte: ein paar hundert Meter Rand. */
export function padBox(box) {
  if (!box) return null;
  const pad = 0.002;
  return box[2] - box[0] < pad && box[3] - box[1] < pad ? [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad] : box;
}

export function createFeatureLayersLayer() {
  let hub = null;
  let off = () => {};
  let enabled = false;
  let rowListener = null;
  const own = () => (hub?.layers() || []).filter((layer) => layer.kind === 'feature');

  return {
    id: FEATURE_LAYERS_ID,
    name: 'Feature layers',
    icon: '⬡',
    source: 'Create/Edit Features',
    updateInterval: 0,
    get showInTogglePanel() {
      return own().length > 0;
    },
    init() {},
    enable() {
      enabled = true;
      hub?.setFeatureLayersOn(true);
    },
    disable() {
      enabled = false;
      hub?.setFeatureLayersOn(false);
    },
    update() {
      return true;
    },
    /** Den Hub anhängen (app/tools.js). Gibt das Abhängen zurück. */
    attachHub(next) {
      off();
      hub = next;
      off = hub?.subscribe(({ what }) => {
        if (what !== 'selection') rowListener?.();
      }) || (() => {});
      rowListener?.();
      return () => {
        off();
        off = () => {};
        hub = null;
        rowListener?.();
      };
    },
    getExtent: () => padBox(unionBoxes(own().map((layer) => hub.bbox(layer.id)))),
    getParams: () => ({}),
    setParams: () => false,
    setRowControlsListener(listener) {
      rowListener = typeof listener === 'function' ? listener : null;
    },
    getRowControls() {
      const list = own();
      if (!list.length) return null;
      return {
        sublayers: list.map((layer) => {
          const { name } = layer;
          const count = hub.featuresOf(layer).length;
          return {
            id: layer.id,
            name,
            title: `${name} · ${tn(count, '{count} feature', '{count} features')}`,
            color: layer.style.strokeColor,
            visible: Boolean(layer.on),
            visibleLabel: t('Show {name} on the map', { name }),
            removeLabel: t('Remove {name}', { name }),
            slider: null,
            info: '',
            onToggle: () => hub.setLayerVisible(layer.id, !layer.on),
            onRename: (next) => hub.renameLayer(layer.id, next),
            onRemove: () => hub.removeLayer(layer.id),
            exportLabel: t('Export {name}', { name }),
            onZoom: () => zoomToExtent(padBox(hub.bbox(layer.id))),
            onExport: () => requestExport(hub.exportDescriptor(layer.id)),
          };
        }),
      };
    },
    getStats() {
      const count = own().length;
      return { count, lastUpdate: null, source: tn(count, '{count} layer', '{count} layers'), sourceVerbatim: true, error: null };
    },
    diagnostics: () => ({ enabled, attached: Boolean(hub), layers: own().length }),
    destroy() {
      off();
      hub = null;
      rowListener = null;
    },
  };
}
