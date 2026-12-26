import { ticks } from '../export/svgTools.js';
import { formatNumber, msg, t } from '../i18n/index.js';
import { isEmpty, numberStats } from './attributes.js';

/**
 * @file Attributtabelle ▸ Visualize Statistics: Diagramme der gewählten Felder
 * als SVG (ohne Bibliothek). Je Feld ein eigenes Teildiagramm mit eigener
 * Achse, weil Felder verschiedene Einheiten haben; nie zwei Achsen in einem.
 * `buildChart` rechnet, `chartSvg` zeichnet; Texte aus Daten sind maskiert.
 * @module features/charts
 */

export const CHART_TYPES = Object.freeze({
  auto: msg('Automatic'),
  histogram: msg('Histogram (distribution)'),
  bar: msg('Bars'),
  box: msg('Box plot (spread)'),
  scatter: msg('Scatter plot (relationship)'),
});
export const CHART_STATS = Object.freeze({ mean: msg('Mean'), sum: msg('Sum'), median: msg('Median'), min: msg('Minimum'), max: msg('Maximum'), count: msg('Count') });

const MAX_BARS = 20;
const MAX_BOXES = 12;
/** Mehr Punkte: gleichmässig ausgedünnt (steht im Untertitel). */
const MAX_POINTS = 20_000;
const MAX_PAIRS = 6;
// Farben und Tinte nach dem geprüften dunklen Diagramm-Schema.
const INK = '#efefef';
const INK_2 = '#a8a8a8';
const GRID = '#303030';
const AXIS = '#575757';
const BLUE = '#338ced';
const SURFACE = '#1e1e1e';

const esc = (text) => String(text ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const short = (text, chars) => (text.length > chars ? `${text.slice(0, Math.max(1, chars - 1))}…` : text);
const num = (value) => formatNumber(value, { maximumFractionDigits: Math.abs(value) >= 1000 ? 1 : Math.abs(value) >= 1 ? 2 : 4 });

/** Welche Darstellung zu den Feldern passt. */
export function chartTypeFor({ type, fields, group }) {
  const numeric = fields.filter((field) => field.numeric).length;
  if (type && type !== 'auto') return type;
  if (!numeric || group) return 'bar';
  return 'histogram';
}

/** Runde Klassenbreite (1, 2, 5 × 10ⁿ), 8 bis 25 Klassen. */
export function histogramBins(values) {
  const min = values.reduce((a, b) => Math.min(a, b), Infinity);
  const max = values.reduce((a, b) => Math.max(a, b), -Infinity);
  if (min === max) return { step: 1, from: min - 0.5, counts: 1 };
  const target = Math.min(20, Math.max(8, Math.ceil(Math.log2(values.length) + 1)));
  const raw = (max - min) / target;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((f) => f * power).find((value) => value >= raw * 0.999);
  const from = Math.floor(min / step + 1e-9) * step;
  return { step, from, counts: Math.max(1, Math.floor((max - from) / step + 1e-9) + 1) };
}

/** Kennzahlen eines Boxplots: Antennen bis 1.5 × Quartilsabstand, der Rest sind Ausreisser. */
export function boxStats(entries) {
  const stats = numberStats(entries.map((entry) => entry.value));
  if (!stats) return null;
  const reach = 1.5 * (stats.q3 - stats.q1);
  const inside = entries.filter(({ value }) => value >= stats.q1 - reach && value <= stats.q3 + reach).map(({ value }) => value);
  return { ...stats, low: inside.reduce((a, b) => Math.min(a, b), stats.q1), high: inside.reduce((a, b) => Math.max(a, b), stats.q3), outliers: entries.filter(({ value }) => value < stats.q1 - reach || value > stats.q3 + reach) };
}

/** Ausgleichsgerade y = a + b·x mit Bestimmtheitsmass R²; null ohne Streuung. */
export function regression(points) {
  const n = points.length;
  if (n < 3) return null;
  const mx = points.reduce((sum, p) => sum + p.x, 0) / n;
  const my = points.reduce((sum, p) => sum + p.y, 0) / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const { x, y } of points) {
    sxx += (x - mx) ** 2;
    syy += (y - my) ** 2;
    sxy += (x - mx) * (y - my);
  }
  if (!sxx || !syy) return null;
  const b = sxy / sxx;
  return { a: my - b * mx, b, r2: (sxy * sxy) / (sxx * syy) };
}

