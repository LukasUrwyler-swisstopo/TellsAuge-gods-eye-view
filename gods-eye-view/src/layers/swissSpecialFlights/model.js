/**
 * @file Spezialbefliegungen von swisstopo (STAC-Collection
 * `ch.swisstopo.spezialbefliegungen`): reine Funktionen ohne DOM und Cesium.
 *
 * Die Collection enthält zwei Aufträge, erkennbar am Präfix der Item-ID:
 *   `kry-…`  GLAMOS (Gletscherbefliegungen)
 *   `ram-…`  Rapid Mapping (Ereignisdokumentation; meist Einzelfotos, einige
 *            mit Mosaik, Oberflächenmodell und Punktwolke)
 * Dargestellte Produkte je Item (Asset-Namen `<id>-<suffix>`):
 *   `…-dsm-hillshade.tif`    Reliefschattierung des DSM (COG, LV95)
 *   `…-rgb-mosaic.tif`       Orthofoto-Mosaik DOP (COG, LV95, 3 Band);
 *   `…-rgbn-mosaic.tif`      ab 2026 als 4-Band-RGBN (8 Bit, Band 4 = NIR)
 *   `…-qdop-rgb-mosaic.tif`  Quick-DOP (Rapid Mapping; eigene Ebene); auch
 *                            `…-qdop-rgbn-mosaic.tif`, sobald es sie gibt
 *   `…-pointcloud.copc.laz`  Punktwolke (COPC)
 *   `…-dsm-diff.tif`         DSM-Differenz (nur Rapid Mapping; Float32, Δh in
 *                            m, neu − alt: + Ablagerung, − Abtrag)
 * Gibt es ein Produkt als RGB und RGBN, gilt RGBN (es zeigt beides). Die
 * 16-Bit-DOP der ADS-Streifen (`…-nrgb-16bit.tif`) zeigt keine Ebene: zu
 * gross und zu langsam für die Darstellung.
 *
 * Zeit: Je Ebene werden immer ALLE Befliegungen eines Jahres gemeinsam
 * gezeigt; das Jahr folgt der Zeitleiste (das Jahr der zeitlich nächsten
 * Befliegung, live das jüngste).
 * @module layers/swissSpecialFlights/model
 */

/** STAC-Collection der Spezialbefliegungen. */
export const SPECIAL_FLIGHTS_COLLECTION = 'ch.swisstopo.spezialbefliegungen';

export const SPECIAL_FLIGHTS_ITEMS_URL =
  'https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.spezialbefliegungen/items';

/** Erstes Jahr mit Daten in der Collection (zeitliche Ausdehnung laut STAC). */
export const SPECIAL_FLIGHTS_FIRST_YEAR = 2009;

export const SPECIAL_FLIGHT_GROUPS = Object.freeze({
  // Wie die Gruppen im Contents Pane (Titel in Data-Info und Info-XYZ).
  kry: 'Kryosphäre / GLAMOS',
  ram: 'Rapid Mapping',
});

/** Orthofoto-Produkte (8-Bit-Mosaike, RGB; Bänder in Data-Info). */
export const ORTHO_PRODUCTS = Object.freeze(['dop', 'qdop']);

/**
 * Je Auftrag: DSM-Hillshade (Schummerung), DSM-Raster (Höhenwerte Float32,
 * LN02), DSM-PointCloud, DOP-8BIT (Mosaike); Rapid Mapping zusätzlich
 * DSM-DIFF (unter DSM-Raster) und Quick-DOP. Die Ids der Hillshade-Ebenen
 * (ch-*-dsm) und der DOP-Ebenen (ch-*-dop) bleiben wegen gespeicherter Zustände.
 * @type {ReadonlyArray<{id:string,group:'kry'|'ram',product:'hillshade'|'dsmRaster'|'dsmDiff'|'dop'|'qdop'|'pointcloud',name:string,panelName:string,icon:string,source:string,maximumLevel:number,color:number[]}>}
 */
