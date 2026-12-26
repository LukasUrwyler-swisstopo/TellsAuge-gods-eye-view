import { msg, t } from '../i18n/index.js';
import { basemapContextFacts } from '../ui/layerContextFacts.js';
import { basemapSources } from './layerSources.js';
import {
  formatMetres,
  stacCollectionBrowserUrl,
  stacItemBrowserUrl,
  stacItemsAtUrl,
} from './probeModel.js';

/**
 * @file Data-Info der Basemap: was die Basemap an der angeklickten Stelle
 * zeigt, auch wenn dort kein Layer Daten hat.
 *
 * - Google 3D: die Datenlieferanten der angeklickten Kachel (glTF
 *   `asset.copyright`, dieselben Angaben wie in der Quellenzeile von Cesium)
 *   und ihre Detailstufe (Tiefe im Kachelbaum, geometrischer Fehler).
 *   Aufnahmedaten veröffentlicht Google für die 3D-Kacheln nicht.
 * - Esri World Imagery (auch swisstopo 3D ausserhalb der Schweiz):
 *   Aufnahmedatum, Auflösung, Lagegenauigkeit und Quelle des Bildes am Punkt
 *   aus dem Metadatendienst von Esri (MapServer `identify`, Layer 0).
 * - swisstopo 3D in der Schweiz: die STAC-Kacheln (1 km) von SWISSIMAGE und
 *   swissALTI3D am Punkt und die Geländehöhe (LN02) aus dem Höhendienst.
 * - OpenStreetMap: Verweise auf die Objekte an dieser Stelle.
 * @module probe/basemapInfo
 */

const ESRI_IDENTIFY =
  'https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/identify';
const SWISSIMAGE = 'ch.swisstopo.swissimage-dop10';
const SWISSALTI3D = 'ch.swisstopo.swissalti3d';
const TIMEOUT_MS = 8000;