/**
 * @param {object} options
 * @param {object[]} options.rows Features
 * @param {{name: string, label: string, numeric: boolean}[]} options.fields gewählte Felder
 * @param {object|null} options.group Feld zum Gruppieren
 * @param {(feature: object, field: object) => *} options.valueOf
 * @param {(value: *, field: object) => string} options.textOf
 * @returns {{type: string, panels: object[], message: string, note: string}}
 */
export function buildChart({ rows, fields, group = null, type = 'auto', stat = 'mean', valueOf, textOf }) {
  const kind = chartTypeFor({ type, fields, group });
  const none = (message) => ({ type: kind, panels: [], message, note: '' });
  if (!fields.length) return none(t('Choose at least one field.'));
  if (!rows.length) return none(t('The layer has no features yet.'));
  const numeric = fields.filter((field) => field.numeric);
  const entriesOf = (field, list = rows) => list.map((feature) => ({ id: feature.id, name: feature.name || '', value: Number(valueOf(feature, field)), raw: valueOf(feature, field) })).filter((entry) => !isEmpty(entry.raw) && Number.isFinite(entry.value));
  /** Gruppen, die grössten zuerst; der Rest als "Übrige". */
  const groupsOf = (field, limit) => {
    const map = new Map();
    for (const feature of rows) {
      const raw = valueOf(feature, field);
      const key = isEmpty(raw) ? t('(empty)') : textOf(raw, field);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(feature);
    }
    const all = [...map].map(([label, list]) => ({ label, rows: list })).sort((a, b) => b.rows.length - a.rows.length);
    if (all.length <= limit) return all;
    const rest = all.slice(limit - 1);
    return [...all.slice(0, limit - 1), { label: t('Others ({count})', { count: formatNumber(rest.length) }), rest: true, rows: rest.flatMap((entry) => entry.rows) }];
  };
  const result = (panels, note = '') => ({ type: kind, panels, message: panels.length ? '' : t('The chosen fields have no values to show.'), note });

  if (kind === 'histogram') {
    if (!numeric.length) return none(t('A histogram needs a number field. Text fields show as bars.'));
    return result(
      numeric.flatMap((field) => {
        const entries = entriesOf(field);
        if (!entries.length) return [];
        const { step, from, counts } = histogramBins(entries.map((entry) => entry.value));
        const bins = Array.from({ length: counts }, (_, i) => ({ from: from + i * step, to: from + (i + 1) * step, ids: [] }));
        for (const { value, id } of entries) bins[Math.min(counts - 1, Math.max(0, Math.floor((value - from) / step + 1e-9)))].ids.push(id);
        const { mean, median } = numberStats(entries.map((entry) => entry.value));
        return [{ kind, title: field.label, bins, count: entries.length, mean, median }];
      }),
    );
  }

  if (kind === 'bar') {
    const statOf = (list, field) => {
      const entries = entriesOf(field, list);
      if (stat === 'count') return { value: entries.length, ids: entries.map((entry) => entry.id) };
      const stats = numberStats(entries.map((entry) => entry.value));
      return stats && { value: stats[stat], ids: entries.map((entry) => entry.id) };
    };
    const byValue = (bars) => bars.sort((a, b) => Number(Boolean(a.rest)) - Number(Boolean(b.rest)) || b.value - a.value);
    const countBars = (field) => groupsOf(field, MAX_BARS).map((entry) => ({ label: entry.label, rest: entry.rest, value: entry.rows.length, ids: entry.rows.map((feature) => feature.id) }));
    const statName = t(CHART_STATS[stat]);
    const texts = fields.filter((field) => !field.numeric).map((field) => ({ kind, title: t('{field}: number of features', { field: field.label }), bars: countBars(field) }));
    if (!group) {
      // Ohne Gruppe: je Zahlenfeld ein Balken; nur sinnvoll in derselben Einheit.
      const bars = numeric.map((field) => ({ label: field.label, ...statOf(rows, field) })).filter((bar) => Number.isFinite(bar.value));
      return result([...(bars.length ? [{ kind, title: statName, bars }] : []), ...texts], bars.length > 1 ? t('All bars share one axis: compare only fields of the same unit, or choose "Group by".') : '');
    }
    const groups = groupsOf(group, MAX_BARS);
    return result([
      ...numeric.map((field) => ({
        kind,
        title: t('{stat} of {field} by {group}', { stat: statName, field: field.label, group: group.label }),
        bars: byValue(groups.map((entry) => ({ label: entry.label, rest: entry.rest, ...statOf(entry.rows, field) })).filter((bar) => Number.isFinite(bar.value))),
      })),
      ...texts,
    ].filter((panel) => panel.bars.length));
  }

  if (kind === 'box') {
    if (!numeric.length) return none(t('A box plot needs a number field.'));
    const note = t('Box: middle half of the values, line: median, whiskers: up to 1.5 × the box length, dots: outliers.');
    const box = (label, entries) => ({ label, entries, stats: boxStats(entries) });
    return result(
      numeric
        .map((field) => ({
          kind,
          title: group ? t('{field} by {group}', { field: field.label, group: group.label }) : field.label,
          boxes: (group ? groupsOf(group, MAX_BOXES).map((entry) => box(entry.label, entriesOf(field, entry.rows))) : [box('', entriesOf(field))]).filter((entry) => entry.stats),
        }))
        .filter((panel) => panel.boxes.length),
      note,
    );
  }

  if (numeric.length < 2) return none(t('A scatter plot needs two number fields.'));
  const pairs = [];
  for (let i = 0; i < numeric.length; i += 1) for (let j = i + 1; j < numeric.length; j += 1) if (pairs.length < MAX_PAIRS) pairs.push([numeric[i], numeric[j]]);
  let thinned = false;
  const panels = pairs.flatMap(([a, b]) => {
    let points = rows
      .map((feature) => ({ id: feature.id, name: feature.name || '', rawX: valueOf(feature, a), rawY: valueOf(feature, b) }))
      .filter(({ rawX, rawY }) => !isEmpty(rawX) && !isEmpty(rawY))
      .map((point) => ({ ...point, x: Number(point.rawX), y: Number(point.rawY) }))
      .filter(({ x, y }) => Number.isFinite(x) && Number.isFinite(y));
    if (!points.length) return [];
    const fit = regression(points);
    const count = points.length;
    if (count > MAX_POINTS) {
      thinned = true;
      points = points.filter((_, i) => Math.floor((i * MAX_POINTS) / count) !== Math.floor(((i - 1) * MAX_POINTS) / count));
    }
    return [{ kind, title: t('{y} against {x}', { y: b.label, x: a.label }), x: a.label, y: b.label, points, count, fit }];
  });
  return result(panels, thinned ? t('Large layer: {count} evenly chosen points are drawn; line and R² use all.', { count: formatNumber(MAX_POINTS) }) : '');
}