export const SPECIAL_FLIGHT_LAYERS = Object.freeze([
  Object.freeze({
    id: 'ch-glamos-dsm',
    group: 'kry',
    product: 'hillshade',
    name: 'GLAMOS DSM-Hillshade',
    panelName: 'DSM-Hillshade',
    icon: '🏔️',
    source: 'swisstopo · GLAMOS · DSM-Hillshade',
    maximumLevel: 18,
    color: [53, 198, 255],
  }),
  Object.freeze({
    id: 'ch-glamos-dsm-raster',
    group: 'kry',
    product: 'dsmRaster',
    name: 'GLAMOS DSM-Raster',
    panelName: 'DSM-Raster',
    icon: '⛰️',
    source: 'swisstopo · GLAMOS · DSM-Raster (Float32, LN02)',
    maximumLevel: 18,
    color: [53, 198, 255],
  }),
  Object.freeze({
    id: 'ch-glamos-pointcloud',
    group: 'kry',
    product: 'pointcloud',
    name: 'GLAMOS DSM-PointCloud',
    panelName: 'DSM-PointCloud',
    icon: '✨',
    source: 'swisstopo · GLAMOS · COPC',
    maximumLevel: 0,
    color: [53, 198, 255],
  }),
  Object.freeze({
    id: 'ch-glamos-dop',
    group: 'kry',
    product: 'dop',
    name: 'GLAMOS DOP-8BIT',
    panelName: 'DOP-8BIT',
    icon: '📷',
    source: 'swisstopo · GLAMOS · RGB-Mosaik',
    maximumLevel: 21,
    color: [53, 198, 255],
  }),
  Object.freeze({
    id: 'ch-rm-dsm',
    group: 'ram',
    product: 'hillshade',
    name: 'RM DSM-Hillshade',
    panelName: 'DSM-Hillshade',
    icon: '🏔️',
    source: 'swisstopo · Rapid Mapping · DSM-Hillshade',
    maximumLevel: 18,
    color: [255, 159, 26],
  }),
  Object.freeze({
    id: 'ch-rm-dsm-raster',
    group: 'ram',
    product: 'dsmRaster',
    name: 'RM DSM-Raster',
    panelName: 'DSM-Raster',
    icon: '⛰️',
    source: 'swisstopo · Rapid Mapping · DSM-Raster (Float32, LN02)',
    maximumLevel: 18,
    color: [255, 159, 26],
  }),
  Object.freeze({
    id: 'ch-rm-dsm-diff',
    group: 'ram',
    product: 'dsmDiff',
    name: 'RM DSM-DIFF',
    panelName: 'DSM-DIFF',
    icon: '±',
    source: 'swisstopo · Rapid Mapping · DSM-DIFF (Float32, Δh neu − alt)',
    maximumLevel: 18,
    color: [255, 159, 26],
  }),
  Object.freeze({
    id: 'ch-rm-pointcloud',
    group: 'ram',
    product: 'pointcloud',
    name: 'RM DSM-PointCloud',
    panelName: 'DSM-PointCloud',
    icon: '✨',
    source: 'swisstopo · Rapid Mapping · COPC',
    maximumLevel: 0,
    color: [255, 159, 26],
  }),
  Object.freeze({
    id: 'ch-rm-dop',
    group: 'ram',
    product: 'dop',
    name: 'RM DOP-8BIT',
    panelName: 'DOP-8BIT',
    icon: '📷',
    source: 'swisstopo · Rapid Mapping · RGB-Mosaik',
    maximumLevel: 21,
    color: [255, 159, 26],
  }),
  Object.freeze({
    id: 'ch-rm-qdop',
    group: 'ram',
    product: 'qdop',
    name: 'RM Quick-DOP',
    panelName: 'Quick-DOP',
    icon: '⚡',
    source: 'swisstopo · Rapid Mapping · Quick-DOP',
    maximumLevel: 21,
    color: [255, 159, 26],
  }),
]);

/**
 * Das Produkt eines Assets nach seinem Namen (wie `describeSpecialFlight`),
 * oder null für Assets ohne eigene Ebene (Thumbnail, KML, Fotos …).
 * @returns {'hillshade'|'dsmRaster'|'dsmDiff'|'pointcloud'|'qdop'|'dop'|null}
 */
export function assetProduct(name) {
  const key = String(name || '');
  if (key.endsWith('-dsm-hillshade.tif')) return 'hillshade';
  if (key.endsWith('-dsm-raster.tif')) return 'dsmRaster';
  if (key.endsWith('-dsm-diff.tif')) return 'dsmDiff';
  if (key.endsWith('pointcloud.copc.laz')) return 'pointcloud';
  // Quick-DOP zuerst: "-qdop-rgb-mosaic.tif" endet auch auf "-rgb-mosaic.tif".
  if (/-qdop-rgbn?-mosaic\.tif$/.test(key)) return 'qdop';
  if (/-rgbn?-mosaic\.tif$/.test(key)) return 'dop';
  return null;
}

