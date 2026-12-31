// Adaptives Ribbon (wie ArcGIS Pro / Office): passt das Ribbon nicht ins
// Fenster, wechseln die Werkzeuggruppen von rechts nach links zuerst auf
// kleine Schaltflächen (Symbol und Name, drei je Spalte), danach auf reine
// Symbole (der Name bleibt als Tooltip und für Screenreader); reicht auch das
// nicht, stehen die Symbole dreizeilig, und erst zuletzt kürzt sich die
// Gruppenbeschriftung: Ein Thema soll am Namen erkennbar bleiben. Wird das Fenster
// wieder breiter, kehren sie zur grossen Form zurück. Die Darstellung steht in
// arcgis.css (.ribbon-compact / .ribbon-icons / .ribbon-dense / .ribbon-tight).

/** Gruppen, die schrumpfen dürfen; "Viewer" und "CRS/Modell" bleiben gross. */
export const RIBBON_FIT_GROUPS = Object.freeze([
  'project-ribbon',
  'view-ribbon',
  'data-ribbon',
  'location-bar',
  'selection-ribbon',
  'create-features-ribbon',
  'attributes-ribbon',
  'vector-ribbon',
  'analysis-ribbon',
  'heights-ribbon',
  'pointcloud-ribbon',
  'models-ribbon',
  'change-ribbon',
  'simulation-ribbon',
  'workflow-ribbon',
  'create-ribbon',
]);
/** Kleine Schaltflächen je Spalte. */
export const RIBBON_ROWS = 3;
/** Nur Symbole: zwei grössere je Spalte, im schmalsten Fenster drei. */
export const ICON_ROWS = 2;
/**
 * Gruppen mit mehr als so vielen Werkzeugen stehen immer klein, nur mit
 * Symbolen; Name und Beschreibung im Infotext (Vorgabe von Lukas, 2026-12-26).
 */
export const MAX_LARGE_TOOLS = 3;
/** Immer klein, auch mit weniger Werkzeugen (Vorgabe von Lukas, 2026-12-27). */
const ALWAYS_SMALL = new Set(['project-ribbon']);
/**
 * Gross mit Namen, auch mit mehr Werkzeugen, und zuletzt verkleinert: Add Data,
 * STAC-Suche, STAC-GLAMOS/RM und Export (Vorgabe von Lukas, 2026-12-28).
 */
const KEEP_LARGE = new Set(['data-ribbon']);
export const baseLevel = (count, id = '') => (!KEEP_LARGE.has(id) && (count > MAX_LARGE_TOOLS || ALWAYS_SMALL.has(id)) ? 2 : 0);
export const RIBBON_SIZES = Object.freeze(['large', 'compact', 'icons', 'dense', 'tight']);

const toolCount = (el) =>
  el.id === 'location-bar'
    ? el.querySelectorAll('.location-toolbar > :is(.analysis-tool, .dock-tray-toggle)').length
    : el.querySelectorAll(':scope > .analysis-tool').length;

/**
 * Die Reihenfolge der Schritte für Gruppen von links nach rechts: zuerst jede
 * Gruppe von rechts her klein, dann von rechts her nur Symbole, dann dreizeilig, zuletzt schmale Titel. Eine Gruppe
 * mit nur einem Werkzeug ("Teilen") überspringt "klein": das spart nichts.
 * @template T
 * @param {T[]} groups
 * @param {(group: T) => number} [count] Werkzeuge einer Gruppe.
 * @returns {{group: T, level: number}[]}
 */
export function ribbonFitSteps(groups, count = () => 2) {
  const rightToLeft = [...groups].reverse();
  return [1, 2, 3, 4].flatMap((level) =>
    rightToLeft.filter((group) => level >= 2 || count(group) > 1).map((group) => ({ group, level })),
  );
}

/** Setzt eine Gruppe auf eine Grösse (0 gross, 1 klein, 2 nur Symbole, 3 dreizeilig, 4 dazu schmaler Titel). */
export function applyRibbonSize(el, level) {
  el.classList.toggle('ribbon-compact', level >= 1);
  el.classList.toggle('ribbon-icons', level >= 2);
  el.classList.toggle('ribbon-dense', level >= 3);
  el.classList.toggle('ribbon-tight', level >= 4);
  if (level >= 1) {
    const rows = level === 2 ? ICON_ROWS : RIBBON_ROWS;
    el.style.setProperty('--ribbon-rows', String(rows));
    el.style.setProperty('--ribbon-cols', String(Math.max(1, Math.ceil(toolCount(el) / rows))));
  } else {
    el.style.removeProperty('--ribbon-rows');
    el.style.removeProperty('--ribbon-cols');
  }
  el.dataset.ribbonSize = RIBBON_SIZES[level];
}

