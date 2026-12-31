import { t } from '../i18n/index.js';
import { rampRgb } from '../data/colorRamps.js';
import { DIM, INK, MARGIN, pdfTable, startReport } from '../gisTools/reportPdf.js';
import { addMapToPdf, renderZonalMap, zonalMap } from '../gisTools/zonalReport.js';
import { overlay } from '../simulation/simulationReport.js';
import { boxRing } from '../simulation/slideModel.js';
import { css, layoutChart, lineChartSvg, runsOf, ticksOf, trendLine } from './cubeCharts.js';
import { coarsen, kendallP, seasonSpread, theilSen } from './cubeModel.js';
import { changeSpan } from './cubeScene.js';
import { flowArrows, flowHigh, flowSpan } from './flowRun.js';
import { areaSeries, areaText, cubeWarnings, flowSeries, flowText, iceMass, num, percent, signed, spanText, volumeText, zChange, zName, zRate, zText, zUnit } from './cubeText.js';

/**
 * @file Bericht des Data Cube (Pop-up und PDF), aufgebaut wie die übrigen
 * Berichte: Zusammenfassung, Grundlagen, Methode mit Quellen und Grenzen,
 * Kennzahlen, Zeitpunkte, Zeiträume, Höhenstufen, Diagramme, Karten.
 * @module dataCube/cubeReport
 */

const SOURCES = {
  cube: [
    'Augustin, H., Sudmanns, M., Tiede, D., Lang, S. & Baraldi, A. (2019): Semantic Earth Observation Data Cubes. Data 4(3), 102.',
    'Tiede, D., Baraldi, A., Sudmanns, M., Belgiu, M. & Lang, S. (2017): Architecture and prototypical implementation of a semantic querying system for big Earth observation image bases. European Journal of Remote Sensing 50(1), 452–463.',
    'Lewis, A. et al. (2017): The Australian Geoscience Data Cube – Foundations and lessons learned. Remote Sensing of Environment 202, 276–292.',
  ],
  lod: 'Brasington, J., Langham, J. & Rumsby, B. (2003): Methodological sensitivity of morphometric estimates of coarse fluvial sediment transport. Geomorphology 53, 299–316.',
  nmad: 'Höhle, J. & Höhle, M. (2009): Accuracy assessment of digital elevation models by means of robust statistical methods. ISPRS Journal of Photogrammetry and Remote Sensing 64, 398–406.',
  area: 'Rolstad, C., Haug, T. & Denby, B. (2009): Spatially integrated geodetic glacier mass balance and its uncertainty based on geostatistical analysis. Journal of Glaciology 55(192), 666–680.',
  shift: 'Nuth, C. & Kääb, A. (2011): Co-registration and bias corrections of satellite elevation data sets for quantifying glacier thickness change. The Cryosphere 5, 271–290.',
  trend: 'Sen, P. K. (1968): Estimates of the regression coefficient based on Kendall’s tau. JASA 63, 1379–1389. · Mann, H. B. (1945): Nonparametric tests against trend. Econometrica 13, 245–259.',
  fdr: 'Wilks, D. S. (2016): “The stippling shows statistically significant grid points”. BAMS 97, 2263–2273.',
  flow: [
    'Kääb, A. & Vollmer, M. (2000): Surface geometry, thickness changes and flow fields on creeping mountain permafrost: automatic extraction by digital image analysis. Permafrost and Periglacial Processes 11, 315–326.',
    'Heid, T. & Kääb, A. (2012): Evaluation of existing image matching methods for deriving glacier surface displacements globally from optical satellite imagery. Remote Sensing of Environment 118, 339–355.',
    'Rosenfeld, A., Hummel, R. A. & Zucker, S. W. (1976): Scene labeling by relaxation operations. IEEE Transactions on Systems, Man, and Cybernetics 6, 420–433.',
    'Westerweel, J. & Scarano, F. (2005): Universal outlier detection for PIV data. Experiments in Fluids 39, 1096–1100.',
  ],
  ice: 'Huss, M. (2013): Density assumptions for converting geodetic glacier volume change to mass change. The Cryosphere 7, 877–887.',
};
const SERIES = [31, 111, 181];
const TREND = [214, 110, 20];
/** Längere Seite der Karten im Bericht in Zellen. */
const MAP_SIDE = 1500;

