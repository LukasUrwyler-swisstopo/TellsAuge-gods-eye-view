// Gewöhnliche GeoTIFF (Streifen, getrennte Bänder, Farbtabelle), World-File und
// gerechnete Übersichten. Die drei Dateien (20 × 12 Pixel) hat GDAL 3.13 erzeugt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openCog, readCogSamples, readCogTile } from './cogReader.js';
import { gridFromBand, pixelValues, readBandTile, storedLevels } from './cogBands.js';
import { decodePackBits } from './chunkTiff.js';
import { onlineWorldFile, pairCompanions, parseWorldFile, siblingUrls, worldFrame } from './worldFile.js';
import { createImportedLayers } from '../import/importedLayers.js';
import { defaultStyle } from '../import/styledRaster.js';

const fixture = (lines) => Buffer.from(lines.join(''), 'base64');
// Float32, LZW + Predictor 2, 5 Zeilen je Streifen, NoData −9999.9 (x < 3, y < 2): 500 + 1.25x + 10y
// 3 × 8 Bit, PackBits, Bänder getrennt, 4 Zeilen je Streifen: 3x + 5y + 60·Band
// 8 Bit mit Farbtabelle, Deflate, ohne Georeferenz (Lage im World-File): (⌊x/7⌋ + y) mod 3
const FLOAT = fixture([
  'SUkqAAgAAAARAAABAwABAAAAFAAAAAEBAwABAAAADAAAAAIBAwABAAAAIAAAAAMBAwABAAAABQAAAAYBAwABAAAAAQAAABEBBAADAAAA4AAAABUBAwABAAAA',
  'AQAAABYBAwABAAAABQAAABcBAwADAAAA2gAAABwBAwABAAAAAQAAAD0BAwABAAAAAgAAAFMBAwABAAAAAwAAAA6DDAADAAAA7AAAAIKEDAAGAAAABAEAAK+H',
  'AwAgAAAANAEAALGHAgAYAAAAdAEAAIGkAgAUAAAAjAEAAAAAAABlAFEALwCgAQAABQIAAFYCAAAAAAAAAADgPwAAAAAAAOA/AAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAINZDQQAAAACATzJBAAAAAAAAAAABAAEAAAAHAAAEAAABAAEAAQQAAAEAAQACBLGHDwAAAAEIsYcIAA8ABggAAAEAjiMADAAA',
  'AQAICAQMAAABACkjQ0gxOTAzKyAvIExWOTV8Q0gxOTAzK3wALTk5OTkuODk5OTk5OTk5OTk5NgCAJofhxjACDQeDGZQN8+gBQQeHwaIw6IRWDICDlCMxuDRq',
  'OxwAR6QxyBQSEQgzDByQ2RS2QS6PzGRzKYTObTUAAIiTeXz2aT6eT+hUGbIACTua0mgUqh0yiTgD0il1Om1Sn1SAgIAAEACSIACgAIRB4TCINDIVDYXEYhE4',
  'fFYdF4lFokAAZBY1FIxIIzIY/JZJJ4QgAdHpRIpdJpHMZfLQAEZZMphM5xLZzH0AE5vOqFPZ5RZjAYAAAAFiIAChAoNCIPAoXCYZCohD4lDopDYtEYrGEAGI',
  'LF4nHozH4xIJJI5MAICA',
]);
const BANDS = fixture([
  'SUkqAAgAAAAPAAABAwABAAAAFAAAAAEBAwABAAAADAAAAAIBAwADAAAAwgAAAAMBAwABAAAABYAAAAYBAwABAAAAAgAAABEBBAAJAAAA7AAAABUBAwABAAAA',
  'AwAAABYBAwABAAAABAAAABcBBAAJAAAAyAAAABwBAwABAAAAAgAAAFMBAwADAAAAEAEAAA6DDAADAAAAFgEAAIKEDAAGAAAALgEAAK+HAwAgAAAAXgEAALGH',
  'AgAYAAAAngEAAAAAAAAIAAgACABUAAAAVAAAAFQAAABUAAAAVAAAAFQAAABUAAAAVAAAAFQAAAC2AQAACgIAAF4CAACyAgAABgMAAFoDAACuAwAAAgQAAFYE',
  'AAABAAEAAQAAAAAAAADgPwAAAAAAAOA/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAINZDQQAAAACATzJBAAAAAAAAAAABAAEAAAAHAAAE',
  'AAABAAEAAQQAAAEAAQACBLGHDwAAAAEIsYcIAA8ABggAAAEAjiMADAAAAQAICAQMAAABACkjQ0gxOTAzKyAvIExWOTV8Q0gxOTAzK3wAEwADBgkMDxIVGBse',
  'ISQnKi0wMzY5EwUICw4RFBcaHSAjJiksLzI1ODs+EwoNEBMWGRwfIiUoKy4xNDc6PUBDEw8SFRgbHiEkJyotMDM2OTw/QkVIExQXGh0gIyYpLC8yNTg7PkFE',
  'R0pNExkcHyIlKCsuMTQ3Oj1AQ0ZJTE9SEx4hJCcqLTAzNjk8P0JFSEtOUVRXEyMmKSwvMjU4Oz5BREdKTVBTVllcEygrLjE0Nzo9QENGSUxPUlVYW15hEy0w',
  'MzY5PD9CRUhLTlFUV1pdYGNmEzI1ODs+QURHSk1QU1ZZXF9iZWhrEzc6PUBDRklMT1JVWFteYWRnam1wEzw/QkVIS05RVFdaXWBjZmlsb3J1E0FER0pNUFNW',
  'WVxfYmVoa25xdHd6E0ZJTE9SVVhbXmFkZ2ptcHN2eXx/E0tOUVRXWl1gY2ZpbG9ydXh7foGEE1BTVllcX2JlaGtucXR3en2Ag4aJE1VYW15hZGdqbXBzdnl8',
  'f4KFiIuOE1pdYGNmaWxvcnV4e36BhIeKjZCTE19iZWhrbnF0d3p9gIOGiYyPkpWYE2Rnam1wc3Z5fH+ChYiLjpGUl5qdE2lsb3J1eHt+gYSHio2Qk5aZnJ+i',
  'E25xdHd6fYCDhomMj5KVmJueoaSnE3N2eXx/goWIi46RlJeanaCjpqmsE3h7foGEh4qNkJOWmZyfoqWoq66xE32Ag4aJjI+SlZibnqGkp6qtsLO2E4KFiIuO',
  'kZSXmp2go6aprK+ytbi7E4eKjZCTlpmcn6KlqKuusbS3ur3AE4yPkpWYm56hpKeqrbCztrm8v8LFE5GUl5qdoKOmqayvsrW4u77BxMfKE5aZnJ+ipairrrG0',
  't7q9wMPGyczPE5ueoaSnqq2ws7a5vL/CxcjLztHUE6Cjpqmsr7K1uLu+wcTHys3Q09bZE6Woq66xtLe6vcDDxsnMz9LV2NveE6qtsLO2uby/wsXIy87R1Nfa',
  '3eDjE6+ytbi7vsHEx8rN0NPW2dzf4uXo',
]);
const KARTE = fixture([
  'SUkqAAgAAAANAAABAwABAAAAFAAAAAEBAwABAAAADAAAAAIBAwABAAAACAAAAAMBAwABAAAACAAAAAYBAwABAAAAAwAAABEBBAABAAAAqgYAABUBAwABAAAA',
  'AQAAABYBAwABAAAADAAAABcBBAABAAAAHQAAABwBAwABAAAAAQAAAD0BAwABAAAAAQAAAEABAwAAAwAAqgAAAFMBAwABAAAAAQAAAAAAAAD//8jIFBQAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP//Hh48PAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//8eHsjIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB4nGNg',
  'AANGCGACAxQOE0QBCgeqnGEI6gUAcZgA8Q==',
]);
const TFW = '0.5\r\n0\r\n0\r\n-0.5\r\n2600000.25\r\n1199999.75\r\n';

