import { t } from '../i18n/index.js';
import { requestExport } from '../export/exportDialog.js';
import { drawnFeatures } from '../export/features.js';
import { unionBoxes, zoomToExtent } from '../ui/zoomToLayer.js';
import {
  DRAW_COLORS,
  DRAW_COLOR_CSS,
  DRAW_COLOR_NAMES,
  drawMarkFallbackName,
} from './drawMarks.js';

/**
 * @file Temporärer Layer "Zeichnungen": die mit Werkzeuge ▸ Zeichnen
 * erstellten Flächen, Linien und Punkte (annotations/drawTool.js) im Contents
 * Pane unter "Temporäre Layer", je als Unterzeile (Auge, Farbe, Name,
 * Papierkorb) wie die Ergebnisse von DSM-DIFF.
 * Gezeichnet, benannt und gespeichert wird weiter im Whiteboard
 * (annotationEngine); dieser Layer spiegelt nur dessen Formen mit
 * `manual: true` und schaltet sie über dieselbe Schnittstelle (setHidden,
 * remove). Der Layer-Schalter blendet alle Zeichnungen aus und wieder ein.
 * Der Layer steht im Contents Pane erst mit einer Zeichnung und gilt nur für
 * die Sitzung (nicht in Links oder im Speicher).
 * @module annotations/drawingsLayer
 */

export const DRAWINGS_LAYER_ID = 'drawings';

/**
 * Der Layer (ein Modul des Layer-Managers). Das Whiteboard kommt erst mit den
 * Werkzeugen dazu (`attachBoard`, app/tools.js); vorher ist er leer.
 */