/** Symmetrische Klassen der Änderung um die Nachweisgrenze: [−2s, −s, −s/2, −lod, lod, …]. */
export function changeClasses(span, lod) {
  const power = 10 ** Math.floor(Math.log10(span));
  const top = [1, 2, 2.5, 5, 10].map((k) => k * power).find((value) => value >= span * 0.8) ?? span;
  const digits = Math.max(0, 1 - Math.floor(Math.log10(Math.max(lod, top / 100, 1e-6))));
  const limit = Math.max(Number(lod.toFixed(digits)), 10 ** -digits);
  const steps = [top / 4, top / 2, top].filter((value) => value > limit * 1.2);
  const edges = [...steps.map((value) => -value).reverse(), -limit, limit, ...steps];
  const half = steps.length + 1;
  const colors = Array.from({ length: edges.length + 1 }, (_, i) => (i === half ? [238, 238, 238] : rampRgb('rdbu', i < half ? (0.42 * i) / Math.max(1, half - 1) : 0.58 + (0.42 * (i - half - 1)) / Math.max(1, half - 1)).map(Math.round)));
  return { edges, colors };
}
const classOf = (edges, value) => edges.filter((edge) => value > edge).length;

/** Karte der Fliessgeschwindigkeit (Median) mit Pfeilen; grau: unter der Nachweisgrenze. */
function flowOverlay(flow) {
  const { grid, speed, lod } = flow;
  const scale = Math.max(1, Math.min(24, Math.floor(MAP_SIDE / Math.max(grid.width, grid.height))));
  const canvas = globalThis.document?.createElement?.('canvas');
  const pen = canvas?.getContext?.('2d');
  if (!pen) return null;
  canvas.width = grid.width * scale;
  canvas.height = grid.height * scale;
  const high = flowHigh(flow);
  const edges = [lod, ...ticksOf(0, high, 10).filter((value) => value > lod * 1.2 && value < high)];
  const color = (k) => (k ? css(rampRgb('viridis', edges.length > 1 ? (k - 1) / (edges.length - 1) : 0.5)) : 'rgb(200, 200, 200)');
  speed.forEach((value, i) => {
    if (value !== value) return;
    pen.fillStyle = color(classOf(edges, value));
    pen.fillRect((i % grid.width) * scale, Math.floor(i / grid.width) * scale, scale, scale);
  });
  const at = ([x, y]) => [((x - grid.originX) / grid.res) * scale, ((grid.originY - y) / grid.res) * scale];
  pen.lineJoin = 'round';
  const stride = Math.max(1, Math.ceil(Math.max(grid.width, grid.height) / 45));
  for (const arrow of flowArrows({ ...flow, high }, { stride }))
    for (const [ink, width] of [['rgba(255, 255, 255, 0.9)', 0.2], ['rgb(20, 24, 32)', 0.09]]) {
      pen.strokeStyle = ink;
      pen.lineWidth = Math.max(1, width * scale * stride);
      pen.beginPath();
      [arrow.from, arrow.to, arrow.left, arrow.to, arrow.right].map(at).forEach(([x, y], i) => (i ? pen.lineTo(x, y) : pen.moveTo(x, y)));
      pen.stroke();
    }
  const text = (value) => num(value, high < 10 ? 1 : 0);
  const labels = [`< ${text(lod)}`, ...edges.slice(1).map((edge, i) => `${text(edges[i])} – ${text(edge)}`), `> ${text(edges.at(-1))}`];
  return {
    src: canvas.toDataURL('image/png'),
    bbox: [grid.originX, grid.originY - grid.height * grid.res, grid.originX + grid.width * grid.res, grid.originY],
    opacity: 1,
    legend: { cells: labels.map((label, k) => ({ color: color(k), label: `${label} m/${t('year')}` })), breaks: edges.map(text) },
    note: t('Grey: speed below the level of detection. Arrows: direction, length by speed. Empty: pattern not found again.'),
  };
}

