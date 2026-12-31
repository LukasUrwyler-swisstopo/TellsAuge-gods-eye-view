import { formatNumber, t } from '../i18n/index.js';
import { cloudTitle, createCloudModelTool } from './cloudModelTool.js';
import { advanced, numberOrNull } from './environment.js';
import { frameText } from './pointCloudTools.js';
import { heightRange, placeModel } from './splatLayer.js';
import { EDGE_FACTOR, MAX_NODES, createThinner } from './tin.js';
import { DISPLAY_FIELDS, displayPatch } from './sceneStyle.js';
import { WIRE_COLORS, WIRE_STYLE, mergeWireStyle } from './wireLayer.js';
import { BORDER, sharpEdges } from './wireModel.js';

/**
 * @file Ribbon ▸ DEM-PointCloud Tools ▸ 3D-Kantenmodell (Drahtmodell): die Punkte
 * einer Punktwolke werden trianguliert (tin.js), gezeigt werden nur die Kanten,
 * als Linien in 3D (wireScene.js). Auf Wunsch vereinfacht eine Z-Toleranz die
 * ebenen Teile und bleiben nur Kanten mit einem Knick stehen (Grate, Dachkanten,
 * Abbrüche). Verdeckte Kanten scheinen durch.
 *
 * Das Netz ist 2.5D wie jedes TIN: eine Höhe je Lage, keine Überhänge.
 * @module gisTools/wireTool
 */

const SPACINGS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50];
const TOLERANCES = [0.1, 0.25, 0.5, 1, 2, 5];
const BENDS = [0, 5, 10, 20, 30, 45, 60];
/** Punkte, die der automatische Abstand höchstens erwarten lässt. */
const AUTO_NODES = 400_000;
const number = (value, digits = 2) => formatNumber(value, { maximumFractionDigits: digits });
const areaOfBox = ([x0, y0, x1, y1]) => (x1 - x0) * (y1 - y0);
export const wireSpacing = (bbox) => SPACINGS.find((s) => s >= 0.25 && areaOfBox(bbox) / (s * s) <= AUTO_NODES) ?? SPACINGS.at(-1);