/** Server mit Teilabrufen; `log` zählt sie. */
const serve = (bytes, log = []) => async (_url, init) => {
  const [, from, to] = /bytes=(\d+)-(\d+)/.exec(init.headers.Range).map(Number);
  log.push([from, to]);
  return new Response(bytes.subarray(from, to + 1), { status: 206 });
};
const at = (cog, x, y, fetchImpl) => pixelValues(cog, cog.originX + (x + 0.5) * cog.pixelSize, cog.originY - (y + 0.5) * cog.pixelSize, { fetchImpl });

test('Streifen: Float32 mit Predictor 2 und NoData', async () => {
  const fetchImpl = serve(FLOAT);
  const cog = await openCog('x.tif', { fetchImpl });
  assert.deepEqual([cog.layout, cog.epsg, cog.originX, cog.originY, cog.pixelSize, cog.levels.length], ['strips', 2056, 2600000, 1200000, 0.5, 1]);
  assert.deepEqual(await at(cog, 19, 11, fetchImpl), [633.75]);
  assert.deepEqual(await at(cog, 3, 0, fetchImpl), [503.75]);
  assert.deepEqual(await at(cog, 2, 1, fetchImpl), [Number.NaN]);
  const tile = await readBandTile(cog, 0, 0, 0, 0, { fetchImpl });
  assert.ok(Number.isNaN(tile[20]), 'rechts vom Bild: keine Daten');
});

