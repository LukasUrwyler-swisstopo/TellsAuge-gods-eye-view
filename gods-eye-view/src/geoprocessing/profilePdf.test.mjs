import test from 'node:test';
import assert from 'node:assert/strict';
import { approximateWidth, createPdfDocument, winAnsiBytes } from '../export/pdfWriter.js';
import { createProfilePdf, drawMapOverlay, mapExtent, niceScaleLength, overviewLayer, overviewMap, wmsMapUrl } from './profilePdf.js';
import { seriesStatistics } from './profile.js';
import { formatNumber, setLocale } from '../i18n/index.js';

const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');

/** Jeder xref-Eintrag zeigt auf "<n> 0 obj", startxref auf "xref". */
function assertValidStructure(bytes) {
  const text = latin1(bytes);
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)[1]);
  assert.equal(text.slice(startxref, startxref + 4), 'xref');
  const [, first, count] = /xref\n(\d+) (\d+)\n/.exec(text.slice(startxref)).map(Number);
  assert.equal(first, 0);
  const entries = text.slice(startxref).split('\n').slice(2, 2 + count);
  entries.slice(1).forEach((entry, i) => {
    const offset = Number(entry.slice(0, 10));
    assert.equal(text.slice(offset, offset + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`, `object ${i + 1}`);
  });
  return text;
}

test('WinAnsi: Umlaute, Gedankenstrich, Minus und Apostroph', () => {
  assert.deepEqual(winAnsiBytes('Höhe'), [0x48, 0xf6, 0x68, 0x65]);
  assert.deepEqual(winAnsiBytes('–'), [0x96]);
  assert.deepEqual(winAnsiBytes('−5'), [0x2d, 0x35]);
  assert.deepEqual(winAnsiBytes("2'600"), [0x32, 0x27, 0x36, 0x30, 0x30]);
  assert.deepEqual(winAnsiBytes('m²·×'), [0x6d, 0xb2, 0xb7, 0xd7]);
  assert.deepEqual(winAnsiBytes('→'), [0x2d, 0x3e]);
});

test('PDF-Schreiber: gültige Querverweise, Text maskiert, Bilder nur wo benutzt', () => {
  const pdf = createPdfDocument({ title: 'Höhenprofil – Test', measure: approximateWidth });
  const jpeg = pdf.addImage({ bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), width: 2, height: 1, filter: 'DCTDecode' });
  const page = pdf.addPage();
  page.text('Höhe (A) \\ B', 30, 40, { size: 12, bold: true });
  page.text('rechts', 500, 60, { align: 'right' });
  page.line(30, 50, 300, 50, { width: 0.5, color: [200, 0, 0] });
  page.rect(30, 70, 100, 20, { fill: [255, 138, 30] });
  page.image(jpeg, 30, 100, 200, 100);
  const text = assertValidStructure(pdf.toBytes());
  assert.ok(text.includes('(H\\366he \\(A\\) \\\\ B) Tj'), 'parentheses, backslash and ö are escaped');
  assert.ok(text.includes('/BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding'));
  assert.ok(text.includes('/XObject << /Im1 6 0 R >>'));
  assert.ok(text.includes('/Filter /DCTDecode'));
  assert.ok(text.includes('/Title <FEFF'), 'non-ASCII title as UTF-16');
  // y wächst nach unten: (30, 40) liegt 40 pt unter der Oberkante.
  assert.match(text, /BT \/F2 12 Tf 0 0 0 rg 30 555\.28 Td/);
  assert.throws(() => page.image('Im9', 0, 0, 1, 1), /Unknown image/);
});

test('Kartenausschnitt: Seitenverhältnis, Rand und Mindestgrösse', () => {
  const points = [
    { east: 2600000, north: 1200000 },
    { east: 2601000, north: 1200500 },
  ];
  const [e0, n0, e1, n1] = mapExtent(points, 0.75);
  assert.ok(Math.abs((e1 - e0) / (n1 - n0) - 0.75) < 1e-9);
  assert.ok(e0 < 2600000 && e1 > 2601000 && n0 < 1200000 && n1 > 1200500);
  const tiny = mapExtent([{ east: 2600000, north: 1200000 }, { east: 2600010, north: 1200000 }], 1);
  assert.ok(tiny[2] - tiny[0] >= 200);
  assert.equal(niceScaleLength(340), 200);
  assert.equal(niceScaleLength(1300), 1000);
  assert.equal(niceScaleLength(70), 50);
  const url = new URL(wmsMapUrl([2600000, 1199000, 2601000, 1200000], 522.4, 400));
  assert.equal(url.searchParams.get('CRS'), 'EPSG:2056');
  assert.equal(url.searchParams.get('BBOX'), '2600000.00,1199000.00,2601000.00,1200000.00');
  assert.equal(url.searchParams.get('WIDTH'), '522');
  assert.equal(url.searchParams.get('LAYERS'), 'ch.swisstopo.pixelkarte-farbe');
});

test('Übersichtskarte im Register: LK25, Linie in Anzeigepixeln, Massstab', () => {
  const points = [
    { east: 2600000, north: 1200000 },
    { east: 2601000, north: 1200000 },
    { east: 2601000, north: 1200500 },
  ];
  const map = overviewMap(points, { width: 320, height: 240, scale: 2 });
  const url = new URL(map.src);
  assert.equal(url.searchParams.get('LAYERS'), 'ch.swisstopo.pixelkarte-farbe-pk25.noscale');
  assert.equal(url.searchParams.get('CRS'), 'EPSG:2056');
  assert.equal(url.searchParams.get('WIDTH'), '640');
  assert.equal(url.searchParams.get('HEIGHT'), '480');
  // Linie mittig: 1000 m × 500 m + 25 % Rand → 1500 m × 1125 m (4:3),
  // E 2'599'750–2'601'250, N 1'199'687.5–1'200'812.5.
  const bbox = url.searchParams.get('BBOX').split(',').map(Number);
  assert.deepEqual(bbox, [2599750, 1199687.5, 2601250, 1200812.5]);
  const line = map.line.split(' ').map((pair) => pair.split(',').map(Number));
  assert.equal(line.length, 3);
  assert.deepEqual(map.a, line[0]);
  assert.deepEqual(map.b, line[2]);
  assert.deepEqual(line[0], [53.3, 173.3]);
  assert.deepEqual(line[1], [266.7, 173.3]);
  for (const [x, y] of line) assert.ok(x > 0 && x < 320 && y > 0 && y < 240);
  // 1500 m auf 320 px: 30 % = 450 m → Balken 200 m.
  assert.equal(map.scaleBar.label, '200 m');
  assert.equal(map.scaleBar.px, 42.7);
  assert.equal(map.caption, 'National map 1:25,000 © swisstopo');
});

test('Übersichtskarte: LK25 bis unter 5 m je Bildpixel, darüber die Landeskarte nach Massstab', () => {
  assert.equal(overviewLayer([0, 0, 3199, 2400], 640), 'ch.swisstopo.pixelkarte-farbe-pk25.noscale');
  assert.equal(overviewLayer([0, 0, 3200, 2400], 640), 'ch.swisstopo.pixelkarte-farbe');
  // 10 km lange Linie: 15 km breit auf 640 px ≈ 23 m/px → LK50 und kleiner.
  const long = overviewMap([
    { east: 2600000, north: 1200000 },
    { east: 2610000, north: 1200000 },
  ]);
  assert.equal(new URL(long.src).searchParams.get('LAYERS'), 'ch.swisstopo.pixelkarte-farbe');
  assert.equal(long.caption, 'National map © swisstopo (scale by extent)');
  assert.equal(long.scaleBar.label, '2 km');
});

function sampleProfile() {
  const samples = [
    { d: 0, east: 2600000, north: 1200000 },
    { d: 500, east: 2600300, north: 1200400 },
  ];
  return {
    id: 'p1',
    name: 'Bern (Test)',
    points: [
      { east: 2600000, north: 1200000 },
      { east: 2600300, north: 1200400 },
    ],
    samples,
    vertexDistances: [0, 500],
    length: 500,
    created: Date.UTC(2026, 10, 27, 12),
    series: [
      { id: 'terrain', kind: 'terrain', label: 'Terrain swissALTI3D', color: '#6b5636', values: [540, 560], stats: seriesStatistics(samples, [540, 560]) },
    ],
    sourceNote: 'Position CH1903+ / LV95 (EPSG:2056), heights LN02 (EPSG:5728).',
  };
}

const fakeChart = async () => ({ bytes: new Uint8Array([1, 2, 3]), width: 3000, height: 1300 });

test('Profil-PDF mit Karte: Grafik und Kartenbild eingebettet', async () => {
  const calls = [];
  const { bytes, mapError } = await createProfilePdf(sampleProfile(), {
    includeMap: true,
    measure: approximateWidth,
    rasterize: fakeChart,
    renderMap: async (profile, options) => {
      calls.push(options);
      return { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), width: options.widthPx, height: options.heightPx };
    },
  });
  assert.equal(mapError, null);
  assert.equal(calls.length, 1);
  // Kleine Übersichtskarte 180 × 135 pt bei 3 px/pt, Zeichen in pt bemessen.
  assert.deepEqual([calls[0].widthPx, calls[0].heightPx], [540, 405]);
  assert.ok(Math.abs(calls[0].unit - 2.4) < 1e-9, 'unit = 0.8 pt in image pixels');
  const text = assertValidStructure(bytes);
  assert.ok(text.includes('/Filter /FlateDecode'), 'chart is lossless');
  assert.ok(text.includes('/Filter /DCTDecode'), 'map is JPEG');
  assert.ok(text.includes('Bern \\(Test\\)'));
  assert.ok(text.includes('National map 1:25,000 \\251 swisstopo'));
  // Tabelle rechts der Karte: Rand 30 + Karte 180 + Abstand 14 + Farbmarke 20.
  assert.match(text, / 244 [\d.]+ Td \(Terrain swissALTI3D\) Tj/);
});

test('Profil-PDF: ohne Karte beginnt die Tabelle am Rand; lange Linie mit Landeskarte nach Massstab', async () => {
  const without = await createProfilePdf(sampleProfile(), { includeMap: false, measure: approximateWidth, rasterize: fakeChart });
  assert.match(latin1(without.bytes), / 50 [\d.]+ Td \(Terrain swissALTI3D\) Tj/);
  const long = { ...sampleProfile(), points: [{ east: 2600000, north: 1200000 }, { east: 2612000, north: 1203000 }] };
  const { bytes } = await createProfilePdf(long, {
    includeMap: true,
    measure: approximateWidth,
    rasterize: fakeChart,
    renderMap: async (profile, options) => ({ bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), width: options.widthPx, height: options.heightPx }),
  });
  assert.ok(latin1(bytes).includes('National map \\251 swisstopo \\(scale by extent\\)'));
});

test('Profil-PDF ohne Karte; fällt die Karte aus, entsteht das PDF trotzdem', async () => {
  const without = await createProfilePdf(sampleProfile(), { includeMap: false, measure: approximateWidth, rasterize: fakeChart, renderMap: () => assert.fail('no map') });
  const text = assertValidStructure(without.bytes);
  assert.ok(!text.includes('/DCTDecode'));
  const failed = await createProfilePdf(sampleProfile(), {
    includeMap: true,
    measure: approximateWidth,
    rasterize: fakeChart,
    renderMap: async () => {
      throw new Error('WMS 503');
    },
  });
  assert.equal(failed.mapError, 'WMS 503');
  assert.ok(latin1(failed.bytes).includes('Map not available \\(WMS 503\\).'));
});

test('Kartenüberlagerung: Linie in LV95-Pixeln, A/B, Massstab und Nordpfeil', () => {
  const calls = [];
  const ctx = new Proxy(
    { measureText: (text) => ({ width: String(text).length * 5 }) },
    {
      get: (target, key) => target[key] ?? ((...args) => calls.push([key, ...args])),
      set: (target, key, value) => {
        target[key] = value;
        return true;
      },
    },
  );
  const profile = sampleProfile();
  const bbox = [2599900, 1199900, 2600400, 1200500];
  drawMapOverlay(ctx, profile, bbox, 500, 600);
  const moves = calls.filter(([name]) => name === 'moveTo');
  // Punkt A (2600000/1200000) → x = 100 px, y = (1200500 − 1200000) px = 500 px.
  assert.deepEqual(moves[0].slice(1), [100, 500]);
  const texts = calls.filter(([name]) => name === 'fillText').map(([, text]) => text);
  for (const label of ['A', 'B', 'N', '0', '© swisstopo']) assert.ok(texts.includes(label), label);
  assert.ok(texts.includes('100 m'), `scale bar label in ${texts}`);
});

test('Zahlen auf Deutsch nach Schweizer Schreibweise: 2\'600\'445.5', () => {
  setLocale('de');
  try {
    assert.equal(formatNumber(2600445.5), "2'600'445.5");
    assert.equal(formatNumber(1234), "1'234");
  } finally {
    setLocale('en');
  }
});
