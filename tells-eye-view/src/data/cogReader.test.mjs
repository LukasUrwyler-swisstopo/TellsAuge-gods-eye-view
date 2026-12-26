import assert from 'node:assert/strict';
import test from 'node:test';
import { epsgFromGeoKeys, openCog, readCogSamples, readCogTile } from './cogReader.js';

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

// 16 x 16 px, 4 × UInt16 in der Folge NIR, R, G, B wie die DOP der
// ADS-Streifen (…-nrgb-16bit.tif), mit GDAL erzeugt:
//   N = 1000 + 100x, R = 2000 + 50y, G = 3000 + 10x + 10y, B = 20000 − 300x
// a) LZW, Predictor 1, interne Maske (x + y < 6 leer) – wie die echten Dateien
const NRGB16_LZW_MASK = Buffer.from(
  [
    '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',
    'nqhyOQ2BAXicY/7P/p//v/x/+//1/7EBAIOPGt0=',
  ].join(''),
  'base64',
);

// b) LZW, Predictor 2 (16-Bit-Differenzen), ohne Maske
const NRGB16_LZW_PRED2 = Buffer.from(
  [
    'SUkqAAgAAAASAAABAwABAAAAEAAAAAEBAwABAAAAEAAAAAIBAwAEAAAA5gAAAAMBAwABAAAABQAA',
    'AAYBAwABAAAAAQAAABUBAwABAAAABAAAABwBAwABAAAAAQAAAD0BAwABAAAAAgAAAEIBAwABAAAA',
    'EAAAAEMBAwABAAAAEAAAAEQBBAABAAAAnAEAAEUBBAABAAAALgEAAFIBAwADAAAA7gAAAFMBAwAE',
    'AAAA9AAAAA6DDAADAAAA/AAAAIKEDAAGAAAAFAEAAK+HAwAgAAAARAEAALGHAgAYAAAAhAEAAAAA',
    'AAAQABAAEAAQAAAAAAAAAAEAAQABAAEAAAAAAAAA0D8AAAAAAADQPwAAAAAAAAAAAAAAAAAAAAAA',
    'AAAAAAAAAAAAAAAAAAAAAAAAACDWQ0EAAAAAgE8yQQAAAAAAAAAAAQABAAAABwAABAAAAQABAAEE',
    'AAABAAEAAgSxhw8AAAABCLGHCAAPAAYIAAABAI4jAAwAAAEACAgEDAAAAQApI0NIMTkwMysgLyBM',
    'Vjk1fENIMTkwMyt8AIA6AG0AOuAWICcZABCwUAGo/oVDIdEIWAIbD4jFonGYvFIlGIrHY5G5DJI/',
    'Ho1IJPI5VKZRHYEAgQwoPCZLLZFN5fJpdLJ3OJ5OZXOp9RaJOoENAQzJrRqHT57R6hQqjU6DV6BW',
    'Z+/oEZgQ1qbUqrY6pZaxW6dZLPabND4EmAQ4LDVq1bLXYrbaLxd7pXAGygQ6rnarre8Lfbth8Jep',
    'PAn4CHpg7zicZi8pl8NlZgAxcCX9kr5lszmMRo9NjQGYASCAZCNJotLsdhs8nSAGkgSEtbNtltd7',
    'od9tOBE4ExASHN3r+Dy+HiuZzuIA3sCRNydPwuh2c1ze3bgGKAUMOtv+1yu55u1Ai0Ch14+x3fh6',
    'Pj182jAURPdz/n5P378ogRfAUJz8vO+kCv4+SfIC',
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

test('Koordinatensystem aus den GeoKeys: die GDAL-Dateien sind LV95 (EPSG:2056)', async () => {
  for (const file of [RGB_DEFLATE, RGBN_LZW, NRGB16_LZW_MASK]) {
    const cog = await openCog('memory://crs.tif', { fetchImpl: fetchFrom(file) });
    assert.equal(cog.epsg, 2056);
  }
  // Projiziertes System vor dem geografischen; 32767 = benutzerdefiniert.
  assert.equal(epsgFromGeoKeys([1, 1, 0, 2, 2048, 0, 1, 4326, 3072, 0, 1, 21781]), 21781);
  assert.equal(epsgFromGeoKeys([1, 1, 0, 1, 2048, 0, 1, 4326]), 4326);
  assert.equal(epsgFromGeoKeys([1, 1, 0, 1, 3072, 0, 1, 32767]), null);
  assert.equal(epsgFromGeoKeys(undefined), null);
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

const nrgb16 = (x, y) => [1000 + 100 * x, 2000 + 50 * y, 3000 + 10 * x + 10 * y, 20000 - 300 * x];

test('readCogSamples: 16-Bit-NRGB (LZW, Predictor 1 und 2) als Werte, Maske je Pixel', async () => {
  for (const [file, masked] of [[NRGB16_LZW_MASK, true], [NRGB16_LZW_PRED2, false]]) {
    const fetchImpl = fetchFrom(file);
    const cog = await openCog('memory://nrgb16.tif', { fetchImpl });
    assert.equal(cog.bits, 16);
    assert.equal(cog.samples, 4);
    const { values, valid } = await readCogSamples(cog, 0, 0, 0, { fetchImpl });
    assert.ok(values instanceof Uint16Array);
    for (const [x, y] of [[0, 0], [5, 3], [15, 15], [9, 2]]) {
      const at = (y * 16 + x) * 4;
      assert.deepEqual(Array.from(values.subarray(at, at + 4)), nrgb16(x, y), `Pixel ${x}/${y}`);
      if (masked) assert.equal(valid[y * 16 + x], x + y < 6 ? 0 : 1);
    }
    if (!masked) assert.equal(valid, null);
  }
});

test('readCogTile: 16-Bit-NRGB gestreckt, Bandfolge NRGB für RGB und NRG, Maske als Alpha', async () => {
  const fetchImpl = fetchFrom(NRGB16_LZW_MASK);
  const cog = await openCog('memory://nrgb16.tif', { fetchImpl });
  // Je Quellband (N, R, G, B) auf 0…255: N 1000…2500, R 2000…2750, G 3000…3300, B 15500…20000
  const stretch = { low: [1000, 2000, 3000, 15500], high: [2500, 2750, 3300, 20000] };
  const scale = (value, band) =>
    Math.max(0, Math.min(255, Math.round(((value - stretch.low[band]) * 255) / (stretch.high[band] - stretch.low[band]))));
  const rgb = await readCogTile(cog, 0, 0, 0, { fetchImpl, order: 'nrgb', stretch });
  const nrg = await readCogTile(cog, 0, 0, 0, { fetchImpl, order: 'nrgb', stretch, bands: 'nrg' });
  for (const [x, y] of [[3, 3], [8, 4], [15, 15]]) {
    const [n, r, g, b] = nrgb16(x, y).map(scale);
    assert.deepEqual(pixel(rgb, x, y), [r, g, b, 255], `RGB ${x}/${y}`);
    assert.deepEqual(pixel(nrg, x, y), [n, r, g, 255], `NRG ${x}/${y}`);
  }
  assert.equal(pixel(rgb, 1, 1)[3], 0, 'ausmaskiert');
});

// Die 4-Band-Mosaike …-rgbn-mosaic.tif stellt swisstopo ab Dezember 2026 von
// JPEG auf DEFLATE + Predictor 2 um. Mit GDAL erzeugt (GTiff, TILED 16 x 16,
// INTERLEAVE=PIXEL, EPSG:2056), 32 x 16 px, 4 Bänder RGBN:
//   R = (7x + y) % 256, G = (13y + 3x) % 256, B = (200 − 5x − 2y) % 256,
//   N = (250 − 3x + y) % 256; leer ist x + y < 6.
// a) mit interner Maske (wie die bisherigen Mosaike)
const RGBN_DEFLATE_MASK = Buffer.from(
  [
    'SUkqAAgAAAASAAABAwABAAAAIAAAAAEBAwABAAAAEAAAAAIBAwAEAAAA5gAAAAMBAwABAAAACAAA',
    'AAYBAwABAAAAAQAAABUBAwABAAAABAAAABwBAwABAAAAAQAAAD0BAwABAAAAAgAAAEIBAwABAAAA',
    'EAAAAEMBAwABAAAAEAAAAEQBBAACAAAA7gAAAEUBAwACAAAAdQB0AFIBAwADAAAA9gAAAFMBAwAE',
    'AAAA/AAAAA6DDAADAAAABAEAAIKEDAAGAAAAHAEAAK+HAwAgAAAATAEAALGHAgAYAAAAjAEAAKQB',
    'AAAIAAgACAAIAFoCAADPAgAAAAAAAAAAAQABAAEAAQCamZmZmZm5P5qZmZmZmbk/AAAAAAAAAAAA',
    'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAINZDQQAAAACATzJBAAAAAAAAAAABAAEAAAAHAAAE',
    'AAABAAEAAQQAAAEAAQACBLGHDwAAAAEIsYcIAA8ABggAAAEAjiMADAAAAQAICAQMAAABACkjQ0gx',
    'OTAzKyAvIExWOTV8Q0gxOTAzK3wADgD+AAQAAQAAAAQAAAAAAQMAAQAAACAAAAABAQMAAQAAABAA',
    'AAACAQMAAQAAAAEAAAADAQMAAQAAAAgAAAAGAQMAAQAAAAQAAAAVAQMAAQAAAAEAAAAcAQMAAQAA',
    'AAEAAAA9AQMAAQAAAAEAAABCAQMAAQAAABAAAABDAQMAAQAAABAAAABEAQQAAgAAAFICAABFAQMA',
    'AgAAABYADABTAQMAAQAAAAEAAAAAAAAAQwMAAFkDAAB4nGNgOPGLnfn3X3IxI++x35ToZ5I68ocS',
    '/czqh8jWC8IsJgf+UaKf1XHff0r0s/ntYaBEP3v0LkZK9HNk7GCiRD9n6TZmSvRzNW1hoUQ/d/8m',
    'Vkr088zZwEaJft6V69gp0c+3bQ0HJfr5D6/ipEQ/ANTb+ih4nCswqDjFzvz7L7m40LbsNCX6i7xK',
    'zlCivzi86Cwl+ktSCs5Ror+0MO88JfrL6nIuUKK/vDvrIiX6K2ZkXKJEf+XStMuU6K/alHKFEv3V',
    '+5OuUqK/5kzCNUr0196Mu06J/rpnMTco0V//OeomJfoBx+kGN3icY/7P/p//v/x/+//1/7EBAIOP',
    'Gt14nPv/Hz8AAA4uH+E=',
  ].join(''),
  'base64',
);
// b) ohne Maske, NoData 0 (dort alle Bänder 0)
const RGBN_DEFLATE_NODATA = Buffer.from(
  [
    'SUkqAAgAAAATAAABAwABAAAAIAAAAAEBAwABAAAAEAAAAAIBAwAEAAAA8gAAAAMBAwABAAAACAAA',
    'AAYBAwABAAAAAQAAABUBAwABAAAABAAAABwBAwABAAAAAQAAAD0BAwABAAAAAgAAAEIBAwABAAAA',
    'EAAAAEMBAwABAAAAEAAAAEQBBAACAAAA+gAAAEUBAwACAAAAhQB0AFIBAwADAAAAAgEAAFMBAwAE',
    'AAAACAEAAA6DDAADAAAAEAEAAIKEDAAGAAAAKAEAAK+HAwAgAAAAWAEAALGHAgAYAAAAmAEAAIGk',
    'AgACAAAAMAAAAAAAAAAIAAgACAAIALABAAA1AgAAAAAAAAAAAQABAAEAAQCamZmZmZm5P5qZmZmZ',
    'mbk/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAINZDQQAAAACATzJBAAAAAAAA',
    'AAABAAEAAAAHAAAEAAABAAEAAQQAAAEAAQACBLGHDwAAAAEIsYcIAA8ABggAAAEAjiMADAAAAQAI',
    'CAQMAAABACkjQ0gxOTAzKyAvIExWOTV8Q0gxOTAzK3wAeJxjYMAOtIRWvWBn/v2XEMamV0Vm7Rti',
    '9GLTL6e24QOxetH1Sxhs/kKKXmT9QlbbfpCqF6afx2XnH3L0gjCb3x4GcvWCcfQuRkr0c2TsYKJE',
    'P2fpNmZK9HM1bWGhRD93/yZWSvTzzNnARol+3pXr2CnRz7dtDQcl+vkPr+KkRD8A2UTQKHicKzCo',
    'OMXO/PsvubjQtuw0JfqLvErOUKK/OLzoLCX6S1IKzlGiv7Qw7zwl+svqci5Qor+8O+siJforZmRc',
    'okR/5dK0y5Tor9qUcoUS/dX7k65Sor/mTMI1SvTX3oy7Ton+umcxNyjRX/856iYl+gHH6QY3',
  ].join(''),
  'base64',
);

const rgbn = (x, y) => [
  (7 * x + y) % 256,
  (13 * y + 3 * x) % 256,
  (((200 - 5 * x - 2 * y) % 256) + 256) % 256,
  (250 - 3 * x + y) % 256,
];

test('readCogTile: 4-Band-RGBN DEFLATE + Predictor 2 (neue Mosaike), RGB und NRG verlustfrei', async () => {
  for (const file of [RGBN_DEFLATE_MASK, RGBN_DEFLATE_NODATA]) {
    const fetchImpl = fetchFrom(file);
    const cog = await openCog('memory://rgbn-deflate.tif', { fetchImpl });
    assert.equal(cog.compression, 8);
    assert.equal(cog.samples, 4);
    assert.equal(cog.epsg, 2056);
    assert.equal(cog.levels[0].predictor, 2);
    for (const tileX of [0, 1]) {
      const rgb = await readCogTile(cog, 0, tileX, 0, { fetchImpl });
      const nrg = await readCogTile(cog, 0, tileX, 0, { fetchImpl, bands: 'nrg' });
      for (let y = 0; y < 16; y += 1) {
        for (let lx = 0; lx < 16; lx += 1) {
          const x = tileX * 16 + lx;
          const alpha = x + y < 6 ? 0 : 255;
          const [r, g, b, n] = alpha ? rgbn(x, y) : [0, 0, 0, 0];
          if (!alpha && cog.levels[0].mask) continue; // Werte unter der Maske beliebig
          assert.deepEqual(pixel(rgb, lx, y), [r, g, b, alpha], `RGB ${x}/${y}`);
          assert.deepEqual(pixel(nrg, lx, y), [n, r, g, alpha], `NRG ${x}/${y}`);
        }
      }
    }
  }
});

test('ohne Maske: NoData in allen Bändern ist leer, ein einzelnes 0-Band nicht', async () => {
  const fetchImpl = fetchFrom(RGBN_DEFLATE_NODATA);
  const cog = await openCog('memory://rgbn-nodata.tif', { fetchImpl });
  assert.equal(cog.noData, 0);
  assert.equal(cog.levels[0].mask, null);
  const { values, valid } = await readCogSamples(cog, 0, 0, 0, { fetchImpl });
  assert.equal(valid[0], 0);
  assert.equal(valid[6], 1);
  assert.deepEqual(Array.from(values.subarray(6 * 4, 6 * 4 + 4)), rgbn(6, 0));
  // Nur ein Band 0 (G bei 29/13) bleibt gültig.
  assert.equal(rgbn(29, 13)[1], 0);
  const rgba = await readCogTile(cog, 0, 1, 0, { fetchImpl });
  assert.deepEqual(pixel(rgba, 13, 13), [...rgbn(29, 13).slice(0, 3), 255]);
});
