import { formatNumber, t } from '../i18n/index.js';
import { rampRgb } from '../data/colorRamps.js';
import { zonalMap } from '../gisTools/zonalReport.js';
import { boxRing, scheidegger } from './slideModel.js';
import { area, areaOf, areaUnit, chartSvg, css, num, overlay, percent, volume } from './simulationReport.js';

/**
 * @file Bericht des Bergsturzes (Pop-up und PDF: simulationReport.js), gleich
 * aufgebaut wie der Bericht des Hochwassers: Grundlagen, Methode mit Quellen
 * und Grenzen, Kennzahlen (mit Fahrböschung), Geschwindigkeit über die Zeit,
 * Ablagerung je Klasse, Karten von Mächtigkeit, Geschwindigkeit, Ablagerung.
 * @module simulation/slideReport
 */

const SOURCES = {
  method: [
    'Toro, E. F. (2001): Shock-Capturing Methods for Free-Surface Shallow Flows. Wiley.',
    'Chen, G. & Noelle, S. (2017): A new hydrostatic reconstruction scheme based on subcell reconstructions. SIAM Journal on Numerical Analysis 55(2), 758–784.',
    'Hergarten, S. & Robl, J. (2015): Modelling rapid mass movements using the shallow water equations in Cartesian coordinates. Natural Hazards and Earth System Sciences 15, 671–685.',
    'Scheidegger, A. E. (1973): On the prediction of the reach and velocity of catastrophic landslides. Rock Mechanics 5, 231–236.',
  ],
  rock: 'Hungr, O. & Evans, S. G. (1996): Rock avalanche runout prediction using a dynamic model. Proc. 7th International Symposium on Landslides, 233–238.',
  ice: 'Sosio, R., Crosta, G. B., Chen, J. H. & Hungr, O. (2012): Modelling rock avalanche propagation onto glaciers. Quaternary Science Reviews 47, 23–40.',
  dry: 'Aaron, J. & McDougall, S. (2019): Rock avalanche mobility: The role of path material. Engineering Geology 257, 105126.',
};

/** Klassen der Mächtigkeit (m) und der Geschwindigkeit (m/s). */
export const THICKNESS_EDGES = Object.freeze([1, 2, 5, 10, 20]);
const SPEED_EDGES = Object.freeze([10, 20, 30, 50]);
const colorsOf = (ramp, edges) => Array.from({ length: edges.length + 1 }, (_, i) => rampRgb(ramp, i / edges.length).map(Math.round));
const THICKNESS_COLORS = colorsOf('debris', THICKNESS_EDGES);
const SPEED_COLORS = colorsOf('viridis', SPEED_EDGES);
const classOf = (edges, value) => edges.filter((edge) => value > edge).length;
const labelsOf = (edges, unit) => [`≤ ${edges[0]} ${unit}`, ...edges.map((edge, i) => (edges[i + 1] ? `${edge} – ${edges[i + 1]} ${unit}` : `> ${edge} ${unit}`))];

const TOP = [192, 57, 43];
const MEAN = [31, 111, 181];
const degrees = (tan) => (Math.atan(tan) * 180) / Math.PI;

/** Fläche und Volumen der Ablagerung je Klasse. */
export function depositClasses(deposit, res) {
  const cell = res * res;
  const rows = THICKNESS_COLORS.map((color) => ({ color, area: 0, volume: 0 }));
  for (const value of deposit) {
    if (value !== value) continue;
    const row = rows[classOf(THICKNESS_EDGES, value)];
    row.area += cell;
    row.volume += value * cell;
  }
  return rows;
}

/** Rechteck um alle erreichten Zellen und das Abbruchgebiet: [xmin, ymin, xmax, ymax]. */
function reachedBox({ originX, originY, width, res }, values, release) {
  const xs = release.map((p) => p[0]);
  const ys = release.map((p) => p[1]);
  const out = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  values.forEach((value, i) => {
    if (value !== value) return;
    const x = originX + (i % width) * res;
    const y = originY - Math.floor(i / width) * res;
    if (x < out[0]) out[0] = x;
    if (x + res > out[2]) out[2] = x + res;
    if (y - res < out[1]) out[1] = y - res;
    if (y > out[3]) out[3] = y;
  });
  return out;
}