/** Ein Bild eines Zeitpunkts als data:-Adresse, höchstens `MAP_SIDE` gross. */
export function photoOverlay(images, k, note) {
  const { grid, frames } = images;
  const full = globalThis.document?.createElement?.('canvas');
  const pen = full?.getContext?.('2d');
  if (!pen) return null;
  full.width = grid.width;
  full.height = grid.height;
  pen.putImageData(new ImageData(new Uint8ClampedArray(frames[k].buffer), grid.width, grid.height), 0, 0);
  const scale = Math.min(1, MAP_SIDE / Math.max(grid.width, grid.height));
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(grid.width * scale));
  small.height = Math.max(1, Math.round(grid.height * scale));
  const ctx = small.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(full, 0, 0, small.width, small.height);
  return { src: small.toDataURL('image/png'), bbox: [grid.originX, grid.originY - grid.height * grid.res, grid.originX + grid.width * grid.res, grid.originY], opacity: 1, legend: { cells: [], breaks: [] }, note };
}

/**
 * @param {object} cube aus cubeRun.js
 * @param {{name: string, mass: boolean, base: Array<{label, value}>, run: Array<{label, value}>}} info
 */
export function buildCubeReport(cube, info) {
  const { z, total, epochs, intervals, stable, flow } = cube;
  const height = z.kind === 'height';
  const [first, last] = [epochs[0], epochs.at(-1)];
  const swiss = cube.grid.epsg === 2056;
  const series = areaSeries(cube);
  const slope = epochs.length >= 3 ? theilSen(series.map((p) => p.x), series.map((p) => p.y), series.length, new Float64Array((series.length * (series.length - 1)) / 2)) : Number.NaN;
  const p = kendallP(series.map((point) => point.y));
  const spread = seasonSpread(epochs);
  const warnings = cubeWarnings(cube, spread);
  const clear = Math.abs(total.mean) > total.error;
  let figNo = 0;
  let tabNo = 0;
  const fig = (text) => `${t('Fig. {n}', { n: (figNo += 1) })} ${text}`;
  const tab = (text) => `${t('Tab. {n}', { n: (tabNo += 1) })} ${text}`;
  const captions = { base: tab(t('Data basis and assumptions')), figures: tab(t('Key figures')) };

  const summary = [
    t('{name} between {first} and {last} ({n} time steps, {years} years) on {area}.', { name: zName(z), first: first.label, last: last.label, n: epochs.length, years: num(cube.span, 1), area: areaText(total.area) }),
    clear
      ? t('Mean change {change} (95 % range), that is {rate}.', { change: zChange(z, total.mean, total.error), rate: zRate(z, total.rate, total.rateError) })
      : t('The mean change of {change} lies within its uncertainty (95 % range): no change is proven.', { change: zChange(z, total.mean, total.error) }),
    ...(height ? [t('Volume change {volume}.', { volume: volumeText(total.volume, total.volumeError) })] : []),
    t('{share} of the area changed by more than the level of detection of {lod}.', { share: percent(total.sigArea / total.area), lod: zText(z, total.lod) }),
    ...(cube.stats.trend?.limit !== undefined && epochs.length >= 5 ? [t('{share} of the cells show a significant trend.', { share: percent(cube.stats.trend.significant / Math.max(1, cube.stats.trend.tests)) })] : []),
    ...(flow ? [t('Surface flow speed: median {median}, at the fastest places {high} (95 % of the points are slower).', { median: flowText(flow.median), high: flowText(Math.max(...flow.pairs.map((pair) => pair.high || 0))) })] : []),
    ...warnings,
  ].join(' ');

  const method = [
    t('Every survey is read onto one common grid of cells; each cell is a time series (data cube x, y, z, t).'),
    height ? t('Heights: bilinear at the cell centres, from the overview that matches the cell size.') : t('Images: mean of the pixels inside a cell; from it the index is calculated.'),
    cube.set.common ? t('Only cells with data at every time step count, so all time steps refer to the same area.') : t('Each period uses the cells that have data at both times; the areas can differ.'),
    ...(stable
      ? [
          t('In the stable area ({area}) nothing should change. Every survey was compared there with {base}: the median difference was removed.', { area: areaText(stable.area), base: epochs[stable.base].label }),
          ...(cube.set.alignMode === 'full' ? [t('Before that the horizontal shift was found and removed (Nuth & Kääb 2011).')] : []),
          t('The spread of the remaining differences (NMAD) is the standard error of a change; the level of detection is 1.96 times this value (Brasington et al. 2003, Höhle & Höhle 2009).'),
        ]
      : height
        ? [t('Assumed accuracy of one height model: ±{sigma} m (1 σ). The level of detection of a change is 1.96 · √2 times this value (Brasington et al. 2003).', { sigma: num(cube.set.sigma, 2) })]
        : [t('Without a stable area the accuracy of the index is unknown; ranges are therefore 0.')]),
    ...(stable
      ? [t('Uncertainty of an area mean after Rolstad et al. (2009) with a correlation length of {length} m: errors only average out over larger distances. It includes the uncertainty of the correction.', { length: num(cube.set.correlation) })]
      : height
        ? [t('Means and volumes carry the full accuracy, because a height offset between two surveys does not average out over the area. With a stable area this range becomes much smaller.')]
        : []),
    ...(cube.stats.trend ? [t('Trend per cell: median of all pairwise slopes (Theil-Sen); significance after Mann-Kendall, exact up to 10 time steps, level {alpha} with control of the false discovery rate over all cells (Wilks 2016).', { alpha: num(cube.set.alpha, 2) })] : []),
    ...(info.mass && height ? [t('Mass from volume with 850 ± 60 kg/m³; valid for glaciers over at least 5 years (Huss 2013).')] : []),
    ...(flow
      ? [
          t('Flow velocity: around every measuring point ({spacing} m apart) a window of {window} m is searched in the next survey with normalised cross-correlation (Kääb & Vollmer 2000, Heid & Kääb 2012), in {source} of {pixel} m pixel size, first coarsely, then in full resolution, with sub-pixel accuracy. The local mean is subtracted first, so light and slope do not matter.', { spacing: num(flow.set.spacing), window: num(flow.set.window), source: flow.source === 'images' ? t('Aerial images') : t('Height models'), pixel: num(flow.pixel, 2) }),
          t('Up to eight possible matches per point are kept; the one that points with separate windows nearby confirm is taken (relaxation, Rosenfeld et al. 1976). Matches with a correlation below {corr}, without confirmation or differing strongly from their neighbours (Westerweel & Scarano 2005) are discarded.', { corr: num(flow.set.corr, 2) }),
          flow.stable ? t('The median movement in the stable area is subtracted from each period. The level of detection is 2.45 σ (95 % of a two-dimensional error); σ is the larger of two spreads (NMAD): in the stable area and between neighbouring points on the moving surface.') : t('Assumed positional accuracy of one survey: ±{sigma} m (1 σ); the level of detection of the speed follows from it.', { sigma: num(flow.set.sigma, 2) }),
        ]
      : []),
    `${t('Limits')}:`,
    ...(flow ? [t('Only the horizontal movement of the surface is measured, averaged over the period and the window. Errors of the orthophoto on changed terrain can feign movement, mainly at the edge of the image and on steep slopes.')] : []),
    height ? t('A surface model shows the surface with snow, trees and buildings. Height change of a glacier is melt, snow and ice flow together; only over the whole glacier does it equal the mass balance.') : t('An index shows how bright or coloured the surface looks, not a measured physical quantity.'),
    t('Nothing is interpolated between the time steps.'),
  ];
  const sources = [...SOURCES.cube, ...(stable || height ? [SOURCES.lod] : []), ...(stable ? [SOURCES.nmad, SOURCES.area] : []), ...(cube.set.alignMode === 'full' && stable ? [SOURCES.shift] : []), ...(cube.stats.trend ? [SOURCES.trend, SOURCES.fdr] : []), ...(info.mass && height ? [SOURCES.ice] : []), ...(flow ? SOURCES.flow : [])];

  const mass = info.mass && height ? iceMass(total) : null;
  const figures = [
    {
      title: `${t('Whole period')} · ${spanText(cube, total)}`,
      rows: [
        { label: t('Mean change (± 95 %)'), value: zChange(z, total.mean, total.error), strong: true },
        { label: t('Change per year (± 95 %)'), value: zRate(z, total.rate, total.rateError), strong: true },
        ...(height
          ? [
              { label: t('Volume change (± 95 %)'), value: volumeText(total.volume, total.volumeError), strong: true },
              { label: t('Gain / loss'), value: `${volumeText(total.up)} / ${volumeText(total.down)}` },
              { label: t('Gain / loss above the level of detection'), value: `${volumeText(total.sigUp)} / ${volumeText(total.sigDown)}` },
            ]
          : []),
        ...(mass ? [{ label: t('Mass change of the ice (± 95 %)'), value: `${signed(mass.mass, 3)} ± ${num(mass.error, 3)} Gt` }] : []),
        { label: t('Greatest decrease / increase of a cell'), value: `${zChange(z, total.min)} / ${zChange(z, total.max)}` },
        { label: t('Area with change above the level of detection'), value: `${areaText(total.sigArea)} (${percent(total.sigArea / total.area)})` },
      ],
    },
    {
      title: t('Trend of the area mean'),
      rows: [
        { label: t('Trend (Theil-Sen)'), value: Number.isFinite(slope) ? zRate(z, slope) : t('at least 3 time steps needed') },
        { label: t('Significance (Mann-Kendall)'), value: Number.isFinite(p) ? `${p < 0.001 ? 'p < 0.001' : `p = ${num(p, 3)}`} · ${p < cube.set.alpha ? t('significant') : t('not significant')}` : '–' },
        ...(cube.stats.trend ? [{ label: t('Cells with a significant trend'), value: `${percent(cube.stats.trend.significant / Math.max(1, cube.stats.trend.tests))} (p ≤ ${num(cube.stats.trend.limit, 4)})` }] : []),
      ],
    },
    {
      title: t('Accuracy'),
      rows: [
        { label: t('Level of detection per cell (95 %)'), value: zText(z, total.lod) },
        { label: t('Stable area'), value: stable ? `${stable.name} · ${areaText(stable.area)}` : t('none') },
        { label: t('Data at every time step'), value: percent(cube.stats.cells.all / Math.max(1, cube.stats.cells.any)) },
        { label: t('Greatest difference in season'), value: `${num(spread)} ${t('days')}` },
      ],
    },
    ...(flow
      ? [
          {
            title: t('Flow velocity of the surface'),
            rows: [
              { label: t('Flow speed (median)'), value: flowText(flow.median), strong: true },
              { label: t('Highest speed of a period'), value: flowText(Math.max(...flow.pairs.map((pair) => pair.max || 0))) },
              { label: t('Level of detection (95 %)'), value: flowText(flow.lod) },
              { label: t('Points found'), value: `${num(flow.n)} (${percent(flow.share, 0)})` },
              { label: t('Input'), value: `${flow.source === 'images' ? t('Aerial images') : t('Height models')} · ${num(flow.pixel, 2)} m` },
            ],
          },
        ]
      : []),
    { title: t('Calculation'), rows: info.run },
  ];

  const labelOf = (unit) => `${t('Change since {first}', { first: first.label })}${unit ? ` (${unit})` : ''}`;
  const trendPoints = trendLine(series, slope);
  const charts = [
    {
      caption: fig(t('Mean change of the area over time')),
      note: t('Bars: 95 % range. Dashed: trend (Theil-Sen).'),
      chart: { lines: [{ points: series, color: SERIES, dots: true }, ...(trendPoints ? [{ points: trendPoints, color: TREND, dash: true }] : [])], x: { label: t('Year'), years: true }, y: { label: labelOf(zUnit(z)), zero: true } },
    },
  ];
  const bands = cube.stats.bands.filter((band) => band.n * cube.grid.res ** 2 >= 1000);
  if (bands.length > 1)
    charts.push({
      caption: fig(t('Mean height change by elevation')),
      note: t('Elevation bands after the heights of {first}.', { first: first.label }),
      chart: { lines: [{ points: bands.map((band) => ({ x: (band.from + band.to) / 2, y: band.mean, label: `${num(band.from)} – ${num(band.to)} m: ${zChange(z, band.mean)}` })), color: SERIES, dots: true }], x: { label: t('Elevation (m)') }, y: { label: `${t('Mean change')} (m)`, zero: true } },
    });

  if (flow)
    charts.push({
      caption: fig(t('Flow speed over time')),
      note: flow.same ? t('Median of the {n} points found in every period; middle of the period, bars: 95 % range.', { n: num(flow.same) }) : t('Median of the points found in each period; the places differ, so compare with care. Bars: 95 % range.'),
      chart: { lines: [{ points: flowSeries(flow), color: SERIES, dots: true }], x: { label: t('Year'), years: true }, y: { label: `${t('Flow speed')} (m/${t('year')})`, zero: true } },
    });

  const tables = [
    {
      caption: tab(t('Time steps')),
      head: [t('Time step'), t('Coverage'), t('Mean'), t('Std. dev.'), ...(cube.set.threshold === null ? [] : [t('Area ≥ {value}', { value: num(cube.set.threshold, 2) })]), ...(stable ? [t('Height correction'), t('Position correction E / N')] : [])],
      rows: epochs.map((e, k) => [e.label, percent(e.cells / Math.max(1, cube.stats.cells.any), 0), zText(z, e.mean), zText(z, e.std), ...(cube.set.threshold === null ? [] : [areaText(e.above)]), ...(stable ? [k === stable.base ? t('reference survey') : zChange(z, -e.stable.bias), e.stable.shift ? `${signed(-e.stable.shift[0])} / ${signed(-e.stable.shift[1])} m` : '–'] : [])]),
    },
    {
      caption: tab(t('Change between the time steps (± 95 %)')),
      head: [t('Period'), t('Mean change'), t('Change per year'), ...(height ? [t('Volume')] : []), t('Level of detection')],
      rows: intervals.map((i) => [spanText(cube, i), zChange(z, i.mean, i.error), zRate(z, i.rate, i.rateError), ...(height ? [volumeText(i.volume, i.volumeError)] : []), zText(z, i.lod)]),
    },
    ...(bands.length > 1
      ? [{ caption: tab(t('Change by elevation band')), head: [t('Elevation (m)'), t('Area'), t('Mean change'), t('Volume')], rows: bands.map((b) => [`${num(b.from)} – ${num(b.to)}`, areaText(b.n * cube.grid.res ** 2), zChange(z, b.mean), volumeText(b.mean * b.n * cube.grid.res ** 2)]) }]
      : []),
  ];

  if (flow)
    tables.push({
      caption: tab(t('Flow velocity by period (m/year)')),
      head: [t('Period'), t('Median'), t('95 % slower than'), t('Level of detection'), t('Points found'), t('Offset removed E / N')],
      rows: flow.pairs.map((pair) => [flowSpan(flow, pair), `${num(pair.median, 1)} ± ${num(pair.error, 1)}`, num(pair.high, 1), num(pair.lod, 1), percent(pair.share, 0), pair.shift ? `${signed(pair.shift.dx)} / ${signed(pair.shift.dy)} m` : '–']),
    });

  // Karten: nur in LV95 (Hintergrund: Landeskarte).
  const box = [cube.grid.originX, cube.grid.originY - cube.grid.height * cube.grid.res, cube.grid.originX + cube.grid.width * cube.grid.res, cube.grid.originY];
  const polygon = cube.area.ring ?? boxRing(box);
  const pictures = [];
  if (swiss) {
    const { frame, frames } = cube;
    const k = Math.max(1, Math.ceil(Math.max(frame.width, frame.height) / MAP_SIDE));
    const change = coarsen(Float32Array.from(frames.at(-1), (value, i) => value - frames[0][i]), frame.width, frame.height, k);
    const { edges, colors } = changeClasses(changeSpan([frames[0], frames.at(-1)]), total.lod);
    const unit = zUnit(z) ? ` ${zUnit(z)}` : '';
    const name = (value) => `${signed(value, Math.abs(value) < 1 ? 2 : Math.abs(value) < 10 ? 1 : 0)}${unit}`;
    const labels = [`< ${name(edges[0])}`, ...edges.slice(1).map((edge, i) => `${name(edges[i])} … ${name(edge)}`), `> ${name(edges.at(-1))}`];
    const diff = overlay({ originX: frame.originX, originY: frame.originY, width: Math.ceil(frame.width / k), height: Math.ceil(frame.height / k), res: frame.res * k }, change, (value) => colors[classOf(edges, value)], { cells: colors.map((color, i) => ({ color: css(color), label: labels[i] })), breaks: edges.map(name) }, t('Grey: change below the level of detection.'));
    if (diff) pictures.push({ diff, text: `${t('Mean change')} ${zName(z)} · ${spanText(cube, total)}` });
    const speeds = flow && flowOverlay(flow);
    if (speeds) pictures.push({ diff: speeds, text: `${t('Flow speed (median)')} · ${flowSpan(flow, { from: flow.pairs[0].from, to: flow.pairs.at(-1).to })}` });
    if (cube.images)
      for (const at of [...new Set([0, cube.images.epochs.length - 1])]) {
        const photo = photoOverlay(cube.images, at, cube.images.epochs[at].items.map((item) => item.label).join('; '));
        if (photo) pictures.push({ diff: photo, text: `${t('Aerial image')} ${cube.images.epochs[at].label}` });
      }
  }
  const maps = pictures.map(({ diff, text }) => ({ diff, caption: fig(text), map: zonalMap(polygon, { diff, name: cube.area.name }) }));
  return {
    title: `Data Cube · ${info.name}`,
    meta: `Tell's Auge · ${new Date().toLocaleString('de-CH')}`,
    summary,
    base: info.base,
    method,
    source: sources.join(' · '),
    figures,
    captions,
    charts: charts.map((entry) => ({ ...entry, svg: lineChartSvg(entry.chart, { width: 460, height: 230, ink: '#3c444e', grid: '#dde1e6' }) })),
    tables,
    classes: [],
    polygon,
    areaName: cube.area.name,
    maps,
  };
}

