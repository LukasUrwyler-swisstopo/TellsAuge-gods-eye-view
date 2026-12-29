import { formatDate, formatNumber, t } from '../i18n/index.js';
import { crsSync, inSwissArea, transformBox } from '../data/crsRegistry.js';
import { dataTypeName } from '../data/cogBands.js';
import { periodOf } from '../export/layerMetadata.js';
import { kindOf, measureGeometry } from './geometry.js';

/**
 * @file Alles über einen Layer für das Pop-up "Layer-Eigenschaften", nach
 * Registern geordnet wie in ArcGIS Pro und QGIS: Quelle, Ausdehnung,
 * Koordinatensystem, Raster bzw. Punktwolke, Felder, Metadaten. Ein Layer
 * beschreibt sich mit einem `descriptor`; hier werden daraus Abschnitte mit
 * Zeilen. Was unbekannt ist, steht als "unbekannt" da oder fehlt, geraten wird
 * nichts.
 *
 * `descriptor`: `{general, source, links, bbox, approx, box, epsg, heights,
 * cog, resolved, grid, res, unit, cloud, vector, stac, about}`; `about` ist die
 * aufgelöste Angabe der Exporte (export/layerMetadata.js).
 * @module features/layerDetails
 */

/** So viele Geometrien werden für Fläche und Länge höchstens ausgemessen. */
const MAX_MEASURED = 20_000;

const row = (label, value) => (value === null || value === undefined || value === '' ? null : { label, value: String(value) });
const rows = (...list) => list.flat().filter(Boolean);
const number = (value, digits = 2) => formatNumber(value, { maximumFractionDigits: digits });
const fixed = (value, digits) => formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const metres = (value) => (value >= 10_000 ? `${number(value / 1000, 2)} km` : `${number(value, 2)} m`);
const squareMetres = (value) => (value >= 100_000 ? `${number(value / 1e6, 3)} km²` : `${number(value, 1)} m²`);

function boxSection(box, crs) {
  const degrees = crs.geographic;
  const text = (value) => (degrees ? `${fixed(value, 6)}°` : `${fixed(value, 2)} m`);
  return {
    title: `${crs.name} (EPSG:${crs.epsg})`,
    rows: rows(
      row(t('North (top)'), text(box[3])),
      row(t('West (left)'), text(box[0])),
      row(t('East (right)'), text(box[2])),
      row(t('South (bottom)'), text(box[1])),
      row(t('Centre'), `${text((box[0] + box[2]) / 2)} / ${text((box[1] + box[3]) / 2)}`),
      degrees ? null : row(t('Width × height'), `${metres(box[2] - box[0])} × ${metres(box[3] - box[1])}`),
      degrees ? null : row(t('Area of the rectangle'), squareMetres((box[2] - box[0]) * (box[3] - box[1]))),
    ),
  };
}

/** Ausdehnung im System der Daten, in LV95 (Schweiz) und in WGS 84. */
export function extentSections({ bbox, box, epsg }) {
  if (!bbox) return [];
  const wgs84 = crsSync(4326);
  const systems = [...new Set([epsg, inSwissArea(bbox) ? 2056 : null, 4326].filter(Boolean))].map(crsSync).filter(Boolean);
  return systems
    .map((crs) => {
      const own = crs.epsg === epsg && box ? box : transformBox(bbox, wgs84, crs);
      return own && boxSection(own, crs);
    })
    .filter(Boolean);
}

const METHODS = { somerc: 'Swiss Oblique Mercator', utm: 'Transverse Mercator (UTM)', tmerc: 'Transverse Mercator', merc: 'Mercator', laea: 'Lambert Azimuthal Equal Area', lcc: 'Lambert Conformal Conic', aea: 'Albers Equal Area', stere: 'Stereographic', sterea: 'Oblique Stereographic', omerc: 'Oblique Mercator', cass: 'Cassini-Soldner', krovak: 'Krovak' };
const ELLIPSOIDS = { bessel: 'Bessel 1841', GRS80: 'GRS 1980', WGS84: 'WGS 84', intl: 'International 1924', airy: 'Airy 1830', krass: 'Krassowski 1940', clrk66: 'Clarke 1866', clrk80: 'Clarke 1880' };

