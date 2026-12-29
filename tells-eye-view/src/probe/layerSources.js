import {
  ACARTIA_CREDIT,
  DATA_CREDITS,
  OSM_CREDIT,
  OSM_PLACES_CREDIT,
  TOMTOM_CREDIT,
} from '../data/dataCredits.js';
import { formatUtc } from './probeModel.js';

/**
 * @file Data-Info für alle Layer: die Quelle jedes Layers (aus den
 * Quellenangaben der App, `data/dataCredits.js` bzw. DATA_SOURCES.md) und
 * für angeklickte Objekte direkte Links auf ihre Daten.
 *
 * Die Links auf einzelne Objekte zeigen auf die Dienste, aus denen die App
 * die Daten tatsächlich bezieht (z.B. die USGS-Ereignisseite eines Bebens,
 * die OpenSky- bzw. adsb.lol-Abfrage eines Flugzeugs, der CelesTrak-
 * Datensatz eines Satelliten, die GBFS-Datei einer Velo-Station).
 * @module probe/layerSources
 */

const CREDITS = new Map(
  [...DATA_CREDITS, OSM_CREDIT, ACARTIA_CREDIT, TOMTOM_CREDIT, OSM_PLACES_CREDIT].map(
    (credit) => [credit.key, credit],
  ),
);

/** Quellen (Schlüssel in `DATA_CREDITS`) je Layer. */
export const LAYER_SOURCE_KEYS = Object.freeze({
  satellites: ['celestrak', 'ucs-satellite-database'],
  flights: ['opensky', 'adsblol', 'adsbdb', 'planespotters'],
  military: ['adsblol', 'adsbdb', 'planespotters'],
  'local-adsb': ['adsbdb'],
  'ais-live-vessels': ['aisstream'],
  traffic: ['tomtom', 'openstreetmap'],
  transit: ['gtfs-rt'],
  bikeshare: ['gbfs', 'urbansharing-gbfs', 'entur-mobility-gbfs', 'jcdecaux-gbfs'],
  'recent-imagery': ['nasa-gibs'],
  'street-level': ['mapillary', 'google-street-view', 'kartaview', 'panoramax'],
  'alpr-cameras': ['openstreetmap'],
  'military-installations': ['openstreetmap', 'overture-military-names'],
  'drone-airspace': ['faa-sua'],
  'local-datacenters': ['openstreetmap'],
  'telegeography-submarine-cables': ['telegeography'],
  'local-dams': ['dams', 'openstreetmap'],
  'sea-marks': ['openseamap'],
  'ski-pistes': ['opensnowmap'],
  'rocket-launches': ['launch-library-2'],
  earthquakes: ['usgs'],
  'local-firms': ['firms'],
  'fire-perimeters': ['wfigs'],
  'gnss-integrity': ['adsblol'],
  's2-ghostmaps': ['s2-ghostmaps'],
  'wildlife-sightings': ['inaturalist', 'acartia'],
  'air-quality': ['eccc-aqhi'],
  wind: ['wind-gfs', 'ecmwf-ifs'],
  'weather-radar': ['weather-noaa'],
  'weather-satellite': ['weather-noaa'],
  'weather-lightning': ['weather-lightning'],
  'weather-cyclones': ['weather-cyclones'],
  directions: ['osrm-routing', 'photon-geocoder'],
  'osm-places': ['osm-places', 'photon-geocoder'],
  radio: ['radio-browser'],
});

const STAC_BROWSER = 'https://data.geo.admin.ch/browser/index.html#/collections';
const SWISSTOPO_TEXT = 'swisstopo, Open Government Data (geo.admin.ch)';

