import { CITY_POIS } from '../cityPois.js';

/**
 * @file Standort-Presets der Ansicht "Tell’s Auge": sechs Schweizer
 * Regionen statt der Weltstädte. Gleicher Aufbau wie `CITY_POIS`, damit die
 * vorhandenen Flugfunktionen (`flyToPresetLocation`, `flyToPOI`) sie nutzen.
 *
 * Kamera: `flyToLandmark` stellt die Kamera im Abstand `alt` (Meter, Schräg-
 * distanz zum Zielpunkt) unter dem Neigungswinkel `pitch` auf. Die Kamerahöhe
 * über dem Ziel ist damit `alt · sin(|pitch|)`. Alle Regionen nutzen
 * pitch −55° (Schrägblick, der das Relief zeigt, aber noch wie eine Karte
 * lesbar ist) und heading 0° (Blick nach Norden, wie die Landeskarte).
 * `alt` ist aus der gewünschten Kamerahöhe gerechnet: alt = Höhe / sin(55°).
 *
 * Koordinaten: WGS84 (EPSG:4326), Grad. `groundElevation` ist nur der
 * Ersatzwert, solange das Gelände noch nicht geladen ist: ellipsoidische Höhe
 * = Höhe LN02 + ca. 50 m Geoidundulation (CHGeo2004, Mittelland ~49–51 m).
 * @module data/swissRegions
 */

const PITCH = -55;
const SIN_PITCH = Math.sin((Math.abs(PITCH) * Math.PI) / 180);

/** Schrägdistanz für eine Kamerahöhe (m) über dem Zielpunkt. */
const rangeFor = (cameraHeight) => Math.round(cameraHeight / SIN_PITCH);

/** Eine Region mit einem Ziel (der Übersicht). */
function region(name, lat, lon, cameraHeight, groundElevation) {
  return {
    name,
    groundElevation,
    pois: [
      {
        name,
        lat,
        lon,
        alt: rangeFor(cameraHeight),
        pitch: PITCH,
        heading: 0,
        // Ziel auf dem Boden, nicht auf einem Gebäude.
        buildingHeight: 0,
      },
    ],
  };
}

export const SWISS_REGION_POIS = Object.freeze({
  // Stadt Bern (Zytglogge, Altstadt); 15 km Höhe zeigt Stadt und Aareschlaufe.
  'ch-bern': region('Bern', 46.948, 7.4474, 15000, 590),
  // Mittleres Rhonetal bei Sierre/Leuk; 60 km Höhe fasst Ober- bis Unterwallis.
  'ch-wallis': region('Wallis', 46.19, 7.6, 60000, 600),
  // Mitte Graubündens (Albula/Mittelbünden); 70 km für den ganzen Kanton.
  'ch-graubuenden': region('Graubünden', 46.65, 9.6, 70000, 1450),
  // Zwischen Bellinzona und Lugano; 50 km zeigt Sopra- und Sottoceneri.
  'ch-tessin': region('Tessin', 46.2, 8.95, 50000, 350),
  // Stadt Genf (Rade, Jet d'Eau); 20 km fasst Stadt und Kanton.
  'ch-genf': region('Genf', 46.2044, 6.1432, 20000, 425),
  // Zürich HB / Altstadt; 20 km zeigt Stadt, Seebecken und Limmattal.
  'ch-zuerich': region('Zürich', 47.3769, 8.5417, 20000, 455),
});

/** Alle Presets, die die Standort-Leiste kennt (Städte + Regionen). */
export const PRESET_CITY_POIS = Object.freeze({
  ...CITY_POIS,
  ...SWISS_REGION_POIS,
});

/**
 * Die Presets der Standort-Leiste: die Schweizer Regionen von Tell’s Auge,
 * der einzigen Ansicht. Die Ortssuche findet weiterhin jeden Ort.
 * @returns {string[]} Preset-Kennungen in Anzeigereihenfolge.
 */
export function presetCityIds() {
  return Object.keys(SWISS_REGION_POIS);
}
