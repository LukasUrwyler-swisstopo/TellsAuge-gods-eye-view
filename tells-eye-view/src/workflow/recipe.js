import { DRAW_CLIP } from '../gisTools/clipAreas.js';
import { valuesOf } from '../gisTools/hiddenTool.js';

/**
 * @file Rezepte: aufgenommene Rechenschritte als reine Daten.
 * Ein Schritt merkt sich Werkzeug und Angaben. Seine Eingänge sind entweder das
 * Ergebnis eines früheren Schritts (`links`) oder ein Eingang des Rezepts
 * (`slots`), den man vor dem Wiederholen neu wählt. Derselbe Eingang in mehreren
 * Schritten ist ein einziger Platz.
 * @module workflow/recipe
 */

export const RECIPE_KEY = 'tellsauge.recipes.v1';
export const MAX_STEPS = 30;

/** Wählt dieses Feld eine Datenquelle, ein Polygon, Punkte, eine Linie oder einen Layer? */
export function isInput(field) {
  if (field.type !== 'select' || typeof field.value !== 'string' || !field.value || field.value === DRAW_CLIP) return false;
  if (field.pick || field.isLayer || field.value.startsWith('drawn:') || /^(asset|import|analysis|diff):/.test(field.value)) return true;
  const option = field.options?.find((entry) => entry.value === field.value);
  // Gezeichnetes steht in einer Gruppe ("Polygone der Karte"); "Kartenausschnitt" nicht.
  return Boolean((field.isArea || field.isPoints || field.isLine || field.id === 'area' || field.id === 'maskId') && option?.group);
}

/** Befliegungen heissen je nach Werkzeug "asset:Flug|Produkt" oder "Flug|Produkt": im Rezept immer ohne Vorsatz. */
export const plainValue = (value) => String(value).replace(/^asset:(?=.*\|)/, '');
export const toolValue = (tool, value) => (typeof value === 'string' && /^[^:]+\|(?!pointcloud)/.test(value) && tool !== 'dsm-diff' ? `asset:${value}` : value);

const labelOf = (field) => field.options?.find((option) => option.value === field.value)?.label ?? '';

/**
 * Einen gerechneten Schritt an ein Rezept hängen.
 * @param {{steps: object[], slots: object[]}} recipe
 * @param {{tool: string, label: string, fields: object[], outputs: {id: string, name: string}[]}} run
 */
export function addStep(recipe, { tool, label, fields, outputs }) {
  const values = valuesOf(fields);
  const [links, slots] = [{}, {}];
  for (const [id, raw] of values) {
    const value = plainValue(raw);
    const field = fields.find((entry) => entry.id === id);
    if (!isInput(field)) continue;
    const from = recipe.steps.findIndex((step) => step.outputs.some((output) => output.id === value));
    if (from >= 0) {
      links[id] = { step: from, output: recipe.steps[from].outputs.findIndex((output) => output.id === value) };
      continue;
    }
    let slot = recipe.slots.find((entry) => entry.value === value);
    if (!slot) {
      slot = { key: `slot${recipe.slots.length + 1}`, label: field.label, value, text: labelOf(field), step: recipe.steps.length, field: id };
      recipe.slots.push(slot);
    }
    slots[id] = slot.key;
  }
  const name = fields.find((field) => field.id === 'name')?.value;
  recipe.steps.push({ tool, label, values, links, slots, name: typeof name === 'string' ? name.trim() : '', outputs });
}

/** Ohne einen Schritt; was sein Ergebnis braucht, wird wieder ein wählbarer Eingang. */
export function withoutStep(recipe, index) {
  const next = { ...recipe, steps: [], slots: [] };
  const map = new Map();
  recipe.steps.forEach((step, i) => {
    if (i === index) return;
    const [links, slots] = [{}, {}];
    const put = (id, value, slot) => {
      let found = next.slots.find((entry) => entry.value === value);
      if (!found) next.slots.push((found = { ...slot, key: `slot${next.slots.length + 1}`, value, step: next.steps.length, field: id }));
      slots[id] = found.key;
    };
    for (const [id, link] of Object.entries(step.links)) {
      if (link.step !== index) links[id] = { ...link, step: map.get(link.step) };
      else {
        const output = recipe.steps[index].outputs[link.output];
        put(id, output.id, { label: step.label, text: output.name });
      }
    }
    for (const [id, key] of Object.entries(step.slots)) {
      const slot = recipe.slots.find((entry) => entry.key === key);
      put(id, slot.value, slot);
    }
    map.set(i, next.steps.length);
    next.steps.push({ ...step, links, slots });
  });
  return next;
}

