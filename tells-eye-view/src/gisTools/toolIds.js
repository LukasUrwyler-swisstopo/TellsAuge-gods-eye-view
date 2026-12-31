/**
 * @file Die Ids der Werkzeuge aus gisTools/index.js. Eigene Datei ohne Importe, damit
 * Ribbon, Pane und Werkzeugwahl dieselbe Liste benutzen.
 * @module gisTools/toolIds
 */
export const GIS_TOOL_IDS = Object.freeze([
  'stac-search',
  'contours',
  'hillshade',
  'slope-aspect',
  'zonal-stats',
  'raster-calc',
  'viewshed',
  'flow',
  'dsm-quality',
  'point-series',
  'pc-dsm',
  'pc-ground',
  'pc-stats',
  'pc-section',
  'pc-splat',
  'pc-wire',
  'pc-brep',
  'pc-tin',
  'raster-tin',
  'edit-tin',
  'vpc',
  'flood-sim',
  'rockslide-sim',
  'data-cube',
  // Change (change/)
  'coregister',
  'volume-error',
  'change-areas',
  'm3c2',
  'mass-balance',
  'event-report',
  // Vector (features/vectorTools.js)
  'buffer',
  'clip',
  'overlay',
  'dissolve',
  // Workflow (workflow/)
  'recipe',
  'flight-watch',
]);

/** Werkzeuge, die ihren Bericht als Pop-up zeigen (ZonalReportDialog.vue), mit dem Symbol. */
export const REPORT_TOOLS = Object.freeze({
  'flood-sim': 'flood',
  'rockslide-sim': 'landslide',
  'data-cube': 'view_in_ar',
  'dsm-quality': 'verified',
  coregister: 'recenter',
  'volume-error': 'balance',
  'change-areas': 'conversion_path',
  m3c2: 'compare_arrows',
  'mass-balance': 'ac_unit',
  'event-report': 'summarize',
});
