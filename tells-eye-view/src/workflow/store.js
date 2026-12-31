/**
 * @file Kleine Listen im Speicher des Browsers (Rezepte, beobachtete Gebiete).
 * Ist er gesperrt oder voll, gelten sie nur für diese Sitzung.
 * @module workflow/store
 */

/**
 * @param {string} key
 * @param {(entry: object) => boolean} valid verwirft fremde und alte Einträge
 * @param {Storage|null} [storage]
 */
export function createListStore(key, valid, storage = globalThis.localStorage ?? null) {
  let list = [];
  try {
    const stored = JSON.parse(storage?.getItem?.(key) || '[]');
    if (Array.isArray(stored)) list = stored.filter((entry) => entry && valid(entry));
  } catch (error) {
    console.warn(`[Workflow] ${key} not readable:`, error);
  }
  return {
    list: () => list,
    save(next) {
      list = next;
      try {
        storage?.setItem?.(key, JSON.stringify(list));
      } catch (error) {
        console.warn(`[Workflow] ${key} not stored:`, error);
      }
    },
  };
}

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
