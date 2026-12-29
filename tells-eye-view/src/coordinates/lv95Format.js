/**
 * @file Darstellung der LV95-Koordinaten (Einstellungen ▸ Koordinaten):
 * Nachkommastellen in der Statusleiste und in den Werkzeugen, dazu das
 * Tausendertrennzeichen. Gerechnet wird immer mit voller Genauigkeit.
 * @module coordinates/lv95Format
 */

const SEPARATORS = Object.freeze({ apostrophe: "'", space: '\u202f', none: '' });
const DEFAULTS = Object.freeze({ status: 1, tools: 2, separator: 'apostrophe' });
let format = { ...DEFAULTS };

const digitsOf = (value, fallback) => {
  const digits = Number(value);
  return value !== undefined && Number.isInteger(digits) && digits >= 0 && digits <= 3 ? digits : fallback;
};

/** @param {{status?: number|string, tools?: number|string, separator?: 'apostrophe'|'space'|'none'}} next */
export function setLv95Format({ status, tools, separator } = {}) {
  format = {
    status: digitsOf(status, DEFAULTS.status),
    tools: digitsOf(tools, DEFAULTS.tools),
    separator: Object.hasOwn(SEPARATORS, separator) ? separator : DEFAULTS.separator,
  };
}
export const lv95Format = () => ({ ...format });

/** Eine Zahl mit fester Stellenzahl und Tausendertrennung, z.B. 2'600'000.0. */
export function swissNumber(value, digits = 1, separator = 'apostrophe') {
  const [whole, fraction] = Math.abs(value).toFixed(digits).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, SEPARATORS[separator] ?? "'");
  return `${value < 0 ? '−' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}

/** E oder N für die Statusleiste bzw. (`tools`) für XYZ-Tool und Messen. */
export const lv95Text = (value, { tools = false, digits = tools ? format.tools : format.status, separator = format.separator } = {}) =>
  swissNumber(value, digits, separator);
