import { inSwissPerimeter } from '../data/lv95.js';
import { formatNumber, t } from '../i18n/index.js';
import { cloudTitle, createCloudModelTool } from './cloudModelTool.js';
import { advanced } from './environment.js';
import { frameText } from './pointCloudTools.js';
import { rowMask } from './ringMask.js';
import { colorsFromCog, colorsFromSwissimage } from './splatColors.js';
import { SPLAT_STYLE, colorSourceText, heightRange, mergeSplatStyle, placeModel } from './splatLayer.js';
import { DISPLAY_FIELDS, displayPatch } from './sceneStyle.js';

/**
 * @file Ribbon ▸ DEM-PointCloud Tools ▸ 3D-Splatting: jeder Punkt einer
 * Punktwolke wird eine kleine, flache Scheibe mit Ausdehnung und Ausrichtung
 * (splatModel.js). Millionen davon überlappen sich, und das Auge sieht eine
 * geschlossene, texturierte Oberfläche, ohne dass Punkte vermascht sind. Das
 * Ergebnis steht in 3D in der Karte (splatScene.js); es ist eine Darstellung,
 * kein Datenmodell.
 *
 * Farben: RGB der Datei; fehlt es (swisstopo bis 2025), das Orthofoto derselben
 * Befliegung, sonst SWISSIMAGE, sonst die Höhe (splatColors.js).
 * @module gisTools/splatTool
 */

const LIMITS = [0.5, 1, 2, 3, 5];
/** So viel mehr Punkte dürfen gelesen werden, damit nach dem Ausdünnen die gewünschte Zahl bleibt. */
const SPARE = 2.5;
const MAX_READ = 12_500_000;
/** Ein Bild gilt ab diesem Anteil gefärbter Scheiben. */
const ENOUGH = 0.5;
const number = (value, digits = 2) => formatNumber(value, { maximumFractionDigits: digits });
const COLORS = { auto: () => t('Automatic (RGB, else orthophoto)'), rgb: () => colorSourceText('rgb'), ortho: () => colorSourceText('ortho'), swissimage: () => colorSourceText('swissimage'), height: () => colorSourceText('height'), class: () => colorSourceText('class') };

/** Punkte sammeln, höchstens etwa `most`; mehr werden gleichmässig zufällig ausgedünnt. */
export function createCollector({ ring = null, test = () => true } = {}) {
  const parts = [];
  let count = 0;
  let colored = 0;
  return {
    add(xs, ys, zs, cls, n, rgb = null) {
      const keep = new Uint32Array(n);
      let kept = 0;
      for (let i = 0; i < n; i += 1) if (test(cls[i], zs[i]) && (!ring || rowMask(ring, ys[i])(xs[i]))) keep[kept++] = i;
      if (!kept) return;
      const part = { x: new Float64Array(kept), y: new Float64Array(kept), z: new Float64Array(kept), cls: new Uint8Array(kept), rgb: rgb && new Uint8Array(kept * 3) };
      for (let k = 0; k < kept; k += 1) {
        const i = keep[k];
        part.x[k] = xs[i];
        part.y[k] = ys[i];
        part.z[k] = zs[i];
        part.cls[k] = cls[i];
        if (rgb) for (let c = 0; c < 3; c += 1) part.rgb[k * 3 + c] = rgb[i * 3 + c];
      }
      parts.push(part);
      count += kept;
      if (rgb) colored += kept;
    },
    finish(most) {
      const share = Math.min(1, most / Math.max(1, count));
      const total = Math.ceil(count * share);
      const hasColor = colored > count / 2;
      const out = { x: new Float64Array(total), y: new Float64Array(total), z: new Float64Array(total), cls: new Uint8Array(total), rgb: hasColor ? new Uint8Array(total * 3) : null };
      let [at, seen, seed] = [0, 0, 1];
      for (const part of parts)
        for (let i = 0; i < part.x.length; i += 1) {
          // Genau `total` von `count` Punkten, jeder mit gleicher Wahrscheinlichkeit (Knuth, Algorithmus S).
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          const wanted = (seed / 4294967296) * (count - seen) < total - at;
          seen += 1;
          if (!wanted) continue;
          out.x[at] = part.x[i];
          out.y[at] = part.y[i];
          out.z[at] = part.z[i];
          out.cls[at] = part.cls[i];
          if (hasColor) for (let c = 0; c < 3; c += 1) out.rgb[at * 3 + c] = part.rgb ? part.rgb[i * 3 + c] : 150;
          at += 1;
        }
      return { points: out, seen: count };
    },
  };
}

