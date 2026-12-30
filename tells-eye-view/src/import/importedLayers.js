import { readableUrl } from '../gisTools/publicCopies.js';
import * as Cesium from 'cesium';
import { formatNumber, msg, t } from '../i18n/index.js';
import { OVERVIEW_BYTES, openCog } from '../data/cogReader.js';
import { onlinePrj, onlineWorldFile, parseWorldFile } from '../data/worldFile.js';
import { epsgOfPrj } from './shapefileReader.js';
import { lv95ToWgs84 } from '../data/lv95.js';
import { NO_IMAGERY_HOST, resolveImageryHost } from '../maps/imageryHost.js';
import { SWISS_IMAGERY_RANK, addRankedImageryLayer } from '../data/swissImageryOrder.js';
import { crsFor, crsSync, transformBox } from '../data/crsRegistry.js';
import { cloudFrame, stacEpsg } from '../data/cloudFrame.js';
import { flatBox, guessEpsg } from '../data/crsGuess.js';
import { cogBox, pixelValues } from '../data/cogBands.js';
import { MEASURE_STYLES, dataTypeName, isHeightRaster, rasterMeasure } from './heightRaster.js';
import { collectionDetails, savedContext, stacAbout, stacContext, stacLinks, stacNote, stacRows } from './stacInfo.js';
import { createBandTileCache, createStyledProvider, defaultStyle, needsZoom, resolveStyle } from './styledRaster.js';
import { requestExport } from '../export/exportDialog.js';
import { dataDateFrom, dataDateOrigin, formatDataDate } from '../data/dataDate.js';
import { unionBoxes, zoomFlatMapToBox, zoomToExtent, rememberAssetExtent } from '../ui/zoomToLayer.js';
import { createSpecialFlightPointCloudLayer, readCopcHeader } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { flightMarks } from '../layers/swissSpecialFlights/flightMarks.js';

/**
 * @file Layer "Importierte Layer" im Contents Pane: alles, was über
 * Daten ▸ Import hereinkommt, je als Unterzeile (Auge, Name, Papierkorb):
 * - Online (Href): ein GeoTIFF (COG oder gewöhnlich, auch mit World-File
 *   daneben; data/chunkTiff.js) oder eine COPC-Punktwolke im Netz,
 *   gelesen per HTTP-Range wie die Spezialbefliegungen und genauso
 *   dargestellt (Sanduhr bis zum ersten Anzeigen). COG: jedes
 *   Koordinatensystem mit EPSG-Code (data/crsRegistry.js), 8/16/32 Bit, ein
 *   oder mehrere Bänder, mit einer Symbolisierung (styledRaster.js).
 *   COPC: jedes projizierte System (data/cloudFrame.js), sonst wie die
 *   Punktwolken-Ebene.
 * - Lokal COG/COPC: dieselben Dateien vom eigenen Computer (Dateidialog oder
 *   Ablegen auf dem Globus). Die Teilabrufe bedient `File.slice()` statt HTTP,
 *   so wird auch eine grosse Datei nur stückweise gelesen und nicht hochgeladen.
 * - Lokal Vektor: die Dateien des bisherigen Imports (GeoJSON, KML, KMZ, GPX;
 *   ui/geoFileImport.js), hier gespiegelt.
 * Der Layer steht im Contents Pane erst mit einem Import und gilt nur für die
 * Sitzung (nicht in Links oder im Speicher).
 * @module import/importedLayers
 */

export const IMPORTED_LAYERS_ID = 'imported-layers';
const LV95_EPSG = 2056;
/** Von der eigenen Platte darf eine gerechnete Übersicht mehr lesen als über das Netz. */
const LOCAL_OVERVIEW_BYTES = 5 * OVERVIEW_BYTES;
/** So lange wartet Data-Info höchstens auf die Angaben der STAC-Collection. */
const COLLECTION_WAIT_MS = 2500;
/** Raster, die keine Höhen sind (heightRaster.js rasterMeasure): Name in Liste und Data-Info. */
const MEASURE_TITLES = Object.freeze({ aspect: msg('Aspect (°)'), slope: msg('Slope (°)'), 'slope-percent': msg('Slope (%)'), hillshade: msg('Hillshade') });
const unitOf = (entry, value) => (Number.isFinite(value) && MEASURE_STYLES[entry.measure] ? ` ${MEASURE_STYLES[entry.measure].unit}` : '');
const COLORS = [
  [57, 208, 255],
  [255, 181, 71],
  [93, 255, 159],
  [255, 107, 107],
  [139, 233, 255],
];

/** Ein Import, der sich nicht zeigen lässt; `message` ist für die Anzeige. */
export class ImportError extends Error {}

/** Art einer Datei aus ihrem Namen: 'cog', 'copc' oder null. */
export function fileKind(name) {
  const path = String(name || '').toLowerCase();
  if (/\.(copc\.laz|laz)$/.test(path)) return 'copc';
  if (/\.tiff?$/.test(path)) return 'cog';
  return null;
}

/** Art einer Online-Datei aus ihrer Adresse: 'cog', 'copc' oder null. */
export function importKind(href) {
  try {
    return fileKind(new URL(href).pathname);
  } catch {
    return null;
  }
}

/**
 * Ein Teilabruf (`Range: bytes=a-b`) aus einer lokalen Datei, als Antwort wie
 * vom Server (206). Ohne Range die ganze Datei (200).
 * @param {Blob} file
 * @param {{headers?: object, signal?: AbortSignal}} [init]
 */
export async function fileRangeResponse(file, init = {}) {
  if (init.signal?.aborted) throw new DOMException('The read was aborted.', 'AbortError');
  const header = init.headers?.Range ?? init.headers?.range ?? '';
  const match = /^bytes=(\d+)-(\d*)$/.exec(String(header).trim());
  if (!match) return new Response(file, { status: 200 });
  const start = Number(match[1]);
  const end = Math.min(file.size - 1, match[2] === '' ? file.size - 1 : Number(match[2]));
  if (start >= file.size || end < start) return new Response(null, { status: 416 });
  return new Response(file.slice(start, end + 1), {
    status: 206,
    headers: { 'Content-Range': `bytes ${start}-${end}/${file.size}` },
  });
}

/**
 * Eine eingegebene Adresse prüfen: vollständig, http(s), COG oder COPC.
 * @returns {{url: string, kind: 'cog'|'copc'}}
 * @throws {ImportError}
 */
