import { t } from '../i18n/index.js';
import { PERIMETER_COLOR, createPerimeter } from './stacPerimeter.js';
import { drawnAreas } from './rasterSources.js';

/**
 * @file Zuschneiden ("Clipping") der rechnenden Werkzeuge (Vorgabe von Lukas,
 * 2026-12-28): Jedes bietet dieselbe Auswahl – die sichtbaren Polygone aus dem
 * Contents Pane und "Clip-Perimeter zeichnen …". Das Ergebnis enthält nur Daten
 * innerhalb des Polygons, nicht im umschliessenden Rechteck. Ein gezeichneter
 * Perimeter bekommt einen Namen (perimeterName.js; Vorschlag "Polygon n") und
 * steht im Contents Pane unter "Temporäre Layer › Zeichnungen": exportieren,
 * umbenennen, editieren, löschen (Vorgabe von Lukas, 2026-12-29). Er gilt in allen Werkzeugen.
 * @module gisTools/clipAreas
 */

/** Wert der Option "Clip-Perimeter zeichnen …". */
export const DRAW_CLIP = '@clip';

/** Darstellung: Umriss ohne Füllung, damit die Ergebnisse darin zu sehen sind. */
const PERIMETER_STYLE = Object.freeze({ fillPattern: 'none', strokeColor: PERIMETER_COLOR, strokeWidth: 3 });

/** Linien und Punkte für ein Werkzeug (Edit TIN): in derselben Farbe. */
const SHAPE_STYLE = Object.freeze({ strokeColor: PERIMETER_COLOR, strokeWidth: 3, pointColor: PERIMETER_COLOR });
/** Nächste freie Nummer der Zeichnungen, die "<Wort> n" heissen. */
function nextNumber(marks, word) {
  const used = (marks || []).map(({ name }) => (name?.startsWith(`${word} `) ? Number(name.slice(word.length + 1)) : 0)).filter(Number.isInteger);
  return Math.max(0, ...used) + 1;
}

/** "Polygon n" mit der nächsten freien Nummer; auch unbenannte Polygone zählen. */
export function nextPolygonName(marks) {
  const polygons = (marks || []).filter((mark) => mark?.manual === true && mark.type === 'area');
  const word = t('Polygon');
  const used = polygons.map(({ name }) => (name?.startsWith(`${word} `) ? Number(name.slice(word.length + 1)) : 0)).filter(Number.isInteger);
  return `${word} ${Math.max(polygons.length, ...used) + 1}`;
}

/**
 * Die Polygone der Karte (`base`: `list()`, `onChange()`) mit dem Zeichnen und
 * Umranden der Perimeter, mit demselben Vertrag wie das Whiteboard (`board`),
 * in das die gezeichneten Perimeter kommen.
 * @param {{base: object, board: {list: Function, putManual: Function}, newId: () => string, askName?: (suggestion: string) => Promise<string>, sketchArea: Function, showPerimeter?: Function, onSketch?: (active: boolean, mode?: string) => void, toast?: Function}} options
 */
