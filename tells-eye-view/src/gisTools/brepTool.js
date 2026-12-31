import { formatNumber, t } from '../i18n/index.js';
import { BREP_COLORS, BREP_STYLE, mergeBrepStyle } from './brepLayer.js';
import { FACE_KINDS } from './brepModel.js';
import { cloudTitle, createCloudModelTool } from './cloudModelTool.js';
import { advanced, numberOrNull } from './environment.js';
import { frameText } from './pointCloudTools.js';
import { DISPLAY_FIELDS, displayPatch } from './sceneStyle.js';
import { heightRange, placeModel } from './splatLayer.js';
import { EDGE_FACTOR, MAX_NODES, createThinner } from './tin.js';

/**
 * @file Ribbon ▸ DEM-PointCloud Tools ▸ 3D-BRep (Boundary Representation): aus
 * einer Punktwolke werden ebene, geschlossene Polygone, die an gemeinsamen
 * Kanten zusammenstossen (brepModel.js): Dachflächen, Wände, Böschungen. Auf
 * Wunsch schliessen Wände und eine Grundfläche die Hülle zum Körper.
 *
 * Grundlage ist ein TIN, also 2.5D: eine Höhe je Lage, keine Überhänge.
 * @module gisTools/brepTool
 */

const SPACINGS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50];
const TOLERANCES = [0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 5];
/** Punkte, die der automatische Abstand höchstens erwarten lässt. */
const AUTO_NODES = 250_000;
const number = (value, digits = 2) => formatNumber(value, { maximumFractionDigits: digits });
const areaOfBox = ([x0, y0, x1, y1]) => (x1 - x0) * (y1 - y0);
const spacingFor = (bbox) => SPACINGS.find((s) => s >= 0.25 && areaOfBox(bbox) / (s * s) <= AUTO_NODES) ?? SPACINGS.at(-1);
/** Vorgaben, die mit dem Punktabstand gehen. */
const autoTolerance = (spacing) => Math.max(0.1, 0.3 * spacing);
const autoFace = (spacing) => 12 * spacing * spacing;
const autoEdge = (spacing) => 1.2 * spacing;

