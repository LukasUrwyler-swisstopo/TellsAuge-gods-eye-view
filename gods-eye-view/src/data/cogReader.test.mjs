import assert from 'node:assert/strict';
import test from 'node:test';
import { openCog, readCogTile } from './cogReader.js';

// Verlustfrei komprimierte 8-Bit-Bilder, erzeugt mit GDAL (GTiff, TILED,
// 16 x 16, INTERLEAVE=PIXEL, EPSG:2056), wie das Quick-DOP
// ram-2025-05-19t12570000 (DEFLATE + Predictor 2 statt YCbCr-JPEG).
// Gegen die echte Datei geprüft: gröbste Übersicht samt Maske bitgleich zu GDAL.

// 32 x 16 px, 3 Bänder, DEFLATE + Predictor 2, interne Maske (x + y < 6 leer):
//   R = (7x + y) % 256, G = (13y + 3x) % 256, B = (200 − 5x − 2y) % 256
const RGB_DEFLATE = Buffer.from(
  [
    'SUkqAAgAAAARAAABAwABAAAAIAAAAAEBAwABAAAAEAAAAAIBAwADAAAA2gAAAAMBAwABAAAACAAA',
    'AAYBAwABAAAAAgAAABUBAwABAAAAAwAAABwBAwABAAAAAQAAAD0BAwABAAAAAgAAAEIBAwABAAAA',
    'EAAAAEMBAwABAAAAEAAAAEQBBAACAAAA4AAAAEUBAwACAAAAYwBhAFMBAwADAAAA6AAAAA6DDAAD',
    'AAAA7gAAAIKEDAAGAAAABgEAAK+HAwAgAAAANgEAALGHAgAYAAAAdgEAAI4BAAAIAAgACABEAgAA',
    'pwIAAAEAAQABAJqZmZmZmbk/mpmZmZmZuT8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    'AAAAAAAg1kNBAAAAAIBPMkEAAAAAAAAAAAEAAQAAAAcAAAQAAAEAAQABBAAAAQABAAIEsYcPAAAA',
    'AQixhwgADwAGCAAAAQCOIwAMAAABAAgIBAwAAAEAKSNDSDE5MDMrIC8gTFY5NXxDSDE5MDMrfAAO',
    'AP4ABAABAAAABAAAAAABAwABAAAAIAAAAAEBAwABAAAAEAAAAAIBAwABAAAAAQAAAAMBAwABAAAA',
    'CAAAAAYBAwABAAAABAAAABUBAwABAAAAAQAAABwBAwABAAAAAQAAAD0BAwABAAAAAQAAAEIBAwAB',
    'AAAAEAAAAEMBAwABAAAAEAAAAEQBBAACAAAAPAIAAEUBAwACAAAAFgAMAFMBAwABAAAAAQAAAAAA',
    'AAAIAwAAHgMAAHicY2A4wc78m3jEyHuMJPVMUkdIUs+sfogk9SwmB0hSz+q4jyT1bH57SFLPHr2L',
    'JPUcGTtIUs9Zuo0k9VxNW0hSz92/iST1PHM2kKSed+U6ktTzbVtDknr+w6tIUg8AEUEG4HicKzCo',
    'YGf+TTwqtC0jSX2RVwlJ6ovDi0hSX5JSQJL60sI8ktSX1eWQpL68O4sk9RUzMkhSX7k0jST1VZtS',
    'SFJfvT+JJPU1ZxJIUl97M44k9XXPYkhSX/85iiT1ABC5C+B4nGP+z/6f/7/8f/v/9f+xAQCDjxrd',
    'eJz7/x8/AAAOLh/h',
  ].join(''),
  'base64',
);

