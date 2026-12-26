import { formatLength, formatScale } from './layoutModel.js';

/**
 * @file Das druckbare Kartenlayout als eigenständige HTML-Seite (für ein
 * iframe): Kartenbild, Koordinatennetz mit Randbeschriftung, Titel, Legende,
 * Massstab, Nordpfeil, Datum und Quellen. Grafik als SVG in Millimetern,
 * Seitengrösse über `@page`, damit "Drucken → Als PDF speichern" genau A4
 * bzw. A3 ergibt.
 * @module print/layoutHtml
 */

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );

const mm = (value) => Number(value).toFixed(2);

/** Gitterlinien (Bruchteile 0..1 des Kartenfelds) als SVG-Polylinien. */
function gridSvg(grid, frame) {
  const toPoints = (points) =>
    points.map(([fx, fy]) => `${mm(frame.x + fx * frame.width)},${mm(frame.y + fy * frame.height)}`).join(' ');
  const lines = grid.lines.map((line) => toPoints(line.points));
  return `
    <g clip-path="url(#frame-clip)" fill="none" stroke-linejoin="round">
      ${lines.map((points) => `<polyline points="${points}" stroke="#000" stroke-opacity="0.35" stroke-width="0.5"/>`).join('')}
      ${lines.map((points) => `<polyline points="${points}" stroke="#fff" stroke-opacity="0.9" stroke-width="0.22"/>`).join('')}
    </g>`;
}

/** Randbeschriftung des Netzes. */
function gridLabels(grid, frame, coord) {
  const out = [];
  for (const label of grid.labels) {
    if (label.pos < 0.02 || label.pos > 0.98) continue;
    const text = escapeHtml(label.text);
    if (label.side === 'top' || label.side === 'bottom') {
      const x = frame.x + label.pos * frame.width;
      const y = label.side === 'top' ? frame.y - coord * 0.32 : frame.y + frame.height + coord * 0.62;
      out.push(`<text x="${mm(x)}" y="${mm(y)}" text-anchor="middle">${text}</text>`);
      const tick = label.side === 'top' ? [frame.y - 1.6, frame.y] : [frame.y + frame.height, frame.y + frame.height + 1.6];
      out.push(`<line x1="${mm(x)}" x2="${mm(x)}" y1="${mm(tick[0])}" y2="${mm(tick[1])}" stroke="#000" stroke-width="0.2"/>`);
    } else {
      const y = frame.y + label.pos * frame.height;
      const x = label.side === 'left' ? frame.x - coord * 0.32 : frame.x + frame.width + coord * 0.32;
      const rotate = label.side === 'left' ? -90 : 90;
      out.push(`<text transform="translate(${mm(x)} ${mm(y)}) rotate(${rotate})" text-anchor="middle">${text}</text>`);
      const tick = label.side === 'left' ? [frame.x - 1.6, frame.x] : [frame.x + frame.width, frame.x + frame.width + 1.6];
      out.push(`<line x1="${mm(tick[0])}" x2="${mm(tick[1])}" y1="${mm(y)}" y2="${mm(y)}" stroke="#000" stroke-width="0.2"/>`);
    }
  }
  return `<g font-size="2.3" fill="#111">${out.join('')}</g>`;
}

/** Nordpfeil (geografisch Nord) an (x, y), um `angle` Grad gedreht. */
function northArrow(x, y, angle) {
  return `
    <g transform="translate(${mm(x)} ${mm(y)}) rotate(${Number(angle).toFixed(2)})">
      <polygon points="0,-7 2.6,3.5 0,1.6" fill="#111"/>
      <polygon points="0,-7 -2.6,3.5 0,1.6" fill="#fff" stroke="#111" stroke-width="0.25"/>
      <text x="0" y="-8.4" font-size="3.2" font-weight="700" text-anchor="middle" fill="#111">N</text>
    </g>`;
}

