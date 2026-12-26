/**
 * @file Ist ein einbandiges Raster ein Höhenmodell? Gleitkomma- und
 * 32-Bit-Raster gelten als Höhen, ebenso Int16 (SRTM, ALOS World 3D, ASTER
 * GDEM …). UInt16 ist mehrdeutig (Satellitenbänder): dort entscheiden Name,
 * Collection und Einheit.
 * @module import/heightRaster
 */
const HEIGHT_WORDS = /(^|[^a-z])(n?dsm|dtm|n?dem|dgm|dom|dhm|mns|mnt|mnh|chm|srtm|nasadem|alos|alpsml\w*|gdem|swissalti\w*|swisssurface\w*|elevation|height|h(ö|oe)hen?\w*|altitude|terrain)([^a-z]|$)/i;

/**
 * @param {{samples: number, bits: number, sampleFormat: number}} cog
 * @param {string} [text] Name, Asset und Collection
 * @param {string} [unit] Einheit aus dem STAC-Asset
 */
export function isHeightRaster({ samples, bits, sampleFormat }, text = '', unit = '') {
  if (samples !== 1 || bits < 16) return false;
  if (bits === 32 || sampleFormat === 3 || sampleFormat === 2) return true;
  return HEIGHT_WORDS.test(text) || /^(m|metres?|meters?)$/i.test(unit);
}

/** Abgeleitete Produkte eines Höhenmodells und andere Messgrössen, die nie Höhen sind. */
const MEASURES = [
  ['aspect', /aspect|exposition|hangrichtung/i],
  ['slope', /slope|hangneigung|neigung(?!s?karte)|steigung/i],
  ['hillshade', /hill-?shade|relief|shaded|schummerung/i],
  ['other', /curvature|kr(ü|ue)mmung|roughness|rauigkeit|rauheit|intensity|intensit(ä|ae)t|temperatur|precip|niederschlag|ndvi|uncertainty|genauigkeit|(^|[^a-z])(tri|tpi|twi)([^a-z]|$)/i],
];

/**
 * Was ein Raster laut Namen misst, wenn es keine Höhen sind: 'aspect',
 * 'slope', 'slope-percent', 'hillshade', 'other'; sonst null.
 * @param {string} text Name, Datei und Titel des Assets (nicht die Collection:
 *   die nennt oft alle Produkte zusammen).
 */
export function rasterMeasure(text) {
  const id = MEASURES.find(([, words]) => words.test(String(text || '')))?.[0] ?? null;
  return id === 'slope' && /prozent|percent|%|slopep/i.test(text) ? 'slope-percent' : id;
}

/** Feste Darstellung der Messgrössen (wie Raster-Funktionen ▸ Neigung & Exposition). */
export const MEASURE_STYLES = Object.freeze({
  aspect: { ramp: 'aspect', invert: false, range: [0, 360], unit: '°' },
  slope: { ramp: 'rdylgn', invert: true, range: [0, 60], unit: '°' },
  'slope-percent': { ramp: 'rdylgn', invert: true, range: [0, 150], unit: '%' },
});

/** Datentyp als Text: Int16, UInt16, Float32 … */
export const dataTypeName = ({ bits, sampleFormat }) => `${{ 2: 'Int', 3: 'Float' }[sampleFormat] ?? 'UInt'}${bits}`;
