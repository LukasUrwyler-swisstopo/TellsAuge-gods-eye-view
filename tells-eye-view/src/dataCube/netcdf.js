/**
 * @file NetCDF-Datei (Classic, 64-Bit-Adressen "CDF-2"; OGC 10-092r3 und
 * 11-165r2) nach den Konventionen CF-1.8: der Data Cube für QGIS, ArcGIS Pro,
 * xarray und R. Grosse Variablen kommen stückweise (`parts`), die Datei liegt
 * nie ganz im Speicher von JavaScript.
 * @module dataCube/netcdf
 */

const TYPES = Object.freeze({ char: { id: 2, size: 1 }, int: { id: 4, size: 4 }, float: { id: 5, size: 4 }, double: { id: 6, size: 8 } });
const pad4 = (n) => (4 - (n % 4)) % 4;
const encoder = new TextEncoder();

/** Werte in Big-Endian. */
function packed(type, values) {
  const { size } = TYPES[type];
  const bytes = new Uint8Array(values.length * size);
  const view = new DataView(bytes.buffer);
  const put = { int: 'setInt32', float: 'setFloat32', double: 'setFloat64' }[type];
  for (let i = 0; i < values.length; i += 1) view[put](i * size, values[i], false);
  return bytes;
}

class Header {
  constructor() {
    this.list = [];
    this.length = 0;
  }
  push(bytes) {
    this.list.push(bytes);
    this.length += bytes.length;
  }
  int(value) {
    this.push(packed('int', [value]));
  }
  offset(value) {
    this.int(Math.floor(value / 2 ** 32));
    this.push(new Uint8Array([(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]));
  }
  name(text) {
    const bytes = encoder.encode(text);
    this.int(bytes.length);
    this.push(bytes);
    this.push(new Uint8Array(pad4(bytes.length)));
  }
  attributes(entries) {
    const list = Object.entries(entries).filter(([, value]) => value !== undefined && value !== null && value !== '');
    this.int(list.length ? 12 : 0);
    this.int(list.length);
    for (const [key, value] of list) {
      this.name(key);
      const text = typeof value === 'string';
      const type = text ? 'char' : value instanceof Float32Array ? 'float' : value instanceof Int32Array ? 'int' : 'double';
      const values = text ? encoder.encode(value) : typeof value === 'number' ? [value] : value;
      const bytes = text ? values : packed(type, values);
      this.int(TYPES[type].id);
      this.int(values.length);
      this.push(bytes);
      this.push(new Uint8Array(pad4(bytes.length)));
    }
  }
}

/**
 * @param {object} file
 * @param {Record<string, number>} file.dimensions
 * @param {Array<{name, type, dimensions: string[], attributes: object, values?: ArrayLike<number>, parts?: () => AsyncIterable<Float32Array>}>} file.variables
 * @param {object} file.attributes globale Angaben
 * @returns {Promise<Blob>}
 */
export async function writeNetcdf({ dimensions, variables, attributes }) {
  const names = Object.keys(dimensions);
  const sizeOf = (variable) => variable.dimensions.reduce((n, name) => n * dimensions[name], 1) * TYPES[variable.type].size;
  const build = (offsets) => {
    const head = new Header();
    head.push(new Uint8Array([0x43, 0x44, 0x46, 2]));
    head.int(0);
    head.int(10);
    head.int(names.length);
    for (const name of names) {
      head.name(name);
      head.int(dimensions[name]);
    }
    head.attributes(attributes);
    head.int(11);
    head.int(variables.length);
    variables.forEach((variable, i) => {
      head.name(variable.name);
      head.int(variable.dimensions.length);
      for (const name of variable.dimensions) head.int(names.indexOf(name));
      head.attributes(variable.attributes);
      head.int(TYPES[variable.type].id);
      // Grösser als 4 GB − 4: die Grösse gilt dann als unbestimmt (Formatbeschreibung).
      const size = sizeOf(variable);
      head.int(Math.min(size + pad4(size), 2 ** 32 - 1) | 0);
      head.offset(offsets[i]);
    });
    return head;
  };
  const start = build(variables.map(() => 0)).length;
  let at = start;
  const offsets = variables.map((variable) => {
    const own = at;
    const size = sizeOf(variable);
    at += size + pad4(size);
    return own;
  });
  const pieces = build(offsets).list;
  for (const variable of variables) {
    if (variable.parts) for await (const values of variable.parts()) pieces.push(new Blob([packed(variable.type, values)]));
    else pieces.push(packed(variable.type, variable.values));
    pieces.push(new Uint8Array(pad4(sizeOf(variable))));
  }
  return new Blob(pieces, { type: 'application/x-netcdf' });
}
