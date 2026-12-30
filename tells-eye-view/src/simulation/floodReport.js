import { formatNumber, t } from '../i18n/index.js';
import { rampRgb } from '../data/colorRamps.js';
import { zonalMap } from '../gisTools/zonalReport.js';
import { clockText } from './floodView.js';
import { area, areaOf, areaUnit, chartSvg, css, num, overlay, percent, volume } from './simulationReport.js';

/**
 * @file Bericht des Hochwassers (Pop-up und PDF: simulationReport.js), aufgebaut wie der
 * Bericht der Zonenstatistik: Zusammenfassung, Tab. 1 Grundlagen und
 * Annahmen, Methode mit Quellen und Grenzen, Tab. 2 Kennzahlen, Abb. 1 Zu- und
 * Abfluss, Tab. 3 Fläche je Tiefenklasse, Karten der grössten Tiefe und der
 * Intensität. Karte und Tab. 3 tragen dieselben Farben.
 * @module simulation/floodReport
 */

const SOURCES = [
  'Toro, E. F. (2001): Shock-Capturing Methods for Free-Surface Shallow Flows. Wiley.',
  'Chen, G. & Noelle, S. (2017): A new hydrostatic reconstruction scheme based on subcell reconstructions. SIAM Journal on Numerical Analysis 55(2), 758–784.',
  'Chow, V. T. (1959): Open-Channel Hydraulics. McGraw-Hill.',
  'BWW, BRP, BUWAL (1997): Berücksichtigung der Hochwassergefahren bei raumwirksamen Tätigkeiten.',
];
/** Klassen der Wassertiefe (m), wie in den Schweizer Gefahrenkarten üblich. */
export const DEPTH_EDGES = Object.freeze([0.25, 0.5, 1, 2]);
const DEPTH_COLORS = Array.from({ length: DEPTH_EDGES.length + 1 }, (_, i) => rampRgb('water', i / DEPTH_EDGES.length).map(Math.round));
const INTENSITY_COLORS = [0, 0.5, 1].map((share) => rampRgb('intensity', share).map(Math.round));

const INFLOW = [31, 111, 181];
const OUTFLOW = [217, 115, 13];

const depthClass = (value) => DEPTH_EDGES.filter((edge) => value > edge).length;

/** Fläche und Volumen je Tiefenklasse (grösste Tiefe je Zelle). */
export function depthClasses(depth, res) {
  const cell = res * res;
  const rows = DEPTH_COLORS.map((color) => ({ color, area: 0, volume: 0 }));
  for (const value of depth) {
    if (value !== value) continue;
    const row = rows[depthClass(value)];
    row.area += cell;
    row.volume += value * cell;
  }
  return rows;
}

/**
 * @param {object} info
 * @param {string} info.name Name der Simulation
 * @param {string} info.areaName Perimeter
 * @param {number} info.area Fläche des Perimeters (m²)
 * @param {string} info.water Zufluss und/oder Regen als Text
 * @param {Array<{label, value}>} info.base Grundlagen und Annahmen (Tab. 1)
 * @param {Array<{label, value}>} info.run Angaben zur Rechnung (Tab. 2)
 * @param {object} info.out aus floodModel.js `floodResults`
 * @param {object} info.last letztes Zeitbild (Mengen)
 * @param {object} info.box Gitter der Ergebnisse
 * @param {number[][]|null} info.polygon Perimeter in LV95; null ausserhalb der Schweiz (keine Karte)
 * @param {number} info.time simulierte Zeit (s)
 * @param {number} info.threshold (cm)
 * @param {number} info.error Bilanzfehler (%)
 * @param {Array} info.series aus floodView.js `flowSeries`
 * @param {boolean} info.closed Rand geschlossen
 * @param {boolean} info.measured Messwerte als Eingang verwendet
 */
