import { unionBoxes } from '../../ui/zoomToLayer.js';
import * as Cesium from 'cesium';
import { t } from '../../i18n/index.js';
import { worldClock } from '../../time/worldClock.js';
import { LV95_FRAME } from '../../data/cloudFrame.js';
import {
  formatMetres,
  formatUtc,
  stacCollectionBrowserUrl,
  stacItemApiUrl,
  stacItemBrowserUrl,
} from '../../probe/probeModel.js';
import { swipeShaderSide } from '../../geoprocessing/swipeSides.js';
import { sharedSpecialFlightIndex } from './flightIndex.js';
import { flightMarks } from './flightMarks.js';
import { assetInfoRows, fetchAssetInfo } from './itemInfo.js';
import {
  SPECIAL_FLIGHTS_COLLECTION,
  SPECIAL_FLIGHT_GROUPS,
  flightsInYear,
  flightsOf,
  jumpToDefaultFlightYear,
  flightAssetsIn,
  paddedFlightBbox,
  selectFlightYear,
} from './model.js';

/**
 * @file Punktwolken-Ebenen der Spezialbefliegungen (COPC, LV95 + LN02) und der
 * importierten COPC (jedes projizierte System, data/cloudFrame.js).
 *
 * COPC ist ein LAZ mit eingebautem Oktree: jede Stufe halbiert den
 * Punktabstand. Geladen wird nur, was die Kamera braucht (HTTP-Range):
 *  - immer der Wurzelknoten der Befliegungen im Blickfeld,
 *  - tiefere Knoten, solange der Punktabstand des Elternknotens am
 *    Bildschirm gröber als `SPACING_PIXELS` wäre und der Knoten sichtbar ist,
 *  - begrenzt durch ein Punktbudget; was nicht mehr gebraucht wird, fliegt
 *    wieder aus dem Speicher.
 * Das Lesen übernehmen die Open-Source-Bibliotheken `copc` (MIT) und
 * `laz-perf` (Apache 2.0, WebAssembly); sie werden erst geladen, wenn eine
 * Punktwolken-Ebene eingeschaltet wird.
 *
 * Lage: LV95 -> WGS84 streng (`lv95.js`). Höhe: Gebrauchshöhe LN02 ->
 * ellipsoidische Höhe WGS84 über das REFRAME-Raster (`lv95Ln02ToWgs84`,
 * Dezimeterbereich). Das swisstopo-Gelände (`maps/swissTerrain.js`) wird mit
 * derselben Funktion angehoben, Punktwolke und Gelände passen also zueinander.
 * @module layers/swissSpecialFlights/pointCloudLayer
 */

/** Höchstens so viele Punkte gleichzeitig im Bild. */
const POINT_BUDGET = 2_000_000;
/** Ein Knoten wird verfeinert, wenn sein Punktabstand am Bildschirm grösser ist. */
// Vorgabe beim Start (Einstellungen ▸ Darstellung der aktiven Layer ▸ Ausdünnung): 1 px.
const SPACING_PIXELS = 1;
/** Über dieser Kamerahöhe werden keine Punktwolken geladen (nur Marker). */
const MAX_CAMERA_HEIGHT = 40_000;
/** So viele Befliegungen gleichzeitig geöffnet (die nächsten zuerst). */
const MAX_OPEN_FLIGHTS = 4;
const PARALLEL_NODE_LOADS = 4;
const REFINE_INTERVAL_MS = 700;
const POINT_SIZE = 2;
/**
 * Abfrage "Info-XYZ": gesucht wird in einem Zylinder dieses Radius (m) um den
 * Klickstrahl, in den vollständigen Daten der Datei (alle Oktree-Stufen).
 */
const QUERY_RADIUS_M = 5;
/**
 * Ein Punkt "bedeckt" den Klick, wenn der Strahl ihn in diesem Abstand plus
 * seiner Grösse am Bildschirm passiert; vom vordersten solchen Punkt an gilt
 * die sichtbare Oberfläche.
 */
const QUERY_BUFFER_M = 0.1;
const QUERY_RADIUS_PX = POINT_SIZE / Math.SQRT2;
/** Höchstens so viele Knoten je Abfrage; gelesene bleiben im Speicher. */
const QUERY_MAX_NODES = 160;
const QUERY_CACHE_POINTS = 1_500_000;
const QUERY_PARALLEL_LOADS = 6;
const EARTH_RADIUS_M = 6_371_000;

const VERTEX_SHADER = `
in vec3 position3DHigh;
in vec3 position3DLow;
in vec4 color;
// Von Cesiums Primitive-Pipeline erwartet (Batch-Tabelle je Instanz).
in float batchId;
uniform float u_pointSize;
out vec4 v_color;
void main() {
  vec4 p = czm_computePosition();
  v_color = color;
  gl_Position = czm_modelViewProjectionRelativeToEye * p;
  // Punktgrösse in Pixeln (Einstellungen ▸ Darstellung der aktiven Layer).
  gl_PointSize = u_pointSize;
}`;
// Farbton verschieben (Regler "Farbton"): Drehung um die Grauachse (Rodrigues),
// Helligkeit und Sättigung bleiben ungefähr; 0 lässt die Farben unverändert.
const FRAGMENT_SHADER = `
uniform float u_hue;
uniform float u_split;
in vec4 v_color;
void main() {
  // Swipe: nur die eigene Seite der Trennlinie (geoprocessing/swipeSides.js).
  if (u_split > 1.5 || u_split * (gl_FragCoord.x - czm_splitPosition) < 0.0) discard;
  // Runde Punkte wie im COPC-Viewer des STAC-Monitors.
  vec2 d = gl_PointCoord - vec2(0.5);
  if (dot(d, d) > 0.25) discard;
  const vec3 k = vec3(0.57735027);
  vec3 c = v_color.rgb;
  float ca = cos(u_hue);
  vec3 shifted = c * ca + cross(k, c) * sin(u_hue) + k * dot(k, c) * (1.0 - ca);
  out_FragColor = vec4(clamp(shifted, 0.0, 1.0), v_color.a);
}`;

/**
 * Farbe für Punktwolken ohne RGB (bis 2025 alle; RGB führt swisstopo erst in
 * den COPC ab 2026): der Höhenverlauf der DSM-Raster (rasterLayer.js
 * HEIGHT_RAMP), vom tiefsten Punkt dunkelgrün über Gelb, Orange, Violett und
 * Blau bis zum höchsten eisblau. Der Farbton lässt sich je Layer drehen
 * (Einstellungen ▸ Darstellung der aktiven Layer).
 */
const HEIGHT_RAMP = [
  [18, 86, 44],
  [236, 208, 58],
  [232, 92, 38],
  [142, 68, 172],
  [46, 96, 214],
  [158, 214, 250],
];
function heightColor(fraction, target, offset) {
  const f = Math.min(1, Math.max(0, fraction)) * (HEIGHT_RAMP.length - 1);
  const i = Math.min(HEIGHT_RAMP.length - 2, Math.floor(f));
  const t = f - i;
  for (let c = 0; c < 3; c += 1)
    target[offset + c] = Math.round(
      HEIGHT_RAMP[i][c] * (1 - t) + HEIGHT_RAMP[i + 1][c] * t,
    );
}