/** Massstabsbalken ab (x, y). */
function scaleBarSvg(x, y, bar) {
  const segment = bar.mm / bar.segments;
  const cells = [];
  for (let i = 0; i < bar.segments; i += 1)
    cells.push(`<rect x="${mm(x + i * segment)}" y="${mm(y)}" width="${mm(segment)}" height="1.6" fill="${i % 2 ? '#fff' : '#111'}" stroke="#111" stroke-width="0.2"/>`);
  const half = bar.lengthM / 2;
  return `
    <g font-size="2.3" fill="#111">
      ${cells.join('')}
      <text x="${mm(x)}" y="${mm(y + 4.6)}" text-anchor="middle">0</text>
      <text x="${mm(x + bar.mm / 2)}" y="${mm(y + 4.6)}" text-anchor="middle">${escapeHtml(formatLength(half))}</text>
      <text x="${mm(x + bar.mm)}" y="${mm(y + 4.6)}" text-anchor="middle">${escapeHtml(formatLength(bar.lengthM))}</text>
    </g>`;
}

/**
 * Die ganze Seite.
 * @param {object} input
 * @param {object} input.layout `pageLayout()`.
 * @param {string} input.image Kartenbild (data-URL).
 * @param {{lines: object[], labels: object[], note: string}} input.grid
 * @param {number} input.scale Massstabszahl.
 * @param {object} input.bar `scaleBar()`.
 * @param {{angle: number, note: string}} input.north
 * @param {{name: string, swatches: {color: string, text: string}[]}[]} input.legend
 * @param {string[]} input.sources
 * @param {Record<string, string>} input.text Übersetzte Beschriftungen.
 */
