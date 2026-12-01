import * as Cesium from 'cesium';
import { formatNumber, t } from '../../i18n/index.js';
import { NO_IMAGERY_HOST, resolveImageryHost } from '../../maps/imageryHost.js';
import { worldClock } from '../../time/worldClock.js';
import { maskImplausibleHeights, openCog, readCogRaster, readCogTile } from '../../data/cogReader.js';
import { mercatorTileBounds, mercatorTileLattice } from '../../data/lv95.js';
import {
  SWISS_IMAGERY_RANK,
  addRankedImageryLayer,
} from '../../data/swissImageryOrder.js';
import {
  formatUtc,
  stacCollectionBrowserUrl,
  stacItemApiUrl,
  stacItemBrowserUrl,
} from '../../probe/probeModel.js';
// DSM-DIFF (Rapid Mapping): dieselbe Symbologie wie die temporären DSM-DIFF.
import { DEFAULT_DIFF_OPACITY, diffColor, diffLegend } from '../../geoprocessing/dsmDiffLayer.js';
import { sharedSpecialFlightIndex } from './flightIndex.js';
import { flightMarks } from './flightMarks.js';
import { assetInfoRows, fetchAssetInfo } from './itemInfo.js';
import {
  ORTHO_PRODUCTS,
  SPECIAL_FLIGHTS_COLLECTION,
  SPECIAL_FLIGHT_GROUPS,
  bboxIntersects,
  chooseCogLevel,
  flightsInYear,
  flightsOf,
  jumpToDefaultFlightYear,
  paddedFlightBbox,
  selectFlightYear,
} from './model.js';

/**
 * @file Rasterebenen der Spezialbefliegungen (DSM-Hillshade, DSM-Raster,
 * Orthofoto-Mosaik). Das DSM-Raster (Float32-Höhen, LN02) wird je Befliegung
 * zwischen 2 % und 98 % seiner Höhen gestreckt und hypsometrisch eingefärbt.
 *
 * Jede Ebene zeigt alle Befliegungen EINES Jahres als ein Mosaik. Ein eigener
 * Imagery-Provider malt Web-Mercator-Kacheln direkt aus den COGs in LV95:
 * passende Übersichtsstufe wählen, die betroffenen COG-Kacheln per
 * HTTP-Range laden (`cogReader.js`) und je Pixel umprojizieren. Überlappen
 * sich Befliegungen desselben Jahres, liegt die jüngere oben.
 *
 * Unterhalb von Stufe 10 wäre ein Gletscher nur wenige Pixel gross; dort
 * bleiben die Kacheln leer und flightMarks.js zeigt einen Farbpunkt je
 * Befliegung, damit man die Daten auf der Schweizer Karte findet. Bis eine
 * Befliegung zum ersten Mal gezeigt wird, steht dort eine Sanduhr.
 *
 * Orthofotos (DOP-8BIT, Quick-DOP) zeigen RGB. DOP-8BIT kann auf NRG
 * (Falschfarben-Infrarot) umschalten; das geht nur mit den 4-Band-Mosaiken
 * (`…-rgbn-mosaic.tif`, ab 2026). Die 3-Band-Mosaike (`…-rgb-mosaic.tif`, bis
 * und mit 2025) bleiben dabei RGB, mit einer kurzen Meldung und einem Hinweis
 * in der Zeile.
 *
 * DSM-DIFF (Rapid Mapping, `…-dsm-diff.tif`, Float32 Δh = neu − alt) zeigt
 * dieselben festen Klassen wie die temporären DSM-DIFF der Geoprocessing-
 * Werkzeuge (geoprocessing/dsmDiffLayer.js): |Δh| < 1 m durchsichtig, Rot =
 * tiefer (Abtrag), Grün = höher (Ablagerung), Deckkraft 85 %.
 *
 * Überlappen sich Befliegungen, kann Data-Info eine davon in den Vordergrund
 * holen ("Asset in den Vordergrund", `runProbeAction('front', id)`); sie wird
 * dann zuletzt gemalt.
 * @module layers/swissSpecialFlights/rasterLayer
 */

/** Malreihenfolge: älteste zuerst, die gewählte Befliegung zuletzt (oben). */
export function paintOrder(flights, frontId = null) {
  if (!frontId || !flights.some((flight) => flight.id === frontId)) return flights;
  return [
    ...flights.filter((flight) => flight.id !== frontId),
    ...flights.filter((flight) => flight.id === frontId),
  ];
}

const TILE_SIZE = 256;
const MARKER_BELOW_LEVEL = 10;
/** Höchstens so viele COG-Kacheln je Befliegung und Bildkachel. */
const MAX_COG_TILES = 9;
/** Dekodierte COG-Kacheln im Speicher (512 x 512 RGBA = 1 MB je Stück). */
const TILE_CACHE_SIZE = 72;
const CREDIT = '© swisstopo (Spezialbefliegungen, geo.admin.ch)';

/** COG-Köpfe und dekodierte Kacheln, von allen Ebenen geteilt. */
const cogs = new Map();
const tiles = new Map();

/**
 * Einstellungen ▸ Daten ▸ Zwischenspeicher leeren: COG-Köpfe, dekodierte
 * Kacheln und Höhenstreckungen vergessen (Speicher frei, geänderte Dateien
 * werden neu gelesen).
 * @returns {number} Anzahl verworfener Einträge.
 */
export function clearSpecialFlightCaches() {
  const count = cogs.size + tiles.size + stretches.size;
  cogs.clear();
  tiles.clear();
  stretches.clear();
  return count;
}

function getCog(url, fetchImpl) {
  let pending = cogs.get(url);
  if (!pending) {
    pending = openCog(url, { fetchImpl }).catch((error) => {
      // Später erneut versuchen dürfen, aber nicht in jeder Kachel.
      setTimeout(() => cogs.delete(url), 60_000);
      throw error;
    });
    cogs.set(url, pending);
  }
  return pending;
}