// ── Zeichnen ──
const CHAR = 6.4;
/** Achse über [min, max] mit runden Werten; Balken beginnen immer bei null. */
function axis(min, max, from, to, zero = false) {
  let [a, b] = zero ? [Math.min(0, min), Math.max(0, max)] : [min, max];
  if (a === b) [a, b] = [a - (Math.abs(a) || 1) * 0.5, b + (Math.abs(b) || 1) * 0.5];
  if (!zero) [a, b] = [a - (b - a) * 0.04, b + (b - a) * 0.04];
  return { at: (value) => from + ((value - a) / (b - a)) * (to - from), marks: (count) => ticks(a, b, count) };
}

function drawPanel(panel, { x0, y0, width, height }, marks) {
  const f = (value) => value.toFixed(1);
  const parts = [`<text x="${f(x0)}" y="${f(y0 + 14)}" fill="${INK}" font-size="13" font-weight="600">${esc(short(panel.title, Math.floor(width / 7.2)))}</text>`];
  const top = y0 + 30;
  const bottom = y0 + height - 26;
  const right = x0 + width - 12;
  const text = (x, y, value, anchor = 'middle', color = INK_2) => parts.push(`<text x="${f(x)}" y="${f(y)}" text-anchor="${anchor}" fill="${color}" font-size="11">${esc(value)}</text>`);
  const line = (xa, ya, xb, yb, color = GRID, extra = '') => parts.push(`<line x1="${f(xa)}" y1="${f(ya)}" x2="${f(xb)}" y2="${f(yb)}" stroke="${color}"${extra}/>`);
  /** Form mit unsichtbarer, grösserer Trefferfläche, Hinweis und Ids. */
  const mark = (shape, hit, tip, ids) => {
    parts.push(`<g data-mark="${marks.length}" tabindex="0" role="img" aria-label="${esc(tip.join(', '))}">${shape}<rect x="${f(hit[0])}" y="${f(hit[1])}" width="${f(Math.max(1, hit[2]))}" height="${f(Math.max(1, hit[3]))}" fill="transparent"/></g>`);
    marks.push({ tip, ids });
  };

  if (panel.kind === 'histogram') {
    const left = x0 + 44;
    const most = Math.max(...panel.bins.map((bin) => bin.ids.length));
    const y = axis(0, most, bottom, top, true);
    for (const value of y.marks(4).filter(Number.isInteger)) {
      line(left, y.at(value), right, y.at(value));
      text(left - 6, y.at(value) + 4, num(value), 'end');
    }
    const slot = (right - left) / panel.bins.length;
    const every = Math.ceil((Math.max(...panel.bins.map((bin) => num(bin.from).length)) * CHAR + 10) / slot);
    panel.bins.forEach((bin, i) => {
      const x = left + i * slot;
      const h = bottom - y.at(bin.ids.length);
      const w = Math.max(1, slot - 2);
      const r = Math.min(4, h, w / 2);
      const shape = h ? `<path d="M${f(x + 1)} ${f(bottom)}v${f(-(h - r))}q0 ${f(-r)} ${f(r)} ${f(-r)}h${f(w - 2 * r)}q${f(r)} 0 ${f(r)} ${f(r)}v${f(h - r)}z" fill="${BLUE}"/>` : '';
      mark(shape, [x, top, slot, bottom - top], [formatNumber(bin.ids.length), `${num(bin.from)} – ${num(bin.to)}`], bin.ids);
      if (i % every === 0) text(x, bottom + 15, num(bin.from));
    });
    line(left, bottom, right, bottom, AXIS);
    const span = panel.bins.at(-1).to - panel.bins[0].from;
    const xm = left + ((panel.mean - panel.bins[0].from) / span) * (right - left);
    parts.push(`<line x1="${f(xm)}" x2="${f(xm)}" y1="${f(top)}" y2="${f(bottom)}" stroke="${INK_2}" stroke-width="1.5" stroke-dasharray="6 4"/>`);
    text(right, y0 + 14, `${t('Mean')} ${num(panel.mean)} · ${t('Median')} ${num(panel.median)}`, 'end');
  } else if (panel.kind === 'bar') {
    const longest = Math.max(...panel.bars.map((bar) => bar.label.length));
    const chars = Math.min(longest, Math.floor((width * 0.36) / CHAR));
    const left = x0 + chars * CHAR + 10;
    const values = panel.bars.map((bar) => bar.value);
    const room = Math.max(...values.map((value) => num(value).length)) * CHAR + 10;
    const hasNegative = values.some((value) => value < 0);
    const x = axis(Math.min(...values), Math.max(...values), left + (hasNegative ? room : 0), right - room, true);
    const slot = (bottom + 16 - top) / panel.bars.length;
    const thick = Math.min(24, slot - 2);
    panel.bars.forEach((bar, i) => {
      const middle = top + (i + 0.5) * slot;
      const [a, b] = [x.at(0), x.at(bar.value)];
      const w = Math.abs(b - a);
      const r = Math.min(4, w, thick / 2);
      const d = b >= a ? 1 : -1;
      const shape = w ? `<path d="M${f(a)} ${f(middle - thick / 2)}h${f(d * (w - r))}q${f(d * r)} 0 ${f(d * r)} ${f(r)}v${f(thick - 2 * r)}q0 ${f(r)} ${f(-d * r)} ${f(r)}h${f(-d * (w - r))}z" fill="${bar.rest ? AXIS : BLUE}"/>` : '';
      mark(shape, [x0, middle - slot / 2, right - x0, slot], [num(bar.value), bar.label], bar.ids);
      text(left - 6, middle + 4, short(bar.label, chars), 'end', INK);
      text(b + d * 5, middle + 4, num(bar.value), d > 0 ? 'start' : 'end');
    });
    line(x.at(0), top, x.at(0), bottom + 16, AXIS);
  } else if (panel.kind === 'box') {
    const longest = Math.max(...panel.boxes.map((box) => box.label.length));
    const chars = Math.min(longest, Math.floor((width * 0.36) / CHAR));
    const left = x0 + (chars ? chars * CHAR + 10 : 8);
    const x = axis(Math.min(...panel.boxes.map((box) => box.stats.min)), Math.max(...panel.boxes.map((box) => box.stats.max)), left, right);
    for (const value of x.marks(Math.max(2, Math.floor((right - left) / 90)))) {
      line(x.at(value), top, x.at(value), bottom);
      text(x.at(value), bottom + 15, num(value));
    }
    const slot = (bottom - top) / panel.boxes.length;
    const thick = Math.min(24, slot - 4);
    panel.boxes.forEach(({ label, stats, entries }, i) => {
      const y = top + (i + 0.5) * slot;
      const stroke = `stroke="${BLUE}" stroke-width="2"`;
      const shape = [
        `<path d="M${f(x.at(stats.low))} ${f(y)}H${f(x.at(stats.q1))}M${f(x.at(stats.q3))} ${f(y)}H${f(x.at(stats.high))}M${f(x.at(stats.low))} ${f(y - thick / 4)}v${f(thick / 2)}M${f(x.at(stats.high))} ${f(y - thick / 4)}v${f(thick / 2)}" ${stroke}/>`,
        `<rect x="${f(x.at(stats.q1))}" y="${f(y - thick / 2)}" width="${f(Math.max(1, x.at(stats.q3) - x.at(stats.q1)))}" height="${f(thick)}" rx="3" fill="${BLUE}"/>`,
        `<line x1="${f(x.at(stats.median))}" x2="${f(x.at(stats.median))}" y1="${f(y - thick / 2)}" y2="${f(y + thick / 2)}" stroke="${SURFACE}" stroke-width="3"/>`,
        ...stats.outliers.slice(0, 500).map(({ value }) => `<circle cx="${f(x.at(value))}" cy="${f(y)}" r="3" fill="${BLUE}"/>`),
      ].join('');
      mark(shape, [x0, y - slot / 2, right - x0, slot], [`${t('Median')} ${num(stats.median)}`, ...(label ? [label] : []), `${t('Quartiles')} ${num(stats.q1)} – ${num(stats.q3)}`, `${t('Range')} ${num(stats.min)} – ${num(stats.max)}`, `n = ${formatNumber(entries.length)}`], entries.map((entry) => entry.id));
      if (label) text(left - 6, y + 4, short(label, chars), 'end', INK);
    });
  } else {
    const ys = panel.points.map((point) => point.y);
    const xs = panel.points.map((point) => point.x);
    const range = (list) => list.reduce(([a, b], value) => [Math.min(a, value), Math.max(b, value)], [Infinity, -Infinity]);
    const y = axis(...range(ys), bottom - 14, top);
    const labels = y.marks(5);
    const left = x0 + Math.max(...labels.map((value) => num(value).length)) * CHAR + 24;
    const x = axis(...range(xs), left, right);
    for (const value of labels) {
      line(left, y.at(value), right, y.at(value));
      text(left - 6, y.at(value) + 4, num(value), 'end');
    }
    for (const value of x.marks(Math.max(2, Math.floor((right - left) / 90)))) {
      line(x.at(value), top, x.at(value), bottom - 14);
      text(x.at(value), bottom + 1, num(value));
    }
    text((left + right) / 2, bottom + 18, short(panel.x, 60));
    parts.push(`<text transform="translate(${f(x0 + 9)} ${f((top + bottom) / 2)}) rotate(-90)" text-anchor="middle" fill="${INK_2}" font-size="11">${esc(short(panel.y, 40))}</text>`);
    const r = panel.points.length > 5000 ? 1.5 : panel.points.length > 500 ? 2.5 : 4;
    // Ein Pfad mit runden Enden statt tausender Kreise.
    parts.push(`<path d="${panel.points.map((point) => `M${f(x.at(point.x))} ${f(y.at(point.y))}h0`).join('')}" stroke="${BLUE}" stroke-width="${2 * r}" stroke-linecap="round" fill="none" opacity="${panel.points.length > 500 ? 0.55 : 0.85}"/>`);
    if (panel.fit) {
      const [a, b] = range(xs);
      const at = (value) => panel.fit.a + panel.fit.b * value;
      parts.push(`<line x1="${f(x.at(a))}" y1="${f(y.at(at(a)))}" x2="${f(x.at(b))}" y2="${f(y.at(at(b)))}" stroke="${INK}" stroke-width="1.5" stroke-dasharray="6 4"/>`);
      text(right, y0 + 14, `R² = ${formatNumber(panel.fit.r2, { maximumFractionDigits: 3 })} · n = ${formatNumber(panel.count)}`, 'end');
    }
    // Für den nächsten Punkt unter dem Mauszeiger.
    panel.area = [left, top, right, bottom - 14];
    panel.pixels = panel.points.map((point) => [x.at(point.x), y.at(point.y)]);
  }
  return parts.join('');
}

