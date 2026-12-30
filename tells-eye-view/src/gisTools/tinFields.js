import { formatNumber, t } from '../i18n/index.js';
import { advanced, numberOrNull } from './environment.js';
import { areaText } from './rasterSources.js';
import { EDGE_FACTOR, MAX_NODES, facesToLines } from './tin.js';

/**
 * @file Was die TIN-Werkzeuge (tinTool.js, rasterTinTool.js, editTinTool.js)
 * teilen. Die beiden Werkzeuge, die ein TIN rechnen (aus einer Punktwolke, aus einem
 * Höhenraster), haben dieselben Einstellungen (Vorgabe von Lukas, 2026-12-30): Triangulation,
 * Auswahl der Punkte, Schwellenwerte und Ergebnisse stehen darum hier; eigene Felder haben sie
 * nur, wo es am Datentyp liegt (Klassen und Punktabstand bzw. Zellgrösse und Umgebungen).
 * @module gisTools/tinFields
 */

export const VIP_WINDOWS = Object.freeze([3, 5, 7, 9, 11]);
export const defaultVip = () => ({ threshold: '', window: '3', degree: '1' });
export const metres = (value, digits = 2) => `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;
const count = (value) => formatNumber(value, { maximumFractionDigits: 0 });

/** Schwellenwert (häufig), Fenster und Grad der Regression (nur im Pop-up). */
export const vipFields = (vip) => [
  {
    id: 'vip:threshold',
    type: 'text',
    lazy: true,
    label: t('Threshold of the VIP method (m; empty = automatic)'),
    value: vip.threshold,
    placeholder: t('automatic'),
    title: t('How much a point must differ from its neighbours to stay. Smaller = more points and more detail, larger = fewer points and a smoother surface.'),
    hint: t('A point is kept when its height differs from the height estimated by local regression by at least this much. Automatic: the most important 10 %.'),
  },
  advanced({ id: 'vip:window', type: 'select', label: t('VIP: window of the regression'), title: t('How many neighbours the height is estimated from. 3 × 3 finds the finest edges but also noise; larger windows find the large shapes and are less sensitive to noise.'), value: vip.window, options: VIP_WINDOWS.map((n) => ({ value: String(n), label: t('{n} × {n} cells', { n }) })) }, '3'),
  advanced({ id: 'vip:degree', type: 'segmented', label: t('VIP: regression surface'), value: vip.degree, options: [{ value: '1', label: t('Plane'), title: t('A plane through the neighbours: points on curved ground also count as important. Advantage: keeps rounded ridges and hollows, works with every window.') }, { value: '2', label: t('Quadratic'), title: t('A curved surface through the neighbours: only breaks and edges count as important, even curvature does not. Advantage: fewer points on smooth ground. Needs at least 5 × 5 cells.') }] }, '1'),
];
/** Ein Feld `vip:…` übernehmen; false, wenn es keines ist. */
export function setVipField(vip, id, value) {
  const key = id.startsWith('vip:') ? id.slice(4) : null;
  if (!key || !(key in vip)) return false;
  vip[key] = String(value).slice(0, 20);
  // Sechs Glieder brauchen mehr als die acht Nachbarn eines 3×3-Fensters.
  if (vip.degree === '2' && vip.window === '3') {
    if (key === 'degree') vip.window = '5';
    else vip.degree = '1';
  }
  return true;
}
/** Angaben für die Rechnung (vip.js); wirft mit Text. */
export function vipOptions(vip) {
  const threshold = numberOrNull(vip.threshold);
  if (vip.threshold.trim() && !(threshold > 0)) throw new Error(t('Thresholds: numbers greater than zero, or leave the field empty.'));
  return { threshold, window: Number(vip.window), degree: Number(vip.degree) };
}
/** Das Verfahren für die Metadaten. */
export const vipText = ({ window, degree }, threshold) =>
  t('Very Important Points (Chen & Guevara 1987): local regression ({surface}, {n} × {n}), threshold {res} m', { surface: degree === 2 ? t('quadratic') : t('plane'), n: window, res: formatNumber(threshold, { maximumFractionDigits: 3 }) });

/** Angaben zum Netz für die Kennzahlen eines Werkzeugs. */
export const tinRows = (stats) => [
  { label: t('Points used'), value: count(stats.nodes) },
  { label: t('Triangles'), value: count(stats.faces) },
  { label: t('Area (plan view)'), value: areaText(stats.area) },
  { label: t('Surface (3D)'), value: areaText(stats.surface) },
  { label: t('Height range'), value: `${metres(stats.min)} – ${metres(stats.max)}` },
];
export const tinInfo = (stats) => `TIN · ${count(stats.faces)} ${t('triangles')} · ${metres(stats.min, 1)} – ${metres(stats.max, 1)}`;

/**
 * Ein TIN mit seinem Höhenraster als Ergebnis ablegen. Das Raster liegt unter dem
 * TIN und ist zuerst ausgeschaltet: beide zeigen dieselbe Oberfläche.
 */
export function addTinResult(ctx, about, { title, tin, grid = null, stats, info }) {
  const { min, max } = stats;
  if (grid) ctx.addAnalysisResult({ ...about, kind: 'grid', name: `${t('Height raster')} · ${title}`, grid, fromTin: Boolean(tin), visible: !tin, ramp: 'terrain', unit: 'm', info: `TIN · ${formatNumber(grid.res, { maximumFractionDigits: 3 })} m · ${metres(min, 1)} – ${metres(max, 1)}` });
  return tin ? ctx.addAnalysisResult({ ...about, kind: 'tin', name: title, tin, info: info ?? tinInfo(stats) }) : null;
}

// ── Gemeinsame Einstellungen: TIN aus Punktwolke und aus Höhenraster ────────
/** Thiessen-Zellen höchstens als Layer. */
export const MAX_FACES = 200_000;
export const TIN_DEFAULTS = Object.freeze({ method: 'delaunay', select: 'vip', tolerance: '', maxPoints: '1500000', zFactor: '1', maxEdge: '', maxSlope: '', spike: '', rasterRes: '', layer: true, raster: true, name: '', transparency: 0 });
const NUMBERS = ['tolerance', 'maxPoints', 'zFactor', 'maxEdge', 'maxSlope', 'spike', 'rasterRes'];
const number = (value, digits = 2) => formatNumber(value, { maximumFractionDigits: digits });
/** Zellen als Layer: ihre Zahl ist begrenzt. */
export const cellLayer = (state) => state.layer && state.method === 'thiessen';

const plain = (state, id, label, hint = '', placeholder = '–', title = '') => ({ id, type: 'text', lazy: true, label, value: state[id], placeholder, hint, title });

export const methodField = ({ method }) => ({
  id: 'method',
  type: 'segmented',
  label: t('Triangulation'),
  value: method,
  options: [
    { value: 'delaunay', label: t('Delaunay (TIN)'), title: t('What it is: connects neighbouring points to triangles so that no point lies inside the circle through another triangle (Delaunay). Between three points the height is linear.\nAdvantage: a closed, sloping surface with the measured heights kept exactly. Right for terrain, volumes, contours and profiles.') },
    { value: 'thiessen', label: t('Thiessen'), title: t('What it is: every point gets the area that lies closer to it than to any other point (Thiessen or Voronoi cells). The whole cell has the height of its point.\nAdvantage: no invented values in between, and it shows how large the area is that a point stands for. The surface has steps, so it is not suited to contours or slopes.') },
  ],
  hint: method === 'thiessen' ? t('Every place has the height of its nearest point: steps, no interpolation.') : t('Heights linear between three points: the usual terrain surface.'),
});

/** Auswahl der Punkte und Schwellenwerte. `cloud`: Punktwolke statt Raster. */
export function pointFields(state, cloud) {
  const { select } = state;
  const thiessen = state.method === 'thiessen';
  const vip = select === 'vip';
  const hints = {
    all: cloud ? t('Every point that is left after thinning.') : t('Every cell becomes a point (at most {max} million).', { max: number(MAX_NODES / 1e6) }),
    vip: t('Very Important Points: a point stays when its height differs enough from the height estimated by local regression from its neighbours.'),
    tolerance: t('Adds points until the TIN is nowhere further than the Z tolerance from the input.'),
  };
  const tolerance = plain(state, 'tolerance', t('Z tolerance (m; empty = automatic)'), t('Automatic: 1 % of the height range.'), t('automatic'), t('The largest height difference allowed between the result and the input. Smaller = more accurate, more points, longer calculation.'));
  const most = plain(state, 'maxPoints', t('Maximum number of points'), cellLayer(state) ? t('If there are more, the ones with the largest deviation stay. With cells as a layer at most {max}.', { max: count(MAX_FACES) }) : t('If there are more, the ones with the largest deviation stay (at most {max} million).', { max: number(MAX_NODES / 1e6) }), '1500000', t('Upper limit so that the result stays fast. It only takes effect when the selection would keep more points.'));
  const edge = thiessen
    ? plain(state, 'maxEdge', t('Largest distance to the point (m; empty = automatic)'), '', t('automatic'), t('Places further from the nearest point stay empty. Advantage: gaps and the outer edge do not get a height that nobody measured.'))
    : plain(state, 'maxEdge', t('Longest triangle edge (m; empty = automatic)'), '', t('automatic'), t('Leaves out triangles with longer edges. Advantage: gaps, lakes and the outer edge are not bridged with invented surface.'));
  edge.hint = cloud ? t('Larger gaps in the point cloud stay empty. Automatic: {n} times the median point distance.', { n: number(thiessen ? EDGE_FACTOR / 2 : EDGE_FACTOR) }) : t('Gaps (NoData) in the raster stay empty. Automatic: no further limit.');
  return [
    {
      id: 'select',
      type: 'segmented',
      label: t('Selection of the points'),
      value: select,
      options: [
        { value: 'all', label: t('All points'), title: cloud ? t('What it is: every point that is left after thinning goes into the surface, without a further selection.\nAdvantage: the full detail of the input. Disadvantage: the most points, so the slowest and largest result; flat areas get as many points as edges.') : t('What it is: every cell of the raster becomes a point, without a further selection.\nAdvantage: the full detail of the input. Disadvantage: the most points, so the slowest and largest result; flat areas get as many points as edges.') },
        { value: 'vip', label: 'VIP', title: t('What it is: Very Important Points. For every point the height is estimated from its neighbours; only points that differ clearly from it stay, i.e. ridges, edges, gullies and peaks.\nAdvantage: about a tenth of the points still shows the shapes of the terrain, fast and light. The deviation is not limited: long, evenly curved slopes can lose accuracy. If you need a guaranteed accuracy, choose Z tolerance.') },
        { value: 'tolerance', label: t('Z tolerance'), title: t('What it is: starts with few points and keeps adding the one with the largest height error until the surface is nowhere further than the tolerance from the input (as "Raster To TIN" in ArcGIS Pro).\nAdvantage: guaranteed accuracy with few points: many in rough terrain, few in flat areas. Takes longer than VIP.') },
      ],
      hint: hints[select],
    },
    // VIP und Z-Toleranz sind zwei Wege zum selben Ziel: es gilt immer nur einer (Vorgabe von Lukas, 2026-12-30).
    ...(vip ? vipFields(state.vipSet) : []),
    ...(select === 'tolerance' ? [tolerance] : []),
    ...(select === 'all' ? [] : [most]),
    edge,
  ];
}

/** Was entsteht: Layer, Höhenraster, Name. */
export const resultFields = (state) => [
  { id: 'layer', type: 'check', heading: t('Result'), label: state.method === 'thiessen' ? t('Cells as a layer') : t('TIN as a layer (editable, with symbology)'), value: state.layer },
  { id: 'raster', type: 'check', label: t('Also as a height raster'), value: state.raster },
  { id: 'name', type: 'text', label: t('Output name (temporary layer)'), value: state.name, placeholder: state.method === 'thiessen' ? t('Thiessen') : 'TIN' },
];

/** Seltene Einstellungen (nur im Pop-up des Werkzeugs). */
export const rareFields = (state, cloud) => [
  advanced(plain(state, 'rasterRes', cloud ? t('Cell size of the raster (m; empty = point spacing)') : t('Cell size of the height raster (m; empty = as the input)')), ''),
  advanced(plain(state, 'zFactor', t('Z factor'), t('Heights times this factor, e.g. 0.3048 for feet. Thresholds apply to the heights of the input.'), '1'), '1'),
  advanced(plain(state, 'spike', t('Remove outliers: difference to the neighbours over (m; empty = none)'), cloud ? t('Compared with the median height of the neighbouring points.') : t('Compared with the median height of the neighbouring cells; an outlier gets this median.'), '–', t('Removes single wrong heights (birds, reflections, matching errors) before the points are selected. Advantage: VIP and Z tolerance would otherwise treat exactly these points as important.')), ''),
  ...(state.method === 'thiessen' ? [] : [advanced(plain(state, 'maxSlope', t('Steepest triangle (°; empty = none)'), '', '–', t('Leaves out steeper triangles, e.g. house walls and the vertical sides of trees.')), '')]),
];
export const transparencyField = ({ transparency }) => advanced({ id: 'transparency', type: 'number', label: t('Transparency of the result (%)'), value: transparency, min: 0, max: 95, step: 5 }, 0);

/** Ein gemeinsames Feld übernehmen; false, wenn es keines ist. */
export function setTinField(state, id, value) {
  if (setVipField(state.vipSet, id, value)) return true;
  if (NUMBERS.includes(id)) state[id] = String(value).slice(0, 20);
  else if (id === 'layer' || id === 'raster') state[id] = Boolean(value);
  else if (id === 'transparency') state.transparency = Math.max(0, Math.min(95, Number(value) || 0));
  else if (id === 'name') state.name = String(value).slice(0, 120);
  else if (id === 'method' || id === 'select') state[id] = value;
  else return false;
  return true;
}

/** Eingaben prüfen; wirft mit Text. `tolerance`: Zahl, 'auto' oder null. */
export function tinSettings(state) {
  const values = Object.fromEntries(NUMBERS.map((id) => [id, numberOrNull(state[id])]));
  const { select, method } = state;
  // Ausgeblendete Felder gelten nicht.
  if (select !== 'tolerance') values.tolerance = null;
  if (select === 'all') values.maxPoints = null;
  if (method === 'thiessen') values.maxSlope = null;
  for (const id of NUMBERS) {
    const hidden = (select !== 'tolerance' && id === 'tolerance') || (select === 'all' && id === 'maxPoints') || (method === 'thiessen' && id === 'maxSlope');
    if (!hidden && state[id].trim() && !(values[id] > 0)) throw new Error(t('Thresholds: numbers greater than zero, or leave the field empty.'));
  }
  if (values.maxSlope >= 90) throw new Error(t('The steepest triangle must be below 90°.'));
  if (!state.layer && !state.raster) throw new Error(t('Choose at least one result: the layer or the height raster.'));
  let maxPoints = select === 'all' ? MAX_NODES : Math.round(values.maxPoints ?? 1_500_000);
  if (maxPoints < 3 || maxPoints > MAX_NODES) throw new Error(t('Maximum number of points: between 3 and {max}.', { max: count(MAX_NODES) }));
  if (select !== 'all' && cellLayer(state)) maxPoints = Math.min(maxPoints, MAX_FACES);
  return {
    ...values,
    method,
    select,
    maxPoints,
    zFactor: values.zFactor ?? 1,
    autoTolerance: select === 'tolerance' && !values.tolerance,
    maxFaces: cellLayer(state) ? MAX_FACES : 0,
    vip: select === 'vip' ? vipOptions(state.vipSet) : null,
  };
}

/** Der Rechenweg für die Metadaten; `input`: was nur der Datentyp kennt. */
export const tinMethodText = ({ set, stats, fit, input = [], built }) =>
  [
    set.method === 'thiessen' ? t('Thiessen polygons (Voronoi): height of the nearest point') : t('Delaunay triangulation, linear in the triangle'),
    ...input,
    set.spike ? t('outliers over {res} m removed', { res: number(set.spike) }) : '',
    set.vip ? vipText(set.vip, stats.threshold) : '',
    stats.tolerance ? `${t('Points added until the Z tolerance is reached (Garland & Heckbert 1995)')}, ${t('Z tolerance {res} m', { res: number(stats.tolerance, 3) })}` : '',
    Number.isFinite(stats.limit) ? (set.method === 'thiessen' ? t('largest distance to the point {res} m', { res: number(stats.limit) }) : t('longest edge {res} m', { res: number(stats.limit) })) : '',
    set.maxSlope ? t('triangles steeper than {deg}° left out', { deg: number(set.maxSlope) }) : '',
    set.zFactor !== 1 ? `${t('Z factor')} ${number(set.zFactor, 4)}` : '',
    fit ? t('RMSE {rmse} m, largest deviation {max} m from the input', { rmse: number(fit.rmse, 3), max: number(fit.max, 3) }) : '',
    built.method,
  ].filter(Boolean).join(' · ');

/** Kennzahlen; `first`/`last`: Zeilen, die nur der Datentyp kennt. */
export function tinReport({ set, stats, fit, built, first = [], last = [] }) {
  const thiessen = set.method === 'thiessen';
  const auto = (own) => (own ? '' : ` (${t('automatic')})`);
  return [
    ...first,
    ...(set.vip ? [{ label: t('VIP threshold'), value: `${metres(stats.threshold, 3)}${stats.capped ? ` (${t('raised by the maximum number of points')})` : auto(set.vip.threshold)}` }, { label: t('Important points'), value: count(stats.important) }] : []),
    ...(stats.tolerance ? [{ label: t('Z tolerance'), value: `${metres(stats.tolerance, 3)}${auto(set.tolerance)}` }] : []),
    { label: t('Points used'), value: count(stats.nodes) },
    { label: thiessen ? t('Cells') : t('Triangles'), value: count(stats.faces) },
    ...(Number.isFinite(stats.limit) ? [{ label: thiessen ? t('Largest distance to the point') : t('Longest edge'), value: `${metres(stats.limit)}${auto(set.maxEdge)}` }] : []),
    ...(!thiessen && (stats.long || stats.steep) ? [{ label: t('Left out'), value: [`${count(stats.long)} ${t('too long')}`, ...(set.maxSlope ? [`${count(stats.steep)} ${t('too steep')}`] : [])].join(' · ') }] : []),
    ...(set.spike ? [{ label: t('Outliers removed'), value: count(stats.removed) }] : []),
    ...(fit
      ? [
          { label: t('Deviation from the input (RMSE)'), value: metres(fit.rmse, 3) },
          { label: t('Largest deviation'), value: metres(fit.max, 3) },
        ]
      : []),
    ...built.rows,
    { label: t('Area (plan view)'), value: areaText(stats.area) },
    ...(thiessen ? [] : [{ label: t('Surface (3D)'), value: areaText(stats.surface) }]),
    { label: t('Height range'), value: `${metres(stats.min)} – ${metres(stats.max)}` },
    ...last,
  ];
}

/**
 * Die Ergebnisse ablegen (TIN bzw. Zellen, Höhenraster) und die Meldung dazu.
 * @returns {{kind: string, text: string}}
 */
export function publishTin(ctx, about, { state, set, title, tin, faces, grid, stats, built, warnings = [] }) {
  const thiessen = set.method === 'thiessen';
  const notes = [...warnings];
  if (!thiessen) addTinResult(ctx, about, { title, tin: state.layer ? tin : null, grid, stats });
  else if (grid) ctx.addAnalysisResult({ ...about, kind: 'grid', name: faces ? `${t('Height raster')} · ${title}` : title, grid, ramp: 'terrain', unit: 'm', info: `${t('Thiessen')} · ${number(grid.res, 3)} m · ${metres(stats.min, 1)} – ${metres(stats.max, 1)}` });
  if (faces) ctx.addAnalysisResult({ ...about, kind: 'lines', mesh: true, name: `${title} · ${t('cells')}`, lines: facesToLines(faces), color: '#ffd166', info: `${count(stats.faces)} ${t('cells')}` });
  if (set.maxFaces && !faces) notes.push(t('{n} cells are too many for a layer (at most {max}): choose VIP or a Z tolerance, a larger point spacing or cell size, or a smaller area.', { n: count(stats.faces), max: count(MAX_FACES) }));
  // Eine verfehlte Z-Toleranz soll nicht untergehen.
  if (stats.tolerance && stats.error > stats.tolerance) notes.push(t('The Z tolerance was not reached with {n} points (still {res} m off): allow more points.', { n: count(set.maxPoints), res: number(stats.error) }));
  notes.push(...built.warnings);
  const nothing = !grid && !faces && !(tin && state.layer);
  const listed = nothing ? '' : t('"Analysis-{name}" is listed under Temporary layers; the export symbol next to it saves it.', { name: title });
  return { kind: notes.length ? 'warn' : 'ok', text: [listed, ...notes].filter(Boolean).join(' ') };
}

/** Meldungen, die beide Werkzeuge kennen; sonst null. */
export function tinFailure({ code } = {}) {
  if (code === 'too-large') return t('The area is too large (at most 33 km wide): choose a smaller area.');
  if (code === 'no-faces') return t('No triangles left with these thresholds: allow longer edges.');
  return null;
}
