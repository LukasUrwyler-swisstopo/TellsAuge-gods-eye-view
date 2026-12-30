/**
 * @file Fragt nach dem Zeichnen eines Perimeters nach seinem Namen (Pop-up
 * PerimeterNamePrompt.vue; Vorgabe von Lukas, 2026-12-29).
 * @module gisTools/perimeterName
 */

/**
 * @param {{publish: (view: object|null) => void, connect: (actions: object) => Function}} options
 * @returns {{ask: (suggestion: string) => Promise<string>, destroy: Function}}
 */
export function initPerimeterName({ publish, connect }) {
  /** Die offene Frage: {suggestion, resolve}, oder null. */
  let open = null;
  /** Ohne Namen gilt der Vorschlag. */
  function answer(name) {
    const { suggestion, resolve } = open ?? {};
    if (!resolve) return;
    open = null;
    publish(null);
    resolve(String(name ?? '').trim().slice(0, 80) || suggestion);
  }
  const disconnect = connect({ namePerimeter: answer });
  return {
    /** @param {'line'} [kind] was benannt wird; sonst ein Perimeter */
    ask(suggestion, kind) {
      // Schon der nächste Perimeter gezeichnet: der vorige behält den Vorschlag.
      answer('');
      return new Promise((resolve) => {
        open = { suggestion, resolve };
        publish({ suggestion, ...(kind ? { kind } : {}) });
      });
    },
    destroy() {
      answer('');
      disconnect?.();
    },
  };
}