/**
 * Farbverlauf der Höhen in 6 Klassen (Vorgabe von Lukas), von tief nach
 * hoch: dunkelgrün, gelb, rot-orange, violett, blau, hellblau (nicht weiss);
 * dazwischen stufenlos. Als [Anteil, [R, G, B]].
 */
export const HEIGHT_RAMP = Object.freeze([
  [0, [18, 86, 44]],
  [0.2, [236, 208, 58]],
  [0.4, [232, 92, 38]],
  [0.6, [142, 68, 172]],
  [0.8, [46, 96, 214]],
  [1, [158, 214, 250]],
]);

/** Farbe für den Anteil `share` (0 = tief, 1 = hoch). */
export function heightColor(share) {
  const s = Math.min(1, Math.max(0, share));
  for (let i = 1; i < HEIGHT_RAMP.length; i += 1) {
    const [s1, c1] = HEIGHT_RAMP[i];
    if (s > s1) continue;
    const [s0, c0] = HEIGHT_RAMP[i - 1];
    const f = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
    return c0.map((value, k) => Math.round(value + (c1[k] - value) * f));
  }
  return HEIGHT_RAMP.at(-1)[1].slice();
}

/** Höhenwerte (NaN = NoData) als RGBA; NoData bleibt durchsichtig. */
export function colorizeHeights(values, { min, max }) {
  const rgba = new Uint8ClampedArray(values.length * 4);
  const span = max - min || 1;
  // Nachschlagetabelle mit 256 Stufen statt Interpolation je Pixel.
  const lut = Array.from({ length: 256 }, (_, i) => heightColor(i / 255));
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (value !== value) continue;
    const color = lut[Math.max(0, Math.min(255, Math.round(((value - min) / span) * 255)))];
    const o = i * 4;
    rgba[o] = color[0];
    rgba[o + 1] = color[1];
    rgba[o + 2] = color[2];
    rgba[o + 3] = 255;
  }
  return rgba;
}

/** Wert bei Anteil `p` (0…1) einer sortierten Liste. */
const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];

/**
 * Streckung einer Befliegung: 2 % und 98 % der Höhen aus der gröbsten
 * Übersicht (wie "Cumulative count cut" in QGIS bzw. "Percent clip" in
 * ArcGIS Pro). Je Befliegung, damit jeder Gletscher die ganze Farbskala nutzt.
 * @returns {{min: number, max: number}}
 */
export function heightStretch(values) {
  const finite = [];
  // Höchstens ~200 000 Werte sortieren.
  const stride = Math.max(1, Math.floor(values.length / 200_000));
  for (let i = 0; i < values.length; i += stride) if (values[i] === values[i]) finite.push(values[i]);
  if (!finite.length) return { min: 0, max: 1 };
  finite.sort((a, b) => a - b);
  const min = percentile(finite, 0.02);
  const max = percentile(finite, 0.98);
  return max > min ? { min, max } : { min: min - 0.5, max: min + 0.5 };
}

/**
 * Die Werte einer Kachel, die im Bild liegen (ohne den Füllrand der Rand-
 * kacheln rechts und unten).
 */
export function validTilePart(values, stage, tileX, tileY) {
  const w = Math.min(stage.tileWidth, stage.width - tileX * stage.tileWidth);
  const h = Math.min(stage.tileHeight, stage.height - tileY * stage.tileHeight);
  if (w === stage.tileWidth && h === stage.tileHeight) return values;
  const out = new Float32Array(Math.max(0, w) * Math.max(0, h));
  for (let row = 0; row < h; row += 1)
    out.set(values.subarray(row * stage.tileWidth, row * stage.tileWidth + w), row * w);
  return out;
}

/** Höhenraster (Float32) statt Bild (8 Bit)? */
const isHeightCog = (cog) => cog.samples === 1 && cog.bits === 32;

/**
 * Höhendifferenzen jenseits ±1000 m sind keine (z. B. NoData, in einer
 * Übersicht mitgemittelt): durchsichtig wie NoData.
 */
export function maskImplausibleDiffs(values) {
  const out = values instanceof Float32Array ? values : Float32Array.from(values);
  for (let i = 0; i < out.length; i += 1) if (!(Math.abs(out[i]) <= 1000)) out[i] = Number.NaN;
  return out;
}

/** Δh-Werte als RGBA in den Klassen der DSM-DIFF (`diffColor`). */
export function colorizeDiffs(values) {
  const rgba = new Uint8ClampedArray(values.length * 4);
  for (let i = 0; i < values.length; i += 1) {
    const color = diffColor(values[i]);
    if (!color) continue;
    const o = i * 4;
    rgba[o] = color[0];
    rgba[o + 1] = color[1];
    rgba[o + 2] = color[2];
    rgba[o + 3] = 255;
  }
  return rgba;
}

const stretches = new Map();
function getStretch(cog, fetchImpl) {
  let pending = stretches.get(cog.url);
  if (!pending) {
    const levelIndex = cog.levels.length - 1;
    const stage = cog.levels[levelIndex];
    const across = Math.ceil(stage.width / stage.tileWidth);
    const down = Math.ceil(stage.height / stage.tileHeight);
    pending = Promise.all(
      Array.from({ length: Math.min(16, across * down) }, (_, i) =>
        readCogRaster(cog, levelIndex, i % across, Math.floor(i / across), { fetchImpl }).then((values) =>
          // Nur der Bildbereich: GDAL füllt angeschnittene Randkacheln mit 0.
          validTilePart(maskImplausibleHeights(values), stage, i % across, Math.floor(i / across)),
        ),
      ),
    )
      .then((parts) => {
        const all = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
        let at = 0;
        for (const part of parts) {
          all.set(part, at);
          at += part.length;
        }
        return heightStretch(all);
      })
      .catch((error) => {
        stretches.delete(cog.url);
        throw error;
      });
    stretches.set(cog.url, pending);
  }
  return pending;
}

