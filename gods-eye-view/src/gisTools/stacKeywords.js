/**
 * @file Stichwortsuche der STAC-Suche: ein Begriff (deutsch oder englisch)
 * wird um Synonyme und Produktnamen erweitert ("Höhenmodell" findet DEM, DSM,
 * DTM, swissALTI3D, LiDAR …), Umlaute werden gefaltet (Höhe = Hoehe = hohe).
 * Treffer im Titel zählen mehr als in der Id, diese mehr als in Stichworten
 * oder der Beschreibung. Damit ordnet die STAC-Suche Anbieter und Collections.
 * @module gisTools/stacKeywords
 */

/** Gleichbedeutende Begriffe (gefaltet, klein). Ein Treffer auf einen zählt für alle. */
const SYNONYMS = [
  ['hohe', 'hoehe', 'hohenmodell', 'hoehenmodell', 'dem', 'dsm', 'dtm', 'dhm', 'dom', 'elevation', 'height', 'terrain', 'gelande', 'gelaende', 'gelandemodell', 'oberflachenmodell', 'oberflaechenmodell', 'relief', 'alti3d', 'surface3d', 'dhm25', 'arcticdem', 'rema', 'nasadem', 'cop-dem', 'srtm', 'aster', 'hrdem', 'topography', 'topographie', 'hohenkurve', 'contour'],
  ['ortho', 'orthofoto', 'orthophoto', 'orthoimage', 'luftbild', 'aerial', 'swissimage', 'dop', 'naip', 'imagery', 'drohne', 'drone', 'uav', 'mosaik', 'mosaic'],
  ['satellit', 'satellite', 'sentinel', 'landsat', 'modis', 'fernerkundung', 'remote sensing', 'earth observation', 'cbers', 'spot', 'swisseo', 'hls', 'viirs', 'multispektral', 'multispectral'],
  ['punktwolke', 'point cloud', 'pointcloud', 'lidar', 'laz', 'copc', 'laserscan', 'laser', 'surface3d'],
  ['radar', 'sar', 'sentinel-1', 'capella', 'umbra', 'insar', 'backscatter'],
  ['gletscher', 'glacier', 'glamos', 'eis', 'ice', 'schnee', 'snow', 'firn'],
  ['wald', 'forest', 'vegetation', 'baum', 'tree', 'canopy', 'ndvi', 'vegetationshohe'],
  ['wasser', 'water', 'hydro', 'gewasser', 'lake', 'fluss', 'river', 'flood', 'hochwasser', 'bathymetr'],
  ['landnutzung', 'land use', 'landcover', 'land cover', 'bodenbedeckung', 'arealstatistik', 'corine', 'worldcover'],
  ['gebaude', 'gebaeude', 'building', 'siedlung', 'settlement', 'wsf', 'urban'],
  ['schweiz', 'switzerland', 'swiss', 'suisse', 'svizzera', 'swisstopo', 'geo.admin'],
  ['klima', 'climate', 'temperatur', 'temperature', 'niederschlag', 'precipitation', 'combiprecip', 'wetter', 'weather'],
  ['naturgefahr', 'hazard', 'katastrophe', 'disaster', 'erdbeben', 'earthquake', 'rutschung', 'landslide', 'gelandebewegung'],
];

/**
 * Allgemeine Wörter zählen weniger ("terrain" in "Geländekarte"), Produkt-
 * namen mehr: "Höhenmodell" soll swissALTI3D vor einer Geländekarte finden,
 * "Orthofoto" SWISSIMAGE vor alten Luftbildern.
 */
const WEAK_TERMS = new Set(['terrain', 'height', 'hohe', 'hoehe', 'elevation', 'relief', 'topography', 'topographie', 'contour', 'hohenkurve', 'gelande', 'gelaende', 'aerial', 'luftbild', 'imagery', 'mosaic', 'mosaik', 'laser', 'ice', 'eis', 'firn', 'snow', 'schnee', 'water', 'wasser', 'lake', 'urban', 'spot', 'drone', 'drohne']);
const PRODUCT_TERMS = new Set(['alti3d', 'surface3d', 'swissimage', 'dhm25', 'arcticdem', 'rema', 'nasadem', 'cop-dem', 'srtm', 'hrdem', 'swisseo', 'orthofoto', 'orthophoto', 'dop', 'dtm', 'dsm', 'dom', 'dem', 'hohenmodell', 'hoehenmodell', 'gelandemodell', 'oberflachenmodell', 'terrainmodell']);

