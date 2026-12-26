import { getLocale, t } from '../i18n/index.js';

/**
 * @file Metadaten zu einem exportierten Layer: Titel, Beschreibung,
 * Ausdehnung, Zeitstand, Herkunft, Lizenz, Schlagworte und Verlauf.
 *
 * - `qmdText`: Begleitdatei `<Name>.qmd` (QGIS Metadata). QGIS liest sie beim
 *   Laden des Layers von selbst; GeoTIFF-Tags zeigt es dort nicht an.
 * - `gdalItems`: dasselbe als GDAL-Metadaten im GeoTIFF selbst (gdalinfo,
 *   QGIS "Information from provider"), falls die Begleitdatei fehlt.
 *
 * Personennamen kommen nie hinein, nur die Anbieter der Daten.
 * @module export/layerMetadata
 */

const SOFTWARE = "Tell's Auge";
const xml = (text) =>
  String(text ?? '')
    // Steuerzeichen sind in XML 1.0 nicht erlaubt.
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const unique = (list) => [...new Set(list.map((entry) => String(entry ?? '').trim()).filter(Boolean))];

/** Angaben über die Eingangsdaten auflösen (Objekt, Funktion oder Liste davon). */
export async function resolveAbout(about) {
  if (Array.isArray(about)) return mergeAbout({}, await Promise.all(about.map(resolveAbout)));
  try {
    return (typeof about === 'function' ? await resolveAbout(await about()) : about) || {};
  } catch (error) {
    console.warn('[Export] metadata of the source failed:', error);
    return {};
  }
}

/** Ein Ergebnis übernimmt Anbieter, Lizenz, Links und (ohne eigenen) Zeitstand seiner Quellen. */
export function mergeAbout(own, sources) {
  const all = [own, ...sources];
  const links = new Map(all.flatMap((entry) => entry.links ?? []).map((link) => [link.url, link]));
  const dates = sources.map((entry) => entry.dataDate).filter((date) => date?.start);
  const spanOf = () => {
    const spans = dates.map(periodOf);
    return { start: spans.map((s) => s.start).sort()[0], end: spans.map((s) => s.end).sort().at(-1) };
  };
  return {
    ...own,
    source: own.source || unique(sources.map((entry) => entry.source)).join(' | '),
    dataDate: own.dataDate ?? (dates.length === 1 ? dates[0] : dates.length ? spanOf() : null),
    organisations: unique(all.flatMap((entry) => entry.organisations ?? [])),
    licences: unique(all.flatMap((entry) => entry.licences ?? [])),
    links: [...links.values()],
    keywords: unique(all.flatMap((entry) => entry.keywords ?? [])),
    history: unique([...sources.flatMap((entry) => entry.history ?? []), ...(own.history ?? [])]),
  };
}

/** Zeitraum eines Datenstands: ein Jahr ganz, ein Tag von 0 bis 24 Uhr. */
export function periodOf(date) {
  if (!date?.start) return null;
  const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
  const start = Date.parse(date.start);
  if (!Number.isFinite(start)) return null;
  if (date.year) {
    const year = new Date(start).getUTCFullYear();
    return { start: `${year}-01-01T00:00:00Z`, end: `${year}-12-31T23:59:59Z` };
  }
  const last = Number.isFinite(Date.parse(date.end ?? '')) ? Date.parse(date.end) : start;
  // Ohne Uhrzeit gilt der ganze (letzte) Tag.
  const wholeDay = !date.time && last % 86_400_000 === 0;
  return { start: iso(start), end: iso(wholeDay ? last + 86_399_000 : last) };
}

/** Rechteck [xMin, yMin, xMax, yMax] aller Koordinaten einer Liste von Geometrien. */
export function boxOfGeometries(geometries) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = (value) => {
    if (typeof value?.[0] === 'number') {
      box[0] = Math.min(box[0], value[0]);
      box[1] = Math.min(box[1], value[1]);
      box[2] = Math.max(box[2], value[0]);
      box[3] = Math.max(box[3], value[1]);
    } else if (Array.isArray(value)) value.forEach(visit);
  };
  for (const geometry of geometries) visit(geometry?.coordinates);
  return box.every(Number.isFinite) ? box : null;
}

/**
 * Die Metadaten eines Exports zusammenstellen.
 * @param {object} options
 * @param {string} options.title
 * @param {object} options.about aufgelöst (`resolveAbout`)
 * @param {{epsg: number, name: string, geographic?: boolean}} options.crs Zielsystem
 * @param {number[]|null} options.box Ausdehnung im Zielsystem
 * @param {string[]} [options.facts] weitere Angaben (Zellgrösse, Datentyp, Anzahl)
 * @param {'raster'|'vector'|'pointcloud'} options.kind
 */