// 16 x 16 px, 4 Bänder (RGBN), LZW + Predictor 2, ohne Maske:
//   R = 10x, G = 10y, B = 100 + x + y, NIR = 250 − 3x
const RGBN_LZW = Buffer.from(
  [
    'SUkqAAgAAAASAAABAwABAAAAEAAAAAEBAwABAAAAEAAAAAIBAwAEAAAA5gAAAAMBAwABAAAABQAA',
    'AAYBAwABAAAAAgAAABUBAwABAAAABAAAABwBAwABAAAAAQAAAD0BAwABAAAAAgAAAEIBAwABAAAA',
    'EAAAAEMBAwABAAAAEAAAAEQBBAABAAAAlgEAAEUBBAABAAAAqwAAAFIBAwABAAAAAgAAAFMBAwAE',
    'AAAA7gAAAA6DDAADAAAA9gAAAIKEDAAGAAAADgEAAK+HAwAgAAAAPgEAALGHAgAYAAAAfgEAAAAA',
    'AAAIAAgACAAIAAEAAQABAAEAmpmZmZmZuT+amZmZmZm5PwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    'AAAAAAAAAAAAAAAAACDWQ0EAAAAAgE8yQQAAAAAAAAAAAQABAAAABwAABAAAAQABAAEEAAABAAEA',
    'AgSxhw8AAAABCLGHCAAPAAYIAAABAI4jAAwAAAEACAgEDAAAAQApI0NIMTkwMysgLyBMVjk1fENI',
    'MTkwMyt8AIAAAAZH0CgAAX7BoRCoTB4bC4dDIlEYpEItD4wAAUZYLFYxE4vII/HpFIgAFDNHZDJJ',
    'ZK5dI5eAA8Z5VMJtJZbN5yABQaJrOJfQJ1QYcABkaZ/OaFS6VHgAPDVSaJU6HVYYACMa6lVqbVKE',
    'ACgbK3TK9XZsAC0bbHZrJXIvAzda7Lc7c/QAbjfcrrbbaADwcL1fLZZgAgjjgcHdK+jDliMVibOl',
    'jnjr3kJFAQ==',
  ].join(''),
  'base64',
);

/** HTTP-Range-Abrufe aus dem Speicher. */
const fetchFrom = (file) => async (url, { headers } = {}) => {
  const [, start, end] = /bytes=(\d+)-(\d+)/.exec(headers.Range);
  const bytes = file.subarray(Number(start), Number(end) + 1);
  return {
    ok: true,
    status: 206,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  };
};

const pixel = (rgba, x, y) => Array.from(rgba.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4));

test('readCogTile: 3-Band DEFLATE + Predictor 2 mit Maske, ohne Browser-JPEG-Decoder', async () => {
  const fetchImpl = fetchFrom(RGB_DEFLATE);
  const cog = await openCog('memory://rgb-deflate.tif', { fetchImpl });
  assert.equal(cog.compression, 8);
  assert.equal(cog.levels[0].predictor, 2);
  assert.ok(cog.levels[0].mask, 'interne Maske erkannt');
  for (const tileX of [0, 1]) {
    const rgba = await readCogTile(cog, 0, tileX, 0, { fetchImpl });
    assert.equal(rgba.length, 16 * 16 * 4);
    for (let y = 0; y < 16; y += 1) {
      for (let lx = 0; lx < 16; lx += 1) {
        const x = tileX * 16 + lx;
        const expected = [
          (7 * x + y) % 256,
          (13 * y + 3 * x) % 256,
          (((200 - 5 * x - 2 * y) % 256) + 256) % 256,
          x + y < 6 ? 0 : 255,
        ];
        assert.deepEqual(pixel(rgba, lx, y), expected, `Pixel ${x}/${y}`);
      }
    }
  }
});

test('readCogTile: 4-Band LZW + Predictor 2, Bandwahl RGB und NRG', async () => {
  const fetchImpl = fetchFrom(RGBN_LZW);
  const cog = await openCog('memory://rgbn-lzw.tif', { fetchImpl });
  assert.equal(cog.samples, 4);
  const rgb = await readCogTile(cog, 0, 0, 0, { fetchImpl });
  const nrg = await readCogTile(cog, 0, 0, 0, { fetchImpl, bands: 'nrg' });
  for (const [x, y] of [[0, 0], [5, 3], [15, 15]]) {
    const [r, g, b, n] = [10 * x, 10 * y, 100 + x + y, 250 - 3 * x];
    assert.deepEqual(pixel(rgb, x, y), [r, g, b, 255]);
    assert.deepEqual(pixel(nrg, x, y), [n, r, g, 255]);
  }
});
