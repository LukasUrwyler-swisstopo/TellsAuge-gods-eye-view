import { msg } from '../i18n/marker.js';
import { distanceTo } from './stacNearest.js';

/**
 * @file Collections der STAC-Suche nach Sachthemen geordnet (Bathymetrie,
 * Geländemodelle, …), in jedem Thema das Nächste zur Kartenmitte zuoberst
 * (Vorgabe von Lukas, 2026-12-27).
 *
 * Das Thema folgt aus Titel und Id, erst danach aus Stichworten und
 * Beschreibung; der erste Treffer gilt, darum steht das Engere oben.
 * @module gisTools/stacTopics
 */
export const TOPICS = Object.freeze([
  { id: 'bathymetry', label: msg('Bathymetry'), test: /bathy|seegrund|lake ?bed|sea ?floor/ },
  { id: 'pointcloud', label: msg('Height point clouds'), test: /punktwolke|point ?cloud|rohdaten.*lidar|lidar.*rohdaten|lidar (hd|data)|surface3d(?!.raster)|\blaz\b|copc/ },
  { id: 'relief', label: msg('Relief, slope and aspect'), test: /relief|hillshade|schummerung|hangneig|neigung|slope|aspect\b|exposition/ },
  { id: 'vegetation', label: msg('Forest and vegetation'), test: /wald(?!is)|forest|vegetation|canopy|baum|tree|biomass|ndvi|eichkreis|regeneration/ },
  { id: 'dsm', label: msg('Surface models (DSM)'), test: /oberfl[aä]+e?chenmodell|surface ?model|\b[nb]?dsm\d*\b|\bb?dom\d*\b|surface3d.raster|\bcop-?\d\d\b|aw3d|geb[aä]e?udeh[oö]e?he/ },
  { id: 'dtm', label: msg('Terrain and elevation models (DTM)'), test: /terrainmodell|gel[aä]e?ndemodell|h[oö]e?henmodell|elevation|\bdem\d*\b|\bdtm\d*\b|\bdgm\d*\b|\bdhm|alti3d|terrain|h[oö]e?henlinie|contour|nasadem|gedtm|srtm|arcticdem|rema\b|cop-dem/ },
  { id: 'special', label: msg('Special flights'), test: /spezialbeflieg|special flight|rapid ?mapping|befliegung/ },
  { id: 'ortho', label: msg('Orthophotos and aerial images'), test: /ortho|aerial|luftbild|swissimage|orto(foto|photo)|\b[qt]?dop\d*\b|naip|drone/ },
  { id: 'hazard', label: msg('Natural hazards'), test: /gefahr|hazard|lawine|avalanche|flood|hochwasser|rutsch|landslide|erdbeben|earthquake|gel[aä]e?ndebewegung|fire|brand|burn/ },
  { id: 'ice', label: msg('Glaciers and snow'), test: /gletscher|glacier|schnee|snow|\beis\b|\bice\b|permafrost/ },
  { id: 'climate', label: msg('Weather and climate'), test: /klima|climate|humidity|luftfeucht|sunshine|sonnenschein|wetter|weather|temperatur|niederschlag|precipitation|wind|meteo|radar|atmosph|\bozon/ },
  { id: 'satellite', label: msg('Satellite images'), test: /sentinel|landsat|modis|satellit|\bhls\b|\bspot\b|cbers|swisseo|aster\b|viirs|\bsar\b|gedi/ },
  { id: 'water', label: msg('Waters'), test: /gew[aä]e?sser|wasser|water|hydro|fluss|river|\bsee(n|ufer)?\b|lake|fischerei|quelle/ },
  { id: 'geology', label: msg('Geology and soil'), test: /geolog|boden|\bsoil|fels|gestein|rock|erdw[aä]e?rme|grundwasser|rohstoff/ },
  { id: 'nature', label: msg('Nature and landscape'), test: /landschaft|landscape|natur|biotop|moor|schutzgebiet|protected|\bjagd|wildtier|fauna|flora|\bauen|habitat|biodivers/ },
  { id: 'agriculture', label: msg('Agriculture'), test: /landwirtschaft|agricult|fruchtfolge|\bcrop|\backer|\brebbau|\balp(wirtschaft|en)\b/ },
  { id: 'energy', label: msg('Energy and supply'), test: /energie|energy|solar|strom|electric|leitung|kraftwerk|abwasser|abfall|versorgung/ },
  { id: 'transport', label: msg('Transport'), test: /verkehr|transport|strasse|street|road|bahn|rail|velo|wanderweg|haltestelle|luftfahrt|flugh/ },
  { id: 'settlement', label: msg('Buildings and settlement'), test: /bau|geb[aä]e?ude|building|siedlung|settlement|wohn|zone|zoning|raumplan|denkmal|ortsbild|cadast|kataster|address|adress/ },
  { id: 'admin', label: msg('Administration and boundaries'), test: /grenze|boundar|gemeinde|verwaltung|kreis|bezirk|kanton\b|amt\b|[aä]e?mter|schule|school|bev[oö]e?lkerung|population|census/ },
  { id: 'maps', label: msg('Maps'), test: /karte\b|landeskarte|pixelkarte|\bmap\b|topograph/ },
  { id: 'other', label: msg('Other geodata'), test: null },
]);

/** Sachthema einer Collection (Eintrag aus TOPICS). */
export function topicOf(entry) {
  // Die Id eines statischen Katalogs ist eine Adresse: nur ihr eigener Teil zählt.
  const id = String(entry?.id || '').replace(/\/(catalog|collection)\.json$/i, '').split('/').pop();
  const name = `${entry?.title || ''} ${id}`.toLowerCase().replaceAll('_', ' ');
  const text = String(entry?.text || '').toLowerCase();
  const title = String(entry?.title || '').toLowerCase().replaceAll('_', ' ');
  return TOPICS.find(({ test }) => test?.test(title)) ?? TOPICS.find(({ test }) => test?.test(name)) ?? TOPICS.find(({ test }) => test?.test(text)) ?? TOPICS.at(-1);
}

/** Abstand der Collection (Mitte ihrer Ausdehnung, die nächste zählt) zur Kartenmitte. */
const distance = (entry, view) => (view && entry.boxes?.length ? Math.min(...entry.boxes.map((box) => distanceTo(box, view))) : Infinity);

/**
 * Collections (`{entry, …}`) nach Thema gruppiert, darin das Nächste zuerst.
 * @template {{entry: object}} T
 * @param {T[]} list
 * @param {number[]|null} view Kartenausschnitt [W, S, O, N]
 * @returns {{topic: object, list: T[]}[]} in der Reihenfolge von TOPICS
 */
export function groupByTopic(list, view) {
  const groups = new Map(TOPICS.map((topic) => [topic.id, []]));
  for (const item of list) groups.get(topicOf(item.entry).id).push({ item, d: distance(item.entry, view) });
  return TOPICS.map((topic) => ({
    topic,
    list: groups
      .get(topic.id)
      .sort((a, b) => (a.d === b.d ? 0 : a.d - b.d) || a.item.entry.title.localeCompare(b.item.entry.title))
      .map(({ item }) => item),
  })).filter((group) => group.list.length);
}