/** Gebräuchliche Höhensysteme mit EPSG-Code (epsg.org), erkannt am Namen oder am Code. */
const HEIGHT_SYSTEMS = [
  { epsg: 5728, name: 'LN02', full: 'Landesnivellement 1902 (LN02)', match: /\bLN\s?02\b/i },
  { epsg: 5729, name: 'LHN95', full: 'Landeshöhennetz 1995 (LHN95)', match: /\bLHN\s?95\b/i },
  { epsg: 5621, name: 'EVRF2007', full: 'EVRF2007', match: /\bEVRF\s?2007\b/i },
  { epsg: 5730, name: 'EVRF2000', full: 'EVRF2000', match: /\bEVRF\s?2000\b/i },
  { epsg: 7837, name: 'DHHN2016', full: 'DHHN2016', match: /\bDHHN\s?2016\b/i },
  { epsg: 5783, name: 'DHHN92', full: 'DHHN92', match: /\bDHHN\s?92\b/i },
  { epsg: 5720, name: 'NGF-IGN69', full: 'NGF-IGN69', match: /\bIGN\s?69\b/i },
  { epsg: 5703, name: 'NAVD88', full: 'NAVD88', match: /\bNAVD\s?88\b/i },
  { epsg: 5773, name: 'EGM96', full: 'EGM96', match: /\bEGM\s?96\b/i },
  { epsg: 3855, name: 'EGM2008', full: 'EGM2008', match: /\bEGM\s?(20)?08\b/i },
];

/** Name und EPSG-Code des Höhensystems; ein unbekanntes bleibt, wie es angegeben ist. */
export function heightRows(heights) {
  const text = String(heights || '').trim();
  if (!text) return [row(t('Height system'), t('not stated')), row(t('Code'), t('unknown'))];
  const given = Number(/EPSG:(\d+)/i.exec(text)?.[1]) || null;
  const known = HEIGHT_SYSTEMS.find((system) => system.epsg === given || system.match.test(text));
  const code = known?.epsg ?? given;
  return [row(t('Height system'), known?.full ?? text), row(t('Code'), code ? `EPSG:${code}` : t('unknown')), known ? row(t('Unit'), known.epsg === 5703 ? null : t('Metres')) : null];
}

/** Das Koordinatensystem im Einzelnen, aus seiner proj4-Definition. */
export function crsSections({ epsg, heights, shown }) {
  const crs = epsg ? crsSync(epsg) : null;
  const own = [];
  if (!crs) own.push({ title: t('Horizontal'), rows: rows(row(t('Reference system'), epsg ? `EPSG:${epsg}` : t('unknown'))) });
  else {
    const part = (key) => new RegExp(`\\+${key}=(\\S+)`).exec(crs.def || '')?.[1] ?? null;
    const angle = (key) => (part(key) === null ? null : `${number(Number(part(key)), 8)}°`);
    const shift = (key) => (part(key) === null ? null : `${number(Number(part(key)), 3)} m`);
    const method = part('proj');
    const zone = part('zone');
    own.push(
      {
        title: t('Horizontal'),
        rows: rows(
          row(t('Name'), crs.name),
          row(t('Code'), `EPSG:${crs.epsg}`),
          row(t('Kind'), crs.geographic ? t('Geographic (longitude, latitude)') : t('Projected (metres east, north)')),
          row(t('Unit'), crs.geographic ? t('Degrees') : { m: t('Metres'), 'us-ft': 'US ft', ft: 'ft' }[part('units') ?? 'm'] ?? part('units')),
          row(t('Ellipsoid'), ELLIPSOIDS[part('ellps') ?? part('datum')] ?? part('ellps') ?? (part('a') ? `a = ${part('a')} m` : null)),
        ),
      },
      crs.geographic
        ? null
        : {
            title: t('Projection'),
            rows: rows(
              row(t('Method'), METHODS[method] ?? method),
              row(t('Zone'), zone && `${zone}${/\+south/.test(crs.def) ? 'S' : 'N'}`),
              row(t('Latitude of origin'), angle('lat_0')),
              row(t('Central meridian'), angle('lon_0')),
              row(t('Standard parallels'), [angle('lat_1'), angle('lat_2')].filter(Boolean).join(' / ')),
              row(t('Scale factor'), part('k_0') ?? part('k')),
              row(t('False easting'), shift('x_0')),
              row(t('False northing'), shift('y_0')),
            ),
          },
    );
  }
  return [
    ...own,
    { title: t('Vertical'), rows: rows(...heightRows(heights), row(t('Shown as'), shown)) },
    crs?.def ? { title: 'PROJ', code: crs.def } : null,
  ].filter((section) => section && (section.code || section.rows.length));
}

