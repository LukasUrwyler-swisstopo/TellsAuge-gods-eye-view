import { t } from '../i18n/index.js';

/**
 * @file Namen des Ribbons an einer Stelle: die Themen kurz (sie dürfen im
 * schmalsten Fenster nicht überlappen) mit einer Erklärung für Infotext und Pane,
 * und die Namen der Werkzeuge, die auch ausserhalb des Ribbons gebraucht werden
 * (Rezepte).
 * @module ui/ribbonNames
 */

const GROUPS = {
  project: [() => t('Project'), () => t('Open, save, share')],
  view: [() => t('View'), () => t('Go to places and back')],
  data: [() => t('Data', { context: 'tool group' }), () => t('Import, search and export')],
  selection: [() => t('Selection', { context: 'tool group' }), () => t('Choose features')],
  createFeatures: [() => t('Create/Edit Features'), () => t('Draw and change vector layers')],
  attributes: [() => t('Attributes', { context: 'tool group' }), () => t('Attribute table of vector layers')],
  vector: [() => t('Vector', { context: 'tool group' }), () => t('New layers from vector layers: buffer, clip, overlay')],
  analysis: [() => t('Analysis', { context: 'tool group' }), () => t('Query, measure, compare')],
  heights: [() => 'DEM', () => t('Height rasters: display and evaluate')],
  pointcloud: [() => 'PointCloud', () => t('Point clouds: rasterize, filter, evaluate')],
  models: [() => 'TIN · 3D', () => t('Triangulations and 3D models')],
  change: [() => 'Change', () => t('Changes between surveys')],
  simulation: [() => 'Sim', () => t('Simulations of floods and landslides')],
  workflow: [() => 'Workflow', () => t('Repeat work, watch for new flights')],
  create: [() => 'Layout', () => t('Maps and reports to print')],
};
/** Kurzer Name eines Themas. */
export const groupName = (key) => GROUPS[key][0]();
/** Was darin steht, in wenigen Wörtern. */
export const groupNote = (key) => GROUPS[key][1]();

const TOOLS = {
  'dsm-diff': () => t('DSM difference'),
  hillshade: () => t('Hillshade'),
  'slope-aspect': () => t('Slope & aspect'),
  contours: () => t('Contour lines'),
  'zonal-stats': () => t('Zonal statistics'),
  'raster-calc': () => t('Raster calculator'),
  viewshed: () => t('Viewshed'),
  flow: () => t('Flow paths & catchment'),
  'dsm-quality': () => t('DSM quality'),
  'pc-dsm': () => t('Rasterize point cloud'),
  'pc-ground': () => t('Ground filter (DTM)'),
  'pc-stats': () => t('Point cloud statistics'),
  'raster-tin': () => t('TIN from raster'),
  'pc-tin': () => t('TIN from point cloud'),
  'pc-splat': () => t('3D splatting'),
  'pc-wire': () => t('3D edge model'),
  'pc-brep': () => t('3D BRep'),
  coregister: () => t('Co-registration'),
  'volume-error': () => t('Volume with uncertainty'),
  'change-areas': () => t('Change areas'),
  m3c2: () => t('Compare point clouds (M3C2)'),
  'mass-balance': () => t('Glacier mass balance'),
  'event-report': () => t('Event dossier'),
  buffer: () => t('Buffer'),
  clip: () => t('Clip'),
  overlay: () => t('Overlay'),
  dissolve: () => t('Dissolve'),
  recipe: () => t('Recipe'),
  'flight-watch': () => t('New flights'),
};
/** Name eines Werkzeugs wie im Ribbon. */
export const toolName = (id) => TOOLS[id]?.() ?? id;