/** Das ganze Diagramm: SVG, Masse und je Form Hinweis und Feature-Ids. */
export function chartSvg(chart) {
  const { panels } = chart;
  if (!panels.length) return { svg: '', width: 0, height: 0, marks: [] };
  const width = 1100;
  const pad = 20;
  const cols = panels.length > 1 ? 2 : 1;
  const cell = (width - pad * (cols + 1)) / cols;
  const heightOf = (panel) => {
    if (panel.kind === 'bar') return Math.max(110, 44 + panel.bars.length * (panel.bars.length > 12 ? 22 : 30));
    if (panel.kind === 'box') return Math.max(120, 60 + panel.boxes.length * 40);
    return cols > 1 ? 280 : 460;
  };
  const marks = [];
  let y = pad;
  let body = '';
  for (let i = 0; i < panels.length; i += cols) {
    const row = panels.slice(i, i + cols);
    const height = Math.max(...row.map(heightOf));
    row.forEach((panel, c) => (body += drawPanel(panel, { x0: pad + c * (cell + pad), y0: y, width: cell, height: panel.kind === 'bar' || panel.kind === 'box' ? heightOf(panel) : height }, marks)));
    y += height + pad;
  }
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${y}" width="${width}" height="${y}" font-family="Segoe UI, Arial, sans-serif"><rect width="${width}" height="${y}" fill="${SURFACE}"/>${body}</svg>`, width, height: y, marks };
}

