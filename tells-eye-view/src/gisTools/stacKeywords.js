/**
 * @file Stichwortsuche der STAC-Suche: ein Begriff (deutsch oder englisch)
 * wird um Synonyme erweitert, Umlaute werden gefaltet (Höhe = Hoehe = hohe).
 * Treffer im Titel zählen mehr als in der Id, diese mehr als in Stichworten
 * oder der Beschreibung. Damit ordnet die STAC-Suche Anbieter und Collections.
 *
 * Höhenmodelle und Orthophotos heissen bei jedem Anbieter anders (DEM, DSM,
 * DTM, DGM, DOM, DHM …; Orthofoto, DOP, Luftbild …), und die Namen werden oft
 * vermischt. Für diese beiden Begriffe liefert darum jedes Wort genau dieselben
 * Collections in derselben Reihenfolge (Vorgabe von Lukas, 2026-12-29).
 * @module gisTools/stacKeywords
 */

/** Gleichbedeutende Begriffe (gefaltet, klein). Ein Treffer auf einen zählt für alle. */
const SYNONYMS = [
  ['relief', 'hillshade', 'schummerung'],
  ['hohenlinie', 'hoehenlinie', 'hohenkurve', 'contour'],
  ['topography', 'topographie', 'topografie'],
  ['drohne', 'drone', 'uav'],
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

/** Allgemeine Wörter zählen weniger. */
const WEAK_TERMS = new Set(['relief', 'topography', 'topographie', 'contour', 'laser', 'ice', 'eis', 'firn', 'snow', 'schnee', 'water', 'wasser', 'lake', 'urban', 'spot', 'drone', 'drohne']);

/**
 * Begriffe mit vielen Namen.
 * - `word`: Suchwörter (gefaltet), die den Begriff meinen; `stems`: lange
 *   Wörter, auch angefangen ("Geländem") oder in der Mehrzahl.
 * - `title`, `id`, `text`: woran eine Collection zu erkennen ist. Titel und
 *   Beschreibung in Originalschreibung: "DEM" gross, denn "dem" ist im
 *   Deutschen ein Artikel, "dom" im Französischen eine Abkürzung.
 * - `first`: Produkte, die zuoberst stehen; `derived`: Abgeleitetes, zuunterst.
 */
export const CONCEPTS = Object.freeze({
  heights: {
    word: /^[nb]?(dem|dsm|dtm|dgm|dom|dhm)s?\d*$|^(hohe|hoehe|hohen|hoehen)$/,
    stems: ['hohenmodell', 'hoehenmodell', 'oberflachenmodell', 'oberflaechenmodell', 'gelandemodell', 'gelaendemodell', 'terrainmodell', 'hohenraster', 'hoehenraster', 'hohendaten', 'hoehendaten', 'elevation'],
    title: [
      /(^|[^A-Za-z])[nb]?(DEM|DSM|DTM|DGM|DOM|DHM|MNT|MNS|MDT|MDE)s?(?![A-Za-z])|\b[A-Za-z]{2,8}DEM\b|\b(GEDTM|GDEM|FABDEM|SRTM|REMA|AW3D|DHM25)/,
      /(?<!land )(elevation|surface|terrain|height)[ -]models?\b|\belevation\b|(h(ö|oe)hen|gel(ä|ae)nde|oberfl(ä|ae)chen|terrain)-?(modell|raster)|alti3d|surface3d|korkeusmalli/i,
    ],
    id: [/(^|[^a-z])[nb]?(dem|dsm|dtm|dgm|dom|dhm|gedtm|edtm|hrdem|srtm|rema|gdem|astgtm|aw3d\d*|dhm25)s?\d*(?![a-z])|(arctic|earth|nasa)dem|cop-dem|alti3d|surface3d|elevation|(terrain|(?<!land.)surface|elevation|height)[-_ ]?model|korkeusmalli/],
    text: [
      /(^|[^A-Za-z])[nb]?(DEM|DSM|DTM|DGM|DHM)s?(?![A-Za-z])/,
      /digital(es)? (elevation|surface|terrain|height) models?|(h(ö|oe)hen|gel(ä|ae)nde|oberfl(ä|ae)chen|terrain)modell/i,
    ],
    first: /alti3d|surface3d/i,
    derived: /hillshade|schummerung|relief|slope|aspect|neigung|exposition|curvature|openness|geomorph|wetness|\bls factor|shape index|roughness|deviation|contour|h(ö|oe)henlinie|canopy|vegetation|normali[sz]ed|\bndsm|\bndhm/i,
  },
  ortho: {
    word: /^[qt]?dops?\d*$|^ortho\w*$|^orto(foto|photo)\w*$|^luft(bild|aufnahme)\w*$|^aerials?$/,
    stems: ['orthophoto', 'orthofoto', 'luftbild'],
    title: [/\bortho(?!rect|gonal|dox)|ortho(photo|foto|image|mosai|bild)|orto(foto|photo|kuva)|luft(bild|aufnahme)|aerial|swissimage|\bNAIP\b|leaf-?(on|off)\b/i, /(^|[^A-Za-z])[QT]?DOP\d*(?![A-Za-z])/],
    id: [/ortho(?!rect|gonal|dox)|orto(foto|photo|kuva)|luftbild|aerial|swissimage|(^|[^a-z])([qt]?dop\d*|naip)(?![a-z])|nz-imagery|imageryoptimized|noaa-emergency-response/],
    text: [/ortho-?(photo|foto|image|mosai|bild)|luftbild|aerial (photo|image|survey)/i, /(^|[^A-Za-z])[QT]?DOP\d*(?![A-Za-z])/],
    first: /swissimage/i,
    derived: /seamline|footprint|metadata|index|\bflight ?lines?\b/i,
  },
});

/** Mehrere Wörter für einen Begriff: "digital elevation model", "aerial photos". */
const PHRASES = [
  [/\b(elevation|surface|terrain|height) (models?|rasters?)\b/g, 'dem'],
  [/\b(hohen|hoehen|gelande|gelaende|oberflachen|oberflaechen|terrain)[ -]modell\w*/g, 'dem'],
  [/\baerial (photo|image|picture)\w*/g, 'dop'],
  [/\btrue ?ortho\w*/g, 'dop'],
];

function conceptOf(word) {
  const hit = Object.entries(CONCEPTS).find(([, { word: own, stems }]) => own.test(word) || (word.length >= 6 && stems.some((stem) => stem.startsWith(word) || word.startsWith(stem))));
  return hit?.[0] ?? null;
}

/** Adresse eines statischen Katalogs ohne Dateinamen: "nz-elevation … /dem_1m/2193". */
const ownId = (id) => String(id ?? '').replace(/\/(catalog|collection)\.json$/i, '').toLowerCase();

/**
 * Ob (und wie deutlich) eine Collection ein Höhenmodell bzw. ein Orthophoto
 * ist: Titel 5, Id 4, nur Beschreibung 1; Hauptprodukte +2, Abgeleitetes −2.
 * Satellitendaten nennen ein DEM oft nur als Zutat: dort zählt die Beschreibung nicht.
 */
export function conceptScore({ title = '', id = '', text = '', themes = [] }, name) {
  const { title: inTitle, id: inId, text: inText, first, derived } = CONCEPTS[name];
  // WorldPop und andere nennen Länder mit ISO-Code: DOM = Dominikanische Republik.
  if (name === 'heights' && /dominican/i.test(title)) return 0;
  const any = (tests, value) => tests.some((test) => test.test(value));
  const spaced = String(title).replace(/_/g, ' ');
  const plain = ownId(id);
  const score = any(inTitle, spaced) ? 5 : any(inId, plain) ? 4 : !themes.includes('eo') && any(inText, String(text)) ? 1 : 0;
  if (score <= 1) return score;
  return score + (first.test(`${title} ${id}`) ? 2 : 0) - (derived.test(`${spaced} ${plain.split('/').pop()}`) ? 2 : 0);
}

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
 * Wörter unter 3 Zeichen nur exakt), oder ein Begriff aus CONCEPTS.
 * @returns {{word: string, alternatives: string[], concept?: string}[]}
 */
