/**
 * @file Projektdatei von Tell's Auge (`.tellsauge`): eine einzelne Datei mit
 * dem Zustand als JSON und dahinter den Binärdaten (Raster der temporären
 * Layer gzip-komprimiert, lokale Dateien unverändert).
 *
 * Aufbau: Kennung (16 Byte ASCII), Länge des Kopfs (uint32, little-endian),
 * Kopf (JSON, UTF-8), Blöcke hintereinander. Der Kopf nennt Grösse und
 * Kodierung jedes Blocks. Lokale Dateien (auch COG/COPC mit mehreren GB)
 * werden so weder beim Speichern noch beim Öffnen in den Speicher gelesen:
 * beim Öffnen sind sie Ausschnitte (`Blob.slice`) der Projektdatei.
 *
 * Im Zustand dürfen neben JSON-Werten typisierte Arrays, `File`/`Blob` und
 * NaN/±Infinity stehen.
 * @module project/projectFile
 */

export const PROJECT_MAGIC = 'TELLSAUGE-PROJ\r\n';
export const PROJECT_VERSION = 1;
export const PROJECT_EXTENSION = '.tellsauge';
const HEAD_BYTES = PROJECT_MAGIC.length + 4;
/** Schutz vor kaputten Dateien: so gross wird kein Kopf. */
const MAX_JSON_BYTES = 512 * 1024 * 1024;

const ARRAYS = { Float32Array, Float64Array, Uint8Array, Uint16Array, Uint32Array, Int16Array, Int32Array };

/** Fehler mit `code`: 'format' (keine oder defekte Projektdatei) oder 'version' (neuere Version). */
export class ProjectFileError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProjectFileError';
    this.code = code;
  }
}

const pipe = (blob, stream) => new Response(blob.stream().pipeThrough(stream));

/**
 * @param {object} state Zustand (siehe oben)
 * @returns {Promise<Blob>}
 */
export async function packProject(state) {
  const blocks = [];
  const parts = [];
  const jobs = [];
  /** Dieselbe Datei bzw. dasselbe Array nur einmal ablegen. */
  const known = new Map();
  function block(value, make) {
    if (!known.has(value)) {
      const index = blocks.length;
      known.set(value, index);
      blocks.push(null);
      parts.push(null);
      jobs.push(async () => {
        const { part, encoding } = await make();
        parts[index] = part;
        blocks[index] = { size: part.size, encoding };
      });
    }
    return known.get(value);
  }
  function encode(value) {
    if (typeof value === 'number' && !Number.isFinite(value)) return { $num: String(value) };
    if (typeof value === 'function' || typeof value === 'symbol') return undefined;
    if (value === null || typeof value !== 'object') return value;
    if (ArrayBuffer.isView(value)) {
      const type = value.constructor.name;
      if (!ARRAYS[type]) throw new TypeError(`Unsupported array: ${type}`);
      const index = block(value, async () => ({ part: await pipe(new Blob([value]), new CompressionStream('gzip')).blob(), encoding: 'gzip' }));
      return { $array: index, type, length: value.length };
    }
    if (value instanceof Blob) {
      const index = block(value, async () => ({ part: value, encoding: 'raw' }));
      return { $file: index, name: String(value.name || ''), type: value.type || '' };
    }
    if (Array.isArray(value)) return value.map((item) => encode(item) ?? null);
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      const next = encode(item);
      if (next !== undefined) out[key] = next;
    }
    return out;
  }
  const encoded = encode(state);
  for (const job of jobs) await job();
  const json = new TextEncoder().encode(JSON.stringify({ app: 'tells-auge', version: PROJECT_VERSION, blocks, state: encoded }));
  const head = new Uint8Array(HEAD_BYTES);
  head.set(new TextEncoder().encode(PROJECT_MAGIC));
  new DataView(head.buffer).setUint32(PROJECT_MAGIC.length, json.length, true);
  return new Blob([head, json, ...parts], { type: 'application/octet-stream' });
}

/**
 * Eine Projektdatei lesen und prüfen.
 * @param {Blob} file
 * @returns {Promise<object>} der Zustand; lokale Dateien als `File` auf Ausschnitte von `file`
 * @throws {ProjectFileError}
 */
export async function unpackProject(file) {
  const broken = (detail) => new ProjectFileError('format', detail);
  const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  if (head.length < HEAD_BYTES || new TextDecoder().decode(head.subarray(0, PROJECT_MAGIC.length)) !== PROJECT_MAGIC) throw broken('magic');
  const length = new DataView(head.buffer).getUint32(PROJECT_MAGIC.length, true);
  if (length > MAX_JSON_BYTES || HEAD_BYTES + length > file.size) throw broken('header length');
  let header;
  try {
    header = JSON.parse(await file.slice(HEAD_BYTES, HEAD_BYTES + length).text());
  } catch {
    throw broken('header');
  }
  if (header?.app !== 'tells-auge' || !Array.isArray(header.blocks) || !header.state || typeof header.state !== 'object') throw broken('header');
  if (!(header.version <= PROJECT_VERSION)) throw new ProjectFileError('version', String(header.version));
  let offset = HEAD_BYTES + length;
  const slices = header.blocks.map((entry) => {
    if (!Number.isSafeInteger(entry?.size) || entry.size < 0) throw broken('block');
    const slice = file.slice(offset, offset + entry.size);
    offset += entry.size;
    return { slice, encoding: entry.encoding };
  });
  // Abgeschnittene Datei (z.B. abgebrochener Download).
  if (offset !== file.size) throw broken('size');
  const at = (index) => {
    if (!slices[index]) throw broken('block');
    return slices[index];
  };
  async function decode(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      // Lange Zahlenlisten ohne eine Promise je Wert.
      if (value.every((item) => item === null || typeof item !== 'object')) return value;
      const out = [];
      for (const item of value) out.push(item !== null && typeof item === 'object' ? await decode(item) : item);
      return out;
    }
    if (typeof value.$num === 'string') return Number(value.$num);
    if ('$array' in value) {
      const Type = ARRAYS[value.type];
      const { slice, encoding } = at(value.$array);
      if (!Type) throw broken('array type');
      let buffer;
      try {
        buffer = encoding === 'gzip' ? await pipe(slice, new DecompressionStream('gzip')).arrayBuffer() : await slice.arrayBuffer();
      } catch {
        throw broken('array data');
      }
      if (buffer.byteLength !== value.length * Type.BYTES_PER_ELEMENT) throw broken('array length');
      return new Type(buffer);
    }
    if ('$file' in value) return new File([at(value.$file).slice], String(value.name || 'file'), { type: String(value.type || '') });
    const out = {};
    for (const [key, item] of Object.entries(value)) if (key !== '__proto__') out[key] = await decode(item);
    return out;
  }
  return decode(header.state);
}