/** Rechteck [W, S, O, N] einer Zeichnung (WGS84) aus ihren GeoJSON-Koordinaten. */
function markBox(mark) {
  const features = drawnFeatures([mark]);
  const points = features.flatMap((feature) => JSON.stringify(feature.geometry.coordinates).match(/-?\d+(\.\d+)?(e-?\d+)?,-?\d+(\.\d+)?(e-?\d+)?/g) || []).map((pair) => pair.split(',').map(Number));
  if (!points.length) return null;
  const lons = points.map((point) => point[0]);
  const lats = points.map((point) => point[1]);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

/** Ein Punkt hat keine Ausdehnung: ein paar hundert Meter Rand darum. */
function padPoint(box) {
  if (!box) return null;
  const pad = 0.003;
  return box[2] - box[0] < pad && box[3] - box[1] < pad ? [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad] : box;
}

export function createDrawingsLayer() {
  let board = null;
  let offBoard = () => {};
  let enabled = false;
  let rowListener = null;
  /** Beim Ausschalten versteckte Formen; beim Einschalten wieder sichtbar. */
  const hiddenByLayer = new Set();

  const marks = () =>
    (board?.list?.() || []).filter((mark) => mark?.manual === true);
  const titleOf = (mark) => mark.name || drawMarkFallbackName(mark);
  const colorOf = (mark) =>
    DRAW_COLORS.includes(mark.color) ? mark.color : 'primary';
  /** Eigene Farbe aus der Symbologie (z.B. Perimeter der Werkzeuge), oder null. */
  const ownColor = (mark) => (mark.type === 'pin' ? mark.symbol?.pointColor : mark.symbol?.strokeColor) ?? null;

  /** Formen ausblenden (Layer aus) bzw. die so versteckten wieder zeigen. */
  function syncBoard() {
    if (!board) return;
    if (!enabled) {
      for (const mark of marks())
        if (!mark.hidden) {
          hiddenByLayer.add(mark.id);
          board.setHidden?.(mark.id, true);
        }
      return;
    }
    const ids = [...hiddenByLayer];
    hiddenByLayer.clear();
    for (const id of ids) board.setHidden?.(id, false);
  }

  function onBoardChange() {
    // Was nicht mehr auf dem Whiteboard steht, muss beim Einschalten nicht zurück.
    const present = new Set(marks().map((mark) => mark.id));
    for (const id of [...hiddenByLayer]) if (!present.has(id)) hiddenByLayer.delete(id);
    rowListener?.();
  }

  return {
    id: DRAWINGS_LAYER_ID,
    name: 'Drawings',
    icon: '✎',
    source: 'Draw',
    updateInterval: 0,
    /** Im Contents Pane erst mit einer Zeichnung. */
    get showInTogglePanel() {
      return marks().length > 0;
    },
    init() {},
    enable() {
      enabled = true;
      syncBoard();
    },
    disable() {
      enabled = false;
      syncBoard();
    },
    update() {
      return true;
    },
    /**
     * Das Whiteboard anhängen (annotationEngine: list, setHidden, remove,
     * frame, onChange); null hängt es ab. Gibt das Abhängen zurück.
     */
    attachBoard(next) {
      offBoard();
      board = next || null;
      hiddenByLayer.clear();
      const off = board?.onChange?.(onBoardChange);
      offBoard = typeof off === 'function' ? off : () => {};
      rowListener?.();
      return () => {
        if (board !== next) return;
        offBoard();
        offBoard = () => {};
        board = null;
        rowListener?.();
      };
    },
    /** Die gezeichneten Formen in Zeichenreihenfolge (Id, Art, Name, sichtbar). */
    list: () =>
      marks().map((mark) => ({
        id: mark.id,
        type: mark.type,
        name: titleOf(mark),
        color: colorOf(mark),
        visible: !mark.hidden,
      })),
    /** Ob nur der ausgeschaltete Layer die Form versteckt (Projektdatei). */
    hidesMark: (id) => hiddenByLayer.has(id),
    /** Zur Form hinfliegen. */
    flyTo: (id) => board?.frame?.(id) ?? false,
    /** Zoom auf Layer: alle Zeichnungen. */
    getExtent: () => padPoint(unionBoxes(marks().map(markBox))),
    getParams: () => ({}),
    setParams: () => false,
    setRowControlsListener(listener) {
      rowListener = typeof listener === 'function' ? listener : null;
    },
    getRowControls() {
      const list = marks();
      if (!list.length) return null;
      // Jüngste zuoberst, wie bei DSM-DIFF.
      const sublayers = [...list].reverse().map((mark) => {
        const name = titleOf(mark);
        const color = colorOf(mark);
        return {
          id: mark.id,
          name,
          title: [drawMarkFallbackName({ type: mark.type }), ownColor(mark) ? '' : t(DRAW_COLOR_NAMES[color])].filter(Boolean).join(' · '),
          color: ownColor(mark) ?? DRAW_COLOR_CSS[color],
          visible: !mark.hidden,
          visibleLabel: t('Show {name} on the map', { name }),
          removeLabel: t('Remove {name}', { name }),
          slider: null,
          info: '',
          onToggle: () => board?.setHidden?.(mark.id, !mark.hidden),
          onRename: (next) => board?.restyle?.(mark.id, { name: next }),
          onRemove: () => board?.remove?.(mark.id),
          exportLabel: t('Export {name}', { name }),
          onZoom: () => zoomToExtent(padPoint(markBox(mark))),
          onExport: () => {
            const features = drawnFeatures([mark]);
            requestExport({
              kind: 'vector',
              title: name,
              baseName: name,
              bbox: markBox(mark),
              sourceEpsg: 4326,
              // Selektion: das Feature im Layer "Zeichnungen" (features/featureHub.js).
              vector: { features, layerId: 'drawings', only: [mark.id] },
            });
          },
        };
      });
      return { sublayers };
    },
    getStats() {
      const count = marks().length;
      return {
        count,
        lastUpdate: null,
        source: t('{count} drawn', { count }),
        sourceVerbatim: true,
        error: null,
      };
    },
    diagnostics: () => ({
      enabled,
      attached: Boolean(board),
      marks: marks().length,
      hiddenByLayer: hiddenByLayer.size,
    }),
    destroy() {
      offBoard();
      offBoard = () => {};
      board = null;
      hiddenByLayer.clear();
      rowListener = null;
    },
  };
}