/** Die Werte hinter dem Diagramm als Tabelle: Titel, Kopf, Zeilen je Teildiagramm. */
export function chartTables(chart) {
  return chart.panels.map((panel) => {
    if (panel.kind === 'histogram') return { title: panel.title, head: [t('From'), t('To'), t('Count')], rows: panel.bins.map((bin) => [bin.from, bin.to, bin.ids.length]) };
    if (panel.kind === 'bar') return { title: panel.title, head: [t('Value'), panel.title], rows: panel.bars.map((bar) => [bar.label, bar.value]) };
    if (panel.kind === 'box')
      return { title: panel.title, head: ['', 'n', t('Minimum'), t('1st quartile (25 %)'), t('Median'), t('3rd quartile (75 %)'), t('Maximum')], rows: panel.boxes.map(({ label, stats }) => [label, stats.count, stats.min, stats.q1, stats.median, stats.q3, stats.max]) };
    return { title: panel.title, head: [t('Name'), panel.x, panel.y], rows: panel.points.map((point) => [point.name, point.x, point.y]) };
  });
}
/** CSV mit Semikolon (öffnet sich in der Schweiz direkt in Excel). */
export function chartCsv(chart) {
  const cell = (value) => {
    const text = typeof value === 'number' ? String(Number(value.toPrecision(15))) : String(value ?? '');
    return /[;"\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return chartTables(chart).map(({ title, head, rows }) => [cell(title), head.map(cell).join(';'), ...rows.map((row) => row.map(cell).join(';'))].join('\n')).join('\n\n');
}
