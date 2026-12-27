import { msg } from '../i18n/index.js';
import { SWISS_EXTENT } from '../ui/zoomToLayer.js';

/**
 * @file Orte zum Hinzoomen (Ribbon ▸ Ansicht ▸ Orte): Ausschnitte
 * [West, Süd, Ost, Nord] in WGS 84 (EPSG:4326), gerundet; sie gelten für den
 * Globus und die 2D-Karte.
 * @module data/swissPlaces
 */

const place = (id, name, box) => Object.freeze({ id, name, box: Object.freeze(box) });
/** Ausschnitt einer Stadt: Mitte und halbe Breite in Grad. */
const city = (id, name, lat, lon, half = 0.055) => place(id, name, [lon - half, lat - half * 0.62, lon + half, lat + half * 0.62]);

export const PLACE_GROUPS = Object.freeze([
  { title: msg('Overview'), places: [place('switzerland', msg('Whole of Switzerland'), [...SWISS_EXTENT]), place('alps', msg('Alps'), [5, 43.6, 16.5, 48.2]), place('europe', msg('Europe'), [-11, 35, 32, 62])] },
  {
    title: msg('Swiss regions'),
    places: [
      place('jura', msg('Jura mountains'), [6.05, 46.45, 7.75, 47.52]),
      place('mittelland', msg('Swiss Plateau'), [6.6, 46.6, 8.9, 47.6]),
      place('geneva-lake', msg('Lake Geneva'), [6.05, 46.15, 6.98, 46.56]),
      place('bernese-oberland', msg('Bernese Oberland'), [7.2, 46.33, 8.4, 46.8]),
      place('valais', msg('Valais'), [6.77, 45.85, 8.48, 46.66]),
      place('central-switzerland', msg('Central Switzerland'), [7.98, 46.52, 9.0, 47.25]),
      place('eastern-switzerland', msg('Eastern Switzerland'), [8.7, 46.86, 9.68, 47.7]),
      place('graubuenden', msg('Grisons'), [8.65, 46.17, 10.49, 47.07]),
      place('ticino', msg('Ticino'), [8.38, 45.81, 9.16, 46.63]),
    ],
  },
  {
    title: msg('Cities'),
    places: [
      city('basel', 'Basel', 47.556, 7.59),
      city('bern', 'Bern', 46.948, 7.447),
      city('chur', 'Chur', 46.85, 9.532, 0.04),
      city('geneva', msg('Geneva'), 46.205, 6.143),
      city('lausanne', 'Lausanne', 46.52, 6.633),
      city('lugano', 'Lugano', 46.004, 8.952),
      city('lucerne', msg('Lucerne'), 47.05, 8.306),
      city('st-gallen', 'St. Gallen', 47.424, 9.377),
      city('zurich', msg('Zurich'), 47.373, 8.541, 0.07),
    ],
  },
  {
    title: msg('Glaciers and mountains'),
    places: [
      place('aletsch', msg('Aletsch Glacier'), [7.93, 46.38, 8.12, 46.58]),
      place('jungfrau', 'Eiger · Mönch · Jungfrau', [7.93, 46.52, 8.04, 46.59]),
      place('rhone-glacier', msg('Rhone Glacier'), [8.35, 46.56, 8.43, 46.66]),
      place('matterhorn', 'Matterhorn · Zermatt', [7.62, 45.94, 7.8, 46.04]),
      place('bernina', 'Piz Bernina · Morteratsch', [9.85, 46.35, 9.98, 46.45]),
      place('saentis', 'Säntis', [9.29, 47.22, 9.41, 47.28]),
    ],
  },
]);

export const findPlace = (id) => PLACE_GROUPS.flatMap(({ places }) => places).find((entry) => entry.id === id) ?? null;
