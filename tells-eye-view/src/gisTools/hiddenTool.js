import { DRAW_CLIP } from './clipAreas.js';

/**
 * @file Ein Werkzeug ohne Oberfläche laufen lassen, für die Stapelverarbeitung
 * (batch.js) und die Rezepte (recipeTool.js): dieselbe Rechnung wie im Pane, aber
 * mit festem Kartenausschnitt und ohne Meldungen, Zeichnen oder Hinzoomen.
 * @module gisTools/hiddenTool
 */

/** Übertragbare Felder: keine Angaben ohne Eingabe, keine gezeichneten Zusätze eines TIN. */
export const usable = (field) => !['info', 'checks', 'search', 'date'].includes(field.type) && !field.id.startsWith('add:');

/** Übertragbare Angaben eines Formulars als [Feld, Wert]; der Name gehört nur zu seinem Lauf. */
export const valuesOf = (fields) =>
  (fields || []).filter((field) => usable(field) && field.id !== 'name' && !field.disabled && field.value !== DRAW_CLIP && field.value !== null && field.value !== undefined).map((field) => [field.id, field.value]);

/**
 * Angaben setzen. Manche Felder gibt es erst nach anderen (z.B. "DSM-DIFF" nach der Art des
 * Eingangs): ein zweiter Durchgang setzt, was noch abweicht.
 */
export function applyValues(tool, fieldsNow, values) {
  for (const [id, value] of values) tool.field(id, value);
  for (const [id, value] of values) {
    const field = fieldsNow()?.find((entry) => entry.id === id);
    if (field && field.value !== value) tool.field(id, value);
  }
}

/**
 * Der Werkzeug-Kontext ohne Oberfläche. `frame.area` und `frame.areas` (Kartenausschnitt und
 * Zeichnungen) gelten so, wie sie gerade im Objekt stehen.
 */
export function quietContext(ctx, frame) {
  const put = (value) => ({ value, enumerable: true });
  const quiet = put(() => {});
  return Object.create(ctx, {
    annotations: put({ list: () => frame.areas, lines: () => ctx.annotations?.lines?.() ?? [], drawing: () => false, show() {}, release() {}, onChange: () => () => {} }),
    area: put(() => frame.area),
    toast: quiet,
    flyToBbox: quiet,
    flashBox: quiet,
    flashPoint: quiet,
    showPerimeter: quiet,
    showFloodMarks: quiet,
  });
}