test('Getrennte Bänder: verschachtelt wie im COG, auch als Bild', async () => {
  const fetchImpl = serve(BANDS);
  const cog = await openCog('x.tif', { fetchImpl });
  assert.deepEqual(await at(cog, 7, 9, fetchImpl), [66, 126, 186]);
  const { values, valid } = await readCogSamples(cog, 0, 0, 0, { fetchImpl });
  assert.deepEqual([...values.subarray(0, 6), valid[0], valid[20]], [0, 60, 120, 3, 63, 123, 1, 0]);
  assert.deepEqual([...(await readCogTile(cog, 0, 0, 0, { fetchImpl })).subarray(4, 8)], [3, 63, 123, 255]);
});

test('Ohne Teilabrufe (Antwort 200): die Datei wird nur einmal geladen', async () => {
  let loads = 0;
  // Grösser als der erste Abruf, damit die Antwort als ganze Datei zu erkennen ist.
  const big = Buffer.concat([BANDS, Buffer.alloc(300_000)]);
  const fetchImpl = async () => {
    loads += 1;
    return new Response(big, { status: 200 });
  };
  const cog = await openCog('x.tif', { fetchImpl });
  assert.deepEqual(await at(cog, 7, 9, fetchImpl), [66, 126, 186]);
  assert.equal(loads, 1);
});

test('World-File: Lage, Drehung, Fehler; die Farbtabelle bleibt', async () => {
  const fetchImpl = serve(KARTE);
  await assert.rejects(openCog('x.tif', { fetchImpl }), { code: 'no-georeference' });
  await assert.rejects(openCog('x.tif', { fetchImpl, worldFile: [0.5, 0.1, 0.1, -0.5, 0, 0] }), { code: 'rotated' });
  const cog = await openCog('x.tif', { fetchImpl, worldFile: async () => parseWorldFile(TFW) });
  assert.deepEqual([cog.originX, cog.originY, cog.pixelSize, cog.epsg], [2600000, 1200000, 0.5, null]);
  assert.deepEqual(await at(cog, 8, 1, fetchImpl), [2]);
  assert.deepEqual([...cog.palette.subarray(3, 9)], [200, 30, 30, 20, 60, 200]);
  assert.equal(defaultStyle(cog).ramp, 'palette');
  // Umrechnen auf andere Zellen: Farbnummern werden nie gemittelt.
  const crs = { epsg: 2056 };
  const { values } = await gridFromBand({ cog, crs }, crs, [2600000, 1199994, 2600010, 1200000], 0.3, { fetchImpl });
  assert.ok(values.every((v) => Number.isNaN(v) || v === 0 || v === 1 || v === 2));
  assert.equal(parseWorldFile('<html>404</html>'), null);
  assert.deepEqual(parseWorldFile('0,5 0 0 -0,5 10 20'), [0.5, 0, 0, -0.5, 10, 20]);
  assert.equal(worldFrame([0.5, 0, 0, 0.5, 0, 0]), null, 'Süden oben');
});

test('World-File online: Asset des Items, sonst neben der Datei', async () => {
  assert.deepEqual(siblingUrls('https://a.ch/k/LK.TIF?v=1'), ['https://a.ch/k/LK.TFW?v=1', 'https://a.ch/k/LK.TIFW?v=1', 'https://a.ch/k/LK.WLD?v=1']);
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    return url.endsWith('.wld') || url.includes('/lage/') ? new Response(TFW) : new Response('', { status: 404 });
  };
  assert.ok(await onlineWorldFile({ href: 'https://a.ch/k/lk.tif', fetchImpl }));
  assert.equal(asked.length, 3);
  asked.length = 0;
  await onlineWorldFile({ href: 'https://a.ch/k/lk.tif', assets: { w: { href: 'https://a.ch/lage/lk.tfw' }, x: { href: 'https://a.ch/lage/andere.tfw' } }, fetchImpl });
  assert.deepEqual(asked, ['https://a.ch/lage/lk.tfw']);
});