export function layerMetadata({ title, about = {}, crs, box, facts = [], kind, created = new Date() }) {
  const when = created.toISOString();
  return {
    title,
    abstract: [
      about.abstract,
      about.source && `${t('Source')}: ${about.source}`,
      ...facts,
      `${t('Reference system')}: EPSG:${crs.epsg} · ${crs.name}`,
      t('Created with {app} on {date}', { app: SOFTWARE, date: when.slice(0, 10).split('-').reverse().join('.') }),
    ].filter(Boolean).join('\n'),
    language: { de: 'DEU', en: 'ENG' }[getLocale()] ?? '',
    keywords: unique([...(about.keywords ?? []), { raster: 'Raster', pointcloud: 'LiDAR' }[kind]]),
    source: about.source || '',
    organisations: about.organisations ?? [],
    licences: about.licences ?? [],
    links: (about.links ?? []).filter((link) => /^https?:/.test(link?.url || '')),
    history: [...(about.history ?? []), `${when} · ${SOFTWARE}: ${t('Export')} (EPSG:${crs.epsg})`],
    period: periodOf(about.dataDate),
    crs,
    box,
    created: when,
  };
}

const digits = (crs) => (crs.geographic ? 9 : 3);

/** Inhalt der `.qmd` (QGIS Layer Metadata, resources/qgis-resource-metadata.xsd). */
export function qmdText(meta, identifier) {
  const n = (value) => String(Number(value.toFixed(digits(meta.crs))));
  const extent = [
    meta.box && `<spatial dimensions="2" crs="EPSG:${meta.crs.epsg}" minx="${n(meta.box[0])}" miny="${n(meta.box[1])}" maxx="${n(meta.box[2])}" maxy="${n(meta.box[3])}" minz="0" maxz="0"/>`,
    meta.period && `<temporal><period><start>${meta.period.start}</start><end>${meta.period.end}</end></period></temporal>`,
  ].filter(Boolean);
  return `${[
    "<!DOCTYPE qgis PUBLIC 'http://mrcc.com/qgis.dtd' 'SYSTEM'>",
    '<qgis version="3.34.0">',
    `  <identifier>${xml(identifier)}</identifier>`,
    '  <parentidentifier></parentidentifier>',
    `  <language>${meta.language}</language>`,
    '  <type>dataset</type>',
    `  <title>${xml(meta.title)}</title>`,
    `  <abstract>${xml(meta.abstract)}</abstract>`,
    `  <keywords vocabulary="${xml(SOFTWARE)}">${meta.keywords.map((word) => `<keyword>${xml(word)}</keyword>`).join('')}</keywords>`,
    ...meta.organisations.map((name) => `  <contact><name></name><organization>${xml(name)}</organization><position></position><voice></voice><fax></fax><email></email><role>owner</role></contact>`),
    `  <links>${meta.links.map((link) => `<link name="${xml(link.name)}" type="WWW:LINK" url="${xml(link.url)}" description="" format="" mimeType="" size=""/>`).join('')}</links>`,
    ...meta.history.map((step) => `  <history>${xml(step)}</history>`),
    `  <dates><date type="Created" value="${meta.created}"/></dates>`,
    '  <fees></fees>',
    ...meta.licences.map((text) => `  <license>${xml(text)}</license>`),
    ...meta.organisations.map((name) => `  <rights>© ${xml(name)}</rights>`),
    `  <crs><spatialrefsys nativeFormat="Wkt"><authid>EPSG:${meta.crs.epsg}</authid></spatialrefsys></crs>`,
    `  <extent>${extent.join('')}</extent>`,
    '</qgis>',
  ].join('\n')}\n`;
}

/** Dieselben Angaben als GDAL-Metadaten für das GeoTIFF; leere entfallen. */
export function gdalItems(meta) {
  const items = {
    TITLE: meta.title,
    ABSTRACT: meta.abstract,
    SOURCE: meta.source || meta.title,
    DATA_PERIOD: meta.period ? `${meta.period.start}/${meta.period.end}` : '',
    CRS: `EPSG:${meta.crs.epsg} ${meta.crs.name}`,
    EXTENT: meta.box ? meta.box.map((value) => value.toFixed(digits(meta.crs))).join(' ') : '',
    PROVIDER: meta.organisations.join(', '),
    LICENSE: meta.licences.join(' | '),
    LINKS: meta.links.map((link) => link.url).join(' '),
    SOFTWARE,
    CREATED: meta.created,
  };
  return Object.fromEntries(Object.entries(items).filter(([, value]) => value));
}

/** `.aux.xml` (GDAL PAM) für Formate ohne eigenes Bezugssystem (PNG, XYZ). */
export const pamText = (epsg) => `<PAMDataset>\n  <SRS dataAxisToSRSAxisMapping="${epsg === 4326 ? '2,1' : '1,2'}">EPSG:${epsg}</SRS>\n</PAMDataset>\n`;