export function createClipAreas({ base, board, newId, askName = async (suggestion) => suggestion, sketchArea, showPerimeter = () => {}, onSketch = () => {}, toast = () => {} }) {
  let sketch = null;
  /** Wessen Clip-Polygon gerade umrandet ist: {owner, id, ring}. */
  let shown = null;
  const all = () => base?.list?.() || [];

  function end() {
    sketch = null;
    onSketch(false);
  }
  /** Zeichnen lassen; `take(points)` erhält die Stützpunkte [Länge, Breite]. */
  function sketchFor(owner, mode, take, onEnd) {
    if (sketch) return;
    // Die Auswahl hält sonst die Tastatur: Enter und Esc gehören dem Zeichnen.
    globalThis.document?.activeElement?.blur?.();
    const session = sketchArea({
      mode,
      onDone: (points) => {
        end();
        take(points);
      },
      onCancel: () => {
        end();
        onEnd();
      },
    });
    if (!session) return;
    sketch = { owner, session };
    onSketch(true, mode);
  }
  const api = {
    ...base,
    /**
     * Einen Perimeter benennen lassen und als Zeichnung ablegen. `onId` erhält
     * die Id, bevor das Ablegen die Zeichnung allen Werkzeugen meldet.
     */
    async store(ring, onId = () => {}) {
      // Bis er benannt ist, bleibt der Umriss stehen.
      shown = null;
      showPerimeter({ ring });
      const name = await askName(nextPolygonName(board.list()));
      showPerimeter(null);
      const id = newId();
      onId(id);
      board.putManual({ id, geometry: { type: 'Polygon', coordinates: [[...ring, [...ring[0]]]] }, name, style: { ...PERIMETER_STYLE } });
      return id;
    },
    /** Zeichnet dieses Werkzeug gerade? */
    drawing: (owner) => sketch?.owner === owner,
    /** Einen Clip-Perimeter zeichnen; `onDone(id)` nach dem Abschluss, `onEnd` immer. */
    draw(owner, { onDone, onEnd = () => {} }) {
      const take = (points) => {
        const area = createPerimeter(points);
        if (area) return void api.store(area.ring, onDone).then(onEnd);
        toast(t('The perimeter needs at least three different vertices.'));
        onEnd();
      };
      sketchFor(owner, 'polygon', take, onEnd);
    },
    /** Eine Linie oder Punkte zeichnen; sie werden Zeichnungen wie ein Perimeter. `onDone(ids)`. */
    drawShape(owner, mode, { onDone, onEnd = () => {} }) {
      const take = async (points) => {
        const put = (geometry, name) => {
          const id = newId();
          board.putManual({ id, geometry, name, style: { ...SHAPE_STYLE } });
          return id;
        };
        let ids;
        if (mode === 'line') {
          const name = await askName(`${t('Line')} ${nextNumber(board.list(), t('Line'))}`, 'line');
          ids = [put({ type: 'LineString', coordinates: points }, name)];
        } else {
          const first = nextNumber(board.list(), t('Point'));
          ids = points.map((coordinates, i) => put({ type: 'Point', coordinates }, `${t('Point')} ${first + i}`));
        }
        onDone(ids);
        onEnd();
      };
      sketchFor(owner, mode, (points) => void take(points), onEnd);
    },
    /**
     * Das gewählte Polygon kurz hervorheben (null: keines gewählt). Dauerhaft läge die
     * Hervorhebung über dem Layer, und seine Symbologie wäre nicht zu sehen.
     */
    show(owner, id) {
      const area = id ? drawnAreas(all(), undefined, (lon, lat) => [lon, lat]).find((entry) => entry.id === id) : null;
      // Auch umgeformte Polygone neu umranden.
      const ring = area && String(area.ring);
      if (area && shown?.owner === owner && shown.id === id && shown.ring === ring) return;
      if (area) {
        shown = { owner, id, ring };
        showPerimeter({ ring: area.ring, brief: true });
      } else if (shown?.owner === owner) {
        shown = null;
        showPerimeter(null);
      }
    },
    /** Werkzeug geschlossen: Zeichnen abbrechen, Umriss weg. */
    release(owner) {
      if (sketch?.owner === owner) sketch.session.cancel();
      api.show(owner, null);
    },
  };
  return api;
}

/**
 * Das Auswahlfeld "Clipping" eines Werkzeugs. Verschwundene Polygone fallen auf
 * die erste Grundoption zurück.
 * @param {object} areas aus `createClipAreas` (oder das Whiteboard: dann ohne Zeichnen)
 * @param {{owner: string, id?: string, value: string, label?: string, base: {value: string, label: string}[]}} options
 *   `base`: Optionen ohne Zuschnitt (Kartenausschnitt, ganzes Raster …),
 *   `drawLabel`: Name der Option zum Zeichnen, `onGone(value)`: das gewählte Polygon gibt es
 *   nicht mehr; das Werkzeug rechnet dann mit dem Wert, den das Feld zeigt
 */
export function clipField(areas, { owner, id = 'area', value, onGone = () => {}, label = t('Area / clipping polygon (optional)'), drawLabel = t('Draw clip perimeter …'), base, hint = '' }) {
  const list = drawnAreas(areas?.list?.() || []);
  const drawing = Boolean(areas?.drawing?.(owner));
  const clipped = list.some((area) => area.id === value);
  const known = clipped || base.some((option) => option.value === value);
  if (!known && !drawing && base.length) onGone(base[0].value);
  areas?.show?.(owner, clipped ? value : null);
  return {
    id,
    type: 'select',
    label,
    value: drawing ? DRAW_CLIP : known ? value : base[0]?.value ?? '',
    options: [
      ...base,
      ...(areas?.draw ? [{ value: DRAW_CLIP, label: drawLabel, strong: true }] : []),
      ...list.map((area) => ({ value: area.id, label: area.name, group: t('Polygons in the Contents Pane') })),
    ],
    hint: drawing ? t('Draw clip perimeter: click the vertices; double-click or Enter finishes, Esc cancels.') : clipped ? t('Only data inside the polygon is calculated and output.') : hint,
  };
}

/**
 * Werkzeuge, die ein Polygon brauchen (Zonenstatistik): Solange es keines gibt,
 * steht "Polygon erfassen …" schon im geschlossenen Dropdown (Vorgabe von Lukas,
 * 2026-12-28). `hidden`: In der offenen Liste steht nur die Option, die das
 * Zeichnen startet; eine schon gewählte Option löste kein Ereignis aus.
 */
export const zoneOptions = (hasAreas) => ({ drawLabel: t('Draw polygon …'), base: hasAreas ? [] : [{ value: '', label: t('Draw polygon …'), hidden: true }] });

/** Eine Wahl im Feld übernehmen; "zeichnen" startet das Zeichnen. `set(id)` setzt den Wert. */
export function takeClip(areas, owner, value, set, present) {
  if (value !== DRAW_CLIP) set(value);
  else areas?.draw?.(owner, { onDone: set, onEnd: present });
}
