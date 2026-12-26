import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeJpeg } from './jpegDecoder.js';
import { openCog, readCogTile } from './cogReader.js';

// 4-Band-GeoTIFF (RGBN), 32 x 16 px, zwei JPEG-Kacheln 16 x 16, erzeugt mit
// GDAL (COMPRESS=JPEG, INTERLEAVE=PIXEL, JPEG_QUALITY=95, EPSG:2056). Je
// Kachel und Band ein fester Wert, links / rechts:
//   R 200 / 20, G 100 / 60, B 50 / 220, NIR 150 / 250.
// Gegen echte Kacheln der GLAMOS-RGBN-Mosaike 2026 geprüft: höchstens 1
// Grauwert Abweichung zu GDAL (libjpeg).
const FIXTURE = Buffer.from(
  [
    'SUkqAAgAAAASAAABAwABAAAAIAAAAAEBAwABAAAAEAAAAAIBAwAEAAAA5gAAAAMBAwABAAAABwAA',
    'AAYBAwABAAAAAQAAABUBAwABAAAABAAAABwBAwABAAAAAQAAAEIBAwABAAAAEAAAAEMBAwABAAAA',
    'EAAAAEQBBAACAAAA7gAAAEUBAwACAAAAYQBgAFIBAwADAAAA9gAAAFMBAwAEAAAA/AAAAFsBBwBJ',
    'AAAABAEAAA6DDAADAAAATgEAAIKEDAAGAAAAZgEAAK+HAwAgAAAAlgEAALGHAgAYAAAA1gEAAAAA',
    'AAAIAAgACAAIAO4BAABPAgAAAAAAAAAAAQABAAEAAQD/2P/bAEMAAgEBAQEBAgEBAQICAgICBAMC',
    'AgICBQQEAwQGBQYGBgUGBgYHCQgGBwkHBgYICwgJCgoKCgoGCAsMCwoMCQoKCv/ZAAAAAAAAAPA/',
    'AAAAAAAA8D8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAg1kNBAAAAAJBPMkEA',
    'AAAAAAAAAAEAAQAAAAcAAAQAAAEAAQABBAAAAQABAAIEsYcPAAAAAQixhwgADwAGCAAAAQCOIwAM',
    'AAABAAgIBAwAAAEAKSNDSDE5MDMrIC8gTFY5NXxDSDE5MDMrfAD/2P/AABQIABAAEAQAEQABEQAC',
    'EQADEQD/xAAWAAEBAQAAAAAAAAAAAAAAAAAABwn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADgQA',
    'AAEAAgADAAA/ANIEPZjqwAAAA//Z/9j/wAAUCAAQABAEABEAAREAAhEAAxEA/8QAFQABAQAAAAAA',
    'AAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADgQAAAEAAgADAAA/AInp3q4L0AAA',
    'AP/Z',
  ].join(''),
  'base64',
);
const EXPECTED = [
  [200, 100, 50, 150],
  [20, 60, 220, 250],
];

/** HTTP-Range-Abrufe aus dem Speicher. */
const fetchFixture = async (url, { headers } = {}) => {
  const [, start, end] = /bytes=(\d+)-(\d+)/.exec(headers.Range);
  const bytes = FIXTURE.subarray(Number(start), Number(end) + 1);
  return {
    ok: true,
    status: 206,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  };
};

const near = (actual, expected, label) =>
  assert.ok(Math.abs(actual - expected) <= 2, `${label}: ${actual} statt ${expected}`);

test('ein 4-Band-COG (RGBN) wird erkannt und ohne Browser dekodiert', async () => {
  const cog = await openCog('memory://rgbn.tif', { fetchImpl: fetchFixture });
  assert.equal(cog.samples, 4);
  assert.equal(cog.width, 32);
  assert.equal(cog.pixelSize, 1);
  assert.equal(cog.originX, 2600000);
  for (const [tileX, values] of EXPECTED.entries()) {
    const rgb = await readCogTile(cog, 0, tileX, 0, { fetchImpl: fetchFixture });
    const nrg = await readCogTile(cog, 0, tileX, 0, {
      fetchImpl: fetchFixture,
      bands: 'nrg',
    });
    for (const pixel of [0, 7 * 16 + 9, 255]) {
      const at = pixel * 4;
      const [r, g, b, n] = values;
      near(rgb[at], r, 'R');
      near(rgb[at + 1], g, 'G');
      near(rgb[at + 2], b, 'B');
      assert.equal(rgb[at + 3], 255);
      // NRG: NIR → Rot, Rot → Grün, Grün → Blau.
      near(nrg[at], n, 'NIR');
      near(nrg[at + 1], r, 'R');
      near(nrg[at + 2], g, 'G');
    }
  }
});

test('der Decoder liefert alle vier Komponenten verschachtelt', async () => {
  const cog = await openCog('memory://rgbn.tif', { fetchImpl: fetchFixture });
  const level = cog.levels[0];
  const tile = FIXTURE.subarray(level.offsets[1], level.offsets[1] + level.counts[1]);
  const tables = level.jpegTables;
  const stream = Buffer.concat([
    tables.subarray(0, tables.length - 2),
    tile.subarray(2),
  ]);
  const decoded = decodeJpeg(new Uint8Array(stream));
  assert.deepEqual(
    [decoded.width, decoded.height, decoded.components],
    [16, 16, 4],
  );
  EXPECTED[1].forEach((value, band) =>
    near(decoded.data[(5 * 16 + 5) * 4 + band], value, `Band ${band + 1}`),
  );
});

test('andere als Baseline-JPEG werden mit klarer Meldung abgelehnt', () => {
  assert.throws(() => decodeJpeg(Uint8Array.from([0, 1, 2])), /missing SOI/);
  // SOF2 (progressiv)
  const progressive = Uint8Array.from([
    0xff, 0xd8, 0xff, 0xc2, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01,
    0x01, 0x11, 0x00, 0xff, 0xd9,
  ]);
  assert.throws(() => decodeJpeg(progressive), /only baseline/);
});