const kindOf = (id) => /^(analysis|diff):/.exec(id)?.[1] ?? 'layer';
/**
 * Das Ergebnis, das ein Schritt braucht: das gleichvielte derselben Art. Ein Lauf kann
 * mehr oder weniger Ergebnisse haben als die Aufnahme (z.B. keine Änderungsflächen).
 */
function linked(recorded, now, index) {
  if (!recorded[index]) return null;
  const kind = kindOf(recorded[index].id);
  const place = recorded.slice(0, index).filter((entry) => kindOf(entry.id) === kind).length;
  return (now ?? []).filter((entry) => kindOf(entry.id) === kind)[place]?.id ?? null;
}

/** Werte eines Schritts für einen neuen Lauf: Eingänge und frühere Ergebnisse eingesetzt. */
export function valuesFor(step, chosen, done, steps = []) {
  return step.values.map(([id, value]) => {
    const link = step.links[id];
    if (link) return [id, linked(steps[link.step]?.outputs ?? [], done[link.step], link.output)];
    return step.slots[id] ? [id, toolValue(step.tool, chosen[step.slots[id]] ?? null)] : [id, value];
  });
}

const sameArea = (a, b) => a.group === b.group && a.product === b.product && Boolean(a.area && a.area === b.area);
/**
 * Vorschlag für die nächste Befliegung: Der neuste Eingang rückt auf die neuste
 * Befliegung desselben Gebiets, der direkt ältere rückt nach (2024 − 2023 wird 2025 − 2024);
 * ein absichtlich weiter zurückliegender Stand bleibt.
 * @param {{key: string, value: string}[]} slots
 * @param {{id: string, asset: object}[]} entries wählbare Befliegungen (`id` wie der Wert)
 * @returns {Record<string, string>} Platz → neuer Wert, nur wo sich etwas ändert
 */
export function rollForward(slots, entries) {
  const out = {};
  const known = new Map(entries.filter((entry) => entry.asset).map((entry) => [entry.id, entry]));
  const open = slots.filter((slot) => known.has(slot.value));
  while (open.length) {
    const first = known.get(open[0].value);
    const group = open.filter((slot) => sameArea(known.get(slot.value).asset, first.asset));
    if (!group.length) {
      open.shift();
      continue;
    }
    for (const slot of group) open.splice(open.indexOf(slot), 1);
    const series = [...known.values()].filter((entry) => sameArea(entry.asset, first.asset)).sort((a, b) => b.asset.time - a.asset.time);
    const rank = (slot) => series.findIndex((entry) => entry.id === slot.value);
    group.sort((a, b) => rank(a) - rank(b));
    const shift = rank(group[0]);
    if (!shift) continue;
    let before = null;
    for (const slot of group) {
      const at = rank(slot);
      if (before !== null && at !== before + 1 && at !== before) break;
      out[slot.key] = series[at - shift].id;
      before = at;
    }
  }
  return out;
}

/** Rezept aus dem Speicher oder einer Projektdatei prüfen. */
export function validRecipe(recipe) {
  const steps = recipe?.steps;
  return (
    typeof recipe?.id === 'string' &&
    typeof recipe.name === 'string' &&
    Array.isArray(steps) &&
    steps.length > 0 &&
    steps.length <= MAX_STEPS &&
    Array.isArray(recipe.slots) &&
    recipe.slots.every((slot) => typeof slot?.key === 'string' && typeof slot.field === 'string' && steps[slot.step]) &&
    steps.every((step, i) => typeof step?.tool === 'string' && Array.isArray(step.values) && Array.isArray(step.outputs) && Object.values(step.links ?? {}).every((link) => link?.step >= 0 && link.step < i) && Object.values(step.slots ?? {}).every((key) => recipe.slots.some((slot) => slot.key === key)))
  );
}