/**
 * @param {object} info
 * @param {string} info.name Name der Simulation
 * @param {object} info.out aus slideModel.js `slideResults`
 * @param {object} info.built aus `buildSlideModel`
 * @param {object} info.box Gitter der Ergebnisse
 * @param {object} info.last letztes Zeitbild
 * @param {Array<{time, top, mean}>} info.series Geschwindigkeiten je Zeitbild
 * @param {number[][]} info.release Abbruchgebiet im Rechensystem
 * @param {boolean} info.swiss Karten in LV95 möglich
 * @param {string} info.mass Schlüssel der Sturzmasse
 * @param {number} info.density (kg/m³)
 * @param {number} info.bulking Auflockerung (Anteil)
 * @param {number} info.threshold (m)
 * @param {{time: number, atRest: boolean, stopped: boolean}} info.result
 * @param {Array<{label, value}>} info.base Grundlagen und Annahmen (Tab. 1)
 * @param {Array<{label, value}>} info.run Angaben zur Rechnung (Tab. 2)
 */
export function buildSlideReport(info) {
  const { out, built, box, last, series } = info;
  const { release } = built;
  const loose = release.volume * (1 + info.bulking);
  const tan = out.reach > 0 ? out.drop / out.reach : 0;
  const expected = scheidegger(release.volume);
  const lost = loose > 0 ? last.outflow / loose : 0;
  const error = loose > 0 ? (100 * (loose - last.stored - last.outflow)) / loose : 0;
  const metres = (value, digits = 0) => `${num(value, digits)} m`;
  const speed = `${num(out.topSpeed, 0)} m/s (${num(out.topSpeed * 3.6)} km/h)`;
  const slope = (value) => `${num(value, 2)} (${num(degrees(value), 1)}°)`;
  const classes = depositClasses(out.deposit, box.res);
  const largest = Math.max(...classes.map((row) => row.area));
  const labels = labelsOf(THICKNESS_EDGES, 'm');
  const legend = (colors, edges, unit) => ({ cells: colors.map((color, i) => ({ color: css(color), label: labelsOf(edges, unit)[i] })), breaks: edges.map((edge) => `${edge} ${unit}`) });
  const map = (values, colors, edges, unit, note) => info.swiss && overlay(box, values, (value) => colors[classOf(edges, value)], legend(colors, edges, unit), note);
  const fig = (n, text) => `${t('Fig. {n}', { n })} ${text}`;
  const tab = (n, text) => `${t('Tab. {n}', { n })} ${text}`;
  const extent = info.swiss ? boxRing(reachedBox(box, out.thickness, info.release)) : null;
  const pictures = info.swiss
    ? [
        { diff: map(out.thickness, THICKNESS_COLORS, THICKNESS_EDGES, 'm', t('Greatest thickness of the moving mass in m')), text: t('Greatest thickness of the moving mass') },
        { diff: map(out.speed, SPEED_COLORS, SPEED_EDGES, 'm/s', t('Greatest velocity along the slope in m/s')), text: t('Greatest velocity of the mass') },
        { diff: map(out.deposit, THICKNESS_COLORS, THICKNESS_EDGES, 'm', t('Thickness of the deposit in m')), text: t('Thickness of the deposit at the end') },
      ]
    : [];
  const drawn = pictures.filter((entry) => entry.diff);
  const maps = (drawn.length ? drawn : pictures.slice(0, 1).map(() => ({ diff: null, text: t('Location of the release area') }))).map(({ diff, text }, i) => ({
    diff,
    caption: fig(i + 2, text),
    map: zonalMap(info.release, { diff, name: t('Release area'), extent }),
  }));
  const chart = {
    series,
    unit: 'm/s',
    axis: t('Time (s)'),
    clock: (seconds) => num(seconds),
    lines: [
      { key: 'top', label: t('Greatest velocity'), color: TOP, dash: false },
      { key: 'mean', label: t('Mean of the whole mass'), color: MEAN, dash: true },
    ],
  };
  const duration = `${num(info.result.time)} s`;
  return {
    title: info.name.startsWith(t('Rock avalanche')) ? info.name : `${t('Rock avalanche')} · ${info.name}`,
    meta: `Tell's Auge · ${new Date().toLocaleString('de-CH')}`,
    summary: [
      t('Assumed release: {volume} ({thickness} m thick on average on {area}). The mass drops {drop} and reaches {reach} from the scarp; it covers {covered}.', { volume: volume(release.volume), thickness: formatNumber(release.volume / release.area, { maximumFractionDigits: 1 }), area: area(release.area), drop: metres(out.drop), reach: metres(out.reach), covered: area(out.reached) }),
      t('The greatest velocity is {speed}, the greatest thickness of the deposit {thickness}.', { speed, thickness: metres(out.topDeposit, 1) }),
      info.result.atRest ? t('The mass comes to rest after {time}.', { time: duration }) : t('After {time} the mass is still moving: increase the greatest duration.', { time: duration }),
      ...(lost > 0.01 ? [t('{share} of the mass leave the perimeter: the real reach is greater, choose a larger perimeter.', { share: percent(lost) })] : []),
      t('An estimate without calibration, not an official hazard map.'),
    ].join(' '),
    base: info.base,
    method: [
      t('The release mass detaches at once and flows as a thin layer over the height model: depth-averaged shallow flow equations on every cell (explicit finite volumes, HLL flux, hydrostatic reconstruction; Toro 2001, Chen & Noelle 2017), corrected for steep slopes (Hergarten & Robl 2015).'),
      t('Friction after Voellmy: a dry part µ, which lets the mass come to rest, and a part that grows with the square of the velocity (ξ).'),
      { rock: t('The values µ 0.10 and ξ 500 m/s² reproduced the reach of 70 % of 23 rock avalanches within about 10 % (Hungr & Evans 1996). The values used here for rock and ice (µ 0.12, ξ 2000 m/s²) were calibrated on the event in Blatten (28 May 2025, 9.3 million m³): deposit from the aerial image and surface model of swisstopo (30 May 2025), duration from the seismic record.'), ice: t('For rock avalanches on glaciers µ 0.03–0.10 and ξ 1000–2000 m/s² were found (Sosio et al. 2012).'), dry: t('On dry bedrock µ 0.35–0.45 was found (Aaron & McDougall 2019); ξ is assumed.') }[info.mass],
      t('The travel angle compares height and distance between scarp and toe (straight line); the expected value for this volume follows Scheidegger (1973).'),
      `${t('Limits')}:`,
      t('Volume and shape of the release are assumed. Erosion of material along the path, melting of ice, water, single falling blocks, the air blast, dammed rivers and following debris flows are not included.'),
      t('In the 3D animation the mass, its thickness and its velocity are calculated; boulders and dust clouds are an illustration.'),
    ],
    source: [...SOURCES.method, SOURCES[info.mass]].join(' · '),
    figures: [
      {
        title: t('Release'),
        rows: [
          { label: t('Volume (solid)'), value: volume(release.volume), strong: true },
          { label: t('Volume after loosening (+{share})', { share: percent(info.bulking, 0) }), value: volume(loose) },
          { label: t('Release area'), value: area(release.area) },
          { label: t('Thickness, mean / greatest'), value: `${metres(release.volume / release.area, 1)} / ${metres(release.greatest, 1)}` },
        ],
      },
      {
        title: t('Reach'),
        rows: [
          { label: t('Height difference H, scarp to toe'), value: metres(out.drop) },
          { label: t('Horizontal distance L'), value: metres(out.reach), strong: true },
          { label: t('Travel angle H/L'), value: slope(tan), strong: true },
          { label: t('Expected for this volume (Scheidegger 1973)'), value: slope(expected) },
          { label: t('Reached area'), value: area(out.reached) },
        ],
      },
      {
        title: t('Movement'),
        rows: [
          { label: t('Greatest velocity (slower on 99 % of the area)'), value: speed, strong: true },
          { label: t('Greatest thickness while moving'), value: metres(out.topThickness, 1) },
          { label: t('Greatest pressure ρ·v² (ρ {density} kg/m³)', { density: num(info.density) }), value: `${num((info.density * out.topSpeed ** 2) / 1000)} kPa` },
          { label: t('Duration until rest'), value: info.result.atRest ? duration : `> ${duration}` },
        ],
      },
      {
        title: t('Deposit'),
        rows: [
          { label: t('Greatest thickness'), value: metres(out.topDeposit, 1), strong: true },
          { label: t('Covered area'), value: area(out.depositArea) },
          { label: t('Left the perimeter'), value: `${volume(last.outflow)} (${percent(lost)})` },
          { label: t('Balance error'), value: `${formatNumber(Math.abs(error) < 0.005 ? 0 : error, { maximumFractionDigits: 2 })} %` },
        ],
      },
      { title: t('Calculation'), rows: info.run },
    ],
    chart,
    svg: chartSvg(chart),
    classes: classes
      .map((row, i) => ({ color: css(row.color), label: labels[i], share: percent(out.depositArea ? row.area / out.depositArea : 0), area: areaOf(row.area, largest), volume: num(row.volume), empty: !row.area }))
      .filter((row) => !row.empty),
    classHead: [t('Thickness of the deposit'), t('Share of area'), `${t('Area')} (${areaUnit(largest)})`, `${t('Volume')} (m³)`],
    captions: {
      base: tab(1, t('Data basis and assumptions')),
      figures: tab(2, t('Key figures')),
      chart: fig(1, t('Velocity of the mass over time')),
      histogram: t('Greatest velocity (99 % of the mass are slower) and mean velocity over time.'),
      classes: tab(3, t('Deposit by thickness')),
    },
    polygon: info.swiss ? info.release : null,
    extent,
    areaName: t('Release area'),
    maps,
  };
}