const COMPRESSION = { 1: 'none', 5: 'LZW', 7: 'JPEG', 8: 'Deflate', 32946: 'Deflate', 34887: 'LERC', 50000: 'ZSTD', 50001: 'WebP', 32773: 'PackBits' };

function rasterSections({ cog, resolved, grid, res, epsg, unit, statistics }) {
  const sections = [];
  const geographic = crsSync(epsg)?.geographic;
  const size = (value) => `${formatNumber(value, { maximumSignificantDigits: 6 })} ${geographic ? '°' : 'm'}`;
  if (cog) {
    const [full] = cog.levels;
    const stored = cog.levels.filter((level) => !level.decimated);
    sections.push(
      {
        title: t('Raster information'),
        rows: rows(
          row(t('Columns × rows'), `${formatNumber(cog.width)} × ${formatNumber(cog.height)}`),
          row(t('Cell size'), `${size(cog.pixelSize)} × ${size(full.pixelSizeY ?? cog.pixelSize)}`),
          row(t('Number of bands'), formatNumber(cog.samples)),
          row(t('Pixel type'), dataTypeName(cog)),
          row(t('No data value'), cog.noData === null || cog.noData === undefined ? t('not stated') : String(cog.noData)),
          row(t('Uncompressed size'), bytes((cog.width * cog.height * cog.samples * cog.bits) / 8)),
          row(t('Origin (upper left)'), `${fixed(cog.originX, geographic ? 6 : 2)} / ${fixed(cog.originY, geographic ? 6 : 2)}`),
        ),
      },
      {
        title: t('Storage'),
        rows: rows(
          row(t('Compression'), cog.compression === 1 ? t('none') : (COMPRESSION[cog.compression] ?? String(cog.compression))),
          full.rowsPerStrip ? row(t('Strips'), t('{count} rows each', { count: formatNumber(Math.min(full.rowsPerStrip, cog.height)) })) : row(t('Tiles'), `${full.tileWidth} × ${full.tileHeight} px`),
          row(t('Overview levels'), stored.length > 1 ? stored.slice(1).map((level) => `${formatNumber(level.width)} × ${formatNumber(level.height)}`).join('\n') : t('none')),
        ),
      },
    );
    if (resolved?.min?.length)
      sections.push({
        title: t('Displayed value range'),
        rows: resolved.min.map((low, k) => row(t('Band {number}', { number: (resolved.mode === 'single' ? (resolved.bands?.[0] ?? k) : (resolved.bands?.[k] ?? k)) + 1 }), `${number(low, 3)} … ${number(resolved.max[k], 3)}`)).filter(Boolean),
      });
  } else if (grid || res)
    sections.push({
      title: t('Raster information'),
      rows: rows(
        grid && row(t('Columns × rows'), `${formatNumber(grid.width)} × ${formatNumber(grid.height)}`),
        row(t('Cell size'), size(grid?.res ?? res)),
        row(t('Number of bands'), '1'),
        row(t('Pixel type'), t('32-bit floating point')),
        row(t('Unit'), unit),
        !grid && row(t('Calculation'), t('live per map tile, in full resolution on export')),
      ),
    });
  if (statistics?.length) sections.push({ title: t('Statistics'), rows: statistics });
  return sections;
}

const bytes = (value) => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const step = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(Math.max(1, value)) / Math.log(1024))));
  return `${number(value / 1024 ** step, step > 1 ? 1 : 0)} ${units[step]}`;
};

function cloudSections({ points, min, max, area, hasColor, unit = 'm' }) {
  return [
    {
      title: t('Point cloud'),
      rows: rows(
        row(t('Points'), formatNumber(points)),
        area > 0 ? row(t('Mean point density'), `${number(points / area, 1)} ${t('points/m²')}`) : null,
        row(t('Lowest point'), `${fixed(min[2], 2)} ${unit}`),
        row(t('Highest point'), `${fixed(max[2], 2)} ${unit}`),
        row(t('Colour'), hasColor ? t('yes (RGB)') : t('none')),
      ),
    },
  ];
}

const KINDS = { polygon: () => t('Polygon'), line: () => t('Line'), point: () => t('Point') };