/**
 * Genauere Begriffe: wer "Oberflächenmodell" sucht, will das DSM (swissSURFACE3D)
 * vor dem DTM (swissALTI3D), bei "Terrainmodell" umgekehrt.
 */
const CONCEPTS = [
  { words: ['oberflachenmodell', 'oberflaechenmodell', 'surface model', 'dsm', 'dom'], terms: ['dsm', 'dom', 'surface3d', 'surface model', 'oberflachenmodell'] },
  { words: ['terrainmodell', 'gelandemodell', 'gelaendemodell', 'terrain model', 'dtm'], terms: ['dtm', 'alti3d', 'terrain model', 'terrainmodell', 'gelandemodell', 'dhm25'] },
  { words: ['punktwolke', 'point cloud', 'pointcloud', 'lidar'], terms: ['surface3d', 'point cloud', 'punktwolke', 'copc', 'laz'] },
];

/** Klein, Umlaute gefaltet, Satzzeichen zu Leerzeichen. */
export function foldText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9.\-/]+/g, ' ')
    .trim();
}

/**
 * Suchbegriffe mit ihren Alternativen: je Wort eine Gruppe aus dem Wort und
 * den Synonymen, deren Begriff mit dem Wort beginnt (oder umgekehrt; kurze
 * Wörter unter 3 Zeichen nur exakt).
 * @returns {{word: string, alternatives: string[]}[]}
 */
export function expandQuery(query) {
  const words = [...new Set(foldText(query).split(/\s+/).filter((word) => word.length >= 2))].slice(0, 6);
  return words.map((word) => {
    const alternatives = new Set([word]);
    for (const group of SYNONYMS) {
      // "demand" ist kein "dem": rückwärts nur für längere Begriffe.
      const hit = group.some((term) => (word.length < 3 ? term === word : term.startsWith(word) || (term.length >= 5 && word.startsWith(term))));
      if (hit) group.forEach((term) => alternatives.add(term));
    }
    const concept = CONCEPTS.find((entry) => entry.words.some((term) => term.startsWith(word) || (word.length >= 5 && word.startsWith(term))));
    return { word, alternatives: [...alternatives], focus: concept ? concept.terms : [] };
  });
}

/**
 * Ob ein Begriff im Text vorkommt; kurze (bis 4 Zeichen, z.B. DEM, DSM, SAR)
 * nur als ganzes Wort (Ziffern dahinter erlaubt: dhm25), sonst als Teilwort.
 */
function contains(text, term) {
  if (term.length > 4) return text.includes(term);
  let at = text.indexOf(term);
  while (at >= 0) {
    const before = at === 0 ? '' : text[at - 1];
    const after = text[at + term.length] || '';
    if (!/[a-z0-9]/.test(before) && !/[a-z]/.test(after)) return true;
    at = text.indexOf(term, at + 1);
  }
  return false;
}

/**
 * Wie gut Felder zur Suche passen: je Suchwort der beste Treffer (Titel 3,
 * Id 2, übriger Text 1; das Wort selbst +1). 0 = kein Wort trifft.
 * @param {{title?: string, id?: string, text?: string}} fields
 * @param {{word: string, alternatives: string[], focus?: string[]}[]} query aus expandQuery
 * @returns {number} Rang: getroffene Wörter × 10 + Punkte
 */
export function rankFields(fields, query) {
  if (!query.length) return 0;
  const title = foldText(fields.title);
  const id = foldText(fields.id);
  const text = foldText(fields.text);
  let matched = 0;
  let points = 0;
  for (const { word, alternatives, focus = [] } of query) {
    let best = 0;
    for (const term of alternatives) {
      let weight = contains(title, term) ? 3 : contains(id, term) ? 2 : contains(text, term) ? 1 : 0;
      if (!weight) continue;
      if (WEAK_TERMS.has(term)) weight *= 0.4;
      else if (PRODUCT_TERMS.has(term)) weight += 1.5;
      if (focus.includes(term)) weight += 2;
      best = Math.max(best, weight + (term === word ? 1 : 0));
    }
    if (best) {
      matched += 1;
      points += best;
    }
  }
  return matched ? matched * 10 + points : 0;
}

/** Ob zwei Rechtecke [W, S, O, N] sich schneiden. */
export const boxesOverlap = (a, b) => Boolean(a && b) && a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
