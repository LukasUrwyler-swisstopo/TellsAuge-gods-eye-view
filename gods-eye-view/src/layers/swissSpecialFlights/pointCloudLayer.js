import * as Cesium from 'cesium';
import { t } from '../../i18n/index.js';
import { worldClock } from '../../time/worldClock.js';
import {
  ellipsoidalToLn02,
  lv95Ln02ToWgs84,
  wgs84ToLv95,
} from '../../data/lv95.js';
import {
  formatMetres,
  formatUtc,
  stacCollectionBrowserUrl,
  stacItemApiUrl,
  stacItemBrowserUrl,
} from '../../probe/probeModel.js';
import { sharedSpecialFlightIndex } from './flightIndex.js';
import { flightMarks } from './flightMarks.js';
import { assetInfoRows, fetchAssetInfo } from './itemInfo.js';
import {
  SPECIAL_FLIGHTS_COLLECTION,
  SPECIAL_FLIGHT_GROUPS,
  flightsInYear,
  flightsOf,
  jumpToDefaultFlightYear,
  paddedFlightBbox,
  selectFlightYear,
} from './model.js';

/**
 * @file Punktwolken-Ebenen der Spezialbefliegungen (COPC, LV95 + LN02).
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
const SPACING_PIXELS = 2.2;
/** Über dieser Kamerahöhe werden keine Punktwolken geladen (nur Marker). */
const MAX_CAMERA_HEIGHT = 40_000;
/** So viele Befliegungen gleichzeitig geöffnet (die nächsten zuerst). */
const MAX_OPEN_FLIGHTS = 4;
const PARALLEL_NODE_LOADS = 4;
const REFINE_INTERVAL_MS = 700;
const POINT_SIZE = 3;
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
out vec4 v_color;
void main() {
  vec4 p = czm_computePosition();
  v_color = color;
  gl_Position = czm_modelViewProjectionRelativeToEye * p;
  gl_PointSize = ${POINT_SIZE.toFixed(1)};
}`;
// Farbton verschieben (Regler "Farbton"): Drehung um die Grauachse (Rodrigues),
// Helligkeit und Sättigung bleiben ungefähr; 0 lässt die Farben unverändert.
const FRAGMENT_SHADER = `
uniform float u_hue;
in vec4 v_color;
void main() {
  const vec3 k = vec3(0.57735027);
  vec3 c = v_color.rgb;
  float ca = cos(u_hue);
  vec3 shifted = c * ca + cross(k, c) * sin(u_hue) + k * dot(k, c) * (1.0 - ca);
  out_FragColor = vec4(clamp(shifted, 0.0, 1.0), v_color.a);
}`;

/**
 * Farbe für Punktwolken ohne RGB (bis 2025 alle; RGB führt swisstopo erst in
 * den COPC ab 2026): orange, damit sie sich von einer dunklen Basemap (Dark
 * Canvas) abheben. Abgestuft nach Höhe von dunkel nach hell – eine einzige
 * Farbe liesse ohne Schattierung keine Geländeform erkennen.
 */
const HEIGHT_RAMP = [
  [150, 62, 0],
  [214, 96, 0],
  [255, 132, 10],
  [255, 170, 58],
  [255, 214, 140],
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

/** LV95 + Gebrauchshöhe -> ECEF (WGS84). */
function lv95ToCartesian(east, north, height, result) {
  const [lon, lat, ellipsoidal] = lv95Ln02ToWgs84(east, north, height);
  return Cesium.Cartesian3.fromDegrees(lon, lat, ellipsoidal, undefined, result);
}

/** Eine geöffnete COPC-Datei: Kopf, Oktree und die geladenen Knoten. */
async function openFlightCloud(flight, fetchImpl) {
  const { Copc, lazPerf } = await loadToolkit();
  const getter = rangeGetter(flight.pointcloud, fetchImpl);
  const copc = await Copc.create(getter);
  const root = await Copc.loadHierarchyPage(getter, copc.info.rootHierarchyPage);
  const [x0, y0, z0, x1] = copc.info.cube;
  return {
    flight,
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
  const centre = lv95ToCartesian(
    cloud.cubeMin[0] + (x + 0.5) * size,
    cloud.cubeMin[1] + (y + 0.5) * size,
    cloud.cubeMin[2] + (z + 0.5) * size,
  );
  sphere = new Cesium.BoundingSphere(centre, size * 0.87);
  cloud.spheres.set(key, sphere);
  return sphere;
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
  const entry = { x, y, z, count };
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

/** Ein Punkt des Strahls (ECEF) in LV95 / LN02. */
function rayPointLv95(ray, t) {
  const point = Cesium.Cartesian3.add(
    ray.origin,
    Cesium.Cartesian3.multiplyByScalar(ray.direction, t, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  const carto = Cesium.Cartographic.fromCartesian(point);
  const [east, north] = wgs84ToLv95(
    Cesium.Math.toDegrees(carto.longitude),
    Cesium.Math.toDegrees(carto.latitude),
    carto.height,
  );
  return [east, north, ellipsoidalToLn02(east, north, carto.height)];
}

/**
 * Den Punkt der Datei suchen, der dem Klick am nächsten liegt.
 *  1. Knoten aller Stufen im Zylinder um den Strahl lesen (Originaldaten).
 *  2. Vorauswahl je Knoten in LV95: Abstand zur Strahlstrecke, die dort im
 *     Kartensystem als Gerade gilt (Zuschlag für die Erdkrümmung).
 *  3. Genau in ECEF: Abstand zum Strahl und Lage entlang des Strahls.
 *  4. Vom vordersten Punkt, der den Klick bedeckt, an gilt die sichtbare
 *     Oberfläche; dort der Punkt mit dem kleinsten Abstand zum Strahl.
 */
async function nearestPointOnRay(cloud, ray, { maxDistance, pixelAngle }) {
  const nodes = await nodesAlongRay(cloud, ray, maxDistance, QUERY_RADIUS_M);
  if (!nodes.length) return null;
  const candidates = [];
  const scratch = new Cesium.Cartesian3();
  for (let i = 0; i < nodes.length; i += QUERY_PARALLEL_LOADS) {
    const batch = nodes.slice(i, i + QUERY_PARALLEL_LOADS);
    const loaded = await Promise.all(batch.map(({ key }) => readFullNode(cloud, key)));
    batch.forEach(({ key, from, to }, b) => {
      const data = loaded[b];
      const a = rayPointLv95(ray, from);
      const c = rayPointLv95(ray, to);
      const ab = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const length2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2] || 1;
      const sagitta = ((to - from) * (to - from)) / (8 * EARTH_RADIUS_M);
      const limit = QUERY_RADIUS_M + sagitta + 0.05;
      for (let p = 0; p < data.count; p += 1) {
        const px = data.x[p] - a[0];
        const py = data.y[p] - a[1];
        const pz = data.z[p] - a[2];
        const u = Math.min(1, Math.max(0, (px * ab[0] + py * ab[1] + pz * ab[2]) / length2));
        const dx = px - u * ab[0];
        const dy = py - u * ab[1];
        const dz = pz - u * ab[2];
        if (dx * dx + dy * dy + dz * dz > limit * limit) continue;
        const position = lv95ToCartesian(data.x[p], data.y[p], data.z[p], scratch);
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
async function buildNodePrimitive(cloud, key, shading) {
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
    lv95ToCartesian(getX(i), getY(i), getZ(i), scratch);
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
    renderState: { depthTest: { enabled: true }, depthMask: true },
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
    allowPicking: false,
    compressVertices: false,
  });
  return { primitive, points: count };
}

/** Eine Punktwolken-Ebene (Auftrag) der Spezialbefliegungen. */
export function createSpecialFlightPointCloudLayer(
  descriptor,
  {
    index = sharedSpecialFlightIndex(),
    clock = worldClock,
    fetchImpl = (...args) => globalThis.fetch(...args),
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
  /** Geladene Knoten: "ItemID|Key" -> { primitive, points }. */
  const loaded = new Map();
  const loading = new Set();
  let markers = null;
  let totalPoints = 0;
  let lastError = null;
  let lastErrorAt = 0;
  let hint = '';
  /** Farbton-Verschiebung in Grad (Regler "Farbton"), als Uniform an alle Knoten. */
  let hue = 0;
  const shading = { u_hue: 0 };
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
        let pending = clouds.get(flight.id);
        if (!pending) {
          pending = openFlightCloud(flight, fetchImpl).catch((error) => {
            noteError(error);
            setTimeout(() => clouds.delete(flight.id), 30_000);
            return null;
          });
          clouds.set(flight.id, pending);
        }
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
            cloud.copc.info.spacing / 2 ** depth / (distance * pixelAngle);
          if (cloud.nodes[key].pointCount > 0)
            wanted.push({ id: `${flight.id}|${key}`, cloud, key, depth, distance });
          if (spacingPixels > SPACING_PIXELS) {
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
        buildNodePrimitive(item.cloud, item.key, shading)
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
    coverage: () =>
      enabled && flights.length
        ? {
            start: flights[0].time,
            end: clock.wallNow(),
            marks: flights.map((flight) => flight.time),
          }
        : null,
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
    getParams() {
      return { hue };
    },
    setParams(params = {}) {
      if (params.hue === undefined) return false;
      const value = Number(params.hue);
      if (!Number.isFinite(value)) return false;
      hue = Math.max(-180, Math.min(180, Math.round(value)));
      shading.u_hue = (hue * Math.PI) / 180;
      viewer?.scene?.requestRender?.();
      return true;
    },
    getRowControls() {
      // Nur der Farbton-Regler und, wo nötig, ein kurzer Hinweis (Laden des
      // Verzeichnisses, keine Daten, hineinzoomen); das Jahr steht im Kommentar.
      const status = index.status();
      let info;
      if (!status.ready && status.loading)
        info = t('Reading flight index … ({pages} pages)', {
          pages: status.pagesDone,
        });
      else if (!flights.length) info = t('No flights with this product');
      else if (hint) info = hint;
      return {
        slider: {
          id: 'hue',
          label: t('Hue'),
          ariaLabel: `${descriptor.name} · ${t('Hue')}`,
          min: -180,
          max: 180,
          step: 10,
          value: hue,
          valueText: `${hue > 0 ? '+' : ''}${hue}°`,
          params: (value) => ({ hue: Number(value) }),
        },
        info,
      };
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
        let pending = clouds.get(flight.id);
        if (!pending) {
          pending = openFlightCloud(flight, fetchImpl).catch((error) => {
            noteError(error);
            setTimeout(() => clouds.delete(flight.id), 30_000);
            return null;
          });
          clouds.set(flight.id, pending);
        }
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
          subtitle: flight.id,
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
        let pending = clouds.get(flight.id);
        if (!pending) {
          pending = openFlightCloud(flight, fetchImpl).catch((error) => {
            noteError(error);
            setTimeout(() => clouds.delete(flight.id), 30_000);
            return null;
          });
          clouds.set(flight.id, pending);
        }
        const cloud = await pending;
        if (!cloud) continue;
        // Überquert der Strahl die Befliegung überhaupt? (Wurzelknoten)
        const root = nodeSphere(cloud, '0-0-0-0');
        const toRoot = Cesium.Cartesian3.subtract(root.center, ray.origin, new Cesium.Cartesian3());
        const along = Cesium.Cartesian3.dot(toRoot, ray.direction);
        const across2 = Cesium.Cartesian3.magnitudeSquared(toRoot) - along * along;
        if (across2 > (root.radius + QUERY_RADIUS_M) ** 2) continue;
        const hit = await nearestPointOnRay(cloud, ray, { maxDistance, pixelAngle });
        if (hit && (!best || hit.across < best.hit.across)) best = { hit, flight };
      }
      if (!best) return null;
      const { hit, flight } = best;
      return {
        position: lv95ToCartesian(hit.x, hit.y, hit.z),
        original: { east: hit.x, north: hit.y, height: hit.z },
        across: hit.across,
        distance: hit.t,
        nodesRead: hit.nodesRead,
        layerId: descriptor.id,
        group: SPECIAL_FLIGHT_GROUPS[descriptor.group],
        flightId: flight.id,
        node: hit.key,
        index: hit.index,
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
