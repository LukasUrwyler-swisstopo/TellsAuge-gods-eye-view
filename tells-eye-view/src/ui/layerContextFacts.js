/**
 * @file Steckbriefe für das Register "Kontext": je Layer ein Kurzbeschrieb,
 * Fakten (Datentyp, Auflösung, Bezugssystem, Zeitbezug, Bezug, Lizenz), die
 * passenden Werkzeuge des Ribbons und weitere Kontexte (Kontakte,
 * Raummissionen, Radio). Rein, ohne DOM; übersetzt wird beim Anzeigen.
 *
 * Quellen der Angaben: data/swisstopoOverlays.js (WMTS, Zeitreihen),
 * layers/swissSpecialFlights/model.js (STAC-Assets), layers/meteoswissRadar
 * (RZC-Komposit) sowie die Produktbeschriebe von swisstopo und MeteoSchweiz.
 * Werte mit `code: true` sind Codes/Fachbegriffe und bleiben unübersetzt.
 * @module ui/layerContextFacts
 */
import { msg } from '../i18n/index.js';

/** Bezeichnungen der Fakten. */
export const FACT_LABELS = Object.freeze({
  type: msg('Data type'),
  resolution: msg('Resolution'),
  crs: msg('Reference system'),
  heights: msg('Heights'),
  time: msg('Time'),
  updates: msg('Updates'),
  delivery: msg('Delivery'),
  coverage: msg('Coverage'),
  license: msg('License'),
});

/** Werkzeuge des Ribbons, auf die ein Steckbrief verweisen darf (ribbonTools.js). */
export const CONTEXT_TOOLS = Object.freeze([
  'stac-monitor',
  'data-info',
  'measure',
  'swipe',
  'profile',
  'hillshade',
  'slope-aspect',
  'contours',
  'zonal-stats',
  'pc-dsm',
  'pc-section',
  'pc-stats',
  'raster-tin',
  'pc-tin',
  'pc-splat',
  'pc-wire',
  'dsm-diff',
  'dsm-quality',
  'coregister',
  'volume-error',
  'change-areas',
  'mass-balance',
  'm3c2',
  'pc-ground',
  'raster-calc',
  'viewshed',
  'flow',
  'buffer',
  'clip',
  'overlay',
  'event-report',
  'point-series',
  'data-cube',
  'flood-sim',
  'rockslide-sim',
  'start-edit',
  'map-layout',
  'export',
]);

/** Weitere Kontexte im Register "Kontext" und welche Layer sie hinzufügen. */
export const LIVE_CONTEXTS = Object.freeze({
  contacts: Object.freeze(['flights', 'military', 'local-adsb', 'ais-live-vessels', 'military-installations']),
  missions: Object.freeze(['satellites', 'rocket-launches']),
  radio: Object.freeze(['radio']),
});

/** Welche weiteren Kontexte die eingeschalteten Layer hinzufügen. */
export function liveContextsFor(layerIds = []) {
  const on = new Set(layerIds);
  return Object.fromEntries(
    Object.entries(LIVE_CONTEXTS).map(([key, ids]) => [key, ids.some((id) => on.has(id))]),
  );
}

const fact = (key, value, code = false) => Object.freeze({ label: FACT_LABELS[key], value, code });

const LV95 = fact('crs', 'LV95 (EPSG:2056)', true);
const OGD_SWISSTOPO = fact('license', msg('OGD swisstopo: free use with attribution'));
const WMTS_3857 = fact('crs', msg('Data LV95 (EPSG:2056), shown as Web Mercator tiles (EPSG:3857)'));
const CURRENT_ONLY = fact('time', msg('Current state only (no time travel)'));

