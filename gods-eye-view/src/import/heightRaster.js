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

/** Datentyp als Text: Int16, UInt16, Float32 … */
export const dataTypeName = ({ bits, sampleFormat }) => `${{ 2: 'Int', 3: 'Float' }[sampleFormat] ?? 'UInt'}${bits}`;