export function createWireTool(ctx, { createWorker = () => new Worker(new URL('./tin.worker.js', import.meta.url), { type: 'module' }), ...rest } = {}) {
  const spacingOf = (state, bbox) => (state.spacing === 'auto' ? wireSpacing(bbox) : Number(state.spacing));
  /** Z-Toleranz (m) oder null: alle Punkte. */
  const toleranceOf = (state, spacing) => (state.tolerance === 'none' ? null : state.tolerance === 'auto' ? spacing / 5 : Number(state.tolerance));

  async function run({ state, cloud, area: { ring, bbox }, test, read, work, progress }) {
    const spacing = spacingOf(state, bbox);
    if (areaOfBox(bbox) / spacing ** 2 > 4 * MAX_NODES) throw Object.assign(new Error(), { code: 'too-many-nodes' });
    const longest = numberOrNull(state.maxEdge);
    if (state.maxEdge.trim() && !(longest > 0)) throw new Error(t('Thresholds: numbers greater than zero, or leave the field empty.'));
    // Über den Perimeter hinaus: das Netz am Rand braucht die Punkte dahinter.
    const pad = ring ? Math.min(200, longest ?? spacing * EDGE_FACTOR) : 0;
    const wide = [bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad];
    const thinner = createThinner(wide, spacing, state.rule);
    const got = await read(wide, { spacing: spacing / 2, onPoints: (xs, ys, zs, cls, n) => thinner.add(xs, ys, zs, cls, n, test) }, 0.5);
    const { x, y, z, seen } = thinner.finish();
    // Der Worker übernimmt die Punkte: ihre Zahl vorher merken.
    const kept = x.length;
    progress(0.5, t('Calculating the edges …'));
    const tolerance = toleranceOf(state, spacing);
    const { model, stats } = await work('wire', { points: { x, y, z }, options: { ring, bounds: wide, maxEdge: longest, tolerance } }, 0.5, 1);
    if (!model.bend.length) throw Object.assign(new Error(), { code: 'no-points' });
    const { frame } = cloud;
    const name = state.name.trim() || `${t('3D edge model')} · ${cloudTitle(cloud)}`;
    const bend = Number(state.bend);
    const shown = sharpEdges(model, bend);
    const id = ctx.addAnalysisResult({
      kind: 'wire',
      name,
      model,
      place: placeModel(model, frame),
      epsg: frame.epsg,
      ramp: 'height',
      range: heightRange(model),
      symbology: { ...state.style, bend },
      opacity: 1 - state.transparency / 100,
      info: `${number(shown)} ${t('edges')} · ${number(spacing)} m`,
      source: `${t('Point cloud')} ${cloud.label}`,
      origin: cloud.about,
      method: [
        t('3D edge model: edges of a Delaunay triangulation (2.5D)'),
        t('one point per {res} m', { res: number(spacing) }),
        tolerance ? t('Z tolerance {value} m', { value: number(tolerance) }) : '',
      ].filter(Boolean).join(' · '),
    });
    if (!id) throw new Error(t('The result layer is not available.'));
    return {
      text: t('"Analysis-{name}" stands in 3D on the globe and is listed under Temporary layers. Bend angle, width and colours: Symbology.', { name }),
      rows: [
        { label: t('Point cloud'), value: cloud.label },
        { label: t('Points read'), value: `${number(seen)} (${t('octree depth {d}', { d: got.depth })})` },
        { label: t('Points after thinning'), value: number(kept) },
        { label: t('Nodes'), value: number(model.pos.length / 3) },
        { label: t('Edges'), value: number(model.bend.length) },
        ...(bend ? [{ label: t('Shown (bend from {angle}°)', { angle: number(bend) }), value: number(shown) }] : []),
        { label: t('Edges on the border'), value: number(sharpEdges(model, BORDER)) },
        // `error` > 0: Vor der Toleranz war die höchste Punktzahl erreicht.
        ...(tolerance ? [{ label: t('Largest deviation from the points'), value: `${stats.error > 0 ? '' : '≤ '}${number(stats.error || tolerance)} m` }] : []),
        { label: t('Reference system'), value: frameText(frame) },
      ],
    };
  }

  return createCloudModelTool(ctx, {
    id: 'pc-wire',
    icon: 'deployed_code',
    startLabel: () => t('3D edge model'),
    note: () => t('Connects the points of a point cloud with lines and shows only the edges (wireframe) in 3D. Hidden edges stay visible, so you see through the model.'),
    defaults: { spacing: 'auto', tolerance: 'auto', bend: '0', style: WIRE_STYLE, maxEdge: '', rule: 'centre' },
    maxPoints: 25_000_000,
    createWorker,
    run,
    fields: (state, bbox) => {
      const spacing = bbox && spacingOf(state, bbox);
      return [
        {
          id: 'spacing',
          type: 'select',
          label: t('Point spacing (thinning)'),
          title: t('Keeps one measured point per square of this size. Smaller = more detail, more edges.'),
          value: state.spacing,
          options: [{ value: 'auto', label: bbox ? t('Automatic ({res} m)', { res: number(wireSpacing(bbox)) }) : t('Automatic') }, ...SPACINGS.map((value) => ({ value: String(value), label: `${number(value)} m` }))],
        },
        {
          id: 'tolerance',
          type: 'select',
          label: t('Simplify (Z tolerance)'),
          title: t('Leaves out points that lie closer than this to the model: few long edges on even ground and roofs, many where the shape changes.'),
          value: state.tolerance,
          options: [{ value: 'auto', label: spacing ? t('Automatic ({res} m)', { res: number(spacing / 5, 3) }) : t('Automatic') }, { value: 'none', label: t('No (all points)') }, ...TOLERANCES.map((value) => ({ value: String(value), label: `${number(value)} m` }))],
        },
        {
          id: 'bend',
          type: 'select',
          label: t('Which edges'),
          title: t('The bend is the angle between the two faces at an edge. From about 20° on, ridges, roof edges and scarps remain. Can be changed later under Symbology.'),
          value: state.bend,
          options: BENDS.map((value) => ({ value: String(value), label: value ? t('Only with a bend from {angle}°', { angle: number(value) }) : t('All edges') })),
        },
        { id: 'style:colors', type: 'select', label: t('Colours'), value: state.style.colors, options: Object.entries(WIRE_COLORS).map(([value, label]) => ({ value, label: t(label) })) },
        ...DISPLAY_FIELDS.wire(state.style, WIRE_STYLE),
        advanced({ id: 'rule', type: 'select', label: t('Point kept per cell'), value: state.rule, options: [{ value: 'centre', label: t('Point nearest to the cell centre') }, { value: 'min', label: t('Lowest point (terrain)') }, { value: 'max', label: t('Highest point (surface)') }] }, 'centre'),
        advanced({ id: 'maxEdge', type: 'text', lazy: true, label: t('Longest edge (m)'), title: t('Longer edges are left out, so that gaps in the point cloud stay open.'), value: state.maxEdge, placeholder: t('automatic') }, ''),
      ];
    },
    set(state, id, value) {
      const text = String(value);
      if (id === 'spacing' && (text === 'auto' || SPACINGS.includes(Number(text)))) state.spacing = text;
      else if (id === 'tolerance' && (['auto', 'none'].includes(text) || TOLERANCES.includes(Number(text)))) state.tolerance = text;
      else if (id === 'bend' && BENDS.includes(Number(text))) state.bend = text;
      else if (displayPatch(id, value)) state.style = mergeWireStyle(state.style, displayPatch(id, value));
      else if (id === 'rule' && ['centre', 'min', 'max'].includes(text)) state.rule = text;
      else if (id === 'maxEdge') state.maxEdge = text.slice(0, 20);
    },
    ...rest,
  });
}