/** COPC-Bibliotheken samt WebAssembly, einmal je Seite und erst bei Bedarf. */
let toolkit = null;
function loadToolkit() {
  toolkit ||= (async () => {
    const [{ Copc }, lazPerfModule, wasm] = await Promise.all([
      import('copc'),
      import('laz-perf'),
      import('laz-perf/lib/web/laz-perf.wasm?url'),
    ]);
    const createLazPerf =
      lazPerfModule.createLazPerf || lazPerfModule.default?.createLazPerf;
    const lazPerf = await createLazPerf({ locateFile: () => wasm.default });
    return { Copc, lazPerf };
  })().catch((error) => {
    toolkit = null;
    throw error;
  });
  return toolkit;
}

/** Range-Abruf für `copc` (Ende exklusiv), am HTTP-Cache vorbei wie die COGs. */
const rangeGetter = (url, fetchImpl) => async (begin, end) => {
  const response = await fetchImpl(url, {
    headers: { Range: `bytes=${begin}-${end - 1}` },
    cache: 'no-store',
  });
  if (!response.ok)
    throw new Error(`Point cloud request failed (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
};

/**
 * Nur den Kopf einer COPC-Datei lesen (Import "Online"): Ausdehnung im
 * eigenen Bezugssystem, das Koordinatensystem als WKT (oder null) und die
 * Punktzahl.
 * @returns {Promise<{min: number[], max: number[], wkt: string|null, points: number, hasColor: boolean}>}
 */
export async function readCopcHeader(url, fetchImpl = (...args) => globalThis.fetch(...args)) {
  const { Copc } = await loadToolkit();
  const copc = await Copc.create(rangeGetter(url, fetchImpl));
  return {
    min: copc.header.min,
    max: copc.header.max,
    wkt: typeof copc.wkt === 'string' && copc.wkt ? copc.wkt : null,
    points: Number(copc.header.pointCount) || 0,
    hasColor: copc.header.pointDataRecordFormat >= 7,
  };
}

/**
 * Die Punkte einer COPC-Datei in einem LV95-Rechteck (Punktwolken-Funktionen,
 * gisTools/pointCloudTools.js): alle Oktree-Knoten, die das Rechteck
 * berühren, bis zu der Tiefe, deren Punktabstand `spacing` (m) erreicht
 * (ohne Angabe: alle Stufen = alle Punkte). Je gelesenem Knoten kommen die
 * Punkte im Rechteck als `onPoints(x, y, z, classification, count)`.
 * Die Punktzahl im Rechteck wird geschätzt (Randknoten anteilig nach Fläche).
 * Übersteigt sie `maxPoints`, liest `thin: true` nur die Stufen bis zur
 * tiefsten, die noch passt (gröberer Punktabstand), sonst gibt es den Fehler.
 * @param {string} url
 * @param {number[]} bbox [Emin, Nmin, Emax, Nmax] im Bezugssystem der Datei.
 * @param {{spacing?: number, maxPoints?: number, thin?: boolean, color?: boolean, onPoints: Function, onProgress?: Function, signal?: AbortSignal, fetchImpl?: Function}} options
 *   `color`: `onPoints` erhält als sechstes RGB (8 Bit, drei Werte je Punkt), oder null ohne Farbe.
 *   `touches(x0, y0, x1, y1)` überspringt Knoten im Rechteck, die nicht gebraucht werden.
 * @returns {Promise<{points: number, nodes: number, depth: number, thinned: boolean, spacing: number}>}
 *   `points` = gelesene Punkte im Rechteck, `spacing` = Punktabstand der tiefsten gelesenen Stufe (m).
 * @throws {Error} mit `code: 'too-many-points'`, wenn das Gebiet zu gross ist.
 */
export async function readCopcBox(
  url,
  bbox,
  { spacing = 0, maxPoints = 30_000_000, thin = false, color = false, touches = null, onPoints, onProgress = () => {}, signal, fetchImpl = (...args) => globalThis.fetch(...args) },
) {
  const { Copc, lazPerf } = await loadToolkit();
  const getter = rangeGetter(url, fetchImpl);
  const copc = await Copc.create(getter);
  const root = await Copc.loadHierarchyPage(getter, copc.info.rootHierarchyPage);
  const nodes = { ...root.nodes };
  const pages = { ...root.pages };
  const [cx0, cy0, , cx1] = copc.info.cube;
  const cubeSize = cx1 - cx0;
  const maxDepth = spacing > 0 ? Math.max(0, Math.ceil(Math.log2(copc.info.spacing / spacing))) : Infinity;
  // Die Knoten im Rechteck (Verzeichnisseiten werden nachgeladen).
  const found = [];
  const queue = ['0-0-0-0'];
  while (queue.length) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const key = queue.shift();
    if (!nodes[key]) {
      const page = pages[key];
      if (!page) continue;
      const subtree = await Copc.loadHierarchyPage(getter, page);
      Object.assign(nodes, subtree.nodes);
      Object.assign(pages, subtree.pages);
      if (!nodes[key]) continue;
    }
    const [depth, x, y, z] = key.split('-').map(Number);
    const size = cubeSize / 2 ** depth;
    const nx = cx0 + x * size;
    const ny = cy0 + y * size;
    if (nx > bbox[2] || nx + size < bbox[0] || ny > bbox[3] || ny + size < bbox[1]) continue;
    // Schmales Gebiet (Querprofil): nur Knoten, die es berühren.
    if (touches && !touches(nx, ny, nx + size, ny + size)) continue;
    if (nodes[key].pointCount > 0) {
      // Anteil des Knotens im Rechteck (Grundriss): Randknoten zählen nur teilweise.
      const ix = Math.max(0, Math.min(nx + size, bbox[2]) - Math.max(nx, bbox[0]));
      const iy = Math.max(0, Math.min(ny + size, bbox[3]) - Math.max(ny, bbox[1]));
      found.push({ key, depth, estimate: (nodes[key].pointCount * ix * iy) / (size * size) });
    }
    if (depth < maxDepth)
      for (let dx = 0; dx < 2; dx += 1)
        for (let dy = 0; dy < 2; dy += 1)
          for (let dz = 0; dz < 2; dz += 1) queue.push(`${depth + 1}-${2 * x + dx}-${2 * y + dy}-${2 * z + dz}`);
  }
  const { depth: limit, total } = copcDepthLimit(found, maxPoints);
  if (total > maxPoints && (!thin || limit < 0)) {
    const error = new Error(`Too many points (${Math.round(total)})`);
    error.code = 'too-many-points';
    error.points = Math.round(total);
    throw error;
  }
  const keys = found.filter((node) => total <= maxPoints || node.depth <= limit).map((node) => node.key);
  let read = 0;
  let inBox = 0;
  let next = 0;
  let deepest = 0;
  const worker = async () => {
    for (let i = next++; i < keys.length; i = next++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const key = keys[i];
      deepest = Math.max(deepest, Number(key.split('-')[0]));
      const view = await Copc.loadPointDataView(getter, copc, nodes[key], { lazPerf });
      const count = view.pointCount;
      const getX = view.getter('X');
      const getY = view.getter('Y');
      const getZ = view.getter('Z');
      let getClass = null;
      try {
        getClass = view.getter('Classification');
      } catch {
        getClass = null;
      }
      const xs = new Float64Array(count);
      const ys = new Float64Array(count);
      const zs = new Float64Array(count);
      const cls = new Uint8Array(count);
      const readColor = color && copc.header.pointDataRecordFormat >= 7 && view.dimensions.Red ? ['Red', 'Green', 'Blue'].map((name) => view.getter(name)) : null;
      const wide = readColor ? new Uint16Array(count * 3) : null;
      let kept = 0;
      for (let p = 0; p < count; p += 1) {
        const px = getX(p);
        const py = getY(p);
        if (px < bbox[0] || px > bbox[2] || py < bbox[1] || py > bbox[3]) continue;
        xs[kept] = px;
        ys[kept] = py;
        zs[kept] = getZ(p);
        cls[kept] = getClass ? getClass(p) : 0;
        if (readColor) for (let c = 0; c < 3; c += 1) wide[kept * 3 + c] = readColor[c](p);
        kept += 1;
      }
      if (kept) onPoints(xs, ys, zs, cls, kept, wide && colorBytes(wide, kept));
      inBox += kept;
      read += 1;
      onProgress(read, keys.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, keys.length) }, worker));
  return {
    points: inBox,
    nodes: keys.length,
    depth: deepest,
    thinned: total > maxPoints,
    spacing: copc.info.spacing / 2 ** deepest,
  };
}

/**
 * LAS-Farben (meist 0 … 65535, manche Programme schreiben 0 … 255) auf 8 Bit;
 * null, wenn das Farbfeld leer ist (überall 0).
 */
function colorBytes(wide, count) {
  let most = 0;
  for (let i = 0; i < count * 3; i += 1) if (wide[i] > most) most = wide[i];
  if (!most) return null;
  const out = new Uint8Array(count * 3);
  const shift = most > 255 ? 8 : 0;
  for (let i = 0; i < out.length; i += 1) out[i] = wide[i] >> shift;
  return out;
}

/**
 * Wie tief gelesen werden darf: die tiefste Stufe, bis zu der die geschätzten
 * Punkte (alle Stufen darüber mitgezählt) `maxPoints` nicht übersteigen.
 * @param {{depth: number, estimate: number}[]} nodes
 * @param {number} maxPoints
 * @returns {{depth: number, total: number}} depth -1: schon die Wurzel ist zu viel.
 */
export function copcDepthLimit(nodes, maxPoints) {
  const perDepth = [];
  let total = 0;
  for (const node of nodes) {
    perDepth[node.depth] = (perDepth[node.depth] || 0) + node.estimate;
    total += node.estimate;
  }
  let depth = -1;
  let cumulative = 0;
  for (let d = 0; d < perDepth.length; d += 1) {
    cumulative += perDepth[d] || 0;
    if (cumulative > maxPoints) break;
    depth = d;
  }
  return { depth, total };
}

/** Koordinaten der Datei -> ECEF (WGS84); `frame`: ihr Bezugssystem (data/cloudFrame.js). */
function toCartesian(frame, x, y, z, result) {
  const [lon, lat, ellipsoidal] = frame.toWgs84(x, y, z);
  return Cesium.Cartesian3.fromDegrees(lon, lat, ellipsoidal, undefined, result);
}

/** Eine geöffnete COPC-Datei: Kopf, Oktree und die geladenen Knoten. */
async function openFlightCloud(flight, fetchImpl, frame) {
  const { Copc, lazPerf } = await loadToolkit();
  const getter = rangeGetter(flight.pointcloud, fetchImpl);
  const copc = await Copc.create(getter);
  const root = await Copc.loadHierarchyPage(getter, copc.info.rootHierarchyPage);
  const [x0, y0, z0, x1] = copc.info.cube;
  return {
    flight,
    frame,
    getter,
    copc,
    lazPerf,
    Copc,
    nodes: { ...root.nodes },
    pages: { ...root.pages },
    pagesLoading: new Set(),
    cubeMin: [x0, y0, z0],
    cubeSize: x1 - x0,
    spheres: new Map(),
    // Für "Info-XYZ": Knoten mit Originalkoordinaten (LV95/LN02), zuletzt
    // benutzt zuletzt; begrenzt durch QUERY_CACHE_POINTS.
    full: new Map(),
    fullPoints: 0,
    hasColor: copc.header.pointDataRecordFormat >= 7,
    // Höhenbereich der ganzen Datei (LAS-Kopf) für den Farbverlauf.
    zMin: copc.header.min[2],
    zRange: Math.max(1, copc.header.max[2] - copc.header.min[2]),
  };
}

/**
 * Ob eine Punktwolke an einem LV95-Punkt Daten hat (für Data-Info):
 * innerhalb der Grenzen aus dem LAS-Kopf und in einer belegten Oktree-Zelle,
 * so tief das geladene Verzeichnis lückenlos reicht (höchstens Tiefe 6).
 */
function cloudCoversPoint(cloud, east, north) {
  const { min, max } = cloud.copc.header;
  if (east < min[0] || east > max[0] || north < min[1] || north > max[1])
    return false;
  const pageDepths = Object.keys(cloud.pages).map((key) => Number(key.split('-')[0]));
  const complete = pageDepths.length ? Math.min(...pageDepths) - 1 : Infinity;
  const keys = Object.keys(cloud.nodes);
  for (let depth = 1; depth <= Math.min(6, complete); depth += 1) {
    const atDepth = keys.filter((key) => key.startsWith(`${depth}-`));
    if (!atDepth.length) break;
    const size = cloud.cubeSize / 2 ** depth;
    const cell = `${depth}-${Math.floor((east - cloud.cubeMin[0]) / size)}-${Math.floor((north - cloud.cubeMin[1]) / size)}-`;
    if (!atDepth.some((key) => key.startsWith(cell) && cloud.nodes[key]?.pointCount > 0))
      return false;
  }
  return true;
}

/** Umkugel eines Oktree-Knotens "D-X-Y-Z" in ECEF (gemerkt). */
function nodeSphere(cloud, key) {
  let sphere = cloud.spheres.get(key);
  if (sphere) return sphere;
  const [depth, x, y, z] = key.split('-').map(Number);
  const size = cloud.cubeSize / 2 ** depth;
  const centre = toCartesian(
    cloud.frame,
    cloud.cubeMin[0] + (x + 0.5) * size,
    cloud.cubeMin[1] + (y + 0.5) * size,
    cloud.cubeMin[2] + (z + 0.5) * size,
  );
  sphere = new Cesium.BoundingSphere(centre, size * 0.87 * Math.max(cloud.frame.unit, cloud.frame.zUnit));
  cloud.spheres.set(key, sphere);
  return sphere;
}

/** Attribute eines gefundenen Punktes (Klasse, Intensität, Rückgabe, RGB). */
function pointAttributes(cloud, hit) {
  try {
    const node = cloud?.full?.get(hit.key);
    const g = node?.getters;
    if (!g) return null;
    const read = (name) => (g[name] ? Number(g[name](hit.index)) : undefined);
    const rgb = g.Red && g.Green && g.Blue ? [read('Red'), read('Green'), read('Blue')].map((v) => (v > 255 ? Math.round(v / 257) : v)) : null;
    return { classification: read('Classification'), intensity: read('Intensity'), returnNumber: read('ReturnNumber'), numberOfReturns: read('NumberOfReturns'), rgb };
  } catch {
    return null;
  }
}

/** Einen Knoten mit seinen Originalkoordinaten lesen (gemerkt). */
async function readFullNode(cloud, key) {
  const cached = cloud.full.get(key);
  if (cached) {
    cloud.full.delete(key);
    cloud.full.set(key, cached);
    return cached;
  }
  const view = await cloud.Copc.loadPointDataView(
    cloud.getter,
    cloud.copc,
    cloud.nodes[key],
    { lazPerf: cloud.lazPerf },
  );
  const count = view.pointCount;
  const [getX, getY, getZ] = ['X', 'Y', 'Z'].map((name) => view.getter(name));
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const z = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    x[i] = getX(i);
    y[i] = getY(i);
    z[i] = getZ(i);
  }
  // Attribute für Info-XYZ (je Punkt gelesen, wenn er gefragt wird).
  const getters = {};
  for (const name of ['Classification', 'Intensity', 'ReturnNumber', 'NumberOfReturns', 'Red', 'Green', 'Blue']) {
    try {
      getters[name] = view.getter(name);
    } catch {
      /* Attribut fehlt in diesem Punktformat */
    }
  }
  const entry = { x, y, z, count, getters };
  cloud.full.set(key, entry);
  cloud.fullPoints += count;
  for (const [oldKey, old] of cloud.full) {
    if (cloud.fullPoints <= QUERY_CACHE_POINTS || oldKey === key) break;
    cloud.full.delete(oldKey);
    cloud.fullPoints -= old.count;
  }
  return entry;
}

/**
 * Alle Oktree-Knoten (jeder Stufe), deren Umkugel der Zylinder um den
 * Klickstrahl schneidet; Verzeichnisseiten werden dabei nachgeladen.
 */
async function nodesAlongRay(cloud, ray, maxDistance, radius) {
  const { origin, direction } = ray;
  const found = [];
  const queue = ['0-0-0-0'];
  while (queue.length && found.length < QUERY_MAX_NODES) {
    const key = queue.shift();
    if (!cloud.nodes[key]) {
      const page = cloud.pages[key];
      if (!page) continue;
      const subtree = await cloud.Copc.loadHierarchyPage(cloud.getter, page);
      Object.assign(cloud.nodes, subtree.nodes);
      Object.assign(cloud.pages, subtree.pages);
      delete cloud.pages[key];
      if (!cloud.nodes[key]) continue;
    }
    const sphere = nodeSphere(cloud, key);
    const cx = sphere.center.x - origin.x;
    const cy = sphere.center.y - origin.y;
    const cz = sphere.center.z - origin.z;
    const along = cx * direction.x + cy * direction.y + cz * direction.z;
    if (along + sphere.radius < 0 || along - sphere.radius > maxDistance)
      continue;
    const reach = sphere.radius + radius;
    if (cx * cx + cy * cy + cz * cz - along * along > reach * reach) continue;
    if (cloud.nodes[key].pointCount > 0)
      found.push({ key, from: Math.max(0, along - sphere.radius), to: Math.min(maxDistance, along + sphere.radius) });
    const [depth, x, y, z] = key.split('-').map(Number);
    for (let child = 0; child < 8; child += 1)
      queue.push(
        `${depth + 1}-${2 * x + (child & 1)}-${2 * y + ((child >> 1) & 1)}-${2 * z + ((child >> 2) & 1)}`,
      );
  }
  return found;
}

/** Ein Punkt des Strahls (ECEF) im Bezugssystem der Datei. */
function rayPointIn(frame, ray, t) {
  const point = Cesium.Cartesian3.add(
    ray.origin,
    Cesium.Cartesian3.multiplyByScalar(ray.direction, t, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  const carto = Cesium.Cartographic.fromCartesian(point);
  return frame.fromWgs84(
    Cesium.Math.toDegrees(carto.longitude),
    Cesium.Math.toDegrees(carto.latitude),
    carto.height,
  );
}

/**
 * Den Punkt der Datei suchen, der dem Klick am nächsten liegt.
 *  1. Knoten aller Stufen im Zylinder um den Strahl lesen (Originaldaten).
 *  2. Vorauswahl je Knoten im System der Datei (LV95 …), in Metern: Abstand zur Strahlstrecke, die dort im
 *     Kartensystem als Gerade gilt (Zuschlag für die Erdkrümmung).
 *  3. Genau in ECEF: Abstand zum Strahl und Lage entlang des Strahls.
 *  4. Vom vordersten Punkt, der den Klick bedeckt, an gilt die sichtbare
 *     Oberfläche; dort der Punkt mit dem kleinsten Abstand zum Strahl.
 */
async function nearestPointOnRay(cloud, ray, { maxDistance, pixelAngle }) {
  const nodes = await nodesAlongRay(cloud, ray, maxDistance, QUERY_RADIUS_M);
  if (!nodes.length) return null;
  const candidates = [];
  const { frame } = cloud;
  const { unit, zUnit } = frame;
  const scratch = new Cesium.Cartesian3();
  for (let i = 0; i < nodes.length; i += QUERY_PARALLEL_LOADS) {
    const batch = nodes.slice(i, i + QUERY_PARALLEL_LOADS);
    const loaded = await Promise.all(batch.map(({ key }) => readFullNode(cloud, key)));
    batch.forEach(({ key, from, to }, b) => {
      const data = loaded[b];
      const a = rayPointIn(frame, ray, from);
      const c = rayPointIn(frame, ray, to);
      const ab = [(c[0] - a[0]) * unit, (c[1] - a[1]) * unit, (c[2] - a[2]) * zUnit];
      const length2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2] || 1;
      const sagitta = ((to - from) * (to - from)) / (8 * EARTH_RADIUS_M);
      const limit = QUERY_RADIUS_M + sagitta + 0.05;
      for (let p = 0; p < data.count; p += 1) {
        const px = (data.x[p] - a[0]) * unit;
        const py = (data.y[p] - a[1]) * unit;
        const pz = (data.z[p] - a[2]) * zUnit;
        const u = Math.min(1, Math.max(0, (px * ab[0] + py * ab[1] + pz * ab[2]) / length2));
        const dx = px - u * ab[0];
        const dy = py - u * ab[1];
        const dz = pz - u * ab[2];
        if (dx * dx + dy * dy + dz * dz > limit * limit) continue;
        const position = toCartesian(frame, data.x[p], data.y[p], data.z[p], scratch);
        const rx = position.x - ray.origin.x;
        const ry = position.y - ray.origin.y;
        const rz = position.z - ray.origin.z;
        const t = rx * ray.direction.x + ry * ray.direction.y + rz * ray.direction.z;
        if (t <= 0 || t > maxDistance) continue;
        const across = Math.sqrt(Math.max(0, rx * rx + ry * ry + rz * rz - t * t));
        if (across > QUERY_RADIUS_M) continue;
        candidates.push({ key, index: p, t, across, x: data.x[p], y: data.y[p], z: data.z[p] });
      }
    });
  }
  if (!candidates.length) return null;
  // Die sichtbare Oberfläche: der vorderste Punkt, der den Klick bedeckt.
  const radiusPerMetre = QUERY_RADIUS_PX * pixelAngle;
  let front = Infinity;
  for (const candidate of candidates)
    if (candidate.across <= QUERY_BUFFER_M + radiusPerMetre * candidate.t)
      front = Math.min(front, candidate.t);
  const depthSlack = Number.isFinite(front)
    ? Math.max(1, QUERY_BUFFER_M + radiusPerMetre * front)
    : Infinity;
  let best = null;
  for (const candidate of candidates) {
    if (candidate.t > front + depthSlack) continue;
    if (!best || candidate.across < best.across) best = candidate;
  }
  return { ...best, nodesRead: nodes.length };
}

/**
 * Einen Knoten laden und als Punkt-Primitive aufbauen.
 * @param {{u_hue: number}} shading Uniforms der Ebene (gemeinsam, live gelesen).
 */
async function buildNodePrimitive(cloud, key, shading, layerId) {
  const node = cloud.nodes[key];
  const view = await cloud.Copc.loadPointDataView(cloud.getter, cloud.copc, node, {
    lazPerf: cloud.lazPerf,
  });
  const count = view.pointCount;
  const getX = view.getter('X');
  const getY = view.getter('Y');
  const getZ = view.getter('Z');
  let colored = Boolean(cloud.hasColor && view.dimensions.Red);
  const getR = colored ? view.getter('Red') : null;
  const getG = colored ? view.getter('Green') : null;
  const getB = colored ? view.getter('Blue') : null;
  const positions = new Float64Array(count * 3);
  const colors = new Uint8Array(count * 4);
  const scratch = new Cesium.Cartesian3();
  // 16-Bit-Farben auf 8 Bit bringen (LAS schreibt 0..65535). Ein Farbfeld,
  // das überall 0 ist, zählt als "ohne RGB" (Stichprobe über den Knoten).
  let wide = false;
  if (colored) {
    let any = false;
    for (let i = 0; i < count && !wide; i += Math.max(1, count >> 7)) {
      const most = Math.max(getR(i), getG(i), getB(i));
      any ||= most > 0;
      wide = most > 255;
    }
    colored = any;
  }
  for (let i = 0; i < count; i += 1) {
    toCartesian(cloud.frame, getX(i), getY(i), getZ(i), scratch);
    positions[i * 3] = scratch.x;
    positions[i * 3 + 1] = scratch.y;
    positions[i * 3 + 2] = scratch.z;
    const o = i * 4;
    if (colored) {
      colors[o] = wide ? getR(i) >> 8 : getR(i);
      colors[o + 1] = wide ? getG(i) >> 8 : getG(i);
      colors[o + 2] = wide ? getB(i) >> 8 : getB(i);
      // Punkte ohne Farbwert (0/0/0) neutral grau statt als schwarze Flecken.
      if (!colors[o] && !colors[o + 1] && !colors[o + 2]) {
        colors[o] = 150;
        colors[o + 1] = 150;
        colors[o + 2] = 150;
      }
    } else {
      heightColor((getZ(i) - cloud.zMin) / cloud.zRange, colors, o);
    }
    colors[o + 3] = 255;
  }
  return { primitive: createPointPrimitive(positions, colors, shading, () => vectorsAbove(layerId)), points: count };
}

/** Ob im Contents Pane ein Vektor-Layer über einer Punktwolke liegt (app/tools.js). */
let vectorsAbove = () => true;
export function setVectorsAbove(test) {
  vectorsAbove = typeof test === 'function' ? test : () => true;
}

/**
 * Punkte (ECEF) als Primitive. Cesium legt Polygone und Linien ("clamp to
 * ground") nur auf Gelände und 3D-Kacheln; gewöhnliche Primitives malt es
 * danach darüber. Solange `draped()` gilt, laufen die Punkte deshalb im
 * Durchgang der 3D-Kacheln, mit deren Stencil-Bit: Zeichnungen, KML und
 * Feature-Layer liegen dann auf den Punkten statt dahinter.
 */
export function createPointPrimitive(positions, colors, shading, draped = () => true) {
  const geometry = new Cesium.Geometry({
    attributes: {
      position: new Cesium.GeometryAttribute({
        componentDatatype: Cesium.ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3,
        values: positions,
      }),
      color: new Cesium.GeometryAttribute({
        componentDatatype: Cesium.ComponentDatatype.UNSIGNED_BYTE,
        componentsPerAttribute: 4,
        normalize: true,
        values: colors,
      }),
    },
    primitiveType: Cesium.PrimitiveType.POINTS,
    boundingSphere: Cesium.BoundingSphere.fromVertices(positions),
  });
  const appearance = new Cesium.Appearance({
    translucent: false,
    closed: false,
    renderState: {
      depthTest: { enabled: true },
      depthMask: true,
      stencilTest: Cesium.StencilConstants.setCesium3DTileBit(),
      stencilMask: Cesium.StencilConstants.CESIUM_3D_TILE_MASK,
    },
    vertexShaderSource: VERTEX_SHADER,
    fragmentShaderSource: FRAGMENT_SHADER,
  });
  // Cesium liest `appearance.uniforms` je Bild: der Regler wirkt sofort auf
  // alle Knoten der Ebene, ohne sie neu aufzubauen.
  appearance.uniforms = shading;
  const primitive = new Cesium.Primitive({
    geometryInstances: new Cesium.GeometryInstance({ geometry }),
    appearance,
    asynchronous: false,
    // Anwählbar: so stehen die Punktpixel im ID-Bild der Szene, an dem die
    // Schattierung (EDL) sie vom Gelände unterscheidet (eyeDomeLighting.js).
    allowPicking: true,
    compressVertices: false,
  });
  const update = primitive.update;
  primitive.update = function updateInPass(frameState) {
    const first = frameState.commandList.length;
    update.call(this, frameState);
    const pass = draped() ? Cesium.Pass.CESIUM_3D_TILE : Cesium.Pass.OPAQUE;
    // Die Befehle bleiben über die Bilder bestehen: nur bei einem Wechsel setzen.
    for (let i = first; i < frameState.commandList.length; i += 1) if (frameState.commandList[i].pass !== pass) frameState.commandList[i].pass = pass;
  };
  return primitive;
}

/** Eine Punktwolken-Ebene (Auftrag) der Spezialbefliegungen. */
export function createSpecialFlightPointCloudLayer(
  descriptor,
  {
    index = sharedSpecialFlightIndex(),
    clock = worldClock,
    fetchImpl = (...args) => globalThis.fetch(...args),
    // Bezugssystem der Dateien (importierte Punktwolken, data/cloudFrame.js).
    frame = LV95_FRAME,
  } = {},
) {
  let viewer = null;
  let enabled = false;
  let flights = [];
  let flightsFrom = null;
  let year = null;
  let yearFlights = [];
  /** Geöffnete Befliegungen: Item-ID -> Promise<cloud>. */
  const clouds = new Map();
  /** Die Punktwolke einer Befliegung, einmal geöffnet; null bei einem Fehler (nach 30 s erneut). */
  function openCloud(flight) {
    let pending = clouds.get(flight.id);
    if (!pending) {
      pending = openFlightCloud(flight, fetchImpl, frame).catch((error) => {
        noteError(error);
        setTimeout(() => clouds.delete(flight.id), 30_000);
        return null;
      });
      clouds.set(flight.id, pending);
    }
    return pending;
  }
  /** Geladene Knoten: "ItemID|Key" -> { primitive, points }. */
  const loaded = new Map();
  const loading = new Set();
  let markers = null;
  let totalPoints = 0;
  let lastError = null;
  let lastErrorAt = 0;
  let hint = '';
  /**
   * Darstellung (Einstellungen ▸ Darstellung der aktiven Layer): Farbton in
   * Grad und Punktgrösse in Pixeln als Uniforms an alle Knoten; Ausdünnung =
   * Punktabstand am Bildschirm, ab dem ein Knoten verfeinert wird; EDL =
   * Stärke der Schattierung (Eye-Dome-Lighting, eyeDomeLighting.js).
   */
  let hue = 0;
  let pointSize = POINT_SIZE;
  let thinning = SPACING_PIXELS;
  let edl = 1;
  const shading = {
    u_hue: 0,
    u_pointSize: POINT_SIZE,
    // Importierte Punktwolken gehören zum Layer "Importierte Layer".
    get u_split() {
      return swipeShaderSide(frame === LV95_FRAME ? descriptor.id : 'imported-layers') || swipeShaderSide(descriptor.id);
    },
  };
  let timer = null;
  let refining = false;
  let releaseFollow = null;
  let unsubscribeClock = null;
  let unsubscribeIndex = null;

  const noteError = (error) => {
    lastError = error?.message || 'Point cloud unavailable';
    lastErrorAt = Date.now();
    console.warn(`[Data:${descriptor.id}]`, error);
  };
  const recentError = () =>
    lastError && Date.now() - lastErrorAt < 15_000 ? lastError : null;

  function dropNode(key) {
    const entry = loaded.get(key);
    if (!entry) return;
    loaded.delete(key);
    totalPoints -= entry.points;
    viewer?.scene?.primitives?.remove(entry.primitive);
  }

  function clearScene() {
    for (const key of [...loaded.keys()]) dropNode(key);
    clouds.clear();
    loading.clear();
    if (markers) {
      viewer?.scene?.primitives?.remove(markers);
      markers = null;
    }
    totalPoints = 0;
    viewer?.scene?.requestRender?.();
  }

  /** Ein Punkt je Befliegung, damit man die Daten aus der Ferne findet. */
  function rebuildMarkers() {
    if (markers) {
      viewer.scene.primitives.remove(markers);
      markers = null;
    }
    // Sanduhren beim ersten Laden je Asset (flightMarks.js); die Übersicht
    // zeigt weiter die eigenen Punkte unten.
    if (enabled && yearFlights.length)
      flightMarks.showLayer(descriptor.id, yearFlights, descriptor.color, { mode: 'explicit' });
    else flightMarks.hideLayer(descriptor.id);
    if (!enabled || !yearFlights.length) return;
    markers = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());
    const [r, g, b] = descriptor.color;
    for (const flight of yearFlights) {
      markers.add({
        position: Cesium.Cartesian3.fromDegrees(
          (flight.bbox[0] + flight.bbox[2]) / 2,
          (flight.bbox[1] + flight.bbox[3]) / 2,
          3200,
        ),
        pixelSize: 7,
        color: Cesium.Color.fromBytes(r, g, b, 255),
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 1,
        // Aus der Nähe stören die Marker; die Punktwolke übernimmt.
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(
          MAX_CAMERA_HEIGHT,
          Number.MAX_VALUE,
        ),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    }
  }

  /** Verzeichnis und Weltzeit auswerten; bei neuem Jahr alles neu aufbauen. */
  function sync() {
    if (!viewer) return;
    const entries = index.entries();
    if (entries !== flightsFrom) {
      flightsFrom = entries;
      flights = flightsOf(entries, descriptor);
    }
    const nextYear = enabled
      ? selectFlightYear(flights, clock.isLive() ? null : clock.now())
      : null;
    const nextFlights = nextYear === null ? [] : flightsInYear(flights, nextYear);
    if (nextYear !== year || nextFlights.length !== yearFlights.length) {
      year = nextYear;
      yearFlights = nextFlights;
      clearScene();
      rebuildMarkers();
    }
    viewer.scene?.requestRender?.();
  }

  /** Welche Knoten braucht die Kamera? Laden, was fehlt; entfernen, was nicht. */
  async function refine() {
    if (!enabled || refining || !viewer || !yearFlights.length) return;
    refining = true;
    try {
      const { camera, canvas } = viewer.scene;
      const cartographic = camera.positionCartographic;
      if (!cartographic || cartographic.height > MAX_CAMERA_HEIGHT) {
        hint = t('zoom in to load points');
        for (const key of [...loaded.keys()]) dropNode(key);
        return;
      }
      // Worauf die Kamera schaut (Bildmitte am Ellipsoid), sonst ihr Fusspunkt.
      const centre =
        camera.pickEllipsoid(
          new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2),
        ) || Cesium.Cartesian3.fromRadians(cartographic.longitude, cartographic.latitude);
      const focus = Cesium.Cartographic.fromCartesian(centre);
      const lon = Cesium.Math.toDegrees(focus.longitude);
      const lat = Cesium.Math.toDegrees(focus.latitude);
      const near = yearFlights
        .filter((flight) => {
          const [west, south, east, north] = paddedFlightBbox(flight);
          return lon >= west && lon <= east && lat >= south && lat <= north;
        })
        .map((flight) => ({
          flight,
          gap: Math.hypot(
            ((flight.bbox[0] + flight.bbox[2]) / 2 - lon) * 0.69,
            (flight.bbox[1] + flight.bbox[3]) / 2 - lat,
          ),
        }))
        .sort((left, right) => left.gap - right.gap)
        .slice(0, MAX_OPEN_FLIGHTS)
        .map((entry) => entry.flight);
      if (!near.length) {
        hint = t('no point cloud near this view');
        for (const key of [...loaded.keys()]) dropNode(key);
        return;
      }
      hint = '';

      const frustum = camera.frustum;
      const culling = frustum.computeCullingVolume(
        camera.positionWC,
        camera.directionWC,
        camera.upWC,
      );
      // Winkel je Pixel: Meter am Boden = Distanz * pixelAngle.
      const pixelAngle = (frustum.fovy || frustum.fov || 1) / canvas.clientHeight;
      const wanted = [];
      for (const flight of near) {
        const pending = openCloud(flight);
        const cloud = await pending;
        if (!cloud || !enabled) continue;
        const queue = ['0-0-0-0'];
        while (queue.length) {
          const key = queue.shift();
          if (!cloud.nodes[key]) {
            // Der Knoten steht auf einer weiteren Verzeichnisseite: nachladen.
            const page = cloud.pages[key];
            if (page && !cloud.pagesLoading.has(key)) {
              cloud.pagesLoading.add(key);
              cloud.Copc.loadHierarchyPage(cloud.getter, page)
                .then((subtree) => {
                  Object.assign(cloud.nodes, subtree.nodes);
                  Object.assign(cloud.pages, subtree.pages);
                  delete cloud.pages[key];
                })
                .catch(noteError)
                .finally(() => cloud.pagesLoading.delete(key));
            }
            continue;
          }
          const sphere = nodeSphere(cloud, key);
          if (culling.computeVisibility(sphere) === Cesium.Intersect.OUTSIDE)
            continue;
          const depth = Number(key.slice(0, key.indexOf('-')));
          const distance = Math.max(
            1,
            Cesium.Cartesian3.distance(camera.positionWC, sphere.center) - sphere.radius,
          );
          const spacingPixels =
            (cloud.copc.info.spacing * cloud.frame.unit) / 2 ** depth / (distance * pixelAngle);
          if (cloud.nodes[key].pointCount > 0)
            wanted.push({ id: `${flight.id}|${key}`, cloud, key, depth, distance });
          if (spacingPixels > thinning) {
            const [, x, y, z] = key.split('-').map(Number);
            for (let child = 0; child < 8; child += 1)
              queue.push(
                `${depth + 1}-${2 * x + (child & 1)}-${2 * y + ((child >> 1) & 1)}-${2 * z + ((child >> 2) & 1)}`,
              );
          }
        }
      }
      // Grobe Stufen zuerst, dann die nächsten; das Budget begrenzt die Feinheit.
      wanted.sort((a, b) => a.depth - b.depth || a.distance - b.distance);
      const keep = new Set();
      let budget = 0;
      for (const item of wanted) {
        const points = item.cloud.nodes[item.key].pointCount;
        if (budget + points > POINT_BUDGET) break;
        budget += points;
        keep.add(item.id);
      }
      for (const key of [...loaded.keys()]) if (!keep.has(key)) dropNode(key);
      for (const item of wanted) {
        if (loading.size >= PARALLEL_NODE_LOADS) break;
        if (!keep.has(item.id) || loaded.has(item.id) || loading.has(item.id))
          continue;
        loading.add(item.id);
        const builtFor = year;
        // Sanduhr (flightMarks.js), bis die ersten Punkte des Assets stehen.
        const flight = item.cloud.flight;
        flightMarks.loading(descriptor.id, flight, 1);
        buildNodePrimitive(item.cloud, item.key, shading, descriptor.id)
          .then((entry) => {
            // Inzwischen ausgeschaltet oder anderes Jahr: verwerfen.
            if (!enabled || builtFor !== year || loaded.has(item.id)) {
              entry.primitive.destroy?.();
              return;
            }
            viewer.scene.primitives.add(entry.primitive);
            loaded.set(item.id, entry);
            totalPoints += entry.points;
            flightMarks.report(descriptor.id, flight.id, 'shown');
            viewer.scene.requestRender?.();
          })
          .catch(noteError)
          .finally(() => {
            loading.delete(item.id);
            flightMarks.loading(descriptor.id, flight, -1);
          });
      }
    } catch (error) {
      noteError(error);
    } finally {
      refining = false;
    }
  }

  // Einmal registriert; ausgeschaltet hat die Ebene keine Zeit zu zeigen.
  const unregisterCoverage = clock.register({
    id: descriptor.id,
    name: descriptor.name,
    coverage: () =>
      enabled && flights.length
        ? {
            start: flights[0].time,
            end: clock.wallNow(),
          }
        : null,
    assetsIn: (box) => flightAssetsIn(flights, box),
  });

  return {
    id: descriptor.id,
    name: descriptor.name,
    icon: descriptor.icon,
    source: descriptor.source,
    updateInterval: 0,
    init(nextViewer) {
      viewer = nextViewer;
      flightMarks.attach(viewer);
    },
    enable() {
      enabled = true;
      // Live: auf 2025 (DEFAULT_FLIGHT_YEAR); eine gewählte Zeit bleibt.
      jumpToDefaultFlightYear(clock);
      releaseFollow ||= clock.hold(descriptor.id);
      unsubscribeClock ||= clock.subscribe(() => {
        if (!enabled) return;
        const next = selectFlightYear(
          flights,
          clock.isLive() ? null : clock.now(),
        );
        if (next !== year) sync();
      });
      unsubscribeIndex ||= index.subscribe(() => {
        if (!enabled) return;
        sync();
        clock.coverageChanged?.();
      });
      void Promise.resolve(index.ensure()).then(() => {
        if (!enabled) return;
        sync();
        clock.coverageChanged?.();
      });
      sync();
      // Die Kamera wird laufend ausgewertet; ein Durchlauf ist billig, wenn
      // sich nichts geändert hat.
      timer ||= setInterval(() => void refine(), REFINE_INTERVAL_MS);
      clock.coverageChanged?.();
    },
    disable() {
      enabled = false;
      clearInterval(timer);
      timer = null;
      unsubscribeClock?.();
      unsubscribeClock = null;
      unsubscribeIndex?.();
      unsubscribeIndex = null;
      releaseFollow?.();
      releaseFollow = null;
      year = null;
      yearFlights = [];
      clearScene();
      clock.coverageChanged?.();
    },
    update() {
      return true;
    },
    /** Einstellungen ▸ Darstellung der aktiven Layer: Farbton (settings/activeLayerSettings.js). */
    settingsKind: 'pointcloud',
    /** 2D-Karte: die Punktwolken dieser Ebene im Jahr der Zeitachse (map2d/pointCloud2d.js). */
    clouds2d() {
      if (!enabled) return [];
      return yearFlights
        .filter((flight) => typeof flight.pointcloud === 'string')
        .map((flight) => ({ id: `${descriptor.id}|${flight.id}`, href: flight.pointcloud, bbox: flight.bbox, fetchImpl, frame }));
    },
    getParams() {
      return { hue, pointSize, thinning, edl };
    },
    /** Zoom auf Layer: alle Assets des gezeigten Jahres (sonst alle Befliegungen). */
    async getExtent() {
      if (!yearFlights.length && !flights.length && !(index.entries?.() || []).length) {
        // Ausgeschaltet und Verzeichnis noch nicht geladen: kurz darauf warten.
        await Promise.race([index.ensure?.(), new Promise((resolve) => setTimeout(resolve, 8000))]).catch(() => null);
      }
      const list = yearFlights.length ? yearFlights : flights.length ? flights : flightsOf(index.entries?.() || [], descriptor);
      return unionBoxes(list.map((flight) => flight.bbox));
    },
    setParams(params = {}) {
      let changed = false;
      const number = (key) => (params[key] === undefined ? NaN : Number(params[key]));
      if (Number.isFinite(number('hue'))) {
        hue = Math.max(-180, Math.min(180, Math.round(number('hue'))));
        shading.u_hue = (hue * Math.PI) / 180;
        changed = true;
      }
      if (Number.isFinite(number('pointSize'))) {
        pointSize = Math.max(1, Math.min(12, number('pointSize')));
        shading.u_pointSize = pointSize;
        changed = true;
      }
      if (Number.isFinite(number('thinning'))) {
        const next = Math.max(1, Math.min(12, number('thinning')));
        if (next !== thinning) {
          thinning = next;
          // Andere Dichte: die Knotenwahl gleich neu.
          if (enabled) void refine();
        }
        changed = true;
      }
      if (Number.isFinite(number('edl'))) {
        edl = Math.max(0, Math.min(3, number('edl')));
        changed = true;
      }
      if (changed) viewer?.scene?.requestRender?.();
      return changed;
    },
    getRowControls() {
      // Nur, wo nötig, ein kurzer Hinweis (Laden des Verzeichnisses, keine
      // Daten, hineinzoomen); das Jahr steht im Kommentar. Den Farbton stellt
      // man in den Einstellungen ein (Darstellung der aktiven Layer).
      const status = index.status();
      let info;
      if (!status.ready && status.loading)
        info = t('Reading flight index … ({pages} pages)', {
          pages: status.pagesDone,
        });
      else if (!flights.length) info = t('No flights with this product');
      else if (hint) info = hint;
      return { info };
    },
    getStats() {
      const status = index.status();
      return {
        count: enabled ? yearFlights.length : 0,
        // Jahr der Zeitachse, hinter dem Datentyp ("DSM-PointCloud - 2025").
        year: enabled ? year : null,
        lastUpdate: yearFlights.length ? new Date(yearFlights.at(-1).time) : null,
        loading: enabled && ((status.loading && !status.ready) || loading.size > 0),
        error: enabled ? (status.ready ? recentError() : status.error) : null,
      };
    },
    /**
     * Data-Info: die Punktwolke(n) des gezeigten Jahres, die am Punkt Daten
     * haben – je Befliegung ein Abschnitt mit dem Verweis auf ihr STAC-Item.
     * @param {{lon:number, lat:number, east:number|null, north:number|null}} point
     * @returns {Promise<object[]>} Abschnitte für das Pop-up.
     */
    /** Gezeigte Punktwolken an der Stelle, jüngste zuerst (geoprocessing/assetPick.js). */
    async assetsAt(point) {
      if (!enabled || !Number.isFinite(point?.east)) return [];
      const near = [...yearFlights].reverse().filter((flight) => {
        const [west, south, east, north] = paddedFlightBbox(flight);
        return point.lon >= west && point.lon <= east && point.lat >= south && point.lat <= north;
      });
      const opened = await Promise.all(near.map(openCloud));
      return near.filter((_, i) => opened[i] && cloudCoversPoint(opened[i], point.east, point.north)).map((flight) => `${flight.id}|pointcloud`);
    },
    /** Kennungen der gezeigten Befliegungen (Export: nur, was im Contents Pane an ist). */
    shownFlights: () => (enabled ? yearFlights.map((flight) => flight.id) : []),
    async describeAt(point) {
      if (!enabled || !yearFlights.length || !Number.isFinite(point?.east))
        return [];
      const sections = [];
      for (const flight of [...yearFlights].reverse()) {
        const [west, south, east, north] = paddedFlightBbox(flight);
        if (
          point.lon < west ||
          point.lon > east ||
          point.lat < south ||
          point.lat > north
        )
          continue;
        const pending = openCloud(flight);
        const infoPending = fetchAssetInfo(flight.id, flight.pointcloud, {
          fetchImpl,
        });
        const cloud = await pending;
        if (!cloud || !cloudCoversPoint(cloud, point.east, point.north)) continue;
        const { header, info } = cloud.copc;
        // Gebiet, Kamera, Bezugssystem der Quelle, Kommentar (STAC-Item).
        const item = assetInfoRows(await infoPending);
        sections.push({
          rank: 0,
          title: `${SPECIAL_FLIGHT_GROUPS[descriptor.group]} · ${descriptor.panelName}`,
          // Zeitpunkt der Befliegung gleich sichtbar (auch zugeklappt).
          subtitle: `${formatUtc(flight.time)} · ${flight.id}`,
          rows: [
            ...item.lead,
            { label: t('Flight'), value: formatUtc(flight.time) },
            { label: t('Source'), value: descriptor.source },
            ...item.camera,
            {
              label: t('Points'),
              value: Number(header.pointCount).toLocaleString('de-CH'),
            },
            {
              label: t('Point format'),
              value: `LAS ${header.majorVersion}.${header.minorVersion} · PDRF ${header.pointDataRecordFormat} · ${cloud.hasColor ? 'RGB' : t('no RGB')}`,
            },
            {
              label: t('Point spacing (root)'),
              value: `${Number(Number(info.spacing).toFixed(2))} m`,
            },
            {
              label: t('Height range'),
              value: `${formatMetres(header.min[2], 1)} – ${formatMetres(header.max[2], 1)} m`,
            },
            {
              label: t('Reference system'),
              value: 'CH1903+ / LV95 (EPSG:2056) · LN02 (EPSG:5728)',
            },
            ...item.tail,
          ],
          links: [
            {
              label: t('STAC Browser: item'),
              href: stacItemBrowserUrl(SPECIAL_FLIGHTS_COLLECTION, flight.id),
            },
            {
              label: t('STAC Browser: collection'),
              href: stacCollectionBrowserUrl(SPECIAL_FLIGHTS_COLLECTION),
            },
            {
              label: t('STAC API: item (JSON)'),
              href: stacItemApiUrl(SPECIAL_FLIGHTS_COLLECTION, flight.id),
            },
            { label: t('File (COPC)'), href: flight.pointcloud },
          ],
        });
      }
      return sections;
    },
    /**
     * Info-XYZ: den Punkt aus den vollständigen Daten der Datei, der dem
     * Klickstrahl am nächsten liegt (an der sichtbaren Oberfläche), in den
     * Befliegungen des gezeigten Jahres, die der Strahl überquert. Lädt dafür
     * nur die Knoten nahe am Strahl; das Laden der Ebene bleibt unberührt.
     * @param {object} query
     * @param {{origin: object, direction: object}} query.ray Klickstrahl (ECEF).
     * @param {number} query.pixelAngle Bogenmass je Bildpunkt.
     * @param {number} [query.maxDistance] Weiter hinten ist verdeckt.
     * @returns {Promise<object|null>}
     */
    async queryNearestPoint({ ray, pixelAngle, maxDistance = Infinity }) {
      if (!enabled || !yearFlights.length || !ray) return null;
      let best = null;
      for (const flight of yearFlights) {
        const pending = openCloud(flight);
        const cloud = await pending;
        if (!cloud) continue;
        // Überquert der Strahl die Befliegung überhaupt? (Wurzelknoten)
        const root = nodeSphere(cloud, '0-0-0-0');
        const toRoot = Cesium.Cartesian3.subtract(root.center, ray.origin, new Cesium.Cartesian3());
        const along = Cesium.Cartesian3.dot(toRoot, ray.direction);
        const across2 = Cesium.Cartesian3.magnitudeSquared(toRoot) - along * along;
        if (across2 > (root.radius + QUERY_RADIUS_M) ** 2) continue;
        const hit = await nearestPointOnRay(cloud, ray, { maxDistance, pixelAngle });
        if (hit && (!best || hit.across < best.hit.across)) best = { hit, flight, cloud };
      }
      if (!best) return null;
      const { hit, flight } = best;
      return {
        position: toCartesian(best.cloud.frame, hit.x, hit.y, hit.z),
        original: { east: hit.x, north: hit.y, height: hit.z, epsg: best.cloud.frame.epsg, heights: best.cloud.frame.heights },
        across: hit.across,
        distance: hit.t,
        nodesRead: hit.nodesRead,
        layerId: descriptor.id,
        group: SPECIAL_FLIGHT_GROUPS[descriptor.group],
        flightId: flight.id,
        node: hit.key,
        index: hit.index,
        attributes: pointAttributes(best.cloud, hit),
      };
    },
    diagnostics() {
      return {
        flights: flights.length,
        year,
        yearFlights: yearFlights.length,
        openClouds: clouds.size,
        nodes: loaded.size,
        loading: loading.size,
        points: totalPoints,
        hint,
        error: recentError(),
      };
    },
    destroy() {
      this.disable();
      unregisterCoverage?.();
      viewer = null;
    },
  };
}