export function layoutHtml({ layout, image, grid, scale, bar, north, legend, sources, title, subtitle, date, crs, text }) {
  const { width, height, frame, side, coord } = layout;
  const landscape = layout.orientation === 'landscape';
  // Randbereich: Legende, darunter (quer) bzw. daneben (hoch) Massstab,
  // Nordpfeil, Datum und Quellen.
  const legendBox = landscape
    ? { x: side.x, y: side.y, width: side.width, height: side.height - 74 }
    : { x: side.x, y: side.y, width: side.width * 0.52, height: side.height };
  const infoBox = landscape
    ? { x: side.x, y: side.y + side.height - 74, width: side.width, height: 74 }
    : { x: side.x + side.width * 0.55, y: side.y, width: side.width * 0.45, height: side.height };
  const arrow = { x: infoBox.x + 6, y: infoBox.y + 11 };
  const barStart = { x: infoBox.x + 16 + 2, y: infoBox.y + 9 };
  const textTop = infoBox.y + 19;

  const legendItems = legend
    .map(
      (entry) => `
        <div class="legend-item">
          <div class="legend-name">${escapeHtml(entry.name)}</div>
          ${entry.swatches.length ? `<div class="legend-swatches">${entry.swatches.map((swatch) => `<span><i style="background:${escapeHtml(swatch.color)}"></i>${escapeHtml(swatch.text)}</span>`).join('')}</div>` : ''}
        </div>`,
    )
    .join('');

  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
  @page { size: ${width}mm ${height}mm; margin: 0; }
  html, body { margin: 0; padding: 0; }
  body { background: #5f6368; }
  .page { position: relative; width: ${width}mm; height: ${height}mm; background: #fff; color: #111;
    font-family: "Segoe UI", Arial, sans-serif; overflow: hidden; margin: 0 auto; }
  .page > svg { position: absolute; inset: 0; }
  .box { position: absolute; box-sizing: border-box; overflow: hidden; }
  .title { font-size: 6mm; font-weight: 600; line-height: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .subtitle { font-size: 2.8mm; color: #333; text-align: right; white-space: nowrap; }
  h3 { margin: 0 0 1.5mm; font-size: 3mm; text-transform: uppercase; letter-spacing: .03em; }
  .legend-item { margin: 0 0 1.6mm; font-size: 2.6mm; line-height: 1.25; break-inside: avoid; }
  .legend-name { font-weight: 600; }
  .legend-swatches { display: flex; flex-wrap: wrap; gap: .6mm 2mm; margin-top: .6mm; font-size: 2.3mm; }
  .legend-swatches i { display: inline-block; width: 2.6mm; height: 2.6mm; margin-right: .8mm; vertical-align: -.4mm; border: .1mm solid #555; }
  .info { font-size: 2.3mm; line-height: 1.3; }
  .info p { margin: 0 0 1mm; }
  @media screen {
    body { padding: 16px 0; }
    .page { box-shadow: 0 2px 14px rgba(0,0,0,.45); zoom: var(--fit, 1); }
  }
  @media print { body { background: #fff; } }
</style>
</head>
<body>
<div class="page">
  <svg viewBox="0 0 ${width} ${height}" width="${width}mm" height="${height}mm" xmlns="http://www.w3.org/2000/svg">
    <defs><clipPath id="frame-clip"><rect x="${mm(frame.x)}" y="${mm(frame.y)}" width="${mm(frame.width)}" height="${mm(frame.height)}"/></clipPath></defs>
    <image href="${image}" x="${mm(frame.x)}" y="${mm(frame.y)}" width="${mm(frame.width)}" height="${mm(frame.height)}" preserveAspectRatio="none"/>
    ${gridSvg(grid, frame)}
    <rect x="${mm(frame.x)}" y="${mm(frame.y)}" width="${mm(frame.width)}" height="${mm(frame.height)}" fill="none" stroke="#111" stroke-width="0.35"/>
    <rect x="${mm(frame.x - coord)}" y="${mm(frame.y - coord)}" width="${mm(frame.width + 2 * coord)}" height="${mm(frame.height + 2 * coord)}" fill="none" stroke="#111" stroke-width="0.15"/>
    ${gridLabels(grid, frame, coord)}
    ${northArrow(arrow.x, arrow.y, north.angle)}
    ${scaleBarSvg(barStart.x, barStart.y, bar)}
    <text x="${mm(barStart.x)}" y="${mm(barStart.y - 1.8)}" font-size="2.6" font-weight="600" fill="#111">${escapeHtml(text.scale)} ${escapeHtml(formatScale(scale))}</text>
  </svg>
  <div class="box" style="left:${mm(layout.title.x)}mm;top:${mm(layout.title.y)}mm;width:${mm(layout.title.width * 0.62)}mm;height:${mm(layout.title.height)}mm;display:flex;align-items:center">
    <div class="title">${escapeHtml(title)}</div>
  </div>
  <div class="box" style="left:${mm(layout.title.x + layout.title.width * 0.62)}mm;top:${mm(layout.title.y)}mm;width:${mm(layout.title.width * 0.38)}mm;height:${mm(layout.title.height)}mm;display:flex;align-items:center;justify-content:flex-end">
    <div class="subtitle">${escapeHtml(subtitle)}</div>
  </div>
  <div class="box" style="left:${mm(legendBox.x)}mm;top:${mm(legendBox.y)}mm;width:${mm(legendBox.width)}mm;height:${mm(legendBox.height)}mm">
    <h3>${escapeHtml(text.legend)}</h3>
    ${legendItems}
    <div class="legend-item"><div class="legend-name">${escapeHtml(grid.note)}</div></div>
  </div>
  <div class="box info" style="left:${mm(infoBox.x)}mm;top:${mm(textTop)}mm;width:${mm(infoBox.width)}mm;height:${mm(infoBox.y + infoBox.height - textTop)}mm">
    <p>${escapeHtml(north.note)}</p>
    <p><strong>${escapeHtml(text.date)}:</strong> ${escapeHtml(date)}</p>
    <p><strong>${escapeHtml(text.crs)}:</strong> ${escapeHtml(crs)}</p>
    <p><strong>${escapeHtml(text.sources)}:</strong> ${sources.map(escapeHtml).join(' · ')}</p>
  </div>
</div>
</body>
</html>`;
}
