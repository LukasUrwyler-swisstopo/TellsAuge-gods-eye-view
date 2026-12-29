import { t } from '../i18n/index.js';
import { createPdfDocument } from '../export/pdfWriter.js';

/**
 * @file Grundgerüst der Berichte als PDF (A4 hoch, fortlaufend gesetzt):
 * Zonenstatistik (zonalReport.js) und Hochwassersimulation
 * (simulation/floodReport.js). Was nicht mehr ganz auf die Seite passt
 * (Tabelle, Abbildung), beginnt auf der nächsten.
 * @module gisTools/reportPdf
 */

export const INK = [24, 30, 38];
export const DIM = [96, 104, 116];
export const RULE = [150, 156, 166];
export const MARGIN = 45;

/**
 * Leeres Dokument mit Titel und Datum.
 * @param {{title: string, meta: string}} report
 * @returns {{pdf, flow: {page, y, W, bottom}, need: Function, paragraph: Function, heading: Function, finish: Function}}
 */
export function startReport(report) {
  const pdf = createPdfDocument({ title: report.title, subject: report.meta });
  const pages = [];
  const flow = { page: null, y: 0, W: 0, bottom: 0 };
  const next = () => {
    flow.page = pdf.addPage({ width: 595.28, height: 841.89 });
    pages.push(flow.page);
    flow.W = flow.page.width - 2 * MARGIN;
    flow.bottom = flow.page.height - MARGIN - 16;
    flow.y = MARGIN;
  };
  /** Platz für `height` pt; sonst eine neue Seite. */
  const need = (height) => {
    if (flow.y + height > flow.bottom) next();
  };
  const paragraph = (value, { size = 9.5, color = INK, bold = false, gap = 6 } = {}) => {
    for (const line of flow.page.wrap(value, flow.W, { size, bold })) {
      need(size * 1.35);
      flow.y += size * 1.35;
      flow.page.text(line, MARGIN, flow.y, { size, color, bold });
    }
    flow.y += gap;
  };
  const heading = (value) => {
    need(60);
    flow.y += 8;
    paragraph(value, { size: 11.5, bold: true, gap: 3 });
  };
  /** Fusszeilen mit Seitenzahlen; die fertige Datei. */
  const finish = () => {
    pages.forEach((page, i) => {
      page.line(MARGIN, page.height - MARGIN - 6, page.width - MARGIN, page.height - MARGIN - 6, { color: RULE, width: 0.4 });
      page.text(report.title, MARGIN, page.height - MARGIN + 6, { size: 7.5, color: DIM });
      page.text(t('Page {n} of {total}', { n: i + 1, total: pages.length }), page.width - MARGIN, page.height - MARGIN + 6, { size: 7.5, color: DIM, align: 'right' });
    });
    return pdf.toBytes();
  };
  next();
  paragraph(report.title, { size: 16, bold: true, gap: 2 });
  paragraph(report.meta, { size: 8.5, color: DIM, gap: 4 });
  return { pdf, flow, need, paragraph, heading, finish };
}

const rgbOf = (css) => /(\d+), (\d+), (\d+)/.exec(css)?.slice(1).map(Number) ?? [255, 255, 255];

/**
 * Tabelle mit waagrechten Linien (oben, unter dem Kopf, unten), Beschriftung
 * darüber. `before` schreibt eine Überschrift, die bei der Tabelle bleibt.
 */
export function pdfTable(flow, need, caption, columns, groups, head = null, before = null) {
  const size = 8.5;
  const lineH = 11;
  const widths = columns.map((column) => column.width * flow.W);
  const cellLines = (cells, bold) => cells.map((cell, i) => flow.page.wrap(cell, widths[i] - 8, { size, bold }));
  const heightOf = (cells, bold) => Math.max(...cellLines(cells, bold).map((lines) => lines.length)) * lineH + 3;
  const put = (cells, { bold = false, color = null } = {}) => {
    const lines = cellLines(cells, bold);
    let left = MARGIN;
    lines.forEach((list, i) => {
      const inset = i === 0 && color ? 16 : 2;
      if (i === 0 && color) flow.page.rect(left + 2, flow.y + 3.5, 10, 7, { fill: rgbOf(color), stroke: RULE, width: 0.3 });
      list.forEach((line, k) => {
        const right = columns[i].align === 'right';
        flow.page.text(line, right ? left + widths[i] - 2 : left + inset, flow.y + 10 + k * lineH, { size, bold, color: INK, align: right ? 'right' : 'left' });
      });
      left += widths[i];
    });
    flow.y += heightOf(cells, bold);
  };
  const rule = (width = 0.8) => flow.page.line(MARGIN, flow.y, MARGIN + flow.W, flow.y, { color: INK, width });
  // Ganze Tabelle zusammenhalten, wenn sie auf eine Seite passt.
  const total = 30 + groups.reduce((sum, group) => sum + (group.title ? 14 : 0) + group.rows.reduce((s, row) => s + heightOf(row.cells, row.bold), 0), 0) + (head ? 14 : 0);
  need(Math.min(total + (before ? 30 : 0), flow.bottom - MARGIN));
  before?.();
  flow.y += 13;
  flow.page.text(caption, MARGIN, flow.y, { size: 8.5, bold: true, color: INK });
  flow.y += 5;
  rule();
  if (head) {
    put(head, { bold: true });
    rule(0.4);
  }
  groups.forEach((group, i) => {
    if (group.title) {
      if (i) flow.page.line(MARGIN, flow.y, MARGIN + flow.W, flow.y, { color: RULE, width: 0.3 });
      need(28);
      put([group.title, ...columns.slice(1).map(() => '')], { bold: true });
    }
    for (const row of group.rows) {
      need(heightOf(row.cells, row.bold));
      put(row.cells, row);
    }
  });
  rule();
  flow.y += 8;
}

/** Senk- oder waagrechte Linie, auf Wunsch gestrichelt. */
export function markLine(page, x1, y1, x2, y2, dash) {
  if (!dash) return page.line(x1, y1, x2, y2, { color: INK, width: 1 });
  const length = Math.hypot(x2 - x1, y2 - y1);
  for (let d = 0; d < length; d += 6) {
    const e = Math.min(length, d + 3.5);
    page.line(x1 + ((x2 - x1) * d) / length, y1 + ((y2 - y1) * d) / length, x1 + ((x2 - x1) * e) / length, y1 + ((y2 - y1) * e) / length, { color: INK, width: 1 });
  }
}