export function createBrepTool(ctx, { createWorker = () => new Worker(new URL('./tin.worker.js', import.meta.url), { type: 'module' }), ...rest } = {}) {
  const spacingOf = (state, bbox) => (state.spacing === 'auto' ? spacingFor(bbox) : Number(state.spacing));
  /** Zahl aus einem Textfeld ab `least`, leer = `standard`. */
  function ownNumber(text, standard, least = 0) {
    if (!text.trim()) return standard;
    const value = numberOrNull(text);
    if (value === null || value < least) throw new Error(t('Thresholds: numbers greater than zero, or leave the field empty.'));
    return value;
  }

  async function run({ state, cloud, area: { ring, bbox }, test, read, work, progress }) {
    const spacing = spacingOf(state, bbox);
    if (areaOfBox(bbox) / spacing ** 2 > 4 * MAX_NODES) throw Object.assign(new Error(), { code: 'too-many-nodes' });
    const tolerance = state.tolerance === 'auto' ? autoTolerance(spacing) : Number(state.tolerance);
    const minArea = ownNumber(state.minArea, autoFace(spacing));
    const edgeTolerance = ownNumber(state.edgeTolerance, autoEdge(spacing), 0.001);
    const longest = ownNumber(state.maxEdge, null, 0.001);
    const base = state.closed ? ownNumber(state.base, null, -Infinity) : null;
    // Über den Perimeter hinaus: das Netz am Rand braucht die Punkte dahinter.
    const pad = ring ? Math.min(200, longest ?? spacing * EDGE_FACTOR) : 0;
    const wide = [bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad];
    const thinner = createThinner(wide, spacing, state.rule);
    const got = await read(wide, { spacing: spacing / 2, onPoints: (xs, ys, zs, cls, n) => thinner.add(xs, ys, zs, cls, n, test) }, 0.4);
    const { x, y, z, seen } = thinner.finish();
    const kept = x.length;
    progress(0.4, t('Finding the planar faces …'));
    const model = await work('brep', { points: { x, y, z }, options: { ring, bounds: wide, maxEdge: longest }, brep: { tolerance, minArea, edgeTolerance, closed: state.closed, base } }, 0.4, 1).catch((error) => {
      throw error?.code === 'base-too-high' ? new Error(t('The base lies above the lowest point of the model: enter a smaller height or leave the field empty.')) : error;
    });
    const { frame } = cloud;
    const { stats } = model;
    const own = model.kinds.reduce((sum, kind) => sum + (kind === FACE_KINDS.surface ? 1 : 0), 0);
    const surface = model.areas.reduce((sum, value, face) => sum + (model.kinds[face] === FACE_KINDS.surface ? value : 0), 0);
    const name = state.name.trim() || `${t('3D BRep')} · ${cloudTitle(cloud)}`;
    const id = ctx.addAnalysisResult({
      kind: 'brep',
      name,
      model,
      place: placeModel(model, frame),
      epsg: frame.epsg,
      ramp: 'height',
      range: heightRange(model),
      symbology: { ...state.style },
      opacity: 1 - state.transparency / 100,
      info: `${number(model.kinds.length)} ${t('faces')} · ${number(spacing)} m`,
      source: `${t('Point cloud')} ${cloud.label}`,
      origin: cloud.about,
      method: [
        t('3D BRep (boundary representation): planar faces by hierarchical face clustering (Garland et al. 2001) on a Delaunay triangulation (2.5D)'),
        t('one point per {res} m', { res: number(spacing) }),
        t('face tolerance {value} m (RMS)', { value: number(tolerance) }),
        t('smallest face {value} m²', { value: number(minArea) }),
      ].join(' · '),
    });
    if (!id) throw new Error(t('The result layer is not available.'));
    return {
      text: t('"Analysis-{name}" stands in 3D on the globe and is listed under Temporary layers. Faces, edges and colours: Symbology.', { name }),
      rows: [
        { label: t('Point cloud'), value: cloud.label },
        { label: t('Points read'), value: `${number(seen)} (${t('octree depth {d}', { d: got.depth })})` },
        { label: t('Points after thinning'), value: number(kept) },
        { label: t('Faces'), value: state.closed ? `${number(model.kinds.length)} (${t('{n} without side walls and base', { n: number(own) })})` : number(own) },
        { label: t('Edges'), value: number(model.ends.length / 2) },
        { label: t('Corners'), value: number(model.pos.length / 3) },
        { label: t('Surface area'), value: `${number(surface, 1)} m²`, hint: t('Sum of all faces, without side walls and base') },
        { label: t('Plan area'), value: `${number(stats.plan, 1)} m²` },
        ...(state.closed ? [{ label: t('Closed shell'), value: stats.closed ? t('Yes') : t('No'), hint: t('Closed: every edge belongs to exactly two faces.') }] : []),
        ...(stats.volume === null ? [] : [{ label: t('Volume of the shell'), value: `${number(stats.volume, 1)} m³`, hint: t('From the closed shell by the divergence theorem, down to the base') }]),
        { label: t('Mean deviation from the faces (RMS)'), value: `${number(stats.rms)} m` },
        { label: t('Largest deviation from the faces'), value: `${number(stats.deviation)} m` },
        { label: t('Reference system'), value: frameText(frame) },
      ],
    };
  }

  const text = (id, label, title, value, placeholder) => ({ id, type: 'text', lazy: true, label, title, value, placeholder });
  const TEXTS = ['minArea', 'edgeTolerance', 'maxEdge', 'base'];
  return createCloudModelTool(ctx, {
    id: 'pc-brep',
    icon: 'diamond',
    startLabel: () => t('3D BRep'),
    note: () => t('Builds an object from the planar, closed polygons that bound it (boundary representation): roofs, walls, slopes. Neighbouring faces share their edges and corners. Shows areas, hides what lies behind, and can be closed to a body.'),
    defaults: { spacing: 'auto', tolerance: 'auto', minArea: '', closed: true, edgeTolerance: '', maxEdge: '', base: '', rule: 'centre', style: BREP_STYLE },
    maxPoints: 25_000_000,
    createWorker,
    run,
    fields: (state, bbox) => {
      const spacing = bbox && spacingOf(state, bbox);
      const auto = (value, unit) => (spacing ? t('automatic: {value}', { value: `${number(value(spacing), 3)} ${unit}` }) : t('automatic'));
      return [
        {
          id: 'spacing',
          type: 'select',
          label: t('Point spacing (thinning)'),
          title: t('Keeps one measured point per square of this size. Smaller = smaller details, more faces.'),
          value: state.spacing,
          options: [{ value: 'auto', label: bbox ? t('Automatic ({res} m)', { res: number(spacingFor(bbox)) }) : t('Automatic') }, ...SPACINGS.map((value) => ({ value: String(value), label: `${number(value)} m` }))],
        },
        {
          id: 'tolerance',
          type: 'select',
          label: t('Tolerance of a planar face'),
          title: t('How far the points may deviate from a face on average (RMS). Smaller = more and more exact faces, larger = fewer and larger faces.'),
          value: state.tolerance,
          options: [{ value: 'auto', label: spacing ? t('Automatic ({res} m)', { res: number(autoTolerance(spacing), 3) }) : t('Automatic') }, ...TOLERANCES.map((value) => ({ value: String(value), label: `${number(value)} m` }))],
        },
        text('minArea', t('Smallest face (m²)'), t('Smaller faces are joined to the neighbour that fits best, e.g. chimneys and noise.'), state.minArea, auto(autoFace, 'm²')),
        { id: 'closed', type: 'check', label: t('Close to a body (side walls and base)'), title: t('Adds vertical walls along the border and a horizontal base. Only a closed shell has a volume.'), value: state.closed },
        { id: 'style:colors', type: 'select', label: t('Colours'), title: t('How the faces are coloured. Can be changed later under Symbology.'), value: state.style.colors, options: Object.entries(BREP_COLORS).map(([value, label]) => ({ value, label: t(label) })) },
        ...DISPLAY_FIELDS.brep(state.style, BREP_STYLE),
        ...(state.closed ? [advanced(text('base', t('Height of the base (m)'), t('The body reaches down to this height. It must not lie above the lowest point.'), state.base, t('lowest point')), '')] : []),
        advanced(text('edgeTolerance', t('Straighten edges, tolerance (m)'), t('So far may a straightened edge deviate from the border between two faces. Larger = longer, straighter edges.'), state.edgeTolerance, auto(autoEdge, 'm')), ''),
        advanced({ id: 'rule', type: 'select', label: t('Point kept per cell'), title: t('Which point of a square stays when thinning: the one next to the centre (even spacing), the highest (roofs, tree tops) or the lowest (closest to the ground).'), value: state.rule, options: [{ value: 'centre', label: t('Point nearest to the cell centre') }, { value: 'min', label: t('Lowest point (terrain)') }, { value: 'max', label: t('Highest point (surface)') }] }, 'centre'),
        advanced(text('maxEdge', t('Longest edge (m)'), t('Longer edges are left out, so that gaps in the point cloud stay open.'), state.maxEdge, t('automatic')), ''),
      ];
    },
    set(state, id, value) {
      const own = String(value);
      if (id === 'spacing' && (own === 'auto' || SPACINGS.includes(Number(own)))) state.spacing = own;
      else if (id === 'tolerance' && (own === 'auto' || TOLERANCES.includes(Number(own)))) state.tolerance = own;
      else if (id === 'closed') state.closed = Boolean(value);
      else if (id === 'rule' && ['centre', 'min', 'max'].includes(own)) state.rule = own;
      else if (TEXTS.includes(id)) state[id] = own.slice(0, 20);
      else if (displayPatch(id, value)) state.style = mergeBrepStyle(state.style, displayPatch(id, value));
    },
    ...rest,
  });
}