/** Die Ebene, die ein Asset zeigt (Auftrag + Produkt). */
export function layerForAsset(itemId, assetName) {
  const group = String(itemId || '').slice(0, 3);
  const product = assetProduct(assetName);
  if (!product) return null;
  return SPECIAL_FLIGHT_LAYERS.find((layer) => layer.group === group && layer.product === product) || null;
}

/** Kurzname des Auftrags in Auswahllisten. */
export const SPECIAL_FLIGHT_GROUP_SHORT = Object.freeze({ kry: 'GLAMOS', ram: 'RM' });

const AREA_PATTERN = /(?:^|,\s*)Area:\s*(.*?)(?=,\s*[A-Z][A-Za-z ]{0,40}:\s|$)/s;

/**
 * Gebiet einer Befliegung ("Area: WEISSMIES, …" in der Asset-Beschreibung),
 * bevorzugt aus dem DSM-Raster; null, wenn keine Beschreibung es nennt.
 */
export function flightArea(item) {
  const assets = Object.entries(item?.assets || {});
  assets.sort(([left], [right]) => Number(right.endsWith('-dsm-raster.tif')) - Number(left.endsWith('-dsm-raster.tif')));
  for (const [, asset] of assets) {
    const area = AREA_PATTERN.exec(String(asset?.description || ''))?.[1]?.trim();
    if (area) return area;
  }
  return null;
}

/**
 * Punkte auf einer Geraden weglassen (Treppenpolygone haben je km einen
 * Zwischenpunkt): Richtungsänderung unter ~0.3° (sin < 0.005), damit
 * Rundungsfehler nicht als Ecke zählen. Ring geschlossen [x0, y0, …, x0, y0].
 */
function dropCollinear(flat) {
  const n = flat.length / 2 - 1;
  const kept = [];
  for (let i = 0; i < n; i += 1) {
    const [px, py] = kept.length ? kept.at(-1) : [flat[2 * (n - 1)], flat[2 * (n - 1) + 1]];
    const [x, y] = [flat[2 * i], flat[2 * i + 1]];
    const [nx, ny] = [flat[2 * ((i + 1) % n)], flat[2 * ((i + 1) % n) + 1]];
    const cross = (x - px) * (ny - y) - (y - py) * (nx - x);
    const lengths = Math.hypot(x - px, y - py) * Math.hypot(nx - x, ny - y);
    if (lengths > 0 && Math.abs(cross) < 0.005 * lengths) continue;
    kept.push([x, y]);
  }
  if (kept.length < 3) return flat;
  return [...kept.flat(), kept[0][0], kept[0][1]];
}

/**
 * Footprint eines Items aus seiner STAC-Geometrie: je Polygon der äussere
 * Ring als [lon, lat, lon, lat, …] (auf ~1 m gerundet, Punkte auf Geraden
 * weggelassen; Löcher entfallen, der Footprint bleibt damit eine
 * Obermenge). Die Geometrien sind Treppenpolygone auf dem 1-km-Raster der
 * Daten (geprüft 2015–2025).
 * @returns {number[][]|null} null ohne verwendbare Geometrie.
 */
export function flightFootprint(geometry) {
  const polygons =
    geometry?.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry?.type === 'MultiPolygon'
        ? geometry.coordinates
        : [];
  const rings = [];
  for (const polygon of polygons || []) {
    const outer = Array.isArray(polygon) ? polygon[0] : null;
    if (!Array.isArray(outer) || outer.length < 4) continue;
    const flat = [];
    for (const point of outer) {
      const [lon, lat] = Array.isArray(point) ? point : [];
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
        flat.length = 0;
        break;
      }
      flat.push(Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5);
    }
    // GeoJSON-Ringe sind geschlossen; sonst schliessen.
    if (flat.length >= 2 && (flat[0] !== flat.at(-2) || flat[1] !== flat.at(-1))) flat.push(flat[0], flat[1]);
    if (flat.length >= 8) rings.push(dropCollinear(flat));
  }
  return rings.length ? rings : null;
}

/** Liegt (x, y) im Ring (Strahlverfahren, gerade/ungerade)? */
function insideRing(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const [xi, yi, xj, yj] = [ring[i], ring[i + 1], ring[j], ring[j + 1]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Liegt der Punkt (Länge, Breite) in einem der Ringe des Footprints? */
export function footprintContains(rings, x, y) {
  return (rings || []).some((ring) => insideRing(ring, x, y));
}

/** Berührt die Strecke das Rechteck? (Liang-Barsky-Clipping) */
function segmentTouchesBox(x0, y0, x1, y1, [west, south, east, north]) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [
    [-dx, x0 - west],
    [dx, east - x0],
    [-dy, y0 - south],
    [dy, north - y0],
  ]) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
      if (t0 > t1) return false;
    }
  }
  return true;
}