export function buildFloodReport(info) {
  const { out, last, box } = info;
  const part = (m3) => (last.inflow > 0 ? ` (${percent(m3 / last.inflow)})` : '');
  const flooded = (m2) => `${area(m2)} (${percent(out.flooded ? m2 / out.flooded : 0)})`;
  const speed = `${num(out.topSpeed, 1)} m/s`;
  const classes = depthClasses(out.depth, box.res);
  const largest = Math.max(...classes.map((row) => row.area));
  const labels = [`≤ ${DEPTH_EDGES[0]} m`, ...DEPTH_EDGES.map((edge, i) => (DEPTH_EDGES[i + 1] ? `${edge} – ${DEPTH_EDGES[i + 1]} m` : `> ${edge} m`))];
  const names = [t('weak', { context: 'intensity' }), t('medium', { context: 'intensity' }), t('strong', { context: 'intensity' })];
  const depthMap = info.polygon && overlay(box, out.depth, (value) => DEPTH_COLORS[depthClass(value)], { cells: DEPTH_COLORS.map((color, i) => ({ color: css(color), label: labels[i] })), breaks: DEPTH_EDGES.map((edge) => `${edge} m`) }, t('Greatest water depth in m'));
  const intensityMap = info.polygon && overlay(box, out.intensity, (value) => INTENSITY_COLORS[value - 1], { cells: INTENSITY_COLORS.map((color, i) => ({ color: css(color), label: names[i] })), breaks: ['0.5', '2'] }, t('Low, medium, high: limits 0.5 and 2 for depth (m) and depth × velocity (m²/s), BWW/BRP/BUWAL 1997'));
  const fig = (n, text) => `${t('Fig. {n}', { n })} ${text}`;
  const tab = (n, text) => `${t('Tab. {n}', { n })} ${text}`;
  const maps = info.polygon
    ? [
        { diff: depthMap || null, caption: fig(2, depthMap ? t('Greatest water depth') : t('Location of the polygon')) },
        ...(intensityMap ? [{ diff: intensityMap, caption: fig(3, t('Intensity of the flooding')) }] : []),
      ].map((entry) => ({ ...entry, map: zonalMap(info.polygon, { diff: entry.diff, name: info.areaName }) }))
    : [];
  const chart = {
    series: info.series,
    unit: 'm³/s',
    axis: t('Time (h:min)'),
    clock: clockText,
    lines: [
      { key: 'inflow', label: t('Water supplied'), color: INFLOW, dash: false },
      { key: 'outflow', label: t('Outflow at the perimeter'), color: OUTFLOW, dash: true },
    ],
  };
  return {
    title: info.name.startsWith(t('Flood')) ? info.name : `${t('Flood')} · ${info.name}`,
    meta: `Tell's Auge · ${new Date().toLocaleString('de-CH')}`,
    summary: [
      t('Assumed water: {water}. Within {time} h it floods {area} of the perimeter "{name}" ({share} of its area, from a depth of {depth} cm).', { water: info.water, time: clockText(info.time), area: area(out.flooded), name: info.areaName, share: percent(info.area ? out.flooded / info.area : 0), depth: formatNumber(info.threshold) }),
      t('The greatest depth is {depth}, the greatest velocity {speed}.', { depth: `${num(out.topDepth, 2)} m`, speed }),
      out.areas[3] > 0 ? t('High intensity occurs on {area}.', { area: area(out.areas[3]) }) : t('High intensity does not occur.'),
      t('An estimate without calibration, not an official hazard map.'),
    ].join(' '),
    base: info.base,
    method: [
      t('The two-dimensional shallow water equations are solved on every cell of the height model (explicit finite volumes, HLL flux, hydrostatic reconstruction; Toro 2001, Chen & Noelle 2017). Friction after Manning-Strickler with one value for the whole perimeter (Chow 1959).'),
      t('Intensity: the higher class of depth and depth × velocity counts (BWW, BRP, BUWAL 1997).'),
      `${t('Limits')}:`,
      t('The height model shows water bodies at the level of the survey day, not the river bed. The assumed discharge comes on top of it, so depths in the river itself are uncertain.'),
      t('Sewers, debris, driftwood, erosion and dam failure are not included; culverts and bridges only where they were opened.'),
      ...(info.closed ? [t('The edge is closed: the water dams up there.')] : []),
      ...(info.measured ? [t('Measured values are unchecked raw data (FOEN, MeteoSwiss).')] : []),
    ],
    source: SOURCES.join(' · '),
    figures: [
      {
        title: t('Flooding'),
        rows: [
          { label: t('Flooded area'), value: area(out.flooded), strong: true },
          { label: t('Greatest depth'), value: `${num(out.topDepth, 2)} m`, strong: true },
          { label: t('Greatest velocity'), value: speed },
        ],
      },
      { title: t('Intensity (share of the flooded area)'), rows: names.map((label, i) => ({ label, value: flooded(out.areas[i + 1]) })) },
      {
        title: t('Water balance'),
        rows: [
          { label: t('Water supplied'), value: volume(last.inflow) },
          { label: t('Flowed out over the edge'), value: `${volume(last.outflow)}${part(last.outflow)}` },
          { label: t('In the perimeter at the end'), value: `${volume(last.stored)}${part(last.stored)}` },
          ...(last.infiltrated > 0 ? [{ label: t('Infiltrated'), value: `${volume(last.infiltrated)}${part(last.infiltrated)}` }] : []),
          { label: t('Balance error'), value: `${formatNumber(Math.abs(info.error) < 0.005 ? 0 : info.error, { maximumFractionDigits: 2 })} %` },
        ],
      },
      { title: t('Calculation'), rows: info.run },
    ],
    chart,
    svg: chartSvg(chart),
    classes: classes
      .map((row, i) => ({ color: css(row.color), label: labels[i], share: percent(out.flooded ? row.area / out.flooded : 0), area: areaOf(row.area, largest), volume: num(row.volume), empty: !row.area }))
      .filter((row) => !row.empty),
    classHead: [t('Greatest depth'), t('Share of area'), `${t('Area')} (${areaUnit(largest)})`, `${t('Water volume')} (m³)`],
    captions: {
      base: tab(1, t('Data basis and assumptions')),
      figures: tab(2, t('Key figures')),
      chart: fig(1, t('Inflow and outflow over time')),
      histogram: t('Water supplied (source and rain) and outflow over the edge of the perimeter over time.'),
      classes: tab(3, t('Flooded area by greatest depth')),
    },
    polygon: info.polygon,
    areaName: info.areaName,
    maps,
  };
}