/**
 * Hält das Ribbon im Fenster. Gibt eine Funktion zurück, die alles wieder löst.
 * @param {HTMLElement} dock  #command-dock
 * @param {{margin?: number, win?: Window}} [options]
 */
export function attachRibbonFit(dock, { margin = 8, win = globalThis.window } = {}) {
  if (!dock || !win) return () => {};
  let frame = 0;
  let lastWidth = -1;
  const groups = () =>
    RIBBON_FIT_GROUPS.map((id) => dock.querySelector(`:scope > #${id}`))
      .filter((el) => el && el.offsetParent !== null);
  const limit = () => (win.document?.documentElement?.clientWidth || win.innerWidth) - margin;
  // In Layout-Koordinaten messen, nicht mit getBoundingClientRect: das
  // Lade-Intro skaliert die Oberfläche (transform), sonst "passt" alles und
  // nach dem Intro meldet der ResizeObserver keine neue Breite. Der Dock wird
  // höchstens so breit wie der Platz bis zum Fensterrand; was darüber
  // hinausragt, zählt nur scrollWidth.
  const fits = () => {
    const left = Number.parseFloat(win.getComputedStyle?.(dock)?.left);
    const width = Math.max(dock.offsetWidth, dock.scrollWidth || 0);
    return (Number.isFinite(left) ? left : dock.getBoundingClientRect().left) + width <= limit();
  };

  const fit = () => {
    frame = 0;
    try {
      const list = groups();
      for (const el of list) applyRibbonSize(el, baseLevel(toolCount(el), el.id));
      if (list.length && !fits()) {
        // Visuelle Reihenfolge (CSS order), nicht die im DOM.
        list.sort((a, b) => a.offsetLeft - b.offsetLeft);
        const kept = list.filter((el) => KEEP_LARGE.has(el.id));
        const others = ribbonFitSteps(list.filter((el) => !kept.includes(el)), toolCount);
        // Gekürzte Themennamen erst, wenn auch "Daten" nur noch Symbole zeigt.
        const steps = [...others.filter(({ level }) => level < 4), ...ribbonFitSteps(kept, toolCount), ...others.filter(({ level }) => level === 4)];
        for (const { group, level } of steps) {
          if (level <= baseLevel(toolCount(group), group.id)) continue;
          const before = group.offsetWidth;
          applyRibbonSize(group, level);
          // Dreizeilig ohne Gewinn (der Titel gibt die Breite vor): grössere Symbole behalten.
          if (level === 3 && group.offsetWidth >= before) applyRibbonSize(group, 2);
          else if (fits()) break;
        }
      }
      // "CRS/Modell" (eigenes Element) steht rechts neben "Projekt" und "Ansicht" (arcgis.css).
      const before = list.filter((el) => ['project-ribbon', 'view-ribbon'].includes(el.id)).reduce((sum, el) => sum + (el.offsetWidth || 0), 0);
      if (before) win.document?.documentElement?.style.setProperty('--agp-before-projection-w', `${before}px`);
      lastWidth = dock.offsetWidth;
    } catch (error) {
      console.warn('[Ribbon] Anpassen an die Fensterbreite fehlgeschlagen', error);
    }
  };
  const schedule = () => {
    if (!frame) frame = win.requestAnimationFrame(fit);
  };

  win.addEventListener('resize', schedule);
  // Eigene Änderungen ergeben am Ende dieselbe Breite und lösen nichts aus;
  // neue oder umbenannte Werkzeuge (Sprache, Bereich "Werkzeuge") schon.
  const observer =
    typeof win.ResizeObserver === 'function'
      ? new win.ResizeObserver((entries) => {
          const width = entries[0]?.contentRect?.width ?? -1;
          if (Math.abs(width - lastWidth) >= 1) schedule();
        })
      : null;
  observer?.observe(dock);
  // Die Symbolschrift kommt später: erst dann stimmen die Breiten.
  win.document?.fonts?.ready?.then(schedule, () => {});
  schedule();

  return () => {
    win.removeEventListener('resize', schedule);
    observer?.disconnect();
    if (frame) win.cancelAnimationFrame(frame);
    frame = 0;
    for (const el of groups()) applyRibbonSize(el, 0);
  };
}
