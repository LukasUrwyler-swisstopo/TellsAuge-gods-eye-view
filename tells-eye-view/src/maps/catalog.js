import * as Cesium from 'cesium';

/**
 * Vorschaubild einer Basemap (Ribbon ▸ Viewer ▸ Basemap): eine Kachel der
 * Stufe 8 über der Schweiz (x 133, y 90).
 */
export function tileThumb(url, { z = 8, x = 133, y = 90 } = {}) {
  return url.replace('{s}', 'a').replace('{z}', z).replace('{x}', x).replace('{y}', y);
}

const ESRI_CREDIT = 'Powered by Esri'; // i18n-ignore: provider credit
/**
 * 2D-Basemaps aus Kacheln (XYZ, Web Mercator), frei nutzbar ohne Schlüssel;
 * auf dem Globus und in der 2D-Karte (map2d/map2dView.js).
 */
export const XYZ_BASEMAPS = Object.freeze([
  { id: 'esri-topo', label: 'Esri Topographic', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', credit: `${ESRI_CREDIT} — Esri, HERE, Garmin, USGS, NGA`, maxZoom: 19 }, // i18n-ignore: product name
  { id: 'esri-streets', label: 'Esri Streets', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', credit: `${ESRI_CREDIT} — Esri, HERE, Garmin, OpenStreetMap`, maxZoom: 19 }, // i18n-ignore: product name
  { id: 'esri-light-gray', label: 'Esri Light Gray Canvas', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', credit: `${ESRI_CREDIT} — Esri, HERE, Garmin`, maxZoom: 16 }, // i18n-ignore: product name
  { id: 'esri-dark-gray', label: 'Esri Dark Gray Canvas', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', credit: `${ESRI_CREDIT} — Esri, HERE, Garmin`, maxZoom: 16 }, // i18n-ignore: product name
  { id: 'esri-natgeo', label: 'National Geographic', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/NatGeo_World_Map/MapServer/tile/{z}/{y}/{x}', credit: `${ESRI_CREDIT} — National Geographic, Esri, Garmin, HERE`, maxZoom: 16 }, // i18n-ignore: product name
  { id: 'esri-terrain', label: 'Esri Terrain', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Terrain_Base/MapServer/tile/{z}/{y}/{x}', credit: `${ESRI_CREDIT} — Esri, USGS, NOAA`, maxZoom: 13 }, // i18n-ignore: product name
  { id: 'esri-oceans', label: 'Esri Oceans', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}', credit: `${ESRI_CREDIT} — Esri, GEBCO, NOAA`, maxZoom: 13 }, // i18n-ignore: product name
  // CARTO verlangt inzwischen einen API-Schlüssel: dafür die freien OSM-Stile.
  { id: 'osm-ch', label: 'OSM Schweiz', url: 'https://tile.osm.ch/switzerland/{z}/{x}/{y}.png', credit: '© OpenStreetMap contributors · osm.ch', maxZoom: 18 }, // i18n-ignore: product name
  { id: 'osm-hot', label: 'OSM Humanitarian', url: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', subdomains: 'abc', credit: '© OpenStreetMap contributors · HOT · OSM France', maxZoom: 19 }, // i18n-ignore: product name
  { id: 'opentopomap', label: 'OpenTopoMap', url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', subdomains: 'abc', credit: '© OpenStreetMap contributors, SRTM · © OpenTopoMap (CC-BY-SA)', maxZoom: 17 }, // i18n-ignore: product name
  { id: 'swisstopo-lk-color', label: 'swisstopo Landeskarte', url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg', credit: '© swisstopo', maxZoom: 18, globeTile: 128 }, // i18n-ignore: product name
  { id: 'swisstopo-lk-gray', label: 'swisstopo Landeskarte grau', url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-grau/default/current/3857/{z}/{x}/{y}.jpeg', credit: '© swisstopo', maxZoom: 18, globeTile: 128 }, // i18n-ignore: product name
  { id: 'swissimage-2d', label: 'SWISSIMAGE', url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg', credit: '© swisstopo', maxZoom: 20 }, // i18n-ignore: product name
]);
export const XYZ_BASEMAP_BY_ID = Object.freeze(Object.fromEntries(XYZ_BASEMAPS.map((entry) => [entry.id, entry])));

export const MAP_STACKS = [
  {
    id: 'photoreal',
    label: 'Google 3D', // i18n-ignore: imagery product name
    shortLabel: '3D',
    kind: 'photoreal',
    requiresIon: false,
  },
  {
    id: 'bing-aerial',
    label: 'Bing Aerial', // i18n-ignore: imagery product name
    shortLabel: 'Aerial',
    kind: 'ion',
    style: Cesium.IonWorldImageryStyle.AERIAL,
    requiresIon: true,
  },
  {
    id: 'bing-labels',
    label: 'Bing Labels', // i18n-ignore: imagery product name
    shortLabel: 'Labels',
    kind: 'ion',
    style: Cesium.IonWorldImageryStyle.AERIAL_WITH_LABELS,
    requiresIon: true,
  },
  {
    id: 'esri-imagery',
    label: 'Esri Satellite', // i18n-ignore: imagery product name
    shortLabel: 'SAT',
    kind: 'esri-imagery',
    requiresIon: false,
  },
  {
    id: 'osm',
    label: 'OSM', // i18n-ignore: imagery product name
    shortLabel: 'OSM',
    kind: 'osm',
    requiresIon: false,
  },
  // Globus mit dem Gelände von swisstopo (swissALTI3D) in der Schweiz; das
  // Luftbild darunter ist dasselbe wie bei "Esri Satellite".
  {
    id: 'swisstopo',
    label: 'swisstopo 3D', // i18n-ignore: product name
    shortLabel: 'CH 3D',
    kind: 'swisstopo',
    requiresIon: false,
  },
  // 2D-Basemaps aus Kacheln (Ribbon ▸ Viewer ▸ Basemap).
  ...XYZ_BASEMAPS.map((entry) => ({ ...entry, shortLabel: entry.label, kind: 'xyz', requiresIon: false })),
];

/** Vorschaubild je Basemap (Galerie). */
export const BASEMAP_THUMBS = Object.freeze({
  photoreal: tileThumb('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'),
  'bing-aerial': tileThumb('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'),
  'bing-labels': tileThumb('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'),
  'esri-imagery': tileThumb('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'),
  osm: tileThumb('https://tile.openstreetmap.org/{z}/{x}/{y}.png'),
  swisstopo: tileThumb('https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg'),
  ...Object.fromEntries(XYZ_BASEMAPS.map((entry) => [entry.id, tileThumb(entry.url)])),
});