/** Die Schweizer Layer (eigene Quellen, nicht in DATA_CREDITS). */
const SWISS_SOURCES = {
  'ch-swissimage': {
    text: `SWISSIMAGE · ${SWISSTOPO_TEXT}`,
    links: [{ label: 'STAC: ch.swisstopo.swissimage-dop10', href: `${STAC_BROWSER}/ch.swisstopo.swissimage-dop10` }],
  },
  'ch-landeskarte': {
    text: `Landeskarten · ${SWISSTOPO_TEXT}`,
    links: [{ label: 'map.geo.admin.ch', href: 'https://map.geo.admin.ch/#/map?layers=ch.swisstopo.pixelkarte-farbe' }],
  },
  'ch-swissalti3d-relief': {
    text: `swissALTI3D · ${SWISSTOPO_TEXT}`,
    links: [{ label: 'STAC: ch.swisstopo.swissalti3d', href: `${STAC_BROWSER}/ch.swisstopo.swissalti3d` }],
  },
  'ch-swisssurface3d-relief': {
    text: `swissSURFACE3D · ${SWISSTOPO_TEXT}`,
    links: [{ label: 'STAC: ch.swisstopo.swisssurface3d-raster', href: `${STAC_BROWSER}/ch.swisstopo.swisssurface3d-raster` }],
  },
  'ch-meteoswiss-radar': {
    text: 'MeteoSchweiz, Open Government Data (OGD)',
    links: [{ label: 'STAC: ch.meteoschweiz.ogd-radar-precip', href: `${STAC_BROWSER}/ch.meteoschweiz.ogd-radar-precip` }],
  },
};
for (const id of ['ch-glamos-dsm', 'ch-glamos-dsm-raster', 'ch-glamos-pointcloud', 'ch-glamos-dop', 'ch-rm-dsm', 'ch-rm-dsm-raster', 'ch-rm-dsm-diff', 'ch-rm-pointcloud', 'ch-rm-dop', 'ch-rm-qdop'])
  SWISS_SOURCES[id] = {
    text: `Spezialbefliegungen · ${SWISSTOPO_TEXT}`,
    links: [{ label: 'STAC: ch.swisstopo.spezialbefliegungen', href: `${STAC_BROWSER}/ch.swisstopo.spezialbefliegungen?.language=en` }],
  };

for (const [raster, relief] of [['ch-swissalti3d-raster', 'ch-swissalti3d-relief'], ['ch-swisssurface3d-raster', 'ch-swisssurface3d-relief']]) SWISS_SOURCES[raster] = SWISS_SOURCES[relief];

const ENTITY_DECODE = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
const decode = (text) => text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITY_DECODE[entity]);

