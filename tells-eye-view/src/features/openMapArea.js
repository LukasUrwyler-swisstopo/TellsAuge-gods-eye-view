/** Register über der Karte und Statusleiste darunter (arcgis.css: --agp-tab-h, --agp-status-h). */
const TABS = 32;
const STATUS = 28;
/** Mindestens so viel Karte bleibt, auch bei sehr breiten Panes. */
const LEAST = 120;

/**
 * Der Teil der Karte, den Ribbon, Panes und Statusleiste frei lassen (die Karte
 * selbst reicht unter ihnen durch), in Pixeln ab ihrer Ecke.
 * @param {HTMLElement} container
 * @param {{width: number, height: number}} size
 * @returns {{x0: number, y0: number, x1: number, y1: number}}
 */
export function openMapArea(container, { width, height }, documentRef = globalThis.document) {
  const own = container.getBoundingClientRect();
  const rectOf = (id) => {
    const rect = documentRef.getElementById(id)?.getBoundingClientRect();
    return rect?.height ? rect : null;
  };
  const [left, right] = [rectOf('left-panel-stack'), rectOf('right-context-rail')];
  const x0 = left ? Math.min(Math.max(0, left.right - own.left), width - LEAST) : 0;
  const x1 = right ? Math.max(Math.min(width, right.left - own.left), x0 + LEAST) : width;
  const top = left ?? right;
  const y0 = top ? Math.min(Math.max(0, top.top - own.top + TABS), height - LEAST) : 0;
  return { x0, y0, x1, y1: Math.max(y0 + LEAST, height - STATUS) };
}
