import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { blobGeometry, columnsOf, openSqlite, readGeoPackage } from '../import/geopackageReader.js';
import { geometryBlob, writeGeoPackage } from './geopackage.js';

const LV95 = { epsg: 2056, name: 'CH1903+ / LV95', wkt: 'PROJCS["CH1903+ / LV95"]' };
const square = (x, y, size) => ({ type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]] });
/** Mit dem SQLite von Node öffnen. */
function inSqlite(bytes, run) {
  const folder = mkdtempSync(path.join(tmpdir(), 'gpkg-'));
  try {
    const file = path.join(folder, 'a.gpkg');
    writeFileSync(file, bytes);
    const db = new DatabaseSync(file);
    try {
      return run(db);
    } finally {
      db.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test('a written GeoPackage is a valid SQLite file with the required tables', () => {
  // Viele Zeilen (Äste), lange Texte (Überlauf), Umlaute, leere Werte, Zahlen aller Art.
  const features = Array.from({ length: 5000 }, (_, i) => ({ name: `Fläche ${i}`, geometry: square(2600000 + i, 1200000, 10), properties: { nr: i - 100, höhe: i / 8, 'a "b"': i % 7 ? 'x'.repeat(i % 97) : null, lang: i % 500 ? '' : 'ü'.repeat(9000), ok: i % 2 === 0, Name2: 'n' } }));
  const bytes = writeGeoPackage([{ name: 'Änderung 2024', features }], LV95);
  inSqlite(bytes, (db) => {
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map((row) => ({ ...row })), [{ integrity_check: 'ok' }]);
    assert.equal(db.prepare('PRAGMA application_id').get().application_id, 0x47504b47);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 10300);
    const rows = db.prepare('SELECT * FROM "Änderung 2024" ORDER BY fid').all();
    assert.equal(rows.length, 5000);
    assert.equal(rows[4999].name, 'Fläche 4999');
    assert.equal(rows[0].nr, -100);
    assert.equal(rows[13]['höhe'], 13 / 8);
    assert.equal(rows[500].lang.length, 9000);
    assert.equal(rows[8].ok, 1);
    assert.equal(rows[0]['a "b"'], null);
    assert.deepEqual(db.prepare('SELECT srs_id FROM gpkg_spatial_ref_sys ORDER BY srs_id').all().map((row) => row.srs_id), [-1, 0, 2056, 4326]);
    // Der Index der Schlüsselspalte wird benutzt.
    assert.equal(db.prepare('SELECT srs_id FROM gpkg_contents WHERE table_name = ?').get('Änderung 2024').srs_id, 2056);
    // Weiterschreiben geht.
    db.exec('INSERT INTO "Änderung 2024" (name) VALUES (\'neu\')');
    assert.equal(db.prepare('SELECT max(fid) AS n FROM "Änderung 2024"').get().n, 5001);
  });
  const { layers } = readGeoPackage(bytes);
  assert.equal(layers.length, 1);
  assert.equal(layers[0].epsg, 2056);
  const read = layers[0].read((x, y) => [x, y]);
  assert.equal(read.length, 5000);
  assert.deepEqual(read[42].geometry, features[42].geometry);
  assert.equal(read[1000].properties.lang, 'ü'.repeat(9000));
  assert.equal(layers[0].read((x, y) => [x, y], { within: [2600100, 1200000, 2600101, 1200001] }).length, 12);
});

test('points, lines and polygons become tables of their own; multi parts and heights stay', () => {
  const features = [
    { name: 'P', geometry: { type: 'Point', coordinates: [7, 46, 1234.5] }, properties: {} },
    { name: 'L', geometry: { type: 'LineString', coordinates: [[7, 46], [8, 47]] }, properties: { Name: 'eigener' } },
    { name: 'M', geometry: { type: 'MultiLineString', coordinates: [[[7, 46], [8, 47]], [[1, 2], [3, 4]]] }, properties: { fid: 7 } },
    { name: 'A', geometry: square(7, 46, 1), properties: {} },
  ];
  const bytes = writeGeoPackage([{ name: 'alles', features }], { epsg: 4326, name: 'WGS 84' });
  const { layers } = readGeoPackage(bytes);
  assert.deepEqual(layers.map(({ name }) => name), ['alles_punkte', 'alles_linien', 'alles_polygone']);
  assert.deepEqual(layers[0].read((x, y) => [x, y])[0].geometry, features[0].geometry);
  const lines = layers[1].read((x, y) => [x, y]);
  assert.deepEqual(lines.map(({ geometry }) => geometry.type), ['MultiLineString', 'MultiLineString']);
  assert.deepEqual(lines[1].geometry, features[2].geometry);
  assert.equal(lines[0].properties.Name, 'eigener');
  assert.equal(lines[1].properties.fid_2, 7);
  inSqlite(bytes, (db) => assert.deepEqual(db.prepare('SELECT geometry_type_name AS t, z FROM gpkg_geometry_columns').all().map((row) => [row.t, row.z]), [['POINT', 1], ['MULTILINESTRING', 0], ['POLYGON', 0]]));
});

test('files written by SQLite itself are read: small integers, UTF-16, other key columns', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'gpkg-'));
  const file = path.join(folder, 'b.gpkg');
  const db = new DatabaseSync(file);
  db.exec("PRAGMA encoding='UTF-16le'; PRAGMA page_size=1024; CREATE TABLE [Meine Tabelle] ('id' INTEGER, \"Wert, m\" REAL DEFAULT (1+2), txt TEXT, n INTEGER, PRIMARY KEY(id AUTOINCREMENT))");
  const insert = db.prepare('INSERT INTO [Meine Tabelle] VALUES (?,?,?,?)');
  for (let i = 1; i <= 700; i += 1) insert.run(i * 3, i / 3, `Zürich ${'é'.repeat(i)}`, i % 2 ? -(2 ** (i % 50)) : 2 ** (i % 50));
  db.close();
  return import('node:fs').then(({ readFileSync }) => {
    const rows = openSqlite(new Uint8Array(readFileSync(file))).rows('meine tabelle');
    rmSync(folder, { recursive: true, force: true });
    assert.equal(rows.length, 700);
    assert.equal(rows[699].id, 2100);
    assert.equal(rows[10]['Wert, m'], 11 / 3);
    assert.equal(rows[699].txt.length, 707);
    rows.forEach((row, i) => assert.equal(row.n, (i + 1) % 2 ? -(2 ** ((i + 1) % 50)) : 2 ** ((i + 1) % 50)));
  });
});

test('column definitions, empty and foreign geometries', () => {
  assert.deepEqual(columnsOf('CREATE TABLE "a" ("fid" INTEGER PRIMARY KEY, geom BLOB, `x y` DECIMAL(10,2), n INT CHECK (n > 0), UNIQUE (n))').map(({ name, rowid }) => [name, rowid]), [['fid', true], ['geom', false], ['x y', false], ['n', false]]);
  assert.equal(blobGeometry(null), null);
  assert.equal(blobGeometry(new Uint8Array([0x47, 0x50, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0])), null);
  const { blob } = geometryBlob({ type: 'Point', coordinates: [1, 2] }, 4326);
  assert.deepEqual(blobGeometry(blob, (x, y) => [x + 1, y]), { type: 'Point', coordinates: [2, 2] });
  assert.throws(() => readGeoPackage(new Uint8Array(600)), { code: 'not-sqlite' });
});