/** Text einer Quellenangabe ohne HTML. */
const plain = (html) =>
  String(html ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Lieferanten und Detailstufe einer angeklickten Google-3D-Kachel.
 * @param {object|null} hit Treffer aus `scene.drillPick`: `{content,
 *   primitive, detail: {model}}`; die Quellen stehen in den glTF-Credits
 *   des Modells (`_gltfCredits`, aus `asset.copyright`).
 * @returns {{providers: string[], depth: number|null, geometricError: number|null}|null}
 */
export function googleTileFacts(hit) {
  if (!hit?.content) return null;
  const model = hit.detail?.model || hit.content._model || null;
  const credits = model?._gltfCredits || [];
  const providers = [];
  for (const credit of credits)
    for (const part of plain(credit?.html).split(/\s*;\s*/))
      if (part && !providers.includes(part)) providers.push(part);
  const tile = hit.content.tile || null;
  let depth = null;
  for (let at = tile; at; at = at.parent) depth = (depth ?? -1) + 1;
  const geometricError = Number(tile?.geometricError);
  return {
    providers,
    depth,
    geometricError: Number.isFinite(geometricError) ? geometricError : null,
  };
}

/** Abfrage der Bildmetadaten von Esri World Imagery an einem Punkt (WGS 84). */
export function esriIdentifyUrl(lon, lat) {
  const d = 0.0005;
  const params = new URLSearchParams({
    geometry: `${lon},${lat}`,
    geometryType: 'esriGeometryPoint',
    sr: '4326',
    layers: 'all:0',
    tolerance: '0',
    mapExtent: `${lon - d},${lat - d},${lon + d},${lat + d}`,
    imageDisplay: '400,400,96',
    returnGeometry: 'false',
    f: 'json',
  });
  return `${ESRI_IDENTIFY}?${params}`;
}

const known = (value) => {
  const text = String(value ?? '').trim();
  return text && text.toLowerCase() !== 'null' ? text : '';
};

/**
 * Zeilen aus der Antwort von `identify` (Layer 0 "World Imagery": das Bild,
 * das in der feinsten Stufe gezeigt wird).
 * @returns {{rows: object[], summary: string}|null}
 */
export function esriImageryRows(json) {
  const attributes = (json?.results || []).find((result) => result?.layerId === 0)?.attributes;
  if (!attributes) return null;
  const rows = [];
  const add = (label, value, extra = {}) => {
    if (value) rows.push({ label: t(label), value, ...extra });
  };
  const description = known(attributes.DESCRIPTION) || known(attributes.SOURCE_INFO);
  const date = /^(\d{4})(\d{2})(\d{2})$/.exec(known(attributes['DATE (YYYYMMDD)']));
  const resolution = Number(known(attributes['RESOLUTION (M)']));
  const accuracy = Number(known(attributes['ACCURACY (M)']));
  const levels = [known(attributes.MinMapLevel), known(attributes.MaxMapLevel)];
  add(msg('Image'), description);
  add(msg('Image provider'), known(attributes.SOURCE));
  add(msg('Capture date'), date ? `${date[3]}.${date[2]}.${date[1]}` : '');
  add(msg('Resolution'), Number.isFinite(resolution) && resolution > 0 ? `${resolution} m` : '');
  add(msg('Positional accuracy'), Number.isFinite(accuracy) && accuracy > 0 ? `${accuracy} m` : '');
  add(msg('Shown at zoom levels'), levels.every(Boolean) ? `${levels[0]}–${levels[1]}` : '');
  add(msg('Imagery release'), known(attributes.ReleaseName));
  return {
    rows,
    summary: [description, date ? date[1] : ''].filter(Boolean).join(' · '),
  };
}

async function fetchJson(fetchImpl, url) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** Jüngstes STAC-Item einer Collection am Punkt: `{id, year}` oder null. */
async function latestItem(fetchImpl, collection, lon, lat) {
  const json = await fetchJson(fetchImpl, stacItemsAtUrl(collection, lon, lat));
  const items = (json?.features || [])
    .map((item) => ({ id: String(item.id), time: Date.parse(item.properties?.datetime) }))
    .filter((item) => Number.isFinite(item.time))
    .sort((left, right) => right.time - left.time);
  return items[0] ? { id: items[0].id, year: new Date(items[0].time).getUTCFullYear() } : null;
}

async function esriPart(fetchImpl, point, part) {
  try {
    const found = esriImageryRows(await fetchJson(fetchImpl, esriIdentifyUrl(point.lon, point.lat)));
    if (!found) return;
    part.rows.push(...found.rows);
    part.summary = found.summary;
    part.links.push({ label: t('Esri: image metadata at this point (JSON)'), href: esriIdentifyUrl(point.lon, point.lat) });
  } catch {
    part.notes.push(t('The image metadata of Esri could not be read.'));
  }
}

async function swissPart(fetchImpl, point, heightAt, part) {
  const [image, terrain, height] = await Promise.all([
    latestItem(fetchImpl, SWISSIMAGE, point.lon, point.lat).catch(() => null),
    latestItem(fetchImpl, SWISSALTI3D, point.lon, point.lat).catch(() => null),
    Promise.resolve(heightAt?.(point.east, point.north)).catch(() => null),
  ]);
  if (image) {
    part.rows.push({ label: 'SWISSIMAGE', value: image.id, hint: t('STAC item (tile), year {year}', { year: image.year }) });
    part.links.push({ label: `STAC: ${image.id}`, href: stacItemBrowserUrl(SWISSIMAGE, image.id) });
    part.summary = `SWISSIMAGE ${image.year}`;
  }
  if (terrain) {
    part.rows.push({ label: 'swissALTI3D', value: terrain.id, hint: t('STAC item (tile), year {year}', { year: terrain.year }) });
    part.links.push({ label: `STAC: ${terrain.id}`, href: stacItemBrowserUrl(SWISSALTI3D, terrain.id) });
  }
  if (Number.isFinite(height))
    part.rows.push({
      label: t('Terrain height swissALTI3D'),
      hint: t('swisstopo height service'),
      value: `${formatMetres(height, 1)} m`,
      crs: 'EPSG:5728',
    });
  if (!image && !terrain) part.links.push({ label: t('STAC Browser: collection'), href: stacCollectionBrowserUrl(SWISSIMAGE) });
  part.links.push({
    label: 'map.geo.admin.ch',
    href: `https://map.geo.admin.ch/#/map?lang=de&center=${point.east.toFixed(0)},${point.north.toFixed(0)}&z=10&bgLayer=ch.swisstopo.swissimage`,
  });
}

/**
 * Der Abschnitt "Basemap" für Data-Info.
 * @param {object} options
 * @param {{id: string, label: string}} options.basemap Aktive Basemap.
 * @param {{lon: number, lat: number, east: number|null, north: number|null}} options.point
 * @param {ReturnType<typeof googleTileFacts>} [options.tile] Angeklickte Google-3D-Kachel.
 * @param {(url: string, init?: object) => Promise<Response>} options.fetchImpl
 * @param {(east: number, north: number) => Promise<number|null>} [options.heightAt]
 *   Geländehöhe LN02 (Höhendienst swisstopo).
 * @returns {Promise<object>} Abschnitt für das Pop-up.
 */
export async function describeBasemap({ basemap, point, tile = null, fetchImpl, heightAt = null }) {
  const id = basemap?.id || '';
  const sources = basemapSources(id);
  const part = {
    rows: basemapContextFacts(id).map((fact) => ({
      label: t(fact.label),
      value: fact.code ? fact.value : t(fact.value),
    })),
    links: [],
    notes: [],
    summary: '',
  };
  const swiss = Number.isFinite(point?.east) && Number.isFinite(point?.north);
  const hasPoint = Number.isFinite(point?.lon) && Number.isFinite(point?.lat);
  if (id === 'photoreal') {
    if (tile?.providers?.length) {
      part.rows.push({ label: t('Data providers of the clicked tile'), value: tile.providers.join(', ') });
      part.summary = tile.providers.join(', ');
    }
    if (Number.isFinite(tile?.depth))
      part.rows.push({
        label: t('Level of detail of the tile'),
        value: Number.isFinite(tile.geometricError)
          ? t('level {depth} · geometric error {error} m', { depth: tile.depth, error: formatMetres(tile.geometricError, 1) })
          : t('level {depth}', { depth: tile.depth }),
      });
    part.notes.push(t('Google does not publish capture dates or accuracies for its 3D tiles.'));
    if (hasPoint)
      part.links.push({
        label: t('Google Maps: satellite view here'),
        href: `https://www.google.com/maps/@?api=1&map_action=map&center=${point.lat.toFixed(6)},${point.lon.toFixed(6)}&zoom=19&basemap=satellite`,
      });
  } else if (id === 'swisstopo' && swiss) {
    await swissPart(fetchImpl, point, heightAt, part);
  } else if ((id === 'esri-imagery' || id === 'swisstopo') && hasPoint) {
    await esriPart(fetchImpl, point, part);
  } else if (id === 'osm' && hasPoint) {
    part.links.push(
      { label: t('OpenStreetMap: features at this point'), href: `https://www.openstreetmap.org/query?lat=${point.lat.toFixed(6)}&lon=${point.lon.toFixed(6)}` },
      { label: t('OpenStreetMap: map here'), href: `https://www.openstreetmap.org/#map=18/${point.lat.toFixed(6)}/${point.lon.toFixed(6)}` },
    );
  }
  const seen = new Set();
  const links = [...part.links, ...sources.links].filter((link) => {
    if (seen.has(link.href)) return false;
    seen.add(link.href);
    return true;
  });
  return {
    rank: 5.5,
    kind: 'basemap',
    title: `${t('Basemap')} · ${basemap?.label || id}`,
    subtitle: part.summary,
    rows: part.rows,
    note: [sources.text, ...part.notes].filter(Boolean).join(' · '),
    links,
  };
}