/** Orthofoto der Befliegung, zu der eine Punktwolke gehört, oder null. */
function orthoOf(ctx, cloud) {
  const flight = cloud.id.endsWith('|pointcloud') ? (ctx.index.entries?.() ?? []).find((entry) => `${entry.id}|pointcloud` === cloud.id) : null;
  return flight?.dop ?? flight?.qdop ?? null;
}

export function createSplatTool(ctx, { createWorker = () => new Worker(new URL('./splat.worker.js', import.meta.url), { type: 'module' }), fromCog = colorsFromCog, fromSwissimage = colorsFromSwissimage, ...rest } = {}) {
  /**
   * Farben je Scheibe nach der Wahl; "Automatisch" nimmt die erste Quelle, die reicht.
   * @returns {Promise<{source: string, rgb: Uint8Array|null, share: number}>}
   */
  async function colorize(model, { state, cloud, signal, progress }) {
    const { frame } = cloud;
    const wish = state.colors;
    const inSwitzerland = () => frame.epsg === 2056 && inSwissPerimeter(model.origin[0], model.origin[1]);
    const image = async (source) => {
      progress(0.8, t('Reading the colours: {source} …', { source: colorSourceText(source) }));
      const options = { fetchImpl: ctx.fetchImpl, signal, onProgress: (value) => progress(0.8 + 0.2 * value) };
      if (source === 'swissimage') return fromSwissimage(model, frame.crs.inverse, options);
      return fromCog(await ctx.getCog(orthoOf(ctx, cloud)), model, options);
    };
    if (model.rgb && (wish === 'auto' || wish === 'rgb')) return { source: 'rgb', rgb: model.rgb, share: 1 };
    if (wish === 'rgb') throw new Error(t('This point cloud has no RGB: choose another colour source.'));
    if (wish === 'height' || wish === 'class') return { source: wish, rgb: model.rgb, share: 1 };
    if (wish === 'ortho' && !orthoOf(ctx, cloud)) throw new Error(t('No orthophoto of the same flight for this point cloud: choose another colour source.'));
    if (wish === 'swissimage' && !inSwitzerland()) throw new Error(t('SWISSIMAGE exists only in Switzerland: choose another colour source.'));
    const sources = wish === 'auto' ? [orthoOf(ctx, cloud) && 'ortho', inSwitzerland() && 'swissimage'].filter(Boolean) : [wish];
    for (const source of sources) {
      try {
        const { rgb, share } = await image(source);
        if (share >= ENOUGH || (wish !== 'auto' && share > 0)) return { source, rgb, share };
        if (wish !== 'auto') throw new Error(t('The image has no data in this area: choose another colour source.'));
      } catch (error) {
        if (wish !== 'auto' || error?.name === 'AbortError') throw error;
        console.warn('[Splatting] colours not available:', source, error);
      }
    }
    return { source: 'height', rgb: null, share: 1 };
  }

  async function run(job) {
    const { state, cloud, area, signal, progress, test, most, read, work } = job;
    const wanted = Number(state.limit) * 1e6;
    const collector = createCollector({ ring: area.ring, test });
    const got = await read(area.bbox, { color: true, maxPoints: Math.min(most, wanted * SPARE), onPoints: collector.add }, 0.4);
    const { points, seen } = collector.finish(wanted);
    if (points.x.length < 4) throw Object.assign(new Error(), { code: 'no-points' });
    progress(0.4, t('Calculating size and orientation of the discs …'));
    const model = await work('splats', { points, options: { neighbours: Number(state.neighbours), outliers: state.outliers ? 6 : 0 } }, 0.4, 0.8);
    if (!model.count) throw Object.assign(new Error(), { code: 'no-points' });
    const { source, rgb, share } = await colorize(model, job);
    signal.throwIfAborted();
    model.rgb = rgb;
    const { frame } = cloud;
    const name = state.name.trim() || `${t('3D splatting')} · ${cloudTitle(cloud)}`;
    const byImage = !['height', 'class'].includes(source);
    const id = ctx.addAnalysisResult({
      kind: 'splat',
      name,
      model,
      place: placeModel(model, frame),
      epsg: frame.epsg,
      ramp: 'height',
      range: heightRange(model),
      symbology: { ...state.style, colors: byImage ? 'photo' : source },
      opacity: 1 - state.transparency / 100,
      info: `${number(model.count)} ${t('discs')} · ${colorSourceText(source)}`,
      source: `${t('Point cloud')} ${cloud.label}`,
      origin: cloud.about,
      credit: cloud.id.startsWith('import:') && source !== 'swissimage' ? '' : '© swisstopo',
      method: t('3D splatting: one oriented elliptical disc per point (normal and size from the {k} nearest neighbours, principal component analysis); a visualisation, not a surface model. Colours: {source}.', { k: number(state.neighbours), source: colorSourceText(source) }),
    });
    if (!id) throw new Error(t('The result layer is not available.'));
    return {
      text: t('"Analysis-{name}" stands in 3D on the globe and is listed under Temporary layers. Size, softness and colours: Symbology.', { name }),
      rows: [
        { label: t('Point cloud'), value: cloud.label },
        { label: t('Points read'), value: `${number(seen)} (${t('octree depth {d}', { d: got.depth })})` },
        { label: t('Discs'), value: number(model.count) },
        ...(model.dropped ? [{ label: t('Outliers removed'), value: number(model.dropped) }] : []),
        { label: t('Median point distance'), value: `${number(model.spacing)} m` },
        { label: t('Colours'), value: `${colorSourceText(source)}${share < 0.995 ? ` (${number(share * 100, 0)} %)` : ''}` },
        { label: t('Reference system'), value: frameText(frame) },
      ],
    };
  }

  return createCloudModelTool(ctx, {
    id: 'pc-splat',
    icon: 'grain',
    startLabel: () => t('3D splatting'),
    note: () => t('Draws every point as a small, flat, oriented disc (splat). The discs overlap, so the eye sees a closed, textured surface although no points are connected. A visualisation in the map, not a data model.'),
    defaults: { colors: 'auto', limit: '2', neighbours: '12', outliers: true, style: SPLAT_STYLE },
    maxPoints: MAX_READ,
    createWorker,
    run,
    fields: (state) => [
      {
        id: 'colors',
        type: 'select',
        label: t('Colours'),
        title: t('Where the discs get their colour from. Automatic: RGB of the point cloud; if it has none (swisstopo until 2025), the orthophoto of the same flight, else SWISSIMAGE.'),
        value: state.colors,
        options: Object.entries(COLORS).map(([value, label]) => ({ value, label: label() })),
        hint: ['ortho', 'swissimage'].includes(state.colors) ? t('An image from above: walls and the underside of trees get the colour of the edge above them.') : '',
      },
      {
        id: 'limit',
        type: 'select',
        label: t('Discs at most'),
        title: t('More discs show more detail and need more graphics memory (about 32 MB per million). A smaller perimeter gives every point its own disc.'),
        value: state.limit,
        options: LIMITS.map((value) => ({ value: String(value), label: t('{n} million', { n: number(value) }) })),
      },
      ...DISPLAY_FIELDS.splat(state.style, SPLAT_STYLE),
      advanced({ id: 'neighbours', type: 'select', label: t('Neighbours per point'), title: t('From how many nearest points the size and orientation of a disc are calculated. Few: sharp edges. Many: smoother surface with noisy points.'), value: state.neighbours, options: ['6', '8', '12', '16', '24', '32'].map((value) => ({ value, label: value })) }, '12'),
      advanced({ id: 'outliers', type: 'check', label: t('Remove single outliers'), title: t('Removes points whose distance to their neighbours is far above the average (birds, multipath), like filters.outlier in PDAL.'), value: state.outliers }, true),
    ],
    set(state, id, value) {
      if (id === 'colors' && Object.hasOwn(COLORS, value)) state.colors = value;
      else if (id === 'limit' && LIMITS.includes(Number(value))) state.limit = String(value);
      else if (id === 'neighbours' && Number(value) >= 6 && Number(value) <= 32) state.neighbours = String(value);
      else if (id === 'outliers') state.outliers = Boolean(value);
      else if (displayPatch(id, value)) state.style = mergeSplatStyle(state.style, displayPatch(id, value));
    },
    ...rest,
  });
}
