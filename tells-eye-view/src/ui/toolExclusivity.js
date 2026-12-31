/**
 * @file Immer nur ein Werkzeug aktiv: Wird im Ribbon ein Werkzeug gewählt,
 * werden alle anderen abgewählt (wie in ArcGIS Pro). Sonst hält z.B.
 * Data-Info den Mauszeiger, und das Höhenprofil kann keine Linie zeichnen.
 *
 * Jedes Werkzeug nennt, woran man sieht, dass es aktiv ist (Display-Store
 * bzw. Register), und wie es sich abwählt. Ein Kartenwerkzeug holt
 * ausserdem die Karte nach vorne (Register "Normal").
 * @module ui/toolExclusivity
 */

export const STAC_MONITOR_TOOL = 'stac-monitor';

/** @type {ReadonlyArray<{id: string, active: Function, close: Function}>} */
export const EXCLUSIVE_TOOLS = Object.freeze([
  // Asset-Wahl per Klick: gibt den Zeiger zuerst frei (geoprocessing/assetPick.js).
  { id: 'asset-pick', active: (d) => Boolean(d.assetPick), close: (d) => d.act('stopAssetPick') },
  {
    id: 'coordinate-entry',
    active: (d) => Boolean(d.coordinateEntry?.open),
    close: (d) => d.act('toggleCoordinateEntry'),
  },
  {
    id: 'data-info',
    active: (d) => d.probe?.active === 'data-info',
    close: (d) => d.act('toggleProbe', 'data-info'),
  },
  {
    id: 'coordinates',
    active: (d) => d.probe?.active === 'coordinates',
    close: (d) => d.act('toggleProbe', 'coordinates'),
  },
  { id: 'measure', active: (d) => Boolean(d.measure?.open), close: (d) => d.act('closeMeasure') },
  { id: 'profile', active: (d) => Boolean(d.profileTool?.dialog?.open), close: (d) => d.act('closeProfileTool') },
  { id: 'dsm-diff', active: (d) => Boolean(d.dsmDiff?.open), close: (d) => d.act('closeDsmDiff') },
  { id: 'swipe', active: (d) => Boolean(d.swipe?.open), close: (d) => d.act('closeSwipe') },
  {
    id: STAC_MONITOR_TOOL,
    // STAC-Monitor 1, 2 …: irgendeines seiner Register ist vorne.
    active: (d, w) =>
      w?.active === STAC_MONITOR_TOOL ||
      Boolean(w?.tabs?.find?.((tab) => tab.id === w?.active)?.kind === 'stac-monitor'),
    // Das Register bleibt offen; die Karte kommt nach vorne.
    close: (d, w) => w?.activate(null),
  },
  // Selection und Edit Features: das Kartenwerkzeug, nicht die Editier-Sitzung.
  { id: 'feature-tool', active: (d) => Boolean(d.features?.tool), close: (d) => d.act('stopFeatureTool') },
  { id: 'draw', active: (d) => Boolean(d.draw?.active), close: (d) => d.act('toggleDraw') },
  { id: 'map-layout', active: (d) => Boolean(d.mapLayout?.dialog?.open), close: (d) => d.act('closeMapLayout') },
  { id: 'export', active: (d) => Boolean(d.assetExport?.open), close: (d) => d.act('closeAssetExport') },
  // Raster- und Punktwolken-Funktionen, STAC-Suche (gisTools/), Simulationen (simulation/).
  ...['stac-search', 'contours', 'hillshade', 'slope-aspect', 'zonal-stats', 'point-series', 'pc-dsm', 'pc-stats', 'pc-section', 'pc-splat', 'pc-wire', 'pc-brep', 'pc-tin', 'raster-tin', 'edit-tin', 'vpc', 'flood-sim', 'rockslide-sim', 'data-cube'].map((id) => ({
    id,
    active: (d) => Boolean(d.gisTools?.[id]?.open),
    close: (d) => d.act('closeGisTool', id),
  })),
]);

/** Die gerade aktiven Werkzeuge (Ids). */
export function activeTools(display, workspace) {
  return EXCLUSIVE_TOOLS.filter((tool) => tool.active(display, workspace)).map((tool) => tool.id);
}

/**
 * Werkzeug `id` wählen: alle anderen abwählen, dann `open()`.
 * @param {string} id Eine Id aus `EXCLUSIVE_TOOLS`.
 * @param {() => void} open Öffnet bzw. schaltet das Werkzeug ein.
 * @param {{display: object, workspace?: object}} context Display-Store und Register.
 */
export function activateTool(id, open, { display, workspace = null }) {
  for (const tool of EXCLUSIVE_TOOLS) {
    if (tool.id === id || !tool.active(display, workspace)) continue;
    try {
      tool.close(display, workspace);
    } catch (error) {
      console.warn(`[Tools] ${tool.id} could not be closed:`, error);
    }
  }
  // Kartenwerkzeuge brauchen die Karte: ein anderes Register (Höhenprofil,
  // STAC-Monitor) tritt zurück.
  if (id !== STAC_MONITOR_TOOL && workspace?.active) workspace.activate(null);
  open();
}