test('Dateiauswahl: World-File und .prj kommen zu ihrem TIFF; der Import liest sie', async () => {
  const [tif, tfw, prj, lone] = [new File([KARTE], 'LK25.tif'), new File([TFW], 'lk25.tfw'), new File(['PROJCS["CH1903+_LV95",GEOGCS["x"]]'], 'LK25.prj'), new File(['x'], 'fremd.tfw')];
  const { files, companions, orphans } = pairCompanions([tfw, tif, lone, prj]);
  assert.deepEqual([files, orphans, companions.get(tif)], [[tif], [lone], { world: tfw, prj }]);
  const layers = createImportedLayers({ marks: { attach() {}, hideLayer() {}, showLayer() {} } });
  await assert.rejects(layers.importFile(tif), /tfw/);
  const { id } = await layers.importFile(tif, { companions: companions.get(tif) });
  assert.equal(layers.sourceOf(id).epsg, 2056);
  // Projektdatei: ohne das World-File daneben wieder zu öffnen.
  const [saved] = JSON.parse(JSON.stringify(layers.projectEntries()));
  const again = await layers.restoreEntry({ ...saved, file: tif });
  assert.equal(layers.sourceOf(again).cog.originX, 2600000);
});

/** Unkomprimiertes 8-Bit-TIFF, eine Zeile je Streifen. */
function plainTiff(width, height, value) {
  const tags = [[256, 4, [width]], [257, 4, [height]], [258, 3, [8]], [259, 3, [1]], [262, 3, [1]], [273, 4, []], [277, 3, [1]], [278, 4, [1]], [279, 4, Array(height).fill(width)], [33550, 12, [1, 1, 0]], [33922, 12, [0, 0, 0, 2600000, 1200000, 0]]];
  let extra = 8 + 2 + tags.length * 12 + 4;
  const start = extra + height * 8 + 72;
  tags[5][2] = Array.from({ length: height }, (_, y) => start + y * width);
  const out = Buffer.alloc(start + width * height);
  out.write('II*\0', 'latin1');
  out.writeUInt32LE(8, 4);
  out.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, type, list], i) => {
    const size = { 3: 2, 4: 4, 12: 8 }[type];
    const entry = 10 + i * 12;
    out.writeUInt16LE(tag, entry);
    out.writeUInt16LE(type, entry + 2);
    out.writeUInt32LE(list.length, entry + 4);
    const far = size * list.length > 4;
    if (far) out.writeUInt32LE(extra, entry + 8);
    list.forEach((v, k) => out[{ 2: 'writeUInt16LE', 4: 'writeUInt32LE', 8: 'writeDoubleLE' }[size]](v, (far ? extra : entry + 8) + k * size));
    if (far) extra += size * list.length;
  });
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) out[start + y * width + x] = value(x, y);
  return out;
}

test('Ohne Übersichten: gröbere Stufen aus jeder n-ten Zeile, nur für die Anzeige', async () => {
  const value = (x, y) => (x * 7 + y * 13) % 251;
  const log = [];
  const fetchImpl = serve(plainTiff(3000, 400, value), log);
  const cog = await openCog('x.tif', { fetchImpl });
  assert.deepEqual(cog.levels.map(({ width, height, decimated }) => [width, height, decimated]), [[3000, 400, false], [1500, 200, true], [750, 100, true]]);
  assert.equal(storedLevels(cog).length, 1, 'Werkzeuge rechnen mit den echten Zellen');
  log.length = 0;
  const tile = await readBandTile(cog, 2, 1, 0, 0, { fetchImpl });
  assert.equal(tile[5 * 512 + 20], value((512 + 20) * 4 + 2, 5 * 4 + 2));
  await readBandTile(cog, 2, 0, 0, 0, { fetchImpl });
  assert.ok(log.length <= 2, `die Kachelzeile bleibt gemerkt (${log.length} Abrufe)`);
  const none = await openCog('x.tif', { fetchImpl, overviewBytes: 0 });
  assert.equal(none.levels.length, 1);
});

test('PackBits: Läufe, Folgen und das leere Zeichen', () => {
  assert.deepEqual([...decodePackBits(Uint8Array.from([0xfe, 0xaa, 0x02, 0x80, 0x00, 0x2a, 0x80, 0xfd, 0xaa]), 10)], [0xaa, 0xaa, 0xaa, 0x80, 0, 0x2a, 0xaa, 0xaa, 0xaa, 0xaa]);
});