/** Eine Quellenangabe (HTML) als Text und Links. */
export function creditParts(html) {
  const links = [];
  const pattern = /<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let match;
  while ((match = pattern.exec(html))) {
    const label = decode(match[2].replace(/<[^>]+>/g, '').trim());
    if (/^https?:\/\//.test(match[1])) links.push({ label: label || match[1], href: match[1] });
  }
  const text = decode(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
  return { text, links };
}

/**
 * Links, wo die Quellenangabe selbst keinen hat: die Daten, die die App
 * tatsächlich abfragt (laut DATA_SOURCES.md).
 */
const EXTRA_LINKS = Object.freeze({
  earthquakes: [
    { label: 'USGS GeoJSON-Feed (24 h)', href: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson' },
    { label: 'USGS Earthquake Hazards Program', href: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php' },
  ],
  transit: [
    { label: 'GTFS Realtime (Norm)', href: 'https://gtfs.org/documentation/realtime/reference/' },
  ],
  // Ohne Stadt im Bild: Norm und Katalog der Betreiber-Feeds.
  bikeshare: [
    { label: 'GBFS (Norm)', href: 'https://gbfs.org/' },
    { label: 'MobilityData: GBFS-Systeme', href: 'https://github.com/MobilityData/gbfs/blob/master/systems.csv' },
  ],
});

/**
 * Quellen der Basemaps (Kennungen aus maps/basemapControl.js). Genutzt von
 * Data-Info, dem Layer-Kontext (rechtes Register "Kontext") und dem
 * Kartenlayout.
 */
const BASEMAP_SOURCES = Object.freeze({
  photoreal: {
    text: 'Google Photorealistic 3D Tiles',
    links: [{ label: 'Google Map Tiles API: 3D Tiles', href: 'https://developers.google.com/maps/documentation/tile/3d-tiles' }],
  },
  swisstopo: {
    text: 'swisstopo: Gelände ch.swisstopo.terrain.3d (swissALTI3D, Höhen LN02), Orthofoto SWISSIMAGE (WMTS ch.swisstopo.swissimage)',
    links: [
      { label: 'STAC: ch.swisstopo.swissalti3d', href: `${STAC_BROWSER}/ch.swisstopo.swissalti3d` },
      { label: 'STAC: ch.swisstopo.swissimage-dop10', href: `${STAC_BROWSER}/ch.swisstopo.swissimage-dop10` },
    ],
  },
  'esri-imagery': {
    text: 'Esri World Imagery',
    links: [{ label: 'ArcGIS Online: World Imagery', href: 'https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9' }],
  },
  osm: {
    text: '© OpenStreetMap contributors (ODbL)',
    links: [{ label: 'openstreetmap.org/copyright', href: 'https://www.openstreetmap.org/copyright' }],
  },
  'bing-aerial': { text: 'Bing Maps Aerial (Cesium ion)', links: [] },
  'bing-labels': { text: 'Bing Maps Aerial with Labels (Cesium ion)', links: [] },
});

/** Quelle einer Basemap: `{text, links}` (leer, wenn unbekannt). */
export function basemapSources(basemapId) {
  const entry = BASEMAP_SOURCES[basemapId];
  return entry ? { text: entry.text, links: [...entry.links] } : { text: '', links: [] };
}

/** Quellen eines Layers: Texte und (eindeutige) Links. */
export function layerSources(layerId) {
  if (SWISS_SOURCES[layerId]) {
    const { text, links } = SWISS_SOURCES[layerId];
    return { texts: [text], links };
  }
  if (layerId === 'cctv')
    return {
      texts: [
        `Verkehrskameras von ${[...CREDITS.keys()].filter((key) => key.endsWith('-cctv')).length} Betreibern (Verkehrsämter, Open Data); die angeklickte Kamera nennt ihren eigenen.`,
      ],
      links: [],
    };
  const texts = [];
  const links = [];
  const seen = new Set();
  for (const link of EXTRA_LINKS[layerId] || []) {
    seen.add(link.href);
    links.push(link);
  }
  for (const key of LAYER_SOURCE_KEYS[layerId] || []) {
    const credit = CREDITS.get(key);
    if (!credit) continue;
    const parts = creditParts(credit.html);
    texts.push(parts.text);
    for (const link of parts.links) {
      if (seen.has(link.href)) continue;
      seen.add(link.href);
      links.push(link);
    }
  }
  return { texts, links };
}

/** Quellenangabe einer Verkehrskamera nach ihrem Quelltyp. */
const CCTV_ALIASES = Object.freeze({
  eismoinfo: 'lithuania',
  fl511: 'florida',
  tw: 'taiwan',
  hk: 'hk',
  'ontario-511': 'ontario-511',
});
export function cctvCredit(sourceKind) {
  const kind = String(sourceKind || '');
  const alias =
    Object.entries(CCTV_ALIASES).find(([prefix]) => kind.startsWith(prefix))?.[1] ||
    kind.split('-')[0];
  const credit = CREDITS.get(`${alias}-cctv`);
  return credit ? creditParts(credit.html) : null;
}

/**
 * Zu welchem Layer ein angeklicktes Objekt gehört, nach dem Präfix seiner
 * Kennung (Cesium-Entities); Layer mit eigener Pick-Registrierung finden sich
 * über `findPickOwner`.
 */
const ENTITY_PREFIXES = Object.freeze([
  ['earthquake:', 'earthquakes'],
  ['air-quality:', 'air-quality'],
  ['alpr:', 'alpr-cameras'],
  ['cyclone:', 'weather-cyclones'],
  ['storm:', 'weather-cyclones'],
  ['lead:', 'weather-cyclones'],
  ['drone-airspace', 'drone-airspace'],
  ['fire:', 'local-firms'],
  ['selected-fire:', 'local-firms'],
  ['cell:', 'local-firms'],
  ['launch:', 'rocket-launches'],
  ['orbit:', 'rocket-launches'],
  ['rocket-pad-zone:', 'rocket-launches'],
  ['ghostmaps', 's2-ghostmaps'],
  ['google:', 'military-installations'],
]);
export function layerOfEntityId(id) {
  const text = String(id || '');
  return ENTITY_PREFIXES.find(([prefix]) => text.startsWith(prefix))?.[1] || null;
}

const HEX = /^[0-9a-f]{6}$/i;

/**
 * Direkte Links auf die Daten eines angeklickten Objekts, dort wo die App
 * sie bezieht.
 * @param {string} layerId
 * @param {string} pickId Kennung des Objekts.
 * @param {object} [properties] Eigenschaften (Entities).
 * @returns {Array<{label: string, href: string}>}
 */
export function objectLinks(layerId, pickId, properties = {}) {
  const id = String(pickId || '');
  const tail = id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;
  switch (layerId) {
    case 'flights':
      return HEX.test(id)
        ? [
            { label: `OpenSky API: ${id}`, href: `https://opensky-network.org/api/states/all?icao24=${id.toLowerCase()}` },
            { label: `adsbdb: ${id}`, href: `https://api.adsbdb.com/v0/aircraft/${id.toLowerCase()}` },
          ]
        : [];
    case 'military':
      return HEX.test(id)
        ? [
            { label: `adsb.lol API: ${id}`, href: `https://api.adsb.lol/v2/hex/${id.toLowerCase()}` },
            { label: `adsbdb: ${id}`, href: `https://api.adsbdb.com/v0/aircraft/${id.toLowerCase()}` },
          ]
        : [];
    case 'local-adsb':
      return HEX.test(id)
        ? [{ label: `adsbdb: ${id}`, href: `https://api.adsbdb.com/v0/aircraft/${id.toLowerCase()}` }]
        : [];
    case 'satellites':
      return /^\d+$/.test(id)
        ? [
            { label: `CelesTrak GP: NORAD ${id}`, href: `https://celestrak.org/NORAD/elements/gp.php?CATNR=${id}&FORMAT=JSON` },
            { label: `CelesTrak SATCAT: NORAD ${id}`, href: `https://celestrak.org/satcat/records.php?CATNR=${id}&FORMAT=JSON` },
          ]
        : [];
    case 'earthquakes': {
      const eventId = properties.usgsId || tail;
      return eventId && !String(eventId).startsWith('event-')
        ? [
            { label: `USGS: ${eventId}`, href: `https://earthquake.usgs.gov/earthquakes/eventpage/${eventId}` },
            { label: 'USGS GeoJSON', href: `https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=${eventId}&format=geojson` },
          ]
        : [];
    }
    case 'alpr-cameras':
      return /^\d+$/.test(tail)
        ? [{ label: `OpenStreetMap: node ${tail}`, href: `https://www.openstreetmap.org/node/${tail}` }]
        : [];
    case 'rocket-launches':
      return tail && !tail.includes(':')
        ? [{ label: 'Launch Library 2', href: `https://ll.thespacedevs.com/2.3.0/launches/${tail}/` }]
        : [];
    default:
      return [];
  }
}

/** Eigenschaften eines Entity als einfache Werte (Text, Zahl), ohne Leeres. */
// Lesbare Namen und Einheiten bekannter Objekt-Attribute je Layer; nicht
// aufgeführte Attribute erscheinen unverändert.
const PROPERTY_ROWS = {
  earthquakes: [
    ['mag', 'Magnitude', (value) => Number(value).toFixed(1)],
    ['place', 'Place'],
    ['time', 'Time (UTC)', (value) => formatUtc(Number(value))],
    ['depth', 'Depth', (value) => `${Number(value).toFixed(1)} km`],
    ['usgsId', 'USGS event ID'],
  ],
};

/**
 * Attribute eines angeklickten Objekts als Zeilen `[Bezeichnung, Wert]`
 * (Bezeichnungen noch unübersetzt).
 * @param {string|null} layerId
 * @param {object} properties Aus {@link plainProperties}.
 * @param {number} [limit=8] Höchstzahl Zeilen.
 */
export function propertyRows(layerId, properties, limit = 8) {
  const known = PROPERTY_ROWS[layerId] || [];
  const rows = [];
  const used = new Set();
  for (const [key, label, format] of known) {
    if (!(key in properties)) continue;
    used.add(key);
    rows.push([label, format ? format(properties[key]) : String(properties[key])]);
  }
  for (const [key, value] of Object.entries(properties))
    if (!used.has(key)) rows.push([key, String(value)]);
  return rows.slice(0, limit);
}

export function plainProperties(propertyBag, time) {
  const out = {};
  if (!propertyBag?.propertyNames) return out;
  for (const name of propertyBag.propertyNames) {
    let value;
    try {
      value = propertyBag[name]?.getValue?.(time);
    } catch {
      continue;
    }
    if (value === null || value === undefined || value === '') continue;
    if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean')
      out[name] = value;
  }
  return out;
}
