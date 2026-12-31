import { formatNumber, t } from '../i18n/index.js';
import { readCopcBox } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { classColor } from './lasColors.js';
import { CLASS_FILTERS, LAS_CLASSES, frameText, refreshClouds } from './pointCloudTools.js';
import { advanced, numberOrNull, stepMessage } from './environment.js';
import { defaultPointFilter, pointFilterFields, pointLimit, pointTest, setPointFilter } from './pointFilter.js';
import { pngBytes, ticks } from '../export/svgTools.js';

/**
 * @file Ribbon ▸ DEM-PointCloud Tools ▸ Querprofil: die Punkte einer
 * COPC-Punktwolke in einem Korridor entlang einer Linie, als Schnitt (Distanz
 * entlang der Linie, Höhe), nach Klasse oder Höhe eingefärbt. Gelesen werden
 * nur die Oktree-Knoten, die den Korridor berühren (im System der Datei). Ergebnis als
 * Pop-up (PointSectionDialog.vue), Export als PNG und CSV.
 * @module gisTools/pointCloudSection
 */

const WIDTHS = [0.5, 1, 2, 5, 10, 20];
const EXAGGERATIONS = ['auto', '1', '2', '5'];
/** Zu lesende Punkte (darüber gröbere Oktree-Stufen) und höchstens gezeigte. */
const MAX_READ = 12_000_000;
const MAX_KEPT = 1_500_000;
const metres = (value, digits = 2) => `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;

/** Farben je LAS-Klasse (Boden braun, Vegetation grün, Gebäude rot, Wasser blau). */
/** Höhenverlauf wie die Punktwolke auf dem Globus (dunkelgrün → eisblau). */
const HEIGHT_STOPS = ['#12562c', '#ecd03a', '#e85c26', '#8e44ac', '#2e60d6', '#9ed6fa'];

/** Berührt der Korridor um `path` (halbe Breite `half`) das Rechteck? Genähert über den Umkreis. */
export function corridorTouches(path, half, x0, y0, x1, y1) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const reach = Math.hypot(x1 - x0, y1 - y0) / 2 + half;
  for (let i = 1; i < path.length; i += 1) {
    const [ax, ay] = path[i - 1];
    const dx = path[i][0] - ax;
    const dy = path[i][1] - ay;
    const f = Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(ax + f * dx - cx, ay + f * dy - cy) <= reach) return true;
  }
  return false;
}

/**
 * Punkte im Korridor sammeln: je Punkt die Distanz entlang der Linie zum
 * nächsten Lotfusspunkt. Punkte vor dem Anfang und nach dem Ende zählen nicht.
 * Über `limit` hinaus bleibt eine gleichmässige Zufallsauswahl (Reservoir).
 * @param {number[][]} path im System der Punktwolke
 */
export function createSectionCollector(path, half, classTest = () => true, limit = MAX_KEPT, random = Math.random) {
  const segments = [];
  let length = 0;
  for (let i = 1; i < path.length; i += 1) {
    const [ax, ay] = path[i - 1];
    const dx = path[i][0] - ax;
    const dy = path[i][1] - ay;
    const size = Math.hypot(dx, dy);
    if (!size) continue;
    segments.push({ ax, ay, ux: dx / size, uy: dy / size, size, start: length });
    length += size;
  }
  const points = [];
  let found = 0;
  return {
    length,
    add(xs, ys, zs, cls, count) {
      for (let i = 0; i < count; i += 1) {
        if (!classTest(cls[i], zs[i])) continue;
        let best = null;
        segments.forEach((segment, s) => {
          const px = xs[i] - segment.ax;
          const py = ys[i] - segment.ay;
          const along = px * segment.ux + py * segment.uy;
          if ((s === 0 && along < 0) || (s === segments.length - 1 && along > segment.size)) return;
          const on = Math.max(0, Math.min(segment.size, along));
          const offset = Math.hypot(px - on * segment.ux, py - on * segment.uy);
          if (offset <= half && (!best || offset < best.offset)) best = { offset, distance: segment.start + on };
        });
        if (!best) continue;
        found += 1;
        const point = [best.distance, zs[i], cls[i], xs[i], ys[i]];
        if (points.length < limit) points.push(point);
        else {
          const at = Math.floor(random() * found);
          if (at < limit) points[at] = point;
        }
      }
    },
    finish: () => ({ points, found, length }),
  };
}

/**
 * Lage des Schnitts im Bild. `exaggeration` 'auto' füllt die Fläche, sonst
 * gilt die Überhöhung; passt die Höhe dann nicht, wird der Schnitt schmaler.
 */
export function sectionLayout({ length, min, max }, exaggeration = 'auto', { width = 1200, height = 520 } = {}) {
  const pad = { left: 62, right: 16, top: 14, bottom: 40 };
  const w = width - pad.left - pad.right;
  const h = height - pad.top - pad.bottom;
  const margin = Math.max(0.5, (max - min) * 0.06);
  let z0 = min - margin;
  let z1 = max + margin;
  let perX = length / w;
  let perZ = (z1 - z0) / h;
  const factor = Number(exaggeration);
  if (factor > 0) {
    if (perX / factor >= perZ) perZ = perX / factor;
    else perX = perZ * factor;
    const middle = (z0 + z1) / 2;
    z0 = middle - (perZ * h) / 2;
    z1 = middle + (perZ * h) / 2;
  }
  const left = pad.left + (w - length / perX) / 2;
  return {
    width, height, left, top: pad.top, right: left + length / perX, bottom: height - pad.bottom, z0, z1, length, perX, perZ,
    exaggeration: perX / perZ,
    x: (distance) => left + distance / perX,
    y: (z) => pad.top + (z1 - z) / perZ,
  };
}

const escapeXml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Der Schnitt als SVG: Achsen, Knickpunkte der Linie, die Punkte als Bild (`image`, Daten-URL). */
export function sectionSvg(layout, image, bends = [], heights = 'LN02') {
  const f = (value) => value.toFixed(1);
  const { left, right, top, bottom, width, height } = layout;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="Segoe UI, Arial, sans-serif" role="img">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
  ];
  const digits = (list) => (list.length > 1 && list[1] - list[0] < 1 ? 1 : 0);
  const zs = ticks(layout.z0, layout.z1, 7);
  for (const z of zs) {
    const y = f(layout.y(z));
    parts.push(`<line x1="${f(left)}" x2="${f(right)}" y1="${y}" y2="${y}" stroke="#dfe3e8"/><text x="${f(left - 6)}" y="${f(layout.y(z) + 4)}" text-anchor="end" font-size="12" fill="#3c4650">${escapeXml(formatNumber(z, { minimumFractionDigits: digits(zs), maximumFractionDigits: digits(zs) }))}</text>`);
  }
  const ds = ticks(0, layout.length, Math.max(2, Math.min(10, (right - left) / 90)));
  for (const d of ds) {
    const x = f(layout.x(d));
    parts.push(`<line x1="${x}" x2="${x}" y1="${top}" y2="${bottom}" stroke="#eceff2"/><text x="${x}" y="${bottom + 16}" text-anchor="middle" font-size="12" fill="#3c4650">${escapeXml(formatNumber(d, { minimumFractionDigits: digits(ds), maximumFractionDigits: digits(ds) }))}</text>`);
  }
  for (const d of bends) parts.push(`<line x1="${f(layout.x(d))}" x2="${f(layout.x(d))}" y1="${top}" y2="${bottom}" stroke="#c46a00" stroke-dasharray="5 4"/>`);
  if (image) parts.push(`<image href="${image}" x="0" y="0" width="${width}" height="${height}"/>`);
  parts.push(
    `<rect x="${f(left)}" y="${top}" width="${f(right - left)}" height="${bottom - top}" fill="none" stroke="#5a6672"/>`,
    `<text x="${f((left + right) / 2)}" y="${height - 6}" text-anchor="middle" font-size="12" fill="#3c4650">${escapeXml(t('Distance (m)'))}</text>`,
    `<text transform="translate(14 ${f((top + bottom) / 2)}) rotate(-90)" text-anchor="middle" font-size="12" fill="#3c4650">${escapeXml(`${[t('Height'), heights].filter(Boolean).join(' ')} (m)`)}</text>`,
    '</svg>',
  );
  return parts.join('');
}

/** Punktbild des Schnitts (doppelte Auflösung), oder null ohne Canvas. */
function pointImage(layout, section, colorBy) {
  const canvas = globalThis.document?.createElement('canvas');
  const scale = 2;
  if (!canvas) return null;
  canvas.width = layout.width * scale;
  canvas.height = layout.height * scale;
  const context = canvas.getContext?.('2d');
  if (!context) return null;
  const size = section.points.length > 200_000 ? 2 : section.points.length > 30_000 ? 3 : 4;
  // Nach Farbe gruppiert: ein Farbwechsel je Klasse bzw. Höhenstufe.
  const groups = new Map();
  const span = section.max - section.min || 1;
  for (const point of section.points) {
    const key = colorBy === 'class' ? point[2] : Math.round(((point[1] - section.min) / span) * 60);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(point);
  }
  const gradient = context.createLinearGradient(0, layout.y(section.min) * scale, 0, layout.y(section.max) * scale);
  HEIGHT_STOPS.forEach((color, i) => gradient.addColorStop(i / (HEIGHT_STOPS.length - 1), color));
  // Grosse Gruppen zuerst, damit seltene Klassen sichtbar bleiben.
  for (const [key, list] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    context.fillStyle = colorBy === 'class' ? classColor(key) : gradient;
    for (const point of list) context.fillRect(layout.x(point[0]) * scale - size / 2, layout.y(point[1]) * scale - size / 2, size, size);
  }
  return canvas.toDataURL('image/png');
}

/** Die Punkte als CSV (Distanz, Höhe, Klasse, Lage), nach Distanz geordnet. */
export function sectionCsv(points, epsg = 2056) {
  const lines = [epsg === 2056 ? 'distance_m,height_ln02_m,classification,east_lv95,north_lv95' : `distance_m,height_m,classification,x_epsg${epsg},y_epsg${epsg}`];
  for (const [d, z, c, e, n] of [...points].sort((a, b) => a[0] - b[0])) lines.push(`${d.toFixed(2)},${z.toFixed(2)},${c},${e.toFixed(2)},${n.toFixed(2)}`);
  return `${lines.join('\n')}\n`;
}

export function createPointCloudSectionTool(ctx) {
  const ID = 'pc-section';
  let state = null;
  let controller = null;

  /** Linien der Vektor-Layer (Zeichnungen, Feature-Layer, Dateien), Lage im System der Punktwolke. */
  const lines = (project = (lon, lat) => [lon, lat]) =>
    (ctx.annotations?.lines?.() || []).map(({ id, name, coordinates }) => ({ id, name, path: coordinates.map(([lon, lat]) => project(lon, lat)) }));

  function report() {
    const { section } = state;
    if (!section || !state.reportOpen) return null;
    return { title: section.title, meta: section.meta, svg: section.svg, legend: section.legend, colorBy: state.colorBy, exaggeration: state.exaggeration, exaggerationText: section.exaggerationText, plot: section.plot };
  }

  function present() {
    if (!state) {
      ctx.publish(ID, { open: false, icon: 'ssid_chart', startLabel: t('New cross-section') });
      return;
    }
    const list = lines();
    // Eine eben gezeichnete Linie gilt gleich als gewählt.
    const added = state.known && list.find((line) => !state.known.has(line.id));
    state.known = new Set(list.map((line) => line.id));
    if (added || !list.some((line) => line.id === state.lineId)) state.lineId = (added || list.at(-1))?.id ?? null;
    ctx.publish(ID, {
      open: true,
      note: t('Cross-section through a point cloud: all points in a corridor along a line, by distance and height. Shows terrain, vegetation and buildings from the side.'),
      fields: [
        {
          id: 'cloud',
          type: 'select',
          pick: true,
          label: t('Point cloud'),
          value: state.cloudId,
          options: state.clouds.map((cloud) => ({ value: cloud.id, label: cloud.label })),
          hint: state.loading ? t('Looking for point clouds in the map view …') : !state.clouds.length ? t('No point cloud in this view. Move the map to a special flight (Switzerland › swisstopo).') : '',
        },
        {
          id: 'line',
          type: 'select',
          label: t('Section line'),
          value: state.lineId,
          options: list.map((line) => ({ value: line.id, label: line.name })),
          hint: list.length ? '' : t('Draw a line first.'),
          action: { id: 'draw', label: t('Draw line'), icon: 'timeline' },
        },
        { id: 'width', type: 'select', label: t('Corridor width'), value: String(state.width), options: WIDTHS.map((width) => ({ value: String(width), label: `${formatNumber(width)} m` })) },
        { id: 'classes', type: 'select', label: t('Classes'), value: state.classes, options: Object.entries(CLASS_FILTERS).map(([value, entry]) => ({ value, label: t(entry.label) })) },
        advanced({ id: 'ownWidth', type: 'text', lazy: true, label: t('Own corridor width (m)'), value: state.ownWidth, placeholder: t('as chosen above') }, ''),
        ...pointFilterFields(state.points, MAX_READ),
      ],
      busy: Boolean(controller),
      progress: state.progress,
      message: stepMessage(state, !controller && state.cloudId && !state.lineId, t('Next: draw the section line on the map.')),
      rows: state.section?.rows,
      report: report(),
      actions: [
        { id: 'close', label: t('Close') },
        ...(controller ? [{ id: 'cancel', label: t('Cancel') }] : []),
        ...(state.section ? [{ id: 'report', label: t('Show section'), icon: 'ssid_chart' }] : []),
        { id: 'compute', label: t('Calculate'), primary: true, disabled: Boolean(controller) || !state.cloudId || !state.lineId },
      ],
    });
  }

  function draw() {
    const { section } = state;
    const layout = sectionLayout(section, state.exaggeration);
    section.layout = layout;
    section.svg = sectionSvg(layout, pointImage(layout, section, state.colorBy), section.bends, section.heights);
    const { left, right, top, bottom, width, height, z0, z1, length } = layout;
    section.plot = { left, right, top, bottom, width, height, z0, z1, length };
    section.exaggerationText = t('Exaggeration {factor}×', { factor: formatNumber(layout.exaggeration, { maximumFractionDigits: 1 }) });
    section.legend = state.colorBy === 'class' ? [...section.classes].sort((a, b) => b[1] - a[1]).map(([code, count]) => ({ color: classColor(code), label: `${LAS_CLASSES[code] ? t(LAS_CLASSES[code]) : `${t('Class')} ${code}`} · ${formatNumber((100 * count) / section.points.length, { maximumFractionDigits: 1 })} %` })) : [];
  }

  async function compute() {
    const cloud = state.clouds.find((entry) => entry.id === state.cloudId);
    const line = cloud && lines(cloud.frame.crs.forward).find((entry) => entry.id === state.lineId);
    if (!cloud || !line) return;
    controller?.abort();
    controller = new AbortController();
    const own = controller;
    const ownWidth = numberOrNull(state.ownWidth);
    const width = ownWidth > 0 ? ownWidth : state.width;
    const half = width / 2;
    state.section = null;
    state.progress = 0;
    state.message = { kind: 'info', text: t('Reading the point cloud …') };
    present();
    try {
      const collector = createSectionCollector(line.path, half, pointTest((CLASS_FILTERS[state.classes] ?? CLASS_FILTERS.all).test, state.points));
      const es = line.path.map((p) => p[0]);
      const ns = line.path.map((p) => p[1]);
      const bbox = [Math.min(...es) - half, Math.min(...ns) - half, Math.max(...es) + half, Math.max(...ns) + half];
      const read = await readCopcBox(cloud.href, bbox, {
        maxPoints: pointLimit(state.points, MAX_READ),
        thin: true,
        touches: (x0, y0, x1, y1) => corridorTouches(line.path, half, x0, y0, x1, y1),
        signal: own.signal,
        fetchImpl: ctx.fetchImpl,
        onPoints: (xs, ys, zs, cls, count) => collector.add(xs, ys, zs, cls, count),
        onProgress: (done, total) => {
          if (controller !== own || !state) return;
          state.progress = done / Math.max(1, total);
          present();
        },
      });
      if (controller !== own || !state) return;
      const { points, found, length } = collector.finish();
      if (!points.length) throw new Error(t('No points of these classes along this line.'));
      let min = Infinity;
      let max = -Infinity;
      const classes = new Map();
      for (const [, z, c] of points) {
        if (z < min) min = z;
        if (z > max) max = z;
        classes.set(c, (classes.get(c) || 0) + 1);
      }
      const bends = [];
      line.path.slice(1, -1).reduce((sum, p, i) => {
        const next = sum + Math.hypot(p[0] - line.path[i][0], p[1] - line.path[i][1]);
        bends.push(next);
        return next;
      }, 0);
      state.section = {
        epsg: cloud.frame.epsg,
        // Höhenbezug für die Achse: LN02 in LV95, sonst was die Datei nennt.
        heights: cloud.frame.epsg === 2056 ? 'LN02' : cloud.frame.heights || '',
        points, length, min, max, classes, bends,
        box: [cloud.frame.crs.inverse(bbox[0], bbox[1]), cloud.frame.crs.inverse(bbox[2], bbox[3])].flat(),
        title: `${t('Cross-section')} · ${line.name}`,
        meta: `${cloud.label} · ${t('Corridor width')} ${formatNumber(width)} m · ${frameText(cloud.frame)}`,
        rows: [
          { label: t('Length'), value: metres(length, 1) },
          { label: t('Points'), value: found > points.length ? `${formatNumber(found)} (${t('{count} shown', { count: formatNumber(points.length) })})` : formatNumber(found) },
          { label: 'Min / Max', value: `${metres(min)} / ${metres(max)}` },
          ...(read.thinned ? [{ label: t('Thinned'), value: `${t('Mean point spacing')} ≈ ${metres(read.spacing)}` }] : []),
          { label: t('Reference system'), value: frameText(cloud.frame) },
        ],
      };
      draw();
      state.reportOpen = true;
      state.message = null;
    } catch (error) {
      if (state && controller === own && error?.name !== 'AbortError') state.message = { kind: 'error', text: error?.code === 'too-many-points' ? t('Too many points along this line: choose a shorter line or a narrower corridor.') : error?.message || String(error) };
    } finally {
      if (controller === own) {
        controller = null;
        if (state) state.progress = null;
        present();
      }
    }
  }

  async function refresh() {
    await refreshClouds(ctx, () => state, present);
  }

  function cancel() {
    controller?.abort();
    controller = null;
    if (!state) return;
    state.progress = null;
    state.message = null;
  }

  function save(kind) {
    const { section } = state;
    const name = section.title.replace(/[^\wäöüÄÖÜ.-]+/g, '_');
    ctx.requestExport({
      kind: 'files',
      title: section.title,
      baseName: name,
      bbox: section.box,
      files: async () => [kind === 'csv' ? { name: `${name}.csv`, bytes: new TextEncoder().encode(sectionCsv(section.points, section.epsg)), type: 'text/csv' } : { name: `${name}.png`, bytes: await pngBytes(section.svg, section.layout), type: 'image/png' }],
    });
  }

  return {
    id: ID,
    refresh: () => (state ? refresh() : undefined),
    open() {
      state ||= { clouds: [], cloudId: null, lineId: null, known: null, width: 2, ownWidth: '', points: defaultPointFilter(), pickedCloud: null, classes: 'no-noise', colorBy: 'class', exaggeration: 'auto', progress: null, message: null, section: null, reportOpen: false, loading: false };
      present();
      void refresh();
    },
    close() {
      cancel();
      state = null;
      present();
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (setPointFilter(state.points, id, value)) state.message = null;
      else if (id === 'cloud') {
        state.cloudId = value;
        state.pickedCloud = value;
      } else if (id === 'ownWidth') state.ownWidth = String(value).slice(0, 20);
      else if (id === 'line') state.lineId = value;
      else if (id === 'width' && WIDTHS.includes(Number(value))) state.width = Number(value);
      else if (id === 'classes') state.classes = value;
      else if (id === 'colorBy' || (id === 'exaggeration' && EXAGGERATIONS.includes(value))) {
        state[id] = value;
        if (state.section) draw();
      }
      present();
    },
    action(id) {
      if (!state) return;
      if (id === 'compute') void compute();
      else if (id === 'cancel') {
        cancel();
        present();
      } else if (id === 'draw') {
        ctx.startDrawing?.('line');
        ctx.toast(t('Draw the section line: click its points, double-click to finish.'));
      } else if (id === 'report' || id === 'reportClose') {
        state.reportOpen = id === 'report';
        present();
      } else if ((id === 'csv' || id === 'png') && state.section) save(id);
      else if (id === 'close') this.close();
    },
    present,
  };
}