export function checkImportUrl(text) {
  let url;
  try {
    url = new URL(String(text || '').trim());
  } catch {
    throw new ImportError(t('Please enter a complete address (https://…).'));
  }
  if (!/^https?:$/.test(url.protocol)) throw new ImportError(t('Only http and https addresses can be imported.'));
  const kind = importKind(url.href);
  if (!kind) throw new ImportError(t('Unknown file type: GeoTIFF (.tif, .tiff) or COPC (.copc.laz, .laz).'));
  return { url: url.href, kind };
}

/** Ob eine WKT das LV95 (CH1903+ / LV95, EPSG:2056) beschreibt. */
export function isLv95Wkt(wkt) {
  const text = String(wkt || '');
  return /CH1903\+\s*\/\s*LV95/i.test(text) || /"EPSG"\s*,\s*"?2056"?\s*\]/i.test(text) || /ID\["EPSG"\s*,\s*2056\]/i.test(text);
}

/** LV95-Rechteck [Emin, Nmin, Emax, Nmax] → WGS84 [W, S, O, N], umschliessend. */
export function lv95BoxToWgs84([east0, north0, east1, north1]) {
  const corners = [
    [east0, north0],
    [east1, north0],
    [east0, north1],
    [east1, north1],
  ].map(([east, north]) => lv95ToWgs84(east, north));
  const lons = corners.map(([lon]) => lon);
  const lats = corners.map(([, lat]) => lat);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

/** Feinste sinnvolle Kachelstufe für eine Pixelgrösse (m) bei Breite `lat`. */
export function maximumLevelFor(pixelSize, lat) {
  const level = Math.log2((40_075_016.7 * Math.cos((lat * Math.PI) / 180)) / (256 * Math.max(0.01, pixelSize)));
  return Math.max(10, Math.min(22, Math.ceil(level) + 1));
}

/** Lesbare Fehlermeldung zu einem gescheiterten Abruf (CORS, 404 …). */
function readFailure(error) {
  const text = String(error?.message || error || '');
  if (/\b(404|410)\b/.test(text)) return t('The file was not found (HTTP 404).');
  if (/\b(401|403)\b/.test(text)) return t('Access to the file is not allowed (HTTP 403).');
  if (/Failed to fetch|NetworkError|Load failed|CORS/i.test(text))
    return t('The server does not answer or does not allow access from Tell’s Auge (CORS).');
  if (/not a TIFF|Not a TIFF/i.test(text)) return t('This is not a GeoTIFF.');
  if (error?.code === 'no-georeference') return t('This TIFF names no position. Choose its world file (.tfw) together with it; online it must be next to the TIFF.');
  if (error?.code === 'rotated') return t('This TIFF is rotated or positioned by control points: rectify it first (e.g. gdalwarp).');
  if (error?.code === 'one-piece') return t('This TIFF is compressed in one single piece and too large to read in parts.');
  if (error?.code === 'encoding') return error.compression ? t('TIFF compression {name} cannot be read.', { name: error.compression }) : t('This kind of TIFF cannot be read.');
  if (/COPC info VLR|VLR not found/i.test(text)) return t('This LAZ file is not a COPC (cloud-optimized point cloud).');
  if (/NotReadable|NotFound|could not be read/i.test(`${error?.name} ${text}`)) return t('The file could not be read.');
  return text || t('The file could not be read.');
}

/** World-File aus einer Projektdatei: sechs Zahlen oder nichts. */
const savedWorldFile = ({ worldFile }) => (Array.isArray(worldFile) ? parseWorldFile(worldFile.join(' ')) : null);

/** Zeitachse ohne Wirkung: ein Import zeigt immer seine eine Datei. */
const STILL_CLOCK = Object.freeze({
  register: () => () => {},
  hold: () => () => {},
  subscribe: () => () => {},
  isLive: () => true,
  now: () => Date.now(),
  wallNow: () => Date.now(),
  seek: () => {},
  coverageChanged: () => {},
});

/** Ein Verzeichnis mit genau einem Eintrag (für die Punktwolken-Ebene). */
const fixedIndex = (entry) =>
  Object.freeze({
    entries: () => [entry],
    status: () => ({ ready: true, loading: false, pagesDone: 0, error: null }),
    ensure: async () => {},
    subscribe: () => () => {},
  });

/**
 * Der Layer "Importierte Layer".
 * @param {object} [options] Abhängigkeiten (Tests geben Doubles).
 */
export function createImportedLayers({
  host = resolveImageryHost,
  fetchImpl = (...args) => globalThis.fetch(...args),
  open = openCog,
  readCopc = readCopcHeader,
  createImagery = null,
  createPointCloud = createSpecialFlightPointCloudLayer,
  marks = flightMarks,
} = {}) {
  let viewer = null;
  let mapStack = null;
  let unsubscribeMap = null;
  let enabled = false;
  let counter = 0;
  /** Online-Importe (COG, COPC), in Importreihenfolge. */
  let entries = [];
  /** Lokale Dateien (ui/geoFileImport.js): Zeilen und Schnittstelle. */
  let files = [];
  let fileApi = null;
  /** Beim Ausschalten versteckte lokale Dateien, beim Einschalten wieder an. */
  const hiddenFiles = new Set();
  let hostInfo = { collection: null, kind: 'none' };
  let rowListener = null;
  const listeners = new Set();
  /** Eingehängte Rasterebenen je Import-Id. */
  const owned = new Map();
  /** Lokale COG/COPC: Pseudo-Adresse → Datei; ihre Teilabrufe liest `File.slice()`. */
  const localFiles = new Map();
  let localSeq = 0;
  /** Signierte Adressen (z.B. Planetary Computer, SAS-Token): Adresse → Signierer. */
  const signers = new Map();
  async function signedUrl(url) {
    const signer = signers.get(url);
    if (!signer.url || Date.now() > signer.until) {
      const result = await signer.sign(url);
      signer.url = typeof result === 'string' ? result : result.url;
      const expiry = typeof result === 'object' && result.expiry ? Date.parse(result.expiry) : NaN;
      signer.until = Number.isFinite(expiry) ? expiry - 120_000 : Date.now() + 20 * 60_000;
    }
    return signer.url;
  }
  const readAny = async (url, init) => {
    if (localFiles.has(url)) return fileRangeResponse(localFiles.get(url), init);
    return fetchImpl(signers.has(url) ? await signedUrl(url) : readableUrl(url), init);
  };
  /** Statistiken für die Streckung je Import (Band und Gebiet). */
  const defaultImagery = (descriptor, flight, { entry }) =>
    new Cesium.ImageryLayer(
      createStyledProvider({
        cog: entry.cog,
        crs: entry.crs,
        style: entry.resolved,
        tiles: entry.tiles,
        bbox: flight.bbox,
        maximumLevel: descriptor.maximumLevel,
        credit: 'Import',
        onPainted: () => marks.report?.(entry.id, entry.id, 'shown'),
        onError: (error) => console.warn('[Import] tile failed:', error),
      }),
    );

  const usable = (collection) => collection && !collection.isDestroyed?.();
  const byId = (id) => entries.find((entry) => entry.id === id) ?? null;

  function changed() {
    rowListener?.();
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        console.warn('[Import] listener failed:', error);
      }
    }
  }

  function detach(id) {
    const item = owned.get(id);
    if (!item) return;
    if (usable(item.collection) && item.collection.contains(item.layer)) item.collection.remove(item.layer, true);
    else if (!item.layer.isDestroyed?.()) item.layer.destroy?.();
    owned.delete(id);
    marks.hideLayer(id);
  }

  /** Rasterebenen und Punktwolken dem Zustand anpassen. */
  function sync() {
    if (!viewer) return;
    const anyRaster = enabled && entries.some((entry) => entry.kind === 'cog' && entry.visible);
    hostInfo = anyRaster
      ? host({ viewer, tileset: mapStack?.getImageryHostTileset?.() }) || { collection: null, kind: 'none' }
      : { collection: null, kind: 'none' };
    const collection = usable(hostInfo.collection) ? hostInfo.collection : null;
    for (const [id, item] of [...owned]) {
      const entry = byId(id);
      if (!enabled || !entry?.visible || !collection || item.collection !== collection) detach(id);
    }
    entries.forEach((entry, index) => {
      if (entry.kind === 'copc') {
        const show = enabled && entry.visible;
        if (show && !entry.cloudOn) entry.cloud.enable();
        else if (!show && entry.cloudOn) entry.cloud.disable();
        entry.cloudOn = show;
        return;
      }
      if (!collection || !enabled || !entry.visible) return;
      const item = owned.get(entry.id);
      if (item) {
        item.layer.alpha = entry.opacity;
        return;
      }
      const layer = (createImagery || defaultImagery)(entry.descriptor, entry.flight, { fetchImpl: readAny, entry });
      layer.alpha = entry.opacity;
      // Über den Schweizer Rasterebenen, der jüngste Import zuoberst.
      addRankedImageryLayer(collection, layer, SWISS_IMAGERY_RANK.survey + 0.6 + index / 1000, {
        layerId: IMPORTED_LAYERS_ID,
        offset: index / 1000,
      });
      owned.set(entry.id, { layer, collection });
      marks.showLayer(entry.id, [entry.flight], entry.descriptor.color, { mode: 'view' });
    });
    viewer.scene?.requestRender?.();
  }

  /**
   * Eine Online-Datei importieren (COG oder COPC).
   * @param {{url: string, name?: string, stac?: object}} request
   *   `stac`: der Suchtreffer (stacInfo.stacContext), für Data-Info
   * @returns {Promise<{id: string, name: string, kind: string, bbox: number[]}>}
   * @throws {ImportError} mit einer Meldung für die Anzeige.
   */
  async function importUrl({ url: text, name = '', kind: knownKind = null, sign = null, date = null, stac = null } = {}) {
    let url;
    let kind;
    if (knownKind === 'cog' || knownKind === 'copc') {
      // Aus der STAC-Suche: die Art steht im Medientyp, nicht immer im Pfad.
      try {
        url = new URL(String(text || '').trim()).href;
      } catch {
        throw new ImportError(t('Please enter a complete address (https://…).'));
      }
      if (!/^https?:/.test(url)) throw new ImportError(t('Only http and https addresses can be imported.'));
      kind = knownKind;
    } else ({ url, kind } = checkImportUrl(text));
    if (typeof sign === 'function') signers.set(url, { sign, url: null, until: 0 });
    const fileName = decodeURIComponent(new URL(url).pathname.split('/').pop() || url);
    try {
      return announce(await importSource({ url, kind, fileName, name, origin: 'online', stacDate: date, stac: stac ? stacContext(stac) : null, itemBox: flatBox(stac?.item?.bbox), assets: stac?.item?.assets ?? null }));
    } catch (error) {
      if (!entries.some((entry) => entry.url === url)) signers.delete(url);
      throw error;
    }
  }

  /**
   * Eine lokale Datei importieren (GeoTIFF .tif/.tiff oder COPC .laz). Die
   * Datei bleibt auf dem Gerät; gelesen wird nur, was die Ansicht braucht.
   * @param {File} file
   * @param {{name?: string, epsg?: number|null, companions?: {world?: File, prj?: File}|null, worldFile?: number[]|null}} [options]
   *   `companions`: World-File und .prj daneben; `worldFile`: schon gelesen (Projekt)
   * @throws {ImportError} mit einer Meldung für die Anzeige.
   */
  async function importFile(file, { name = '', epsg = null, companions = null, worldFile = null } = {}) {
    const fileName = String(file?.name || 'file');
    const kind = fileKind(fileName);
    if (!kind || typeof file?.slice !== 'function')
      throw new ImportError(t('Unknown file type: GeoTIFF (.tif, .tiff) or COPC (.copc.laz, .laz).'));
    localSeq += 1;
    const url = `local-file://${localSeq}/${encodeURIComponent(fileName)}`;
    localFiles.set(url, file);
    try {
      const world = worldFile ?? (companions?.world ? parseWorldFile(await companions.world.text()) : null);
      if (companions?.world && !world) throw new ImportError(t('The world file {name} cannot be read: it needs six numbers.', { name: companions.world.name }));
      const prj = companions?.prj ? await companions.prj.text() : null;
      return await importSource({ url, kind, fileName, name, origin: 'local', epsg, worldFile: world, prj });
    } catch (error) {
      localFiles.delete(url);
      throw error;
    }
  }

  /** Neue Importe (nicht aus einer Projektdatei) melden: Name, System, Gebiet. */
  const arrivals = new Set();
  function announce(result) {
    const { epsg } = sourceOf(result.id);
    for (const listener of arrivals) listener({ ...result, epsg });
    return result;
  }

  /** Fragt nach dem EPSG-Code einer Datei ohne Koordinatensystem (import/projectionPrompt.js). */
  let askCrs = null;
  /** Das System einer Datei ohne Angabe: erkannt (data/crsGuess.js), sonst erfragt. */
  async function missingEpsg({ name, box, itemBox }) {
    const epsg = (await guessEpsg({ box, itemBox, fetchImpl })) ?? (await askCrs?.({ name, box, itemBox })) ?? null;
    if (!epsg) throw new ImportError(t('The file names no coordinate system (EPSG code).'));
    return epsg;
  }

  async function importSource({ url, kind, fileName, name, origin, stacDate = null, stac = null, itemBox = null, epsg: givenEpsg = null, worldFile = null, prj = null, assets = null }) {
    // EPSG-Code, der nicht aus der Datei stammt.
    let assumedEpsg = null;
    const label = String(name || '').trim().slice(0, 120) || fileName;
    let bbox;
    let product;
    let info;
    let maximumLevel = 21;
    let crs = null;
    let style = null;
    let cogInfo = null;
  let cloudBox = null;
    let measure = null;
    let frame = null;
    if (kind === 'cog') {
      let cog;
      try {
        cog = await open(url, {
          fetchImpl: readAny,
          // Nur gefragt, wenn die Datei selbst keine Lage nennt.
          worldFile: async () => worldFile ?? (origin === 'online' ? onlineWorldFile({ href: url, assets, fetchImpl: readAny }) : null),
          ...(origin === 'local' ? { overviewBytes: LOCAL_OVERVIEW_BYTES } : {}),
        });
      } catch (error) {
        throw new ImportError(readFailure(error));
      }
      if (!cog.epsg) {
        const wkt = prj ?? (origin === 'online' && cog.worldFile ? await onlinePrj(url, readAny) : null);
        assumedEpsg = givenEpsg ?? stacEpsg(stac?.properties) ?? epsgOfPrj(wkt) ?? (await missingEpsg({ name: label, box: cogBox(cog), itemBox }));
        cog = { ...cog, epsg: assumedEpsg };
      }
      try {
        crs = await crsFor(cog.epsg, { fetchImpl });
      } catch {
        throw new ImportError(t('Unknown coordinate system EPSG:{code}.', { code: cog.epsg }));
      }
      const about = stac ? `${stac.asset.key} ${stac.asset.title ?? ''} ${stac.collection.id} ${stac.collection.title}` : '';
      // Exposition, Neigung, Relief …: einbandig wie Höhen, aber keine.
      measure = cog.samples === 1 ? rasterMeasure(`${label} ${fileName} ${stac?.asset.key ?? ''} ${stac?.asset.title ?? ''}`) : null;
      const heights = !measure && isHeightRaster(cog, `${label} ${fileName} ${about}`, String(stac?.asset['raster:bands']?.[0]?.unit ?? ''));
      product = heights ? 'dsmRaster' : 'image';
      bbox =
        cog.epsg === LV95_EPSG
          ? lv95BoxToWgs84(cogBox(cog))
          : transformBox(cogBox(cog), crs, crsSync(4326)) || [0, 0, 0, 0];
      const lat = (bbox[1] + bbox[3]) / 2;
      const metres = crs.geographic ? cog.pixelSize * 111_320 * Math.cos((lat * Math.PI) / 180) : cog.pixelSize;
      maximumLevel = maximumLevelFor(metres, lat);
      const pixel = `${crs.geographic ? '≈ ' : ''}${formatNumber(metres, { maximumFractionDigits: metres < 10 ? 3 : 0 })} m`;
      info = `${cog.layout === 'strips' ? 'GeoTIFF' : 'COG'}${cog.worldFile ? ` + ${t('world file')}` : ''} · ${heights ? t('heights ({type})', { type: dataTypeName(cog) }) : MEASURE_TITLES[measure] ? `${t(MEASURE_TITLES[measure])} (${dataTypeName(cog)})` : `${cog.samples} × ${cog.bits} Bit`} · ${pixel} · ${cog.epsg === LV95_EPSG ? 'LV95' : `EPSG:${cog.epsg}`}`;
      style = defaultStyle(cog, { heights, measure });
      cogInfo = cog;
    } else {
      let header;
      try {
        header = await readCopc(url, readAny);
      } catch (error) {
        throw new ImportError(readFailure(error));
      }
      const box = [header.min[0], header.min[1], header.max[0], header.max[1]];
      const frameWith = (fallbackEpsg) => cloudFrame({ wkt: header.wkt, centre: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], fallbackEpsg, fetchImpl });
      try {
        frame = await frameWith(givenEpsg ?? stacEpsg(stac?.properties)).catch(async (error) => {
          if (error.code !== 'no-crs') throw error;
          assumedEpsg = await missingEpsg({ name: label, box, itemBox });
          return frameWith(assumedEpsg);
        });
        assumedEpsg ??= givenEpsg;
      } catch (error) {
        if (error.code === 'unknown-crs') throw new ImportError(t('Unknown coordinate system EPSG:{code}.', { code: error.epsg }));
        if (error.code === 'geographic') throw new ImportError(t('Point clouds in degrees cannot be shown, only projected systems (LV95, UTM, Lambert-93 …).'));
        throw error;
      }
      crs = frame.crs;
      cloudBox = { points: header.points, min: [...header.min], max: [...header.max], hasColor: header.hasColor };
      product = 'pointcloud';
      bbox = frame.epsg === LV95_EPSG ? lv95BoxToWgs84(box) : transformBox(box, crs, crsSync(4326)) || [0, 0, 0, 0];
      info = `COPC · ${t('{points} points', { points: formatNumber(header.points) })} · ${frame.epsg === LV95_EPSG ? 'LV95' : `EPSG:${frame.epsg}`}`;
    }
    if (assumedEpsg) info += ` (${t('not stated in the file')})`;
    counter += 1;
    const id = `import-${counter}`;
    const color = COLORS[(counter - 1) % COLORS.length];
    const descriptor = Object.freeze({
      id,
      group: 'imp',
      product,
      name: label,
      panelName: label,
      icon: '⬆',
      source: `Import · ${origin === 'local' ? fileName : url}`,
      maximumLevel,
      color,
    });
    const flight = { id, group: 'imp', time: Date.now(), bbox, area: null, footprint: null, [product]: url };
    const entry = {
      id,
      name: label,
      kind,
      origin,
      url,
      where: origin === 'local' ? fileName : url,
      info,
      visible: true,
      opacity: 1,
      descriptor,
      flight,
      measure,
      cloud: null,
      cloudOn: false,
      // COG: geöffneter Kopf, System, Symbolisierung (gewählt und aufgelöst).
      cog: cogInfo,
      crs,
      // Punktwolke: Lage und Höhe der Datei (data/cloudFrame.js).
      frame,
      cloudBox,
      assumedEpsg,
      style,
      resolved: null,
      statsCache: new Map(),
      tiles: cogInfo ? createBandTileCache(cogInfo, readAny) : null,
      // Datum der Daten (Data-Info): STAC-Item, sonst GeoTIFF, sonst Name.
      stac,
      dataDate: dataDateFrom({ stac: stacDate, tiff: cogInfo?.dateTime, name: `${label} ${fileName}` }),
    };
    if (cogInfo) entry.resolved = await resolveStyle(cogInfo, style, { cache: entry.statsCache, fetchImpl: readAny });
    if (kind === 'copc') {
      entry.cloud = createPointCloud(descriptor, { index: fixedIndex(flight), clock: STILL_CLOCK, fetchImpl: readAny, frame });
      if (viewer) entry.cloud.init(viewer);
    }
    // Angaben der Collection schon jetzt holen: beim ersten Klick sind sie da.
    if (stac) void collectionDetails(stac.collectionUrl, fetchImpl);
    entries = [...entries, entry];
    sync();
    changed();
    return { id, name: label, kind, bbox, ...(cogInfo && needsZoom(cogInfo) ? { zoom: true } : {}) };
  }

  /** Alle COG/COPC-Importe als Werte (Projektdatei); lokale Dateien als `File`. */
  const projectEntries = () =>
    entries.map((entry) => ({
      id: entry.id,
      name: entry.name,
      // Der Name beim Import sagt mit, was die Werte bedeuten (Höhen, Neigung …).
      sourceName: entry.fileName ?? entry.name,
      kind: entry.kind,
      url: entry.origin === 'local' ? null : entry.url,
      file: localFiles.get(entry.url) ?? null,
      stac: entry.stac,
      epsg: entry.assumedEpsg ?? null,
      worldFile: entry.cog?.worldFile ?? null,
      dataDate: entry.dataDate ?? null,
      visible: entry.visible,
      opacity: entry.opacity,
      style: entry.style,
      cloud: entry.cloud?.getParams?.() ?? null,
    }));

  /**
   * Einen Import aus `projectEntries` wieder anlegen.
   * @param {{sign?: Function|null}} [options] Signierer der Adresse (Planetary Computer)
   * @returns {Promise<string>} die neue Id
   */
  async function restoreEntry(saved, { sign = null } = {}) {
    let id;
    const name = String(saved.sourceName || saved.name || '');
    if (saved.file) ({ id } = await importFile(saved.file, { name, epsg: Number(saved.epsg) || null, worldFile: savedWorldFile(saved) }));
    else {
      const { protocol, href: url, pathname } = new URL(saved.url);
      if (!/^https?:$/.test(protocol) || !['cog', 'copc'].includes(saved.kind)) throw new ImportError(t('Only http and https addresses can be imported.'));
      if (sign) signers.set(url, { sign, url: null, until: 0 });
      ({ id } = await importSource({ url, kind: saved.kind, fileName: decodeURIComponent(pathname.split('/').pop() || url), name, origin: 'online', stac: savedContext(saved.stac), epsg: Number(saved.epsg) || null, worldFile: savedWorldFile(saved) }));
    }
    const entry = byId(id);
    entry.dataDate = saved.dataDate ?? entry.dataDate;
    if (entry.cog && saved.style) await setStyle(id, saved.style);
    if (saved.cloud) entry.cloud?.setParams?.(saved.cloud);
    update(id, { name: saved.name, visible: saved.visible, opacity: saved.opacity });
    return id;
  }

  /** Einen Import kopieren, mit Darstellung; dieselbe Datei. @returns {Promise<string|null>} Name der Kopie */
  async function copyEntry(id) {
    const saved = projectEntries().find((entry) => entry.id === id);
    if (!saved) return null;
    const name = t('{name} (copy)', { name: saved.name });
    await restoreEntry({ ...saved, name }, { sign: signers.get(byId(id).url)?.sign ?? null });
    return name;
  }

  /** Alles für das Pop-up "Layer-Eigenschaften" (features/layerDetails.js). */
  function factsOf(id) {
    const entry = byId(id);
    if (!entry) return null;
    const { cog, frame, stac } = entry;
    const local = entry.origin === 'local';
    const epsg = entry.kind === 'copc' ? frame.epsg : cog.epsg;
    const box = entry.cloudBox ? [...entry.cloudBox.min.slice(0, 2), ...entry.cloudBox.max.slice(0, 2)] : cogBox(cog);
    return {
      source: [
        { label: t('Data type'), value: entry.kind === 'copc' ? 'COPC (LAZ)' : cog.layout === 'strips' ? 'GeoTIFF' : 'COG / GeoTIFF' },
        ...(cog?.worldFile ? [{ label: t('Position'), value: t('from the world file') }] : []),
        { label: local ? t('Local file') : t('Address'), value: local ? (entry.fileName ?? entry.name) : entry.url },
        { label: t('Access'), value: local ? t('stays on this computer') : t('read in parts from the network (HTTP range)') },
      ],
      links: stac ? stacLinks(stac) : [],
      stac: stac ? stacRows(stac) : null,
      stacLater: stac ? async () => stacRows(stac, await detailsOf(entry)) : null,
      bbox: entry.flight.bbox,
      box,
      epsg,
      heights: frame?.heights || (frame && epsg === LV95_EPSG ? 'LN02' : ''),
      cog,
      resolved: entry.resolved,
      cloud: entry.cloudBox && { ...entry.cloudBox, area: (box[2] - box[0]) * (box[3] - box[1]) },
      about: () => aboutOf(entry),
    };
  }

  function remove(id) {
    const entry = byId(id);
    if (!entry) return false;
    detach(id);
    if (entry.cloud) {
      if (entry.cloudOn) entry.cloud.disable();
      entry.cloud.destroy?.();
    }
    entries = entries.filter((item) => item.id !== id);
    // Eine Kopie des Layers liest dieselbe Adresse weiter.
    if (!entries.some((item) => item.url === entry.url)) {
      localFiles.delete(entry.url);
      signers.delete(entry.url);
    }
    sync();
    changed();
    return true;
  }

  function update(id, patch = {}) {
    const entry = byId(id);
    if (!entry) return false;
    if (typeof patch.visible === 'boolean') entry.visible = patch.visible;
    if (Number.isFinite(Number(patch.opacity)) && patch.opacity !== undefined)
      entry.opacity = Math.min(1, Math.max(0.05, Number(patch.opacity)));
    if (typeof patch.name === 'string' && patch.name.trim()) {
      // Der Dateiname bleibt als Quelle in den Metadaten der Exporte.
      entry.fileName ??= entry.name;
      entry.name = patch.name.trim().slice(0, 120);
    }
    sync();
    changed();
    return true;
  }

  /** Der sichtbare Ausschnitt im System eines Imports (für DRA), oder null. */
  function viewBoxOf(entry) {
    const rect = viewer?.camera?.computeViewRectangle?.();
    if (!rect) return null;
    const deg = 180 / Math.PI;
    const view = [rect.west * deg, rect.south * deg, rect.east * deg, rect.north * deg];
    const box = transformBox(view, crsSync(4326), entry.crs);
    const own = cogBox(entry.cog);
    if (!box) return null;
    const cut = [Math.max(box[0], own[0]), Math.max(box[1], own[1]), Math.min(box[2], own[2]), Math.min(box[3], own[3])];
    return cut[0] < cut[2] && cut[1] < cut[3] ? cut : null;
  }

  /** Die Symbolisierung neu auflösen (Streckung, DRA) und neu malen. */
  async function refreshStyle(entry) {
    const resolved = await resolveStyle(entry.cog, entry.style, {
      box: entry.style.dra ? viewBoxOf(entry) : null,
      cache: entry.statsCache,
      fetchImpl: readAny,
    });
    if (!byId(entry.id)) return;
    entry.resolved = resolved;
    detach(entry.id);
    sync();
    changed();
  }

  /**
   * Die Symbolisierung eines COG-Imports ändern (Teile genügen).
   * @returns {Promise<boolean>}
   */
  async function setStyle(id, patch = {}) {
    const entry = byId(id);
    if (!entry?.cog) return false;
    entry.style = { ...entry.style, ...patch };
    await refreshStyle(entry);
    return true;
  }

  /** DRA: nach jeder Kamerabewegung die Streckung aus dem Ausschnitt. */
  let draTimer = null;
  function onCameraIdle() {
    clearTimeout(draTimer);
    draTimer = setTimeout(() => {
      for (const entry of entries)
        if (enabled && entry.visible && entry.style?.dra) void refreshStyle(entry).catch((error) => console.warn('[Import] DRA failed:', error));
    }, 250);
  }

  /** Info-XYZ: die Werte der Rasterzelle je sichtbarem COG-Import (alle Bänder). */
  async function probeSection(point) {
    if (!enabled || !Number.isFinite(point?.east)) return null;
    const lv95 = crsSync(LV95_EPSG);
    const rows = [];
    for (const entry of [...entries].reverse()) {
      if (entry.kind !== 'cog' || !entry.visible || !entry.cog) continue;
      const [x, y] = entry.crs.epsg === LV95_EPSG ? [point.east, point.north] : entry.crs.forward(...lv95.inverse(point.east, point.north));
      const values = await pixelValues(entry.cog, x, y, { fetchImpl: readAny }).catch(() => null);
      if (!values) continue;
      const heights = entry.descriptor.product === 'dsmRaster';
      const text = values.map((v, k) => (values.length > 1 ? `${k + 1}: ` : '') + (Number.isFinite(v) ? formatNumber(v, { maximumFractionDigits: heights ? 2 : 3 }) : '–')).join(' · ');
      const when = formatDataDate(entry.dataDate);
      rows.push({ label: `${heights ? `${entry.name} · ${t('Height')}` : entry.name}${when ? ` · ${when}` : ''}`, value: heights && Number.isFinite(values[0]) ? `${text} m` : `${text}${unitOf(entry, values[0])}` });
    }
    return rows.length ? { title: t('Imported layers'), accent: true, rows, copy: rows.map((row) => row.value).join('\t') } : null;
  }

  /**
   * Data-Info: je sichtbarem COG-Import an der Stelle ein Abschnitt mit
   * dem Zellwert (Höhe bzw. Bänder), Zellgrösse, System und Quelle; der
   * jüngste (oberste) zuerst.
   */
  /** Sichtbare Importe mit Daten an der Stelle, oberster zuerst (geoprocessing/assetPick.js). */
  async function assetsAt(point) {
    if (!enabled || !Number.isFinite(point?.east)) return [];
    const lv95 = crsSync(LV95_EPSG);
    const shown = [...entries].reverse().filter((entry) => entry.visible);
    const covers = await Promise.all(
      shown.map(async (entry) => {
        if (entry.kind === 'copc') {
          const box = entry.flight?.bbox;
          return Boolean(box) && point.lon >= box[0] && point.lon <= box[2] && point.lat >= box[1] && point.lat <= box[3];
        }
        if (entry.kind !== 'cog' || !entry.cog) return false;
        const [x, y] = entry.crs.epsg === LV95_EPSG ? [point.east, point.north] : entry.crs.forward(...lv95.inverse(point.east, point.north));
        const values = await pixelValues(entry.cog, x, y, { fetchImpl: readAny }).catch(() => null);
        return Boolean(values?.some((value) => !Number.isNaN(value)));
      }),
    );
    return shown.filter((_, i) => covers[i]).map((entry) => `import:${entry.id}`);
  }

  async function describeAt(point) {
    if (!enabled || !Number.isFinite(point?.east)) return [];
    const lv95 = crsSync(LV95_EPSG);
    const sections = [];
    for (const entry of [...entries].reverse()) {
      if (entry.kind !== 'cog' || !entry.visible || !entry.cog) continue;
      const [x, y] = entry.crs.epsg === LV95_EPSG ? [point.east, point.north] : entry.crs.forward(...lv95.inverse(point.east, point.north));
      const values = await pixelValues(entry.cog, x, y, { fetchImpl: readAny }).catch(() => null);
      if (!values || values.every((value) => Number.isNaN(value))) continue;
      const heights = entry.descriptor.product === 'dsmRaster';
      const cog = entry.cog;
      const number = (value) => (Number.isFinite(value) ? formatNumber(value, { maximumFractionDigits: heights ? 2 : 3 }) : t('No data'));
      const valueRow = heights
        ? { label: t('Height'), value: Number.isFinite(values[0]) ? `${number(values[0])} m` : t('No data') }
        : values.length > 1
          ? { label: t('Bands'), value: values.map((value, k) => `${k + 1}: ${number(value)}`).join(' · ') }
          : { label: MEASURE_TITLES[entry.measure] ? t(MEASURE_TITLES[entry.measure]) : t('Value'), value: `${number(values[0])}${unitOf(entry, values[0])}` };
      let source = entry.url || '';
      try {
        if (/^https?:/.test(source)) source = new URL(source).host;
      } catch {
        /* Adresse bleibt, wie sie ist */
      }
      const when = formatDataDate(entry.dataDate);
      const doc = await detailsOf(entry);
      const lat = (entry.flight.bbox[1] + entry.flight.bbox[3]) / 2;
      const metres = entry.crs.geographic ? cog.pixelSize * 111_320 * Math.cos((lat * Math.PI) / 180) : cog.pixelSize;
      sections.push({
        rank: 0,
        title: entry.name,
        subtitle: [when, entry.stac?.collection.title || t('Imported layers'), entry.origin === 'local' ? t('Local file') : entry.stac?.provider.title || t('Online')].filter(Boolean).join(' · '),
        rows: [
          valueRow,
          { label: t('Date of the data'), value: when ? `${when} (${dataDateOrigin(entry.dataDate)})` : t('unknown') },
          { label: t('Cell size'), value: `${formatNumber(cog.pixelSize, { maximumSignificantDigits: 4 })} ${entry.crs.geographic ? `° (≈ ${formatNumber(metres, { maximumSignificantDigits: 3 })} × ${formatNumber((cog.levels[0]?.pixelSizeY ?? cog.pixelSize) * 111_320, { maximumSignificantDigits: 3 })} m)` : 'm'}` },
          { label: t('Extent'), value: `${formatNumber(cog.width)} × ${formatNumber(cog.height)} px · ${cog.samples} × ${dataTypeName(cog)}` },
          { label: t('Reference system'), value: entry.crs.epsg === LV95_EPSG ? 'CH1903+ / LV95 (EPSG:2056)' : `EPSG:${entry.crs.epsg} · ${entry.crs.name || ''}` },
          ...(entry.stac ? stacRows(entry.stac, doc) : []),
          ...(source ? [{ label: t('Source'), value: source }] : []),
        ],
        note: entry.stac ? stacNote(doc) : '',
        links: entry.stac ? stacLinks(entry.stac, doc) : [],
        linksFirst: Boolean(entry.stac),
      });
    }
    return sections;
  }

  /** Sichtbare importierte Punktwolken (Einstellungen ▸ Darstellung der aktiven Layer). */
  function pointClouds() {
    if (!enabled) return [];
    return entries.filter((entry) => entry.kind === 'copc' && entry.visible && entry.cloud).map((entry) => ({ id: entry.id, name: entry.name, module: entry.cloud }));
  }

  /** Für Werkzeuge und Export: alles, was man zum Lesen eines Imports braucht. */
  function sourceOf(id) {
    const entry = byId(id);
    if (!entry) return null;
    return {
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      origin: entry.origin,
      url: entry.url,
      product: entry.descriptor.product,
      bbox: entry.flight.bbox,
      cog: entry.cog,
      crs: entry.crs,
      epsg: entry.kind === 'copc' ? entry.frame.epsg : entry.cog?.epsg ?? null,
      frame: entry.frame,
      bands: entry.cog ? entry.cog.samples : 0,
      style: entry.style ? { ...entry.style } : null,
      resolved: entry.resolved ? { ...entry.resolved } : null,
      visible: entry.visible,
      dataDate: entry.dataDate,
      fetchImpl: readAny,
      about: () => aboutOf(entry),
    };
  }

  /** Collection (Beschreibung, Lizenz): höchstens kurz warten, sonst ohne sie. */
  const detailsOf = (entry) =>
    entry.stac
      ? Promise.race([collectionDetails(entry.stac.collectionUrl, fetchImpl), new Promise((resolve) => setTimeout(resolve, COLLECTION_WAIT_MS, null))])
      : null;

  /** Herkunft, Lizenz und Zeitstand für die Metadaten von Exporten. */
  async function aboutOf(entry) {
    const online = /^https?:/.test(entry.url || '');
    const about = entry.stac
      ? stacAbout(entry.stac, await detailsOf(entry))
      : { source: online ? entry.url : (entry.fileName ?? entry.name), links: online ? [{ name: t('File'), url: entry.url }] : [] };
    return { ...about, dataDate: entry.dataDate ?? null };
  }

  /** Die Export-Beschreibung eines Imports (export/exportDialog.js). */
  function exportOf(entry) {
    const base = entry.name.replace(/\.(tiff?|copc\.laz|laz)$/i, '');
    if (entry.kind === 'copc')
      return { kind: 'pointcloud', about: () => aboutOf(entry), title: entry.name, baseName: base, bbox: entry.flight.bbox, sourceEpsg: entry.frame.epsg, pointcloud: { url: entry.url, fetchImpl: readAny, frame: entry.frame } };
    return {
      kind: 'raster',
      about: () => aboutOf(entry),
      title: entry.name,
      baseName: base,
      bbox: entry.flight.bbox,
      sourceEpsg: entry.cog.epsg,
      raster: { cog: entry.cog, crs: entry.crs, fetchImpl: readAny, bands: entry.cog.samples, heights: entry.descriptor.product === 'dsmRaster', url: entry.url, style: entry.resolved?.ramp === 'palette' ? { ...entry.resolved, palette: entry.cog.palette } : entry.resolved },
    };
  }

  /** Ein eigener Bildlayer eines COG-Imports (Swipe); der Aufrufer hängt ihn ein und ab. */
  function imageryFor(id) {
    const entry = byId(id);
    return entry?.kind === 'cog' ? (createImagery || defaultImagery)(entry.descriptor, entry.flight, { fetchImpl: readAny, entry }) : null;
  }

  /** Zum Import hinfliegen (sein Rechteck mit etwas Rand). */
  function flyTo(id) {
    const entry = byId(id);
    if (!entry || !viewer?.camera) return false;
    let [west, south, east, north] = entry.flight.bbox;
    if (needsZoom(entry.cog)) {
      // Ohne Übersichtsstufen erst aus der Nähe sichtbar: ein Viertel um die Mitte.
      const [dx, dy] = [(east - west) * 0.375, (north - south) * 0.375];
      [west, south, east, north] = [west + dx, south + dy, east - dx, north - dy];
    }
    rememberAssetExtent(entry.flight.bbox);
    if (zoomFlatMapToBox([west, south, east, north])) return true;
    const padX = Math.max(0.002, (east - west) * 0.15);
    const padY = Math.max(0.002, (north - south) * 0.15);
    viewer.camera.flyTo({
      destination: Cesium.Rectangle.fromDegrees(west - padX, south - padY, east + padX, north + padY),
      duration: 1.5,
    });
    return true;
  }

  /**
   * Die lokalen Dateien (ui/geoFileImport.js) spiegeln: ihre Zeilen und die
   * Schnittstelle zum Zeigen und Entfernen.
   */
  function setLocalFiles(rows, api) {
    fileApi = api || fileApi;
    files = Array.isArray(rows) ? rows : [];
    for (const id of [...hiddenFiles]) if (!files.some((row) => row.id === id)) hiddenFiles.delete(id);
    changed();
  }

  const fileVisible = (row) => row.actions?.find((item) => item.action === 'toggle')?.pressed === 'true';

  /** Ausschalten versteckt auch die lokalen Dateien; Einschalten zeigt sie wieder. */
  function syncFiles() {
    if (!fileApi) return;
    if (!enabled) {
      for (const row of files)
        if (fileVisible(row)) {
          hiddenFiles.add(row.id);
          fileApi.setVisible(row.id, false);
        }
    } else {
      for (const id of hiddenFiles) fileApi.setVisible(id, true);
      hiddenFiles.clear();
    }
  }

  const count = () => entries.length + files.length;

  return {
    id: IMPORTED_LAYERS_ID,
    name: 'Imported layers',
    icon: '⬆',
    source: 'Import',
    updateInterval: 0,
    /** Im Contents Pane erst mit einem Import. */
    get showInTogglePanel() {
      return count() > 0;
    },
    init(nextViewer) {
      viewer = nextViewer;
      marks.attach(viewer);
      viewer?.camera?.moveEnd?.addEventListener?.(onCameraIdle);
      for (const entry of entries) entry.cloud?.init(viewer);
    },
    attachMapStackController(controller) {
      unsubscribeMap?.();
      mapStack = controller || null;
      const off = controller?.subscribe?.(() => {
        if (enabled) sync();
      });
      unsubscribeMap = typeof off === 'function' ? off : null;
    },
    enable() {
      enabled = true;
      sync();
      syncFiles();
    },
    disable() {
      enabled = false;
      sync();
      syncFiles();
    },
    update() {
      return true;
    },
    importUrl,
    importFile: async (file, options) => announce(await importFile(file, options)),
    setCrsAsker(ask) {
      askCrs = typeof ask === 'function' ? ask : null;
    },
    /** Export-Pop-up eines Imports mit Vorgaben (z.B. LV95/LN02). */
    exportEntry(id, preset = null) {
      const entry = byId(id);
      return entry ? requestExport({ ...exportOf(entry), preset }) : false;
    },
    onArrival(listener) {
      arrivals.add(listener);
      return () => arrivals.delete(listener);
    },
    remove,
    setStyle,
    sourceOf,
    imageryFor,
    probeSection,
    describeAt,
    assetsAt,
    pointClouds,
    /** Lesen wie die Ebene: lokale Dateien über File.slice, signierte Adressen. */
    fetch: readAny,
    updateImport: update,
    projectEntries,
    restoreEntry,
    copyEntry,
    factsOf,
    /** Eine lokale Datei fortan aus `file` lesen (gleicher Inhalt). */
    replaceFile(id, file) {
      const entry = byId(id);
      if (entry && localFiles.has(entry.url)) localFiles.set(entry.url, file);
    },
    /** Ob nur der ausgeschaltete Layer die lokale Vektordatei versteckt. */
    hidesFile: (id) => hiddenFiles.has(id),
    flyTo,
    setLocalFiles,
    list: () =>
      entries.map(({ id, name, kind, origin, url, visible, info, opacity }) => ({ id, name, kind, origin, url, visible, info, opacity })),
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Zoom auf Layer: alle COG/COPC-Importe. */
    getExtent: () => unionBoxes(entries.map((entry) => entry.flight?.bbox)),
    getParams: () => ({}),
    setParams: () => false,
    setRowControlsListener(listener) {
      rowListener = typeof listener === 'function' ? listener : null;
    },
    getRowControls() {
      if (!count()) return null;
      // Jüngster COG/COPC-Import zuoberst, darunter die lokalen Vektordateien.
      const online = [...entries].reverse().map((entry) => {
        const transparency = Math.round((1 - entry.opacity) * 100);
        return {
          id: entry.id,
          name: entry.name,
          title: `${entry.info} · ${entry.where}`,
          visible: entry.visible,
          visibleLabel: t('Show {name} on the map', { name: entry.name }),
          removeLabel: t('Remove {name}', { name: entry.name }),
          slider:
            entry.kind === 'cog'
              ? {
                  id: `transparency:${entry.id}`,
                  label: t('Transparency'),
                  ariaLabel: `${entry.name} · ${t('Transparency')}`,
                  min: 0,
                  max: 95,
                  step: 5,
                  value: transparency,
                  valueText: `${transparency}%`,
                }
              : null,
          info: `${entry.origin === 'local' ? t('Local file') : t('Online')} · ${entry.info}`,
          source: entry.origin === 'local' ? { place: 'local', path: entry.fileName ?? entry.name } : { place: 'online', path: entry.url },
          copyable: true,
          // Eingang der DEM-Werkzeuge (rechte Maustaste).
          heights: entry.kind === 'cog' && entry.descriptor.product === 'dsmRaster',
          exportLabel: t('Export {name}', { name: entry.name }),
          onExport: () => requestExport(exportOf(entry)),
          onZoom: () => zoomToExtent(entry.flight.bbox),
          onToggle: () => update(entry.id, { visible: !entry.visible }),
          onTransparency: (value) => update(entry.id, { opacity: 1 - Number(value) / 100 }),
          onRename: (name) => update(entry.id, { name }),
          onRemove: () => remove(entry.id),
        };
      });
      const local = files.map((row) => {
        const visible = fileVisible(row);
        return {
          id: `file:${row.id}`,
          name: row.name,
          title: row.title,
          visible,
          visibleLabel: t('Show {name} on the map', { name: row.name }),
          removeLabel: t('Remove {name}', { name: row.name }),
          slider: null,
          info: t('Local file'),
          source: { place: 'local', path: row.name },
          onToggle: () => fileApi?.setVisible(row.id, !visible),
          onZoom: () => fileApi?.flyTo?.(row.id),
          onRename: (name) => fileApi?.rename?.(row.id, name),
          onRemove: () => fileApi?.remove(row.id),
          ...(fileApi?.describeExport ? { exportLabel: t('Export {name}', { name: row.name }), onExport: () => requestExport(fileApi.describeExport(row.id)) } : null),
        };
      });
      return { sublayers: [...online, ...local] };
    },
    getStats() {
      return {
        count: count(),
        lastUpdate: null,
        source: t('{count} imported', { count: count() }),
        sourceVerbatim: true,
        error:
          enabled && entries.some((entry) => entry.kind === 'cog' && entry.visible) && hostInfo.kind === 'none'
            ? NO_IMAGERY_HOST
            : null,
      };
    },
    diagnostics: () => ({ enabled, entries: entries.length, files: files.length, owned: owned.size }),
    destroy() {
      clearTimeout(draTimer);
      viewer?.camera?.moveEnd?.removeEventListener?.(onCameraIdle);
      for (const entry of [...entries]) remove(entry.id);
      unsubscribeMap?.();
      listeners.clear();
      rowListener = null;
    },
  };
}
