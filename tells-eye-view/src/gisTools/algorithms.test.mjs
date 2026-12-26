// Algorithmen der RustGIS-Werkzeuge: Höhenlinien, Zonenstatistik, Trend.
import test from 'node:test';
import assert from 'node:assert/strict';
import { contourLevels, contourLines, contoursToGeoJson, valueRange } from './contours.js';
import { mannKendall, normalCdf, pointInRing, ringArea, senSlope, zonalStatistics } from './zonal.js';

/** Ein Kegel: Höhe = 100 − Abstand zur Mitte (m), 1-m-Zellen. */
function cone(size = 41) {
  const values = new Float32Array(size * size);
  const c = (size - 1) / 2;
  for (let row = 0; row < size; row += 1)
    for (let col = 0; col < size; col += 1) values[row * size + col] = 100 - Math.hypot(col - c, row - c);
  return { originX: 2600000, originY: 1200000, width: size, height: size, res: 1, values };
}

test('Höhenlinien eines Kegels: geschlossene Kreise mit dem richtigen Radius', () => {
  const grid = cone();
  const lines = contourLines(grid, 5);
  // 100 − r = Höhe; die Ecken liegen bei 71.7 m: Stufen 75 … 95, die Spitze
  // (genau 100) berührt nur einen Punkt und fehlt.
  const levels = [...new Set(lines.map((line) => line.level))].sort((a, b) => a - b);
  assert.deepEqual(levels, [75, 80, 85, 90, 95]);
  // r = 25 schneidet den Rasterrand: vier offene Bögen.
  const arcs = lines.filter((line) => line.level === 75);
  assert.equal(arcs.length, 4);
  for (const arc of arcs) assert.notDeepEqual(arc.coords[0], arc.coords.at(-1));
  const centre = [grid.originX + 20.5, grid.originY - 20.5];
  for (const line of lines.filter((entry) => entry.level >= 85)) {
    assert.equal(lines.filter((other) => other.level === line.level).length, 1, `one ring at ${line.level}`);
    const [first, last] = [line.coords[0], line.coords.at(-1)];
    assert.ok(Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-9, 'closed ring');
    for (const [e, n] of line.coords) {
      const r = Math.hypot(e - centre[0], n - centre[1]);
      assert.ok(Math.abs(r - (100 - line.level)) < 0.1, `radius ${r} at ${line.level}`);
    }
  }
  assert.equal(lines.find((line) => line.level === 90).index, false);
  assert.equal(contourLines(grid, 5, { indexEvery: 2 }).find((line) => line.level === 90).index, true);
  const geojson = contoursToGeoJson(lines);
  assert.equal(geojson.features.length, lines.length);
  assert.equal(geojson.crs.properties.name, 'urn:ogc:def:crs:EPSG::2056');
});

test('Höhenlinien: Lücken (NaN) unterbrechen die Linie, offene Enden bleiben offen', () => {
  // Rampe nach Osten, mittlere Spalte ohne Daten.
  const width = 10;
  const height = 6;
  const values = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) values[row * width + col] = row === 3 ? Number.NaN : col * 10;
  const lines = contourLines({ originX: 0, originY: 0, width, height, res: 1, values }, 25);
  // Jede Stufe zerfällt in zwei Stücke (oberhalb und unterhalb der Lücke).
  for (const level of [25, 50, 75]) assert.equal(lines.filter((line) => line.level === level).length, 2, `${level}`);
  assert.deepEqual(valueRange(values), [0, 90]);
  assert.deepEqual(contourLevels([0, 90], 25), [25, 50, 75]);
  assert.throws(() => contourLevels([0, 100000], 0.01), /Too many contour levels/);
});

test('Zonenstatistik: Kennzahlen, Fläche und Volumen in einem Polygon', () => {
  // 10 × 10 Zellen à 2 m, Wert = Spalte (0 … 9).
  const width = 10;
  const values = new Float32Array(100);
  for (let i = 0; i < 100; i += 1) values[i] = i % width;
  const grid = { originX: 0, originY: 20, width, height: 10, res: 2, values };
  // Quadrat über den linken 5 Spalten.
  const ring = [[0, 0], [10, 0], [10, 20], [0, 20]];
  const stats = zonalStatistics(grid, ring);
  assert.equal(stats.count, 50);
  assert.equal(stats.area, 200);
  assert.equal(stats.polygonArea, 200);
  assert.equal(stats.min, 0);
  assert.equal(stats.max, 4);
  assert.equal(stats.mean, 2);
  assert.equal(stats.median, 2);
  // Über dem tiefsten Wert: je Zeile (1+2+3+4) · 4 m² = 40 m³, 10 Zeilen.
  assert.equal(stats.volume, 400);
  const diff = zonalStatistics({ ...grid, values: values.map((v) => v - 2) }, ring, { difference: true });
  assert.equal(diff.gain, 10 * (1 + 2) * 4);
  assert.equal(diff.loss, -10 * (2 + 1) * 4);
  assert.equal(diff.net, 0);
  assert.equal(zonalStatistics(grid, [[100, 100], [110, 100], [110, 110]]).count, 0);
  assert.ok(pointInRing(5, 5, ring) && !pointInRing(15, 5, ring));
  assert.equal(ringArea([[0, 0], [4, 0], [4, 3]]), 6);
});

test('Trend: Sen-Steigung und Mann-Kendall', () => {
  // Gletscher: −1.5 m je Jahr mit einem Ausreisser.
  const years = [2010, 2012, 2014, 2016, 2018, 2020, 2022];
  const heights = years.map((year) => 3000 - 1.5 * (year - 2010));
  heights[3] += 20;
  assert.equal(senSlope(years.map((year, i) => [year, heights[i]])), -1.5);
  const test = mannKendall(heights);
  assert.ok(test.s < 0 && test.p < 0.05, `p ${test.p}`);
  assert.equal(mannKendall([1, 2]), null);
  assert.ok(Math.abs(normalCdf(1.96) - 0.975) < 1e-3);
  assert.equal(senSlope([[1, 5]]), null);
});