export function expandQuery(query) {
  const text = PHRASES.reduce((folded, [phrase, word]) => folded.replace(phrase, word), foldText(query));
  const all = text.split(/\s+/).filter((word) => word.length >= 2);
  // "Digitales Geländemodell": das Beiwort sagt nichts.
  const words = all.some((word) => conceptOf(word)) ? all.filter((word) => !/^digital/.test(word)) : all;
  const concepts = [...new Set(words.map(conceptOf).filter(Boolean))].map((concept) => ({ word: concept, alternatives: [], concept }));
  const others = [...new Set(words.filter((word) => !conceptOf(word)))].map((word) => {
    const alternatives = new Set([word]);
    for (const group of SYNONYMS) {
      const hit = group.some((term) => (word.length < 3 ? term === word : term.startsWith(word) || (term.length >= 5 && word.startsWith(term))));
      if (hit) group.forEach((term) => alternatives.add(term));
    }
    return { word, alternatives: [...alternatives] };
  });
  return [...concepts, ...others].slice(0, 6);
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
 * @param {{title?: string, id?: string, text?: string, themes?: string[]}} fields
 * @param {{word: string, alternatives: string[], concept?: string}[]} query aus expandQuery
 * @returns {number} Rang: getroffene Wörter × 10 + Punkte
 */
export function rankFields(fields, query) {
  if (!query.length) return 0;
  const title = foldText(fields.title);
  const id = foldText(fields.id);
  const text = foldText(fields.text);
  let matched = 0;
  let points = 0;
  for (const { word, alternatives, concept } of query) {
    let best = concept ? conceptScore(fields, concept) : 0;
    for (const term of alternatives) {
      let weight = contains(title, term) ? 3 : contains(id, term) ? 2 : contains(text, term) ? 1 : 0;
      if (!weight) continue;
      if (WEAK_TERMS.has(term)) weight *= 0.4;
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