// Spezialbefliegungen: gemeinsame Fakten, je Produkt ergänzt.
const FLIGHT_TIME = fact('time', msg('All flights of the year the timeline points to (live: the latest year)'));
const FLIGHT_DELIVERY = fact('delivery', msg('STAC ch.swisstopo.spezialbefliegungen, read directly from the files (HTTP range)'));
const FLIGHT_RESOLUTION = fact('resolution', msg('Differs per flight (see Data info)'));
const ORDERS = Object.freeze({
  kry: msg('Order GLAMOS: glacier monitoring flights'),
  ram: msg('Order Rapid Mapping: documentation of natural events (e.g. landslides, debris flows)'),
});
const PRODUCTS = Object.freeze({
  hillshade: {
    about: msg('Hillshade of the surface model (DSM) of the special flights.'),
    facts: [fact('type', msg('COG, greyscale image (hillshade)')), FLIGHT_RESOLUTION, LV95, fact('heights', 'LN02', true)],
    tools: ['data-info', 'profile', 'stac-monitor', 'export'],
  },
  dsmRaster: {
    about: msg('Heights of the surface model (DSM), coloured by height.'),
    facts: [fact('type', msg('COG Float32, heights in metres')), FLIGHT_RESOLUTION, LV95, fact('heights', 'LN02', true)],
    tools: ['dsm-quality', 'coregister', 'dsm-diff', 'volume-error', 'change-areas', 'event-report', 'point-series', 'data-cube', 'profile', 'slope-aspect', 'contours', 'zonal-stats', 'data-info', 'stac-monitor', 'export'],
  },
  dsmDiff: {
    about: msg('Height change between two flights (DSM new − old): red = loss, green = gain; below ±1 m transparent.'),
    facts: [fact('type', msg('COG Float32, Δh in metres')), FLIGHT_RESOLUTION, LV95, fact('heights', 'LN02', true)],
    tools: ['data-info', 'profile', 'stac-monitor', 'export'],
  },
  pointcloud: {
    about: msg('Point cloud of the surface model (DSM) of the special flights.'),
    facts: [fact('type', msg('COPC (cloud-optimised LAZ), loaded by detail')), LV95, fact('heights', 'LN02', true)],
    tools: ['pc-ground', 'pc-dsm', 'm3c2', 'pc-section', 'pc-stats', 'pc-tin', 'pc-splat', 'pc-wire', 'measure', 'data-info', 'stac-monitor', 'export'],
  },
  dop: {
    about: msg('Orthophoto mosaics of the special flights. From 2026 with near infrared (RGBN): bands RGB or NRG.'),
    facts: [fact('type', msg('COG 8 bit, RGB (up to 2025) or RGBN (from 2026)')), FLIGHT_RESOLUTION, LV95],
    tools: ['swipe', 'data-cube', 'data-info', 'stac-monitor', 'export', 'map-layout'],
  },
  qdop: {
    about: msg('Quick orthophoto: processed quickly after an event, ahead of the final orthophoto.'),
    facts: [fact('type', msg('COG 8 bit, RGB')), FLIGHT_RESOLUTION, LV95],
    tools: ['swipe', 'data-cube', 'data-info', 'stac-monitor', 'export', 'map-layout'],
  },
});
const SPECIAL_FLIGHTS = Object.freeze({
  'ch-glamos-dsm': ['kry', 'hillshade'],
  'ch-glamos-dsm-raster': ['kry', 'dsmRaster'],
  'ch-glamos-pointcloud': ['kry', 'pointcloud'],
  'ch-glamos-dop': ['kry', 'dop'],
  'ch-rm-dsm': ['ram', 'hillshade'],
  'ch-rm-dsm-raster': ['ram', 'dsmRaster'],
  'ch-rm-dsm-diff': ['ram', 'dsmDiff'],
  'ch-rm-pointcloud': ['ram', 'pointcloud'],
  'ch-rm-dop': ['ram', 'dop'],
  'ch-rm-qdop': ['ram', 'qdop'],
});