/**
 * Schneidet der Footprint das Rechteck [West, Süd, Ost, Nord] (WGS84)?
 * Auch eine blosse Berührung am Rand zählt (lieber eines zu viel).
 */
export function footprintIntersects(rings, box) {
  for (const ring of rings || []) {
    for (let i = 0; i + 3 < ring.length; i += 2)
      if (segmentTouchesBox(ring[i], ring[i + 1], ring[i + 2], ring[i + 3], box)) return true;
    // Das Rechteck ganz im Footprint.
    if (insideRing(ring, box[0], box[1])) return true;
  }
  return false;
}

/**
 * Ein STAC-Item auf das reduzieren, was die Ebenen brauchen.
 * @returns {{id:string,group:string,time:number,bbox:number[],area:string|null,footprint:number[][]|null,hillshade:string|null,dsmRaster:string|null,dsmDiff:string|null,dop:string|null,qdop:string|null,pointcloud:string|null}|null}
 *   null, wenn das Item keines der dargestellten Produkte hat. `dsmDiff`
 *   zeigt nur Rapid Mapping (nur dort gibt es eine Ebene dafür).
 */
export function describeSpecialFlight(item) {
  const id = String(item?.id || '');
  const group = id.slice(0, 3);
  const time = Date.parse(item?.properties?.datetime);
  const bbox = item?.bbox;
  if (
    !Object.hasOwn(SPECIAL_FLIGHT_GROUPS, group) ||
    !Number.isFinite(time) ||
    !Array.isArray(bbox) ||
    bbox.length < 4 ||
    !bbox.slice(0, 4).every(Number.isFinite)
  )
    return null;
  let hillshade = null;
  let dsmRaster = null;
  let dsmDiff = null;
  let pointcloud = null;
  const mosaic = { rgb: null, rgbn: null };
  const quick = { rgb: null, rgbn: null };
  for (const [name, asset] of Object.entries(item.assets || {})) {
    const href = asset?.href;
    if (typeof href !== 'string') continue;
    // Quick-DOP zuerst: "-qdop-rgb-mosaic.tif" endet auch auf "-rgb-mosaic.tif".
    if (name.endsWith('-dsm-hillshade.tif')) hillshade = href;
    // Höhenwerte (Float32, LN02) für DSM-Differenz und Höhenprofil.
    else if (name.endsWith('-dsm-raster.tif')) dsmRaster = href;
    // Differenz neu − alt (Rapid Mapping, z. B. Blatten 2025).
    else if (name.endsWith('-dsm-diff.tif')) dsmDiff = href;
    else if (name.endsWith('pointcloud.copc.laz')) pointcloud = href;
    else if (name.endsWith('-qdop-rgbn-mosaic.tif')) quick.rgbn = href;
    else if (name.endsWith('-qdop-rgb-mosaic.tif')) quick.rgb = href;
    else if (name.endsWith('-rgbn-mosaic.tif')) mosaic.rgbn = href;
    else if (name.endsWith('-rgb-mosaic.tif')) mosaic.rgb = href;
  }
  // RGBN zeigt auch RGB; es gilt vor dem 3-Band-Mosaik.
  const dop = mosaic.rgbn || mosaic.rgb;
  const qdop = quick.rgbn || quick.rgb;
  if (!hillshade && !dsmRaster && !dsmDiff && !pointcloud && !dop && !qdop) return null;
  return {
    id,
    group,
    time,
    bbox: bbox.slice(0, 4),
    area: flightArea(item),
    footprint: flightFootprint(item.geometry),
    hillshade,
    dsmRaster,
    dsmDiff,
    dop,
    qdop,
    pointcloud,
  };
}

/**
 * Jahr, auf das die Zeitachse springt, wenn eine Ebene der Spezialbefliegungen
 * eingeschaltet wird und die Zeitachse live steht: 2026 gibt es erst wenige
 * Befliegungen. Ende Jahr, damit die ganze Saison gilt.
 */
export const DEFAULT_FLIGHT_YEAR = 2025;
export const DEFAULT_FLIGHT_TIME = Date.UTC(DEFAULT_FLIGHT_YEAR, 11, 31, 12);