/** Ob ein DOP-Mosaik 4 Bänder hat (RGBN, ab 2026): am Dateinamen erkennbar. */
export function isFourBandDop(href) {
  return /-rgbn-mosaic\.tif$/i.test(String(href || ''));
}

/**
 * Eine dekodierte COG-Kachel als RGBA (gemerkt). `style` 'diff': Δh in den
 * Klassen der DSM-DIFF statt der gestreckten Höhenfarben.
 */
function getTile(cog, levelIndex, tileX, tileY, fetchImpl, bands = 'rgb', style = null) {
  const heights = isHeightCog(cog);
  const diff = heights && style === 'diff';
  // NRG nur mit 4 Bändern; ein 3-Band-COG zeigt dabei RGB (dieselbe Kachel).
  const nrg = !heights && bands === 'nrg' && cog.samples === 4;
  const key = `${cog.url}|${levelIndex}|${tileX}|${tileY}${nrg ? '|nrg' : ''}${diff ? '|diff' : ''}`;
  let pending = tiles.get(key);
  if (pending) {
    tiles.delete(key);
    tiles.set(key, pending);
    return pending;
  }
  pending = (
    diff
      ? readCogRaster(cog, levelIndex, tileX, tileY, { fetchImpl }).then((values) =>
          colorizeDiffs(maskImplausibleDiffs(values)),
        )
      : heights
      ? // DSM-Raster: Höhen lesen und je Befliegung gestreckt einfärben.
        Promise.all([
          // Fehlerhafte Übersichten (NoData mitgemittelt): unplausible Höhen weg.
          readCogRaster(cog, levelIndex, tileX, tileY, { fetchImpl }).then(maskImplausibleHeights),
          getStretch(cog, fetchImpl),
        ]).then(([values, stretch]) => colorizeHeights(values, stretch))
      : readCogTile(cog, levelIndex, tileX, tileY, { fetchImpl, bands: nrg ? 'nrg' : 'rgb' })
  ).catch(
    (error) => {
      tiles.delete(key);
      throw error;
    },
  );
  tiles.set(key, pending);
  while (tiles.size > TILE_CACHE_SIZE) tiles.delete(tiles.keys().next().value);
  return pending;
}

/**
 * Ob ein COG an einem LV95-Punkt wirklich Daten hat: innerhalb seines
 * Rechtecks und, laut Maske der gröbsten Übersicht, nicht im leeren Rand.
 * Lässt sich die Maske nicht lesen, gilt das Rechteck. Beim DSM-DIFF
 * (`style` 'diff') zählt jeder Wert, auch |Δh| < 1 m (durchsichtig gemalt).
 */
async function cogCoversPoint(cog, east, north, fetchImpl, style = null) {
  if (
    east < cog.originX ||
    north > cog.originY ||
    east >= cog.originX + cog.width * cog.pixelSize ||
    north <= cog.originY - cog.height * cog.pixelSize
  )
    return false;
  const levelIndex = cog.levels.length - 1;
  const stage = cog.levels[levelIndex];
  const col = Math.min(
    stage.width - 1,
    Math.floor((east - cog.originX) / stage.pixelSize),
  );
  const row = Math.min(
    stage.height - 1,
    Math.floor((cog.originY - north) / stage.pixelSizeY),
  );
  const tx = Math.floor(col / stage.tileWidth);
  const ty = Math.floor(row / stage.tileHeight);
  try {
    if (style === 'diff') {
      const values = maskImplausibleDiffs(await readCogRaster(cog, levelIndex, tx, ty, { fetchImpl }));
      return Number.isFinite(values[(row - ty * stage.tileHeight) * stage.tileWidth + (col - tx * stage.tileWidth)]);
    }
    const data = await getTile(cog, levelIndex, tx, ty, fetchImpl);
    if (!data) return false;
    return (
      data[
        ((row - ty * stage.tileHeight) * stage.tileWidth +
          (col - tx * stage.tileWidth)) *
          4 +
          3
      ] > 0
    );
  } catch {
    return true;
  }
}

/** Höhe (LN02) des Pixels unter einem LV95-Punkt in voller Auflösung, oder NaN. */
async function heightAt(cog, east, north, fetchImpl) {
  const stage = cog.levels[0];
  const col = Math.floor((east - cog.originX) / stage.pixelSize);
  const row = Math.floor((cog.originY - north) / stage.pixelSizeY);
  if (col < 0 || row < 0 || col >= stage.width || row >= stage.height) return Number.NaN;
  const tx = Math.floor(col / stage.tileWidth);
  const ty = Math.floor(row / stage.tileHeight);
  const values = maskImplausibleHeights(await readCogRaster(cog, 0, tx, ty, { fetchImpl }));
  return values[(row - ty * stage.tileHeight) * stage.tileWidth + (col - tx * stage.tileWidth)];
}

