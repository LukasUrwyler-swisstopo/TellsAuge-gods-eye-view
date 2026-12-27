/**
 * @file STAC-Items nach ihrer Nähe zur Mitte des Kartenausschnitts.
 *
 * Eine STAC-API liefert höchstens ein paar hundert Items je Abfrage, in
 * eigener Reihenfolge. Sortieren allein genügt darum nicht: ist die Antwort
 * abgeschnitten, fehlen die nächsten Items womöglich. Dann wird das Rechteck
 * um die Kartenmitte eingegrenzt, bis es vollständig beantwortet ist.
 * @module gisTools/stacNearest
 */

/** Höchstens so viele zusätzliche Abfragen, wenn eine Antwort abgeschnitten ist. */
const MAX_STEPS = 6;

/** Abstand (quadriert, in Grad Breite) der Mitte eines Items zur Kartenmitte. */
export function distanceTo(box, view) {
  if (!box) return Infinity;
  const lat = (view[1] + view[3]) / 2;
  const dx = ((box[0] + box[2]) / 2 - (view[0] + view[2]) / 2) * Math.cos((lat * Math.PI) / 180);
  return dx * dx + ((box[1] + box[3]) / 2 - lat) ** 2;
}

/** Das Nächste zuerst; bei gleicher Lage (dieselbe Kachel) das Neuste. */
export function sortByDistance(items, view) {
  return items
    .map((item) => ({ item, distance: distanceTo(item.bbox, view) }))
    .sort((a, b) => (Math.abs(a.distance - b.distance) > 1e-12 ? a.distance - b.distance || 0 : String(b.item.date ?? '').localeCompare(String(a.item.date ?? ''))))
    .map(({ item }) => item);
}

const merge = (...lists) => [...new Map(lists.flat().map((item) => [item.id, item])).values()];

/** `view` um seine Mitte mit dem Faktor `scale` vergrössert oder verkleinert. */
function scaled([west, south, east, north], scale) {
  const [x, y, w, h] = [(west + east) / 2, (south + north) / 2, ((east - west) / 2) * scale, ((north - south) / 2) * scale];
  return [Math.max(-180, x - w), Math.max(-90, y - h), Math.min(180, x + w), Math.min(90, y + h)];
}

/**
 * Items im Rechteck `within`, das Nächste zur Mitte von `view` zuerst.
 * @param {(bbox: number[]) => Promise<{items: object[], more: boolean}>} find Eine Abfrage
 * @param {{view: number[], within?: number[], refine?: boolean}} options
 *   `within`: Umkreis (sonst der Ausschnitt selbst, dann ist dieser bereits leer);
 *   `refine: false`: nur sortieren (statische Kataloge, viele Abrufe je Suche)
 */
export async function searchNearest(find, { view, within = null, refine = true }) {
  const first = await find(within ?? view);
  let items = first.items;
  if (items.length && first.more && refine) {
    // Faktoren zum Ausschnitt: bei `low` nichts, bei `high` abgeschnitten.
    let low = within ? 1 : 0;
    let high = within ? Math.max(...[0, 1].map((k) => (within[k + 2] - within[k]) / Math.max(1e-9, view[k + 2] - view[k]))) : 1;
    for (let step = 0; step < MAX_STEPS && high > low * 1.05; step += 1) {
      const scale = low ? Math.sqrt(low * high) : high / 2;
      const found = await find(scaled(view, scale));
      items = merge(items, found.items);
      if (!found.items.length) low = scale;
      else if (found.more) high = scale;
      else break;
    }
  }
  return { ...first, items: sortByDistance(items, view) };
}