/** Steckbriefe der übrigen Layer (Tell’s Auge: die Schweizer zuerst). */
const LAYER_FACTS = {
  'ch-swissimage': {
    about: msg('Orthophoto mosaic of Switzerland and Liechtenstein: aerial images corrected for terrain, true to scale.'),
    facts: [
      fact('type', msg('Image, RGB orthophoto')),
      fact('resolution', msg('10 cm (older years coarser)')),
      WMTS_3857,
      fact('time', msg('Follows the timeline: live the current state, otherwise the nearest year (1926–2025)')),
      fact('updates', msg('Every three years per region')),
      fact('delivery', msg('WMTS geo.admin.ch; raw data as 1 km COG tiles via STAC')),
      OGD_SWISSTOPO,
    ],
    tools: ['swipe', 'data-info', 'map-layout'],
  },
  'ch-landeskarte': {
    about: msg('Swiss national maps in colour; the scale changes with the zoom.'),
    facts: [
      fact('type', msg('Image, map (raster)')),
      WMTS_3857,
      fact('time', msg('Follows the timeline: live the current map, otherwise the journey-through-time maps (1844–2021)')),
      fact('delivery', 'WMTS geo.admin.ch', true),
      OGD_SWISSTOPO,
    ],
    tools: ['swipe', 'data-info', 'map-layout'],
  },
  'ch-swissalti3d-relief': {
    about: msg('Hillshade of the terrain model swissALTI3D: the bare ground without vegetation and buildings.'),
    facts: [
      fact('type', msg('Image, hillshade of a terrain model (DTM)')),
      fact('resolution', msg('Model 0.5 m (also 2 m)')),
      WMTS_3857,
      fact('heights', 'LN02', true),
      CURRENT_ONLY,
      fact('delivery', msg('WMTS geo.admin.ch; raw data as 1 km COG tiles via STAC')),
      OGD_SWISSTOPO,
    ],
    tools: ['data-info', 'profile'],
  },
  'ch-swisssurface3d-relief': {
    about: msg('Multidirectional hillshade of the surface model swissSURFACE3D Raster: ground with vegetation and buildings.'),
    facts: [
      fact('type', msg('Image, hillshade of a surface model (DSM)')),
      fact('resolution', msg('Model 0.5 m')),
      WMTS_3857,
      fact('heights', 'LN02', true),
      CURRENT_ONLY,
      fact('delivery', msg('WMTS geo.admin.ch; raw data as 1 km COG tiles via STAC')),
      OGD_SWISSTOPO,
    ],
    tools: ['data-info'],
  },
  'ch-swissalti3d-raster': {
    about: msg('Heights of the terrain model swissALTI3D (bare ground without vegetation and buildings), coloured by height. Switched on, it is an input for all height tools.'),
    facts: [
      fact('type', msg('COG Float32, heights in metres')),
      fact('resolution', msg('Model 0.5 m')),
      LV95,
      fact('heights', 'LN02', true),
      fact('time', msg('Newest edition of each 1 km tile (see Data info)')),
      fact('delivery', 'STAC ch.swisstopo.swissalti3d', true),
      OGD_SWISSTOPO,
    ],
    tools: ['profile', 'hillshade', 'slope-aspect', 'contours', 'zonal-stats', 'viewshed', 'flow', 'raster-calc', 'raster-tin', 'flood-sim', 'rockslide-sim', 'data-info', 'export'],
  },
  'ch-swisssurface3d-raster': {
    about: msg('Heights of the surface model swissSURFACE3D (ground with vegetation and buildings), coloured by height. Switched on, it is an input for all height tools.'),
    facts: [
      fact('type', msg('COG Float32, heights in metres')),
      fact('resolution', msg('Model 0.5 m')),
      LV95,
      fact('heights', 'LN02', true),
      fact('time', msg('Newest edition of each 1 km tile (see Data info)')),
      fact('delivery', 'STAC ch.swisstopo.swisssurface3d-raster', true),
      OGD_SWISSTOPO,
    ],
    tools: ['profile', 'dsm-diff', 'viewshed', 'hillshade', 'zonal-stats', 'raster-tin', 'data-info', 'export'],
  },
  'ch-meteoswiss-radar': {
    about: msg('Precipitation radar composite of MeteoSwiss (PRECIP, RZC): precipitation intensity over Switzerland and its surroundings.'),
    facts: [
      fact('type', msg('Raster, precipitation intensity')),
      fact('resolution', msg('1 km grid')),
      fact('crs', msg('Grid in LV95, computed into Web Mercator tiles')),
      fact('updates', msg('Every 5 minutes')),
      fact('time', msg('Follows the timeline: live the latest composite')),
      fact('delivery', 'STAC ch.meteoschweiz.ogd-radar-precip (HDF5)', true),
      fact('license', msg('OGD MeteoSwiss: free use with attribution')),
    ],
    tools: ['data-info'],
  },
  'ch-dsm-diff': {
    about: msg('Result of the DSM difference tool (DSM-1 − DSM-2). Exists only in this session.'),
    facts: [
      fact('type', msg('Raster Float32, Δh in metres (download as COG/TIFF)')),
      LV95,
      fact('time', msg('The two flights chosen in the tool')),
    ],
    tools: ['volume-error', 'change-areas', 'event-report', 'data-info', 'profile', 'dsm-diff', 'export'],
  },
  'analysis-results': {
    about: msg('Results of the raster, point cloud and 3D tools, e.g. hillshade, contour lines or TIN. They exist only in this session; save them with Export.'),
    facts: [
      fact('type', msg('Raster, lines, TIN or 3D model; the export offers the matching formats')),
      LV95,
    ],
    tools: ['data-info', 'export', 'map-layout'],
  },
  drawings: {
    about: msg('Areas, lines and pins drawn with the Draw tool. Exist only in this session.'),
    facts: [
      fact('type', msg('Vector: areas, lines, pins (export as KML / Shapefile)')),
      fact('crs', 'WGS 84 (EPSG:4326)', true),
    ],
    tools: ['start-edit', 'zonal-stats', 'buffer', 'export', 'map-layout'],
  },
  'feature-layers': {
    about: msg('Your own vector layers from "Create/Edit Features": new layers and edited copies of calculated lines. Exist only in this session; save them with Export.'),
    facts: [
      fact('type', msg('Vector: polygons, lines, points with attributes')),
      fact('crs', 'WGS 84 (EPSG:4326)', true),
    ],
    tools: ['start-edit', 'buffer', 'clip', 'overlay', 'zonal-stats', 'export', 'map-layout'],
  },
  'imported-layers': {
    about: msg('Your own data from Import: files from this computer stay on this device, online sources are read from their URL.'),
    facts: [
      fact('type', 'GeoJSON, GeoPackage, Shapefile, KML, KMZ, GPX, GeoTIFF (.tif), COPC (.laz)', true),
      fact('crs', msg('Vectors WGS 84; COG and COPC in LV95 (EPSG:2056)')),
    ],
    tools: ['data-info', 'start-edit', 'buffer', 'clip', 'overlay', 'measure', 'map-layout'],
  },
  flights: { tools: ['data-info'], live: 'contacts' },
  military: { tools: ['data-info'], live: 'contacts' },
  'local-adsb': { tools: ['data-info'], live: 'contacts' },
  'ais-live-vessels': { tools: ['data-info'], live: 'contacts' },
  'military-installations': { tools: ['data-info'], live: 'contacts' },
  satellites: { tools: ['data-info'], live: 'missions' },
  'rocket-launches': { tools: ['data-info'], live: 'missions' },
  radio: { live: 'radio' },
};

