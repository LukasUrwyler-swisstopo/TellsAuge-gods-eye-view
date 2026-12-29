/**
 * @file Farbverläufe für einbandige Raster (Darstellung, Ergebnisse,
 * Spektralindizes). Jeder Verlauf: gleichmässig verteilte RGB-Stützpunkte von
 * tief nach hoch. "height" ist der Höhenverlauf der Spezialbefliegungen
 * (rasterLayer.js HEIGHT_RAMP), "rdylgn" der übliche NDVI-Verlauf,
 * "spectral" und "rdbu" divergierend (Differenzen).
 * "aspect" (Exposition) läuft im Kreis: 0° und 360° sind dieselbe Farbe, die
 * Farben der acht Himmelsrichtungen wie in ArcGIS (N rot, O gelb, S cyan, W blau).
 * @module data/colorRamps
 */

export const COLOR_RAMPS = Object.freeze({
  gray: [[0, 0, 0], [255, 255, 255]],
  height: [[18, 86, 44], [236, 208, 58], [232, 92, 38], [142, 68, 172], [46, 96, 214], [158, 214, 250]],
  terrain: [[38, 115, 77], [120, 170, 90], [232, 214, 125], [190, 140, 80], [150, 110, 90], [245, 245, 245]],
  viridis: [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]],
  magma: [[0, 0, 4], [81, 18, 124], [183, 55, 121], [252, 137, 97], [252, 253, 191]],
  rdylgn: [[165, 0, 38], [244, 109, 67], [254, 224, 139], [166, 217, 106], [26, 152, 80], [0, 104, 55]],
  spectral: [[158, 1, 66], [244, 109, 67], [254, 224, 139], [230, 245, 152], [102, 194, 165], [94, 79, 162]],
  rdbu: [[103, 0, 31], [214, 96, 77], [247, 247, 247], [67, 147, 195], [5, 48, 97]],
  aspect: [[255, 0, 0], [255, 166, 0], [255, 255, 0], [0, 255, 0], [0, 255, 255], [0, 166, 255], [0, 0, 255], [255, 0, 255], [255, 0, 0]],
  blues: [[247, 251, 255], [158, 202, 225], [66, 146, 198], [8, 48, 107]],
  // Bergsturz: Mächtigkeit der Sturzmasse.
  debris: [[255, 236, 150], [252, 176, 72], [214, 100, 34], [134, 52, 24], [56, 22, 16]],
  // Hochwasser: Wassertiefe (auch flach auf hellem Grund sichtbar) und Intensität schwach, mittel, stark.
  water: [[150, 214, 245], [72, 160, 224], [30, 96, 190], [16, 44, 124], [60, 14, 92]],
  intensity: [[176, 224, 140], [84, 170, 84], [18, 92, 52]],
});

/** Namen der Verläufe für die Auswahl (Reihenfolge der Liste). */
export const RAMP_IDS = Object.freeze(Object.keys(COLOR_RAMPS));

/**
 * Farbe eines Anteils (0…1) in einem Verlauf.
 * @returns {number[]} [r, g, b]
 */
export function rampRgb(ramp, share, invert = false) {
  const stops = COLOR_RAMPS[ramp] || COLOR_RAMPS.gray;
  let f = Math.min(1, Math.max(0, Number.isFinite(share) ? share : 0));
  if (invert) f = 1 - f;
  f *= stops.length - 1;
  const i = Math.min(stops.length - 2, Math.floor(f));
  const w = f - i;
  const a = stops[i];
  const b = stops[i + 1];
  return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
}

/** Ein Verlauf als CSS-Gradient (Vorschau in der Auswahl). */
export function rampCss(ramp, invert = false) {
  const stops = [...(COLOR_RAMPS[ramp] || COLOR_RAMPS.gray)];
  if (invert) stops.reverse();
  return `linear-gradient(90deg, ${stops.map(([r, g, b]) => `rgb(${r},${g},${b})`).join(', ')})`;
}