/** Ein Diagramm im PDF, gleiche Achsen und Farben wie im Pop-up. */
function chartToPdf({ flow, need, paragraph }, { caption, note, chart }) {
  const height = 185;
  need(height + 60);
  paragraph(caption, { size: 10, bold: true, gap: 2 });
  const { page, W } = flow;
  const top = flow.y;
  const plot = layoutChart(chart, { width: W, height, pad: { l: 46, r: 8, t: 20, b: 30 } });
  if (!plot) return;
  const x = (value) => MARGIN + plot.sx(value);
  const y = (value) => top + plot.sy(value);
  const [left, right, bottom] = [MARGIN + plot.box.left, MARGIN + plot.box.right, top + plot.box.bottom];
  page.text(chart.y.label, MARGIN, top + 11, { size: 8, color: DIM });
  for (const tick of plot.y) {
    page.line(left, y(tick.value), right, y(tick.value), { color: tick.value === 0 ? DIM : [221, 225, 230], width: tick.value === 0 ? 0.8 : 0.4 });
    page.text(tick.label, left - 4, y(tick.value) + 2.8, { size: 8, color: DIM, align: 'right' });
  }
  page.line(left, bottom, right, bottom, { color: INK, width: 0.8 });
  for (const tick of plot.x) {
    page.line(x(tick.value), bottom, x(tick.value), bottom + 3, { color: INK, width: 0.5 });
    page.text(tick.label, x(tick.value), bottom + 12, { size: 8, color: DIM, align: 'center' });
  }
  page.text(chart.x.label, (left + right) / 2, bottom + 23, { size: 8, color: DIM, align: 'center' });
  for (const line of chart.lines) {
    const color = line.color.map(Math.round);
    // Strichbreite 0: nur die Punkte zeichnen.
    for (const run of line.width === 0 ? [] : runsOf(line.points))
      for (let i = 1; i < run.length; i += 1) {
        const [a, b] = [run[i - 1], run[i]];
        const [x1, y1, x2, y2] = [x(a.x), y(a.y), x(b.x), y(b.y)];
        const length = Math.hypot(x2 - x1, y2 - y1);
        const step = line.dash ? 8 : length;
        for (let d = 0; d < length; d += step) {
          const e = Math.min(length, d + (line.dash ? 5 : length));
          page.line(x1 + ((x2 - x1) * d) / length, y1 + ((y2 - y1) * d) / length, x1 + ((x2 - x1) * e) / length, y1 + ((y2 - y1) * e) / length, { color, width: 1.4 });
        }
      }
    for (const { x: px, y: py, error } of line.points) {
      if (!Number.isFinite(py)) continue;
      if (error > 0) {
        page.line(x(px), y(py - error), x(px), y(py + error), { color, width: 0.9 });
        for (const end of [py - error, py + error]) page.line(x(px) - 2.5, y(end), x(px) + 2.5, y(end), { color, width: 0.9 });
      }
      if (line.dots) page.rect(x(px) - 2.2, y(py) - 2.2, 4.4, 4.4, { fill: color });
    }
  }
  flow.y = top + height + 4;
  paragraph(note, { size: 8.5, gap: 6 });
}