/** Was ein weiterer Kontext bietet (für den Hinweis im Steckbrief). */
export const LIVE_CONTEXT_TEXT = Object.freeze({
  contacts: msg('CONTACTS below: the nearest aircraft, vessels and sites, one after the other'),
  missions: msg('SPACE MISSIONS below: launches and orbital objects'),
  radio: msg('RADIO below: internet radio and local SDR'),
});

const EMPTY = Object.freeze({ about: '', order: '', facts: Object.freeze([]), tools: Object.freeze([]), live: null });

/**
 * Steckbrief eines Layers: `{about, order, facts: [{label, value, code}],
 * tools: [toolId], live: 'contacts'|'missions'|'radio'|null}`. Unbekannte
 * Layer bekommen einen leeren Steckbrief (der Kontext zeigt dann nur Stand,
 * Legende und Quelle).
 */
export function layerContextFacts(layerId) {
  const flight = SPECIAL_FLIGHTS[layerId];
  if (flight) {
    const [order, product] = flight;
    const entry = PRODUCTS[product];
    return {
      about: entry.about,
      order: ORDERS[order],
      facts: [...entry.facts, FLIGHT_TIME, FLIGHT_DELIVERY, OGD_SWISSTOPO],
      tools: [...entry.tools],
      live: null,
    };
  }
  const entry = LAYER_FACTS[layerId];
  if (!entry) return EMPTY;
  return {
    about: entry.about ?? '',
    order: '',
    facts: [...(entry.facts ?? [])],
    tools: [...(entry.tools ?? [])],
    live: entry.live ?? null,
  };
}