/** Data-Info des DSM-Rasters: Höhe am Punkt und Farbskala der Befliegung. */
async function heightRows(cog, point, fetchImpl) {
  const rows = [];
  const metres = (value, digits) =>
    `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;
  try {
    const value = await heightAt(cog, point.east, point.north, fetchImpl);
    rows.push({
      label: t('Height at this point'),
      value: Number.isFinite(value) ? `${metres(value, 2)} (LN02)` : t('No data'),
    });
    const stretch = await getStretch(cog, fetchImpl);
    rows.push({
      label: t('Colour scale'),
      value: `${metres(stretch.min, 0)} – ${metres(stretch.max, 0)} (2–98 %)`,
    });
  } catch {
    /* Höhe nicht lesbar: die übrigen Angaben genügen */
  }
  rows.push({ label: t('Values'), value: t('Float32, heights LN02 (EPSG:5728), NoData transparent') });
  return rows;
}

/** Data-Info des DSM-DIFF: Δh (neu − alt) am Punkt in voller Auflösung. */
async function diffRows(cog, point, fetchImpl) {
  const rows = [];
  try {
    const stage = cog.levels[0];
    const col = Math.floor((point.east - cog.originX) / stage.pixelSize);
    const row = Math.floor((cog.originY - point.north) / stage.pixelSizeY);
    let value = Number.NaN;
    if (col >= 0 && row >= 0 && col < stage.width && row < stage.height) {
      const tx = Math.floor(col / stage.tileWidth);
      const ty = Math.floor(row / stage.tileHeight);
      const values = maskImplausibleDiffs(await readCogRaster(cog, 0, tx, ty, { fetchImpl }));
      value = values[(row - ty * stage.tileHeight) * stage.tileWidth + (col - tx * stage.tileWidth)];
    }
    const text = Number.isFinite(value)
      ? `${value > 0 ? '+' : ''}${formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`
      : t('No data');
    rows.push({ label: t('Δh (new − old)'), value: text });
  } catch {
    /* Wert nicht lesbar: die übrigen Angaben genügen */
  }
  rows.push({ label: t('Values'), value: t('Float32, height difference in m (new minus old), below ±1 m transparent') });
  return rows;
}

/**
 * Eine Bildkachel des Jahresmosaiks malen. Alle Befliegungen der Kachel
 * laden gleichzeitig (COG-Kopf, dann ihre COG-Kacheln); gemalt wird danach
 * in der Malreihenfolge (die jüngste bzw. die gewählte oben). Früher lud eine
 * Befliegung nach der anderen – bei vielen Befliegungen in der Nähe (die
 * Vorauswahl ist wegen Platzhalter-bboxen grosszügig) der Hauptgrund für
 * langsames Erscheinen.
 * `report(flight, 'shown' | 'failed')` meldet, wenn eine Befliegung Pixel
 * beiträgt bzw. nicht lesbar ist (Sanduhr, flightMarks.js).
 * @returns {Promise<Uint8ClampedArray|null>} RGBA oder null (nichts zu zeigen).
 */
async function paintMosaicTile({ flights, product, x, y, level, fetchImpl, onError, report = null, bands = 'rgb' }) {
  const bounds = mercatorTileBounds(x, y, level);
  // Grobe Stufen bleiben leer: die Übersicht zeigt flightMarks.js als Punkte
  // (in die Kachel gemalt, würde Cesium sie beim Hineinzoomen vergrössern).
  if (level < MARKER_BELOW_LEVEL) return null;
  // Grosszügige Vorauswahl; die echte Ausdehnung prüft der COG-Kopf.
  const candidates = flights.filter((flight) =>
    bboxIntersects(paddedFlightBbox(flight), bounds),
  );
  if (!candidates.length) return null;

  const lattice = mercatorTileLattice(x, y, level, TILE_SIZE, 8);
  const tilePixelSize = (lattice.eastMax - lattice.eastMin) / TILE_SIZE;
  const style = product === 'dsmDiff' ? 'diff' : null;

  /** Kopf und COG-Kacheln einer Befliegung für diese Kachel, oder null. */
  async function loadFlight(flight) {
    let cog;
    try {
      cog = await getCog(flight[product], fetchImpl);
    } catch (error) {
      onError?.(error);
      report?.(flight, 'failed');
      return null;
    }
    const cogEast = cog.originX + cog.width * cog.pixelSize;
    const cogSouth = cog.originY - cog.height * cog.pixelSize;
    const e0 = Math.max(lattice.eastMin, cog.originX);
    const e1 = Math.min(lattice.eastMax, cogEast);
    const n0 = Math.max(lattice.northMin, cogSouth);
    const n1 = Math.min(lattice.northMax, cog.originY);
    if (e0 >= e1 || n0 >= n1) return null;
    // Für dieses Asset lädt eine Kachel: Sanduhr, bis es Pixel zeigt.
    report?.(flight, 'requested');

    // Stufe passend zur Kachelauflösung; bei zu vielen COG-Kacheln gröber.
    let levelIndex = chooseCogLevel(cog.levels, tilePixelSize);
    let window = null;
    for (; levelIndex < cog.levels.length; levelIndex += 1) {
      const stage = cog.levels[levelIndex];
      const clampX = (v) => Math.min(stage.width - 1, Math.max(0, v));
      const clampY = (v) => Math.min(stage.height - 1, Math.max(0, v));
      const tx0 = Math.floor(clampX(Math.floor((e0 - cog.originX) / stage.pixelSize)) / stage.tileWidth);
      const tx1 = Math.floor(clampX(Math.floor((e1 - cog.originX) / stage.pixelSize)) / stage.tileWidth);
      const ty0 = Math.floor(clampY(Math.floor((cog.originY - n1) / stage.pixelSizeY)) / stage.tileHeight);
      const ty1 = Math.floor(clampY(Math.floor((cog.originY - n0) / stage.pixelSizeY)) / stage.tileHeight);
      window = { stage, tx0, tx1, ty0, ty1 };
      if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) <= MAX_COG_TILES) break;
    }
    if (levelIndex >= cog.levels.length) levelIndex = cog.levels.length - 1;
    const { stage, tx0, tx1, ty0, ty1 } = window;
    const across = tx1 - tx0 + 1;
    const loaded = await Promise.all(
      Array.from({ length: across * (ty1 - ty0 + 1) }, (_, index) =>
        getTile(cog, levelIndex, tx0 + (index % across), ty0 + Math.floor(index / across), fetchImpl, bands, style).catch(
          (error) => {
            onError?.(error);
            return null;
          },
        ),
      ),
    );
    return { cog, stage, tx0, tx1, ty0, ty1, across, loaded };
  }

  const loads = await Promise.all(candidates.map(loadFlight));
  if (!loads.some(Boolean)) return null;

  // LV95-Koordinate jedes Pixels, einmal für alle Befliegungen.
  const { step, nodes, eastAt, northAt } = lattice;
  const east = new Float64Array(TILE_SIZE * TILE_SIZE);
  const north = new Float64Array(TILE_SIZE * TILE_SIZE);
  for (let py = 0; py < TILE_SIZE; py += 1) {
    const r = Math.floor(py / step);
    const fy = (py - r * step) / step;
    for (let px = 0; px < TILE_SIZE; px += 1) {
      const c = Math.floor(px / step);
      const fx = (px - c * step) / step;
      const i00 = r * nodes + c;
      const i01 = i00 + nodes;
      const i = py * TILE_SIZE + px;
      east[i] =
        (eastAt[i00] * (1 - fx) + eastAt[i00 + 1] * fx) * (1 - fy) +
        (eastAt[i01] * (1 - fx) + eastAt[i01 + 1] * fx) * fy;
      north[i] =
        (northAt[i00] * (1 - fx) + northAt[i00 + 1] * fx) * (1 - fy) +
        (northAt[i01] * (1 - fx) + northAt[i01 + 1] * fx) * fy;
    }
  }
  const rgba = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
  let painted = false;
  // Ältere zuerst: die jüngste Befliegung des Jahres liegt oben.
  loads.forEach((load, k) => {
    if (!load) return;
    const { cog, stage, tx0, tx1, ty0, ty1, across, loaded } = load;
    let contributed = false;
    for (let i = 0; i < east.length; i += 1) {
      const col = Math.floor((east[i] - cog.originX) / stage.pixelSize);
      const row = Math.floor((cog.originY - north[i]) / stage.pixelSizeY);
      if (col < 0 || row < 0 || col >= stage.width || row >= stage.height) continue;
      const tx = Math.floor(col / stage.tileWidth);
      const ty = Math.floor(row / stage.tileHeight);
      if (tx < tx0 || tx > tx1 || ty < ty0 || ty > ty1) continue;
      const data = loaded[(ty - ty0) * across + (tx - tx0)];
      if (!data) continue;
      const source = ((row - ty * stage.tileHeight) * stage.tileWidth + (col - tx * stage.tileWidth)) * 4;
      if (!data[source + 3]) continue;
      const target = i * 4;
      rgba[target] = data[source];
      rgba[target + 1] = data[source + 1];
      rgba[target + 2] = data[source + 2];
      rgba[target + 3] = 255;
      contributed = true;
    }
    if (contributed) painted = true;
    // DSM-DIFF: auch eine ganz durchsichtige Kachel (|Δh| < 1 m) ist gezeigt.
    if (contributed || (style === 'diff' && loaded.some(Boolean))) report?.(candidates[k], 'shown');
  });
  return painted ? rgba : null;
}

/**
 * Die Befliegungen im Bild zuerst: ihre COG-Köpfe (beim DSM-Raster auch die
 * Streckung) gleich beim Einschalten holen, gleichzeitig, damit die ersten
 * Kacheln nicht darauf warten. Höchstens `limit` Befliegungen.
 */
function prefetchFlights(flights, product, viewer, fetchImpl, { limit = 24 } = {}) {
  let view = null;
  try {
    view = viewer?.camera?.computeViewRectangle?.();
  } catch {
    view = null;
  }
  if (!view) return;
  const box = [
    Cesium.Math.toDegrees(view.west),
    Cesium.Math.toDegrees(view.south),
    Cesium.Math.toDegrees(view.east),
    Cesium.Math.toDegrees(view.north),
  ];
  // Ein sehr grosser Ausschnitt (ganze Schweiz): nichts vorab, die Übersicht
  // zeigt ohnehin nur Punkte.
  if (box[2] - box[0] > 3) return;
  for (const flight of flights.filter((entry) => bboxIntersects(paddedFlightBbox(entry), box)).slice(-limit))
    void getCog(flight[product], fetchImpl)
      // Streckung nur für die Höhenfarben des DSM-Rasters (DSM-DIFF: feste Klassen).
      .then((cog) => (product === 'dsmRaster' && isHeightCog(cog) ? getStretch(cog, fetchImpl) : null))
      .catch(() => {
        /* meldet der Kachelabruf */
      });
}

const defaultCanvas = (width, height) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

/** Cesium-ImageryProvider für das Mosaik eines Jahres. */
function createMosaicProvider({ descriptor, flights, createCanvas, fetchImpl, onError, bands = 'rgb' }) {
  // Volle Kachelgrösse auch für leere Kacheln (siehe Radar-Provider).
  const empty = createCanvas(TILE_SIZE, TILE_SIZE);
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const flight of flights) {
    const padded = paddedFlightBbox(flight);
    west = Math.min(west, padded[0]);
    south = Math.min(south, padded[1]);
    east = Math.max(east, padded[2]);
    north = Math.max(north, padded[3]);
  }
  return {
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    rectangle: Cesium.Rectangle.fromDegrees(west, south, east, north),
    tileWidth: TILE_SIZE,
    tileHeight: TILE_SIZE,
    minimumLevel: 0,
    maximumLevel: descriptor.maximumLevel,
    tileDiscardPolicy: undefined,
    errorEvent: new Cesium.Event(),
    credit: new Cesium.Credit(CREDIT),
    proxy: undefined,
    hasAlphaChannel: true,
    getTileCredits: () => undefined,
    pickFeatures: () => undefined,
    async requestImage(x, y, level) {
      let rgba = null;
      try {
        rgba = await paintMosaicTile({
          flights,
          product: descriptor.product,
          x,
          y,
          level,
          fetchImpl,
          onError,
          bands,
          report: (flight, state) => flightMarks.report(descriptor.id, flight.id, state),
        });
      } catch (error) {
        onError?.(error);
      }
      if (!rgba) return empty;
      const canvas = createCanvas(TILE_SIZE, TILE_SIZE);
      const context = canvas.getContext('2d');
      const pixels = context.createImageData(TILE_SIZE, TILE_SIZE);
      pixels.data.set(rgba);
      context.putImageData(pixels, 0, 0);
      return canvas;
    },
  };
}

/**
 * Eine einzelne Befliegung als Imagery-Ebene (Swipe-Vergleich), ohne den
 * Layer-Manager.
 * @param {object} descriptor Aus `SPECIAL_FLIGHT_LAYERS` (Produkt, Farbe).
 * @param {object} flight Eintrag des Befliegungsverzeichnisses.
 */
export function createSingleFlightImageryLayer(descriptor, flight, {
  fetchImpl = (...args) => globalThis.fetch(...args),
  createCanvas = defaultCanvas,
  onError,
} = {}) {
  return new Cesium.ImageryLayer(
    createMosaicProvider({ descriptor, flights: [flight], createCanvas, fetchImpl, onError }),
  );
}

/** Eine Rasterebene (Auftrag + Produkt) der Spezialbefliegungen. */
export function createSpecialFlightRasterLayer(
  descriptor,
  {
    index = sharedSpecialFlightIndex(),
    clock = worldClock,
    host = resolveImageryHost,
    fetchImpl = (...args) => globalThis.fetch(...args),
    createCanvas = defaultCanvas,
  } = {},
) {
  let viewer = null;
  let mapStack = null;
  let unsubscribeMap = null;
  let enabled = false;
  /** DSM-DIFF (Rapid Mapping): Klassen und Deckkraft wie die temporären DSM-DIFF. */
  const diff = descriptor.product === 'dsmDiff';
  let opacity = diff ? DEFAULT_DIFF_OPACITY : 1;
  /** Orthofotos (DOP-8BIT, Quick-DOP): Bänder in Data-Info. */
  const ortho = ORTHO_PRODUCTS.includes(descriptor.product);
  /** DOP-8BIT: Anzeige RGB oder NRG (NRG nur bei 4-Band-Mosaiken, ab 2026). */
  const switchable = descriptor.product === 'dop';
  let bands = 'rgb';
  /** Kurze Meldung (Toast der App, `setNotifier`); einmal je Jahr der Zeitachse. */
  let notify = null;
  let notifiedYear = null;
  const threeBand = (flight) => !isFourBandDop(flight[descriptor.product]);
  /** NRG gewählt, aber Befliegungen des Jahres haben nur 3 Bänder (bis 2025). */
  const nrgBlocked = () => switchable && bands === 'nrg' && yearFlights.some(threeBand);
  const NRG_BLOCKED_TEXT = () =>
    t('NRG is not possible with 3-band RGB DOPs (assets up to and including 2025); they are shown in RGB.');
  /** DSM-Raster: Höhenwerte (Float32, LN02) eingefärbt. */
  const heights = descriptor.product === 'dsmRaster';
  /** Befliegung im Vordergrund (Data-Info), sonst die jüngste. */
  let frontId = null;
  let hostInfo = { collection: null, kind: 'none' };
  let owned = null; // { layer, collection, year, count, front }
  /** Befliegungen der Ebene, und für welches Verzeichnis sie gelten. */
  let flights = [];
  let flightsFrom = null;
  let year = null;
  let yearFlights = [];
  // Abrufe werden beim nächsten Kachelwunsch wiederholt; gemeldet wird eine
  // Störung nur, solange sie frisch ist.
  let lastError = null;
  let lastErrorAt = 0;
  const recentError = () =>
    lastError && Date.now() - lastErrorAt < 15_000 ? lastError : null;
  let releaseFollow = null;
  let unsubscribeClock = null;
  let unsubscribeIndex = null;

  const usable = (collection) => collection && !collection.isDestroyed?.();

  function detach() {
    if (!owned) return;
    const { collection, layer } = owned;
    if (usable(collection) && collection.contains(layer))
      collection.remove(layer, true);
    else if (!layer.isDestroyed?.()) layer.destroy?.();
    owned = null;
  }

  function resolveHost() {
    return (
      host({ viewer, tileset: mapStack?.getImageryHostTileset?.() }) || {
        collection: null,
        kind: 'none',
      }
    );
  }

  /** Verzeichnis und Weltzeit auswerten; die Imagery-Ebene nachführen. */
  function sync() {
    if (!viewer) return;
    const entries = index.entries();
    if (entries !== flightsFrom) {
      flightsFrom = entries;
      flights = flightsOf(entries, descriptor);
    }
    year = enabled
      ? selectFlightYear(flights, clock.isLive() ? null : clock.now())
      : null;
    yearFlights = year === null ? [] : flightsInYear(flights, year);
    hostInfo =
      enabled && yearFlights.length
        ? resolveHost()
        : { collection: null, kind: 'none' };
    const wanted = enabled && yearFlights.length && usable(hostInfo.collection);
    if (
      owned &&
      (!wanted ||
        owned.collection !== hostInfo.collection ||
        owned.year !== year ||
        owned.count !== yearFlights.length ||
        owned.front !== frontId ||
        owned.bands !== bands)
    )
      detach();
    if (wanted && !owned) {
      // Die Befliegungen im Bild zuerst (COG-Köpfe vorab, gleichzeitig).
      prefetchFlights(yearFlights, descriptor.product, viewer, fetchImpl);
      const layer = new Cesium.ImageryLayer(
        createMosaicProvider({
          descriptor,
          flights: paintOrder(yearFlights, frontId),
          createCanvas,
          fetchImpl,
          bands,
          onError: (error) => {
            lastError = error?.message || 'Special flight raster unavailable';
            lastErrorAt = Date.now();
          },
        }),
      );
      layer.alpha = opacity;
      addRankedImageryLayer(hostInfo.collection, layer, SWISS_IMAGERY_RANK.survey);
      owned = {
        layer,
        collection: hostInfo.collection,
        year,
        count: yearFlights.length,
        front: frontId,
        bands,
      };
      lastError = null;
    }
    // NRG bei 3-Band-DOP: kurz melden (beim Umschalten und bei einem neuen Jahr).
    if (wanted && nrgBlocked()) {
      if (notifiedYear !== year) {
        notifiedYear = year;
        notify?.(NRG_BLOCKED_TEXT());
      }
    } else notifiedYear = null;
    // Übersichtspunkte und Sanduhren (flightMarks.js) für die gezeigten Befliegungen.
    if (wanted) flightMarks.showLayer(descriptor.id, yearFlights, descriptor.color, { mode: 'view' });
    else flightMarks.hideLayer(descriptor.id);
    viewer.scene?.requestRender?.();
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
    attachMapStackController(controller) {
      unsubscribeMap?.();
      unsubscribeMap = null;
      mapStack = controller || null;
      const off = controller?.subscribe?.(() => {
        if (enabled) sync();
      });
      unsubscribeMap = typeof off === 'function' ? off : null;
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
      // Das Verzeichnis kommt aus dem Speicher oder wird jetzt eingelesen.
      void Promise.resolve(index.ensure()).then(() => {
        if (enabled) {
          sync();
          clock.coverageChanged?.();
        }
      });
      sync();
      clock.coverageChanged?.();
    },
    disable() {
      enabled = false;
      unsubscribeClock?.();
      unsubscribeClock = null;
      unsubscribeIndex?.();
      unsubscribeIndex = null;
      releaseFollow?.();
      releaseFollow = null;
      sync();
      clock.coverageChanged?.();
    },
    update() {
      return true;
    },
    getParams() {
      return switchable ? { opacity, bands } : { opacity };
    },
    setParams(params = {}) {
      let applied = false;
      if (params.opacity !== undefined) {
        const value = Number(params.opacity);
        if (!Number.isFinite(value)) return false;
        opacity = Math.min(1, Math.max(0.05, value));
        if (owned) owned.layer.alpha = opacity;
        applied = true;
      }
      // "Bänder: RGB | NRG" (DOP-8BIT). Quick-DOP nimmt eine gespeicherte
      // Wahl an, zeigt aber immer RGB.
      if (params.bands !== undefined) {
        if (!ortho || !['rgb', 'nrg'].includes(params.bands)) return false;
        if (switchable && params.bands !== bands) {
          bands = params.bands;
          sync();
        }
        applied = true;
      }
      if (applied) viewer?.scene?.requestRender?.();
      return applied;
    },
    /** Die kurzen Meldungen der App (Toast), z. B. NRG bei 3-Band-DOP. */
    setNotifier(fn) {
      notify = typeof fn === 'function' ? fn : null;
    },
    getRowControls() {
      // Nur ein Hinweis, wo nötig (Verzeichnis wird eingelesen, keine Daten,
      // NRG bei 3-Band-DOP); Jahr und Anzahl Befliegungen stehen im Kommentar
      // (layerPanel.js).
      const status = index.status();
      let info;
      if (!status.ready && status.loading)
        info = t('Reading flight index … ({pages} pages)', {
          pages: status.pagesDone,
        });
      else if (!flights.length) info = t('No flights with this product');
      else if (nrgBlocked()) info = NRG_BLOCKED_TEXT();
      // Ohne Deckkraft-Regler (Vorgabe für die swisstopo-Ebenen), ausser beim
      // DSM-DIFF (Transparenz wie die temporären DSM-DIFF); die Deckkraft
      // bleibt über setParams einstellbar.
      const transparency = Math.round((1 - opacity) * 100);
      return {
        slider: diff
          ? {
              id: 'transparency',
              label: t('Transparency'),
              ariaLabel: `${descriptor.panelName} · ${t('Transparency')}`,
              min: 0,
              max: 95,
              step: 5,
              value: transparency,
              valueText: `${transparency}%`,
              params: (value) => ({ opacity: 1 - Number(value) / 100 }),
            }
          : null,
        // DOP-8BIT: RGB (Echtfarben) oder NRG (Falschfarben-Infrarot).
        segmented: switchable
          ? {
              id: 'bands',
              label: t('Bands'),
              options: [
                {
                  id: 'bands-rgb',
                  label: 'RGB',
                  title: t('True colour: red, green, blue'),
                  active: bands === 'rgb',
                  params: { bands: 'rgb' },
                },
                {
                  id: 'bands-nrg',
                  label: 'NRG',
                  title: t('False-colour infrared: near infrared, red, green (only 4-band DOPs from 2026)'),
                  active: bands === 'nrg',
                  params: { bands: 'nrg' },
                },
              ],
            }
          : null,
        // DSM-Raster: die 6 Klassen der Farbskala (je Befliegung gestreckt).
        legend: heights
          ? [
              [0, t('very low')],
              [0.2, t('low')],
              [0.4, t('medium')],
              [0.6, t('medium-high')],
              [0.8, t('high')],
              [1, t('very high')],
            ].map(([share, label]) => ({
              label,
              color: `rgb(${heightColor(share).join(',')})`,
              blurb: t('Heights LN02, colours stretched per flight from 2 % to 98 % of its heights; Data-Info shows the height at a point.'),
            }))
          : diff
            ? // Dieselbe Legende wie die temporären DSM-DIFF (Geoprocessing).
              diffLegend()
            : [],
        info,
        infoTitle: diff
          ? `${t('Red: lower than before (loss) · green: higher (deposit) · below ±1 m transparent')} · ${CREDIT}`
          : CREDIT,
      };
    },
    getStats() {
      if (enabled && !unsubscribeMap && yearFlights.length) {
        const next = resolveHost();
        if (next.collection !== hostInfo.collection) sync();
      }
      const status = index.status();
      return {
        count: enabled ? yearFlights.length : 0,
        // Jahr der Zeitachse, hinter dem Datentyp ("DSM-Raster (Höhen) - 2025").
        year: enabled ? year : null,
        lastUpdate: yearFlights.length ? new Date(yearFlights.at(-1).time) : null,
        loading: enabled && status.loading && !status.ready,
        error:
          (enabled && (status.ready ? recentError() : status.error)) ||
          (enabled && yearFlights.length && hostInfo.kind === 'none'
            ? NO_IMAGERY_HOST
            : null),
      };
    },
    /**
     * Data-Info: Die Ebene zeigt alle Befliegungen eines Jahres als ein
     * Mosaik; hier wird die einzelne Befliegung (das STAC-Item) bestimmt, die
     * unter dem Punkt liegt – über die echte Ausdehnung und die Datenmaske
     * ihres COG. Überlappen sich mehrere, kommen alle, die oberste zuerst, je
     * mit dem Knopf "Asset in den Vordergrund" (aktiv bei der obersten).
     * Gebiet, Kamera, Bezugssystem der Quelle und Kommentar stammen aus der
     * Beschreibung des Assets im STAC-Item (`itemInfo.js`).
     * @param {{lon:number, lat:number, east:number|null, north:number|null}} point
     * @returns {Promise<object[]>} Abschnitte für das Pop-up.
     */
    async describeAt(point) {
      if (!enabled || !yearFlights.length || !Number.isFinite(point?.east))
        return [];
      const sections = [];
      // Oben zuerst: die gewählte Befliegung, sonst die jüngste.
      for (const flight of [...paintOrder(yearFlights, frontId)].reverse()) {
        const [west, south, east, north] = paddedFlightBbox(flight);
        if (
          point.lon < west ||
          point.lon > east ||
          point.lat < south ||
          point.lat > north
        )
          continue;
        const href = flight[descriptor.product];
        // Die Item-Angaben laden, während der COG geprüft wird.
        const infoPending = fetchAssetInfo(flight.id, href, { fetchImpl });
        let cog;
        try {
          cog = await getCog(href, fetchImpl);
        } catch {
          continue;
        }
        if (!(await cogCoversPoint(cog, point.east, point.north, fetchImpl, diff ? 'diff' : null)))
          continue;
        const info = assetInfoRows(await infoPending);
        const km = (pixels) => ((pixels * cog.pixelSize) / 1000).toFixed(2);
        sections.push({
          rank: 0,
          title: `${SPECIAL_FLIGHT_GROUPS[descriptor.group]} · ${descriptor.panelName}`,
          subtitle: flight.id,
          rows: [
            ...info.lead,
            { label: t('Flight'), value: formatUtc(flight.time) },
            { label: t('Source'), value: descriptor.source },
            ...info.camera,
            {
              label: t('Ground resolution'),
              value: `${Number(cog.pixelSize.toFixed(3))} m`,
            },
            {
              label: t('Extent'),
              value: `${km(cog.width)} × ${km(cog.height)} km · ${cog.width} × ${cog.height} px`,
            },
            ...(heights ? await heightRows(cog, point, fetchImpl) : []),
            ...(diff ? await diffRows(cog, point, fetchImpl) : []),
            ...(ortho
              ? [
                  {
                    label: t('Bands'),
                    // Gespeicherte Bänder · was die Karte gerade zeigt.
                    value:
                      cog.samples === 4
                        ? `RGBN (4 × ${cog.bits} Bit) · ${switchable && bands === 'nrg' ? 'NRG' : 'RGB'}`
                        : `RGB (${cog.samples} × ${cog.bits} Bit) · RGB`,
                  },
                ]
              : []),
            { label: t('Reference system'), value: 'CH1903+ / LV95 (EPSG:2056)' },
            ...info.tail,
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
            { label: t('File (COG)'), href },
          ],
        });
      }
      // Mehrere Befliegungen übereinander: eine davon nach vorne holen.
      if (sections.length > 1) {
        const top = sections[0].subtitle;
        for (const section of sections)
          section.action = {
            id: 'front',
            value: section.subtitle,
            active: section.subtitle === top,
            // Inaktiv: was der Knopf tut; aktiv: wo das Asset gerade liegt.
            label: t('Asset to foreground'),
            activeLabel: t('Asset currently in the foreground'),
            title: t('Show this flight above the others of the same year'),
          };
      }
      return sections;
    },
    /**
     * Ein Knopf aus Data-Info: 'front' holt die Befliegung `value` in den
     * Vordergrund.
     * @returns {boolean} Ob die Aktion ausgeführt wurde.
     */
    runProbeAction(actionId, value) {
      if (actionId !== 'front' || !enabled) return false;
      if (!yearFlights.some((flight) => flight.id === value)) return false;
      if (frontId !== value) {
        frontId = value;
        sync();
      }
      return true;
    },
    diagnostics() {
      return {
        host: hostInfo.kind,
        flights: flights.length,
        year,
        yearFlights: yearFlights.length,
        front: frontId,
        owned: Boolean(owned),
        error: recentError(),
        index: index.status(),
      };
    },
    destroy() {
      this.disable();
      detach();
      unregisterCoverage?.();
      unsubscribeMap?.();
      unsubscribeMap = null;
      mapStack = null;
      viewer = null;
    },
  };
}