/** Live? Dann auf das Vorgabejahr springen (eine gewählte Zeit bleibt). */
export function jumpToDefaultFlightYear(clock) {
  if (clock?.isLive?.() && typeof clock.seek === 'function') clock.seek(DEFAULT_FLIGHT_TIME);
}

/** Abfrage-URL für alle Items eines Kalenderjahres (erste Seite). */
export function specialFlightsYearUrl(year) {
  return `${SPECIAL_FLIGHTS_ITEMS_URL}?limit=100&datetime=${year}-01-01T00:00:00Z/${year}-12-31T23:59:59Z`;
}

/** Befliegungen einer Ebene (Auftrag + Produkt), nach Zeit aufsteigend. */
export function flightsOf(entries, layer) {
  return (entries || [])
    .filter((entry) => entry.group === layer.group && entry[layer.product])
    .sort((left, right) => left.time - right.time);
}

/**
 * Das darzustellende Jahr: live das jüngste; sonst das Kalenderjahr des
 * Zeitpunkts, wenn es darin Befliegungen gibt, und andernfalls das Jahr der
 * Befliegung, die dem Zeitpunkt am nächsten liegt.
 * @param {Array<{time:number}>} flights Befliegungen der Ebene.
 * @param {number|null} ms Zeitpunkt, oder null für live.
 * @returns {number|null} UTC-Jahr, oder null ohne Befliegungen.
 */
export function selectFlightYear(flights, ms) {
  if (!flights?.length) return null;
  let best = flights.at(-1);
  if (ms !== null && Number.isFinite(ms)) {
    const calendarYear = new Date(ms).getUTCFullYear();
    if (
      flights.some(
        (flight) => new Date(flight.time).getUTCFullYear() === calendarYear,
      )
    )
      return calendarYear;
    let bestGap = Infinity;
    for (const flight of flights) {
      const gap = Math.abs(flight.time - ms);
      if (gap < bestGap) {
        best = flight;
        bestGap = gap;
      }
    }
  }
  return new Date(best.time).getUTCFullYear();
}

/** Alle Befliegungen eines UTC-Jahres. */
export function flightsInYear(flights, year) {
  return flights.filter(
    (flight) => new Date(flight.time).getUTCFullYear() === year,
  );
}

/**
 * Die Umrisse (bbox) der STAC-Items sind bei vielen Befliegungen nur ein
 * 1x1-km-Platzhalter an einer Ecke, nicht die wahre Ausdehnung (geprüft:
 * das Rhone-Mosaik 2015 misst 4x7 km). Für die Vorauswahl wird die bbox
 * deshalb um diesen Betrag erweitert; die echte Ausdehnung liefert danach
 * der Kopf des COG bzw. der Punktwolke.
 */
export const FLIGHT_BBOX_MARGIN_DEG = Object.freeze({ lon: 0.3, lat: 0.2 });

/** Die erweiterte bbox einer Befliegung, [West, Süd, Ost, Nord]. */
export function paddedFlightBbox(flight) {
  const [west, south, east, north] = flight.bbox;
  return [
    west - FLIGHT_BBOX_MARGIN_DEG.lon,
    south - FLIGHT_BBOX_MARGIN_DEG.lat,
    east + FLIGHT_BBOX_MARGIN_DEG.lon,
    north + FLIGHT_BBOX_MARGIN_DEG.lat,
  ];
}

/**
 * Die Befliegungen im Kartenausschnitt für die Zeitachse (gelbe
 * Markierungen): mit Footprint genau, sonst über die erweiterte bbox.
 */
export function flightAssetsIn(flights, box) {
  return flights
    .filter((flight) => (flight.footprint?.length ? footprintIntersects(flight.footprint, box) : bboxIntersects(paddedFlightBbox(flight), box)))
    .map((flight) => ({ id: flight.id, time: flight.time, label: flight.area || flight.id }));
}

/** Ob sich zwei Rechtecke [West, Süd, Ost, Nord] schneiden. */
export function bboxIntersects(a, b) {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}

/**
 * Die Übersichtsstufe eines COG für eine Zielauflösung: die gröbste, die
 * noch mindestens so fein ist wie verlangt (sonst die feinste).
 * @param {Array<{pixelSize:number}>} levels Feinste zuerst.
 * @param {number} targetPixelSize Gewünschte Pixelgrösse in Metern.
 */
export function chooseCogLevel(levels, targetPixelSize) {
  let index = 0;
  for (let i = 1; i < levels.length; i += 1) {
    if (levels[i].pixelSize <= targetPixelSize * 1.15) index = i;
  }
  return index;
}