/** Geometrie und Felder eines Vektor-Layers: `{features, shown, fields: hub.fieldDefs()}`. */
function vectorParts({ features, shown, fields }) {
  const kinds = [...new Set(features.map((feature) => kindOf(feature.geometry)))].filter((kind) => KINDS[kind]);
  const total = { area: 0, length: 0, vertices: 0 };
  const measured = features.length <= MAX_MEASURED;
  if (measured)
    for (const { geometry } of features) {
      const size = measureGeometry(geometry);
      for (const key of Object.keys(total)) total[key] += size[key] || 0;
    }
  const geometry = {
    title: t('Geometry'),
    rows: rows(
      row(t('Geometry type'), kinds.map((kind) => KINDS[kind]()).join(', ') || t('unknown')),
      row(t('Features'), formatNumber(features.length)),
      shown !== features.length ? row(t('After the definition query'), formatNumber(shown)) : null,
      measured && features.length ? row(t('Vertices'), formatNumber(total.vertices)) : null,
      measured && kinds.includes('polygon') ? row(t('Total area'), squareMetres(total.area)) : null,
      measured && kinds.some((kind) => kind !== 'point') ? row(t('Total length / perimeter'), metres(total.length)) : null,
    ),
  };
  const table = fields.map(({ name, type }) => {
    const values = features.map((feature) => feature.properties?.[name]).filter((value) => value !== null && value !== undefined && value !== '');
    const numeric = values.length > 0 && values.every((value) => typeof value === 'number' && Number.isFinite(value));
    const range = numeric ? values.reduce(([low, high], value) => [Math.min(low, value), Math.max(high, value)], [Infinity, -Infinity]) : null;
    return { name, type, filled: formatNumber(values.length), range: range ? `${number(range[0], 3)} … ${number(range[1], 3)}` : t('{count} different', { count: formatNumber(new Set(values.map(String)).size) }) };
  });
  return { geometry, table };
}

function metadataSections({ about, stac }) {
  const period = periodOf(about?.dataDate);
  const day = (iso) => formatDate(Date.parse(iso), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  const span = period && [day(period.start), day(period.end)];
  return [
    { title: t('Description'), text: about?.abstract || t('No description available.') },
    { title: t('Time'), rows: rows(row(t('Date of the data'), span ? (span[0] === span[1] ? span[0] : `${span[0]} – ${span[1]}`) : t('unknown'))) },
    {
      title: t('Provider and rights'),
      rows: rows(row(t('Provider'), about?.organisations?.join('\n')), row(t('Licence'), about?.licences?.join('\n') || t('not stated')), row(t('Keywords'), about?.keywords?.join(', '))),
    },
    stac?.length ? { title: 'STAC', rows: stac } : null,
    about?.history?.length ? { title: t('Processing history'), text: about.history.join('\n') } : null,
  ].filter((section) => section && (section.text || section.rows.length));
}

/**
 * Die Register mit Inhalt; leere fehlen.
 * @param {object} d `descriptor`, siehe oben
 * @returns {Array<{id: string, label: string, sections: Array<{title: string, rows?: object[], text?: string, code?: string}>, table?: object[], links?: object[], note?: string}>}
 */
export function layerDetailTabs(d) {
  const vector = d.vector ? vectorParts(d.vector) : null;
  const raster = rasterSections(d);
  const about = d.about ?? null;
  const links = [...new Map([...(d.links ?? []), ...(about?.links ?? []).map(({ name, url }) => ({ label: name, href: url }))].filter((link) => /^https?:/.test(link.href || '')).map((link) => [link.href, link])).values()];
  return [
    { id: 'source', label: t('Source'), sections: [{ title: t('Data source'), rows: rows(d.source ?? [], about?.source && !(d.source ?? []).some(({ value }) => value === about.source) ? row(t('Origin'), about.source) : null) }, ...(vector ? [vector.geometry] : [])].filter((section) => section.rows.length), links },
    { id: 'extent', label: t('Extent'), sections: extentSections(d), note: d.approx ? t('The layer states no extent of its own: this is the area of its provider.') : '' },
    { id: 'crs', label: t('Coordinate system'), sections: crsSections(d) },
    raster.length ? { id: 'raster', label: t('Raster'), sections: raster } : null,
    d.cloud ? { id: 'cloud', label: t('Point cloud'), sections: cloudSections(d.cloud) } : null,
    vector ? { id: 'fields', label: t('Fields'), sections: [], table: vector.table } : null,
    { id: 'metadata', label: t('Metadata'), sections: metadataSections({ about, stac: d.stac }) },
  ].filter(Boolean);
}
