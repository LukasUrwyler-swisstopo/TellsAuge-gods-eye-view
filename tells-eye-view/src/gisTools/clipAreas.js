import { t } from '../i18n/index.js';
import { createPerimeter } from './stacPerimeter.js';
import { drawnAreas } from './rasterSources.js';

/**
 * @file Zuschneiden ("Clipping") der rechnenden Werkzeuge (Vorgabe von Lukas,
 * 2026-12-28): Jedes bietet dieselbe Auswahl – die sichtbaren Polygone aus dem
 * Contents Pane und "Clip-Perimeter zeichnen …". Das Ergebnis enthält nur Daten
 * innerhalb des Polygons, nicht im umschliessenden Rechteck. Gezeichnete
 * Clip-Perimeter gelten für die Sitzung und in allen Werkzeugen; sie sind keine
 * Layer im Contents Pane.
 * @module gisTools/clipAreas
 */

/** Wert der Option "Clip-Perimeter zeichnen …". */
export const DRAW_CLIP = '@clip';

/**
 * Die Polygone der Karte (`base`: `list()`, `onChange()`) samt den gezeichneten
 * Clip-Perimetern, mit demselben Vertrag wie das Whiteboard.
 * @param {{base: object, sketchArea: Function, showPerimeter?: Function, onSketch?: (active: boolean) => void, toast?: Function}} options
 */
export function createClipAreas({ base, sketchArea, showPerimeter = () => {}, onSketch = () => {}, toast = () => {} }) {
  const drawn = [];
  const listeners = new Set();
  let count = 0;
  let sketch = null;
  /** Wessen Clip-Polygon gerade umrandet ist: {owner, id}. */
  let shown = null;
  const all = () => [...(base?.list?.() || []), ...drawn];

  function end() {
    sketch = null;
    onSketch(false);
  }
  const api = {
    ...base,
    list: all,
    onChange(listener) {
      listeners.add(listener);
      const off = base?.onChange?.(listener);
      return () => {
        listeners.delete(listener);
        off?.();
      };
    },
    /** Zeichnet dieses Werkzeug gerade? */
    drawing: (owner) => sketch?.owner === owner,
    /** Einen Clip-Perimeter zeichnen; `onDone(id)` nach dem Abschluss, `onEnd` immer. */
    draw(owner, { onDone, onEnd = () => {} }) {
      if (sketch) return;
      // Die Auswahl hält sonst die Tastatur: Enter und Esc gehören dem Zeichnen.
      globalThis.document?.activeElement?.blur?.();
      const session = sketchArea({
        onDone: (points) => {
          end();
          const area = createPerimeter(points);
          if (area) {
            count += 1;
            const id = `clip:${count}`;
            drawn.push({ id, manual: true, type: 'area', name: `${t('Clip perimeter')} ${count}`, ring: area.ring });
            onDone(id);
            for (const listener of [...listeners]) listener();
          } else toast(t('The perimeter needs at least three different vertices.'));
          onEnd();
        },
        onCancel: () => {
          end();
          onEnd();
        },
      });
      if (!session) return;
      sketch = { owner, session };
      onSketch(true);
    },
    /** Den Umriss des gewählten Polygons zeigen (null: keiner gewählt). */
    show(owner, id) {
      if (shown?.owner === owner && shown.id === id) return;
      const area = id ? drawnAreas(all(), undefined, (lon, lat) => [lon, lat]).find((entry) => entry.id === id) : null;
      if (area) {
        shown = { owner, id };
        showPerimeter({ ring: area.ring });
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
 *   `drawLabel`: Name der Option zum Zeichnen
 */
export function clipField(areas, { owner, id = 'area', value, label = t('Area / clipping polygon (optional)'), drawLabel = t('Draw clip perimeter …'), base, hint = '' }) {
  const list = drawnAreas(areas?.list?.() || []);
  const drawing = Boolean(areas?.drawing?.(owner));
  const clipped = list.some((area) => area.id === value);
  areas?.show?.(owner, clipped ? value : null);
  return {
    id,
    type: 'select',
    label,
    value: drawing ? DRAW_CLIP : clipped || base.some((option) => option.value === value) ? value : base[0].value,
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
