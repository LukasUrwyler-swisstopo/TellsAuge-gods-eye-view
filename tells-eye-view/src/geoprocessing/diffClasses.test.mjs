import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptedScheme, defaultSymbology, diffScheme, parseBreaks, schemeColor, schemeStrip } from './diffClasses.js';

test('Farbstufen der Statistik folgen der Verteilung: um −20 m fein abgestuft', () => {
  // Wie Plaine Morte: Gletscher um −22 ± 5 m, daneben fast keine Änderung.
  const values = Float32Array.from({ length: 20_000 }, (_, i) => (i % 3 === 0 ? ((i % 7) - 3) / 10 : -22 + 5 * Math.sin(i) + 2 * Math.cos(i * 1.7)));
  const scheme = adaptedScheme(values);
  const inside = scheme.edges.filter((edge) => edge <= -15 && edge >= -30);
  assert.ok(inside.length >= 5, `Grenzen zwischen −15 und −30 m: ${scheme.edges}`);
  assert.equal(schemeColor(scheme, 0.3), null, 'kleine Änderungen bleiben durchsichtig');
  assert.notDeepEqual(schemeColor(scheme, -17), schemeColor(scheme, -24));
  const { cells, breaks } = schemeStrip(scheme);
  assert.equal(cells.length, breaks.length + 1);
  assert.equal(scheme.colors.length, scheme.edges.length + 1);
  // Nur Dezimeter: der durchsichtige Bereich ist kleiner als 1 m.
  assert.ok(adaptedScheme(Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i) / 2)).edges.some((edge) => Math.abs(edge) < 0.2));
});

test('Eigene Stufen, Anzahl und Farben des Layers', () => {
  assert.deepEqual(parseBreaks('-20, -10, -1, 1, 10'), [-20, -10, -1, 1, 10]);
  assert.deepEqual(parseBreaks('−2.5; −1; 1; 2.5'), [-2.5, -1, 1, 2.5]);
  assert.equal(parseBreaks('abc'), null);
  const custom = diffScheme({ ...defaultSymbology(), method: 'custom', custom: '-20 -10 -1 1', colors: { 0: '#010203' } });
  assert.deepEqual(custom.edges, [-20, -10, -1, 1]);
  assert.deepEqual(schemeColor(custom, -30), [1, 2, 3]);
  assert.deepEqual(schemeColor(custom, -20), [1, 2, 3], 'Grenzwert gehört zur grösseren Änderung');
  assert.equal(schemeColor(custom, 0), null);
  const values = Float32Array.from({ length: 1000 }, (_, i) => (i - 500) / 10);
  const equal = diffScheme({ ...defaultSymbology(), method: 'equal', count: 4 }, values);
  assert.equal(equal.edges.length, 8);
  // Ohne durchsichtigen Bereich: eine Grenze bei 0, alles farbig.
  const full = diffScheme({ ...defaultSymbology(), method: 'equal', count: 3, threshold: 0 }, values);
  assert.equal(full.edges.filter((edge) => edge === 0).length, 1);
  assert.ok(full.colors.every(Boolean));
  assert.equal(full.colors.length, full.edges.length + 1);
});