/** Steckbriefe der Basemaps (Hintergrund). */
const BASEMAP_FACTS = {
  photoreal: [
    fact('type', msg('3D mesh (OGC 3D Tiles) with buildings and vegetation')),
    fact('coverage', msg('Worldwide; detail differs by region')),
  ],
  swisstopo: [
    fact('type', msg('Terrain swissALTI3D with orthophoto SWISSIMAGE')),
    fact('heights', 'LN02', true),
    OGD_SWISSTOPO,
  ],
  'esri-imagery': [fact('type', msg('Satellite and aerial images')), fact('coverage', msg('Worldwide'))],
  osm: [fact('type', msg('Map (OpenStreetMap)')), fact('license', 'ODbL', true)],
  'bing-aerial': [fact('type', msg('Satellite and aerial images')), fact('coverage', msg('Worldwide'))],
  'bing-labels': [fact('type', msg('Satellite and aerial images with labels')), fact('coverage', msg('Worldwide'))],
};

/** Fakten einer Basemap (leer, wenn unbekannt). */
export function basemapContextFacts(basemapId) {
  return [...(BASEMAP_FACTS[basemapId] ?? [])];
}

/**
 * Symbole im Register "Kontext": statt der Farbemojis der Layer dasselbe
 * Motiv als Material Symbol, blau wie die Werkzeuge im Ribbon. Gefüllt; die
 * Reliefschattierungen (Hillshade) als Umriss, damit sie sich vom
 * DSM-Raster (gleiches Motiv, gefüllt) unterscheiden. Ohne Eintrag bleibt
 * das Zeichen des Layers (blau eingefärbt).
 */
export const CONTEXT_GLYPHS = Object.freeze({
  '📷': 'photo_camera',
  '⛰️': 'landscape',
  '🏔️': 'landscape',
  '🌲': 'forest',
  '✨': 'auto_awesome',
  '⚡': 'bolt',
  '🗺️': 'map',
  '🌧️': 'rainy',
  '⬆': 'upload_file',
  '✈️': 'flight',
  '🎖️': 'military_tech',
  '📡': 'cell_tower',
  '🚀': 'rocket_launch',
  '🛰️': 'satellite_alt',
  '🛰': 'satellite_alt',
  '🔥': 'local_fire_department',
  '📹': 'videocam',
  '🚗': 'directions_car',
  '🚌': 'directions_bus',
  '🚲': 'pedal_bike',
  '🚫': 'block',
  '🌋': 'volcano',
  '🌬': 'air',
});

/** Reliefschattierungen: Symbol als Umriss. */
export const OUTLINE_LAYERS = Object.freeze([
  'ch-glamos-dsm',
  'ch-rm-dsm',
  'ch-swissalti3d-relief',
  'ch-swisssurface3d-relief',
]);

/**
 * Symbol eines Layers im Register "Kontext": `{glyph, fill}` (Material
 * Symbol) oder `{text}` (das eigene Zeichen, z. B. "±").
 */
export function contextIcon(layerId, icon = '') {
  const glyph = CONTEXT_GLYPHS[String(icon).trim()];
  return glyph ? { glyph, fill: !OUTLINE_LAYERS.includes(layerId) } : { text: icon };
}