/** Der Bericht als PDF (A4 hoch). */
export async function cubeReportPdf(report, { renderMap = renderZonalMap, fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  const doc = startReport(report);
  const { pdf, flow, need, paragraph, heading, finish } = doc;
  heading(t('Summary'));
  paragraph(report.summary);
  pdfTable(flow, need, report.captions.base, [{ width: 0.3 }, { width: 0.7 }], [{ rows: report.base.map((row) => ({ cells: [row.label, row.value] })) }]);
  heading(t('Method'));
  paragraph(report.method.join(' '), { size: 9 });
  paragraph(`${t('Source')}: ${report.source}`, { size: 8, color: DIM });
  pdfTable(flow, need, report.captions.figures, [{ width: 0.52 }, { width: 0.48, align: 'right' }], report.figures.map((group) => ({ title: group.title, rows: group.rows.map((row) => ({ cells: [row.label, row.value], bold: row.strong })) })), null, () => heading(t('Results')));
  for (const entry of report.charts) chartToPdf(doc, entry);
  for (const table of report.tables) {
    const first = table.head.length > 5 ? 0.18 : 0.26;
    const columns = table.head.map((_, i) => (i ? { width: (1 - first) / (table.head.length - 1), align: 'right' } : { width: first }));
    pdfTable(flow, need, table.caption, columns, [{ rows: table.rows.map((cells) => ({ cells })) }], table.head);
  }
  for (const { diff, caption } of report.maps) await addMapToPdf(pdf, flow, need, paragraph, { polygon: report.polygon, areaName: report.areaName, diff, captions: { map: caption } }, { renderMap, fetchImpl });
  return finish();
}
