// Visualize Statistics: Klassen, Boxplot, Gruppen, Regression, SVG und CSV.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boxStats, buildChart, chartCsv, chartSvg, histogramBins, regression } from './charts.js';

const rows = [
  { id: 'a', name: 'A <b>', H: 10, W: 1, Typ: 'Wald' },
  { id: 'b', name: 'B', H: 20, W: 3, Typ: 'Wald' },
  { id: 'c', name: 'C', H: 30, W: 5, Typ: '<See>' },
  { id: 'd', name: 'D', H: null, W: 7, Typ: '' },
];
const H = { name: 'H', label: 'H', numeric: true };
const W = { name: 'W', label: 'W', numeric: true };
const Typ = { name: 'Typ', label: 'Typ', numeric: false };
const chart = (options) => buildChart({ rows, group: null, valueOf: (row, field) => row[field.name], textOf: String, ...options });

test('Histogramm: runde Klassen, alle Werte gezählt, leere nicht', () => {
  assert.deepEqual(histogramBins([5, 5]), { step: 1, from: 4.5, counts: 1 });
  const { step, from, counts } = histogramBins([0, 100]);
  assert.ok([10, 20].includes(step) && from === 0 && counts * step >= 100);
  const [panel] = chart({ fields: [H] }).panels;
  assert.equal(panel.kind, 'histogram');
  assert.deepEqual(panel.bins.flatMap((bin) => bin.ids), ['a', 'b', 'c']);
  // Kommazahlen: Grenzwerte fallen nicht wegen Rundung in die falsche Klasse.
  const decimals = [0.1, 0.2, 0.3, 0.7, 0.8];
  const made = buildChart({ rows: decimals.map((v, i) => ({ id: i, v })), fields: [{ name: 'v', label: 'v', numeric: true }], valueOf: (r) => r.v, textOf: String }).panels[0];
  for (const bin of made.bins) for (const id of bin.ids) assert.ok(decimals[id] >= bin.from - 1e-9 && decimals[id] <= bin.to + 1e-9);
});

test('Balken: Kennzahl je Gruppe, Textfelder als Anzahl, Rest zusammengefasst', () => {
  const grouped = chart({ fields: [H], group: Typ, stat: 'sum' });
  assert.equal(grouped.type, 'bar');
  assert.deepEqual(grouped.panels[0].bars.map((bar) => [bar.label, bar.value]), [['Wald', 30], ['<See>', 30]]);
  assert.deepEqual(chart({ fields: [Typ] }).panels[0].bars[0], { label: 'Wald', rest: undefined, value: 2, ids: ['a', 'b'] });
  const many = Array.from({ length: 50 }, (_, i) => ({ id: i, Typ: `T${i}` }));
  const { bars } = buildChart({ rows: many, fields: [Typ], valueOf: (r) => r.Typ, textOf: String }).panels[0];
  assert.equal(bars.length, 20);
  assert.equal(bars.at(-1).value, 31);
});

test('Boxplot und Regression', () => {
  const stats = boxStats([1, 2, 3, 4, 100].map((value, id) => ({ id, value })));
  assert.equal(stats.median, 3);
  assert.equal(stats.high, 4);
  assert.deepEqual(stats.outliers.map((entry) => entry.value), [100]);
  const fit = regression([{ x: 0, y: 1 }, { x: 1, y: 3 }, { x: 2, y: 5 }]);
  assert.deepEqual([fit.a, fit.b, fit.r2], [1, 2, 1]);
  assert.equal(regression([{ x: 1, y: 1 }, { x: 1, y: 2 }, { x: 1, y: 3 }]), null);
  assert.equal(chart({ fields: [H, W], type: 'scatter' }).panels[0].points.length, 3);
  assert.ok(chart({ fields: [H], type: 'scatter' }).message);
  assert.ok(chart({ fields: [Typ], type: 'box' }).message);
});

test('SVG: maskiert, ohne NaN, je Form ein Hinweis; CSV mit Semikolon', () => {
  for (const options of [{ fields: [H, W] }, { fields: [H, W, Typ], group: Typ }, { fields: [H], group: Typ, type: 'box' }, { fields: [H, W], type: 'scatter' }]) {
    const made = chart(options);
    const { svg, marks } = chartSvg(made);
    assert.ok(!/NaN|undefined|Infinity/.test(svg), options.type);
    assert.ok(!svg.includes('<See>') && !svg.includes('<b>'));
    assert.equal((svg.match(/data-mark=/g) || []).length, marks.length);
  }
  const csv = chartCsv(chart({ fields: [H, W], type: 'scatter' }));
  assert.match(csv, /A <b>;10;1/);
});
