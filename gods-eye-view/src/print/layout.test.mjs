import assert from 'node:assert/strict';
import test from 'node:test';
import {
  autoScale,
  formatDegMin,
  formatLength,
  formatScale,
  gridStep,
  pageLayout,
  scaleBar,
} from './layoutModel.js';
import { layoutHtml } from './layoutHtml.js';

test('Seitenaufteilung A4/A3, quer und hoch: Kartenfeld innerhalb der Seite', () => {
  for (const paper of ['A4', 'A3'])
    for (const orientation of ['landscape', 'portrait']) {
      const page = pageLayout(paper, orientation);
      const { frame } = page;
      assert.ok(frame.width > 100 && frame.height > 100, `${paper} ${orientation}`);
      assert.ok(frame.x + frame.width + page.coord <= page.width - 10 + 1e-9);
      assert.ok(frame.y + frame.height + page.coord <= page.height - 10 + 1e-9);
      assert.ok(page.side.x + page.side.width <= page.width - 10 + 1e-9);
    }
  assert.deepEqual([pageLayout('A4', 'landscape').width, pageLayout('A4', 'landscape').height], [297, 210]);
  assert.deepEqual([pageLayout('A3', 'portrait').width, pageLayout('A3', 'portrait').height], [297, 420]);
});

test('Massstab: nächster Landeskarten-Massstab, Gitter, Balken', () => {
  // 4.8 km auf 193 mm = 1:24'870 → 1:25'000
  assert.equal(autoScale(4800, 193), 25000);
  assert.equal(autoScale(100000, 193), 500000);
  assert.equal(formatScale(25000), "1:25'000");
  assert.equal(gridStep(4800), 1000);
  assert.equal(gridStep(48000), 10000);
  const bar = scaleBar(25000, 40);
  assert.equal(bar.lengthM, 1000);
  assert.equal(bar.mm, 40);
  assert.equal(formatLength(2500), '2.5 km');
  assert.equal(formatDegMin(7.5, 'E', 'W'), "7°30′ E");
  assert.equal(formatDegMin(-0.25, 'N', 'S'), "0°15′ S");
});

test('Layout-Seite: @page-Grösse, Netz, Titel und Texte maskiert', () => {
  const html = layoutHtml({
    layout: pageLayout('A4', 'landscape'),
    image: 'data:image/jpeg;base64,AAAA',
    grid: { lines: [{ axis: 'x', points: [[0.5, 0], [0.5, 1]] }], labels: [{ side: 'top', pos: 0.5, text: "2'600'000" }], note: 'Netz' },
    scale: 25000,
    bar: scaleBar(25000, 40),
    north: { angle: -0.5, note: 'Nord' },
    legend: [{ name: 'SWISSIMAGE <b>', swatches: [] }],
    sources: ['swisstopo'],
    title: 'Bern & Umgebung',
    subtitle: "Massstab 1:25'000",
    date: '12.11.2026',
    crs: 'LV95',
    text: { scale: 'Massstab', legend: 'Legende', date: 'Datum', crs: 'Koordinaten', sources: 'Quellen' },
  });
  assert.match(html, /@page \{ size: 297mm 210mm; margin: 0; \}/);
  assert.match(html, /2&#39;600&#39;000/);
  assert.match(html, /Bern &amp; Umgebung/);
  assert.match(html, /SWISSIMAGE &lt;b&gt;/);
  assert.match(html, /<polyline points=/);
});
