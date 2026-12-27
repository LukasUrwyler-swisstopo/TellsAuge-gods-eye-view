/**
 * @file Die Weltkugel des Intros als Geoid (Vorgabe von Lukas, 2026-12-27): nicht
 * rund, sondern mit den bekannten Dellen und Beulen der Geoidundulation, stark
 * überhöht, wie die "Potsdamer Kartoffel" des GFZ.
 *
 * Vereinfacht aus glatten Buckeln an den grossen Extremen (gerundete Höhen über
 * dem Ellipsoid nach den globalen Schweremodellen, z.B. EGM2008); nur für das
 * Bild, nicht zum Rechnen.
 * @module app/introGeoid
 */

/** [Breite, Länge, Undulation in m, Halbmesser des Buckels in Grad]. */
const BUMPS = [
  [2, 78, -105, 24], // Delle südlich von Indien
  [-6, 146, 82, 22], // Neuguinea
  [58, -28, 66, 24], // Nordatlantik, Island
  [44, 8, 34, 16], // Alpen, Mittelmeer
  [-48, 42, 50, 22], // Crozet, südlicher Indischer Ozean
  [-16, -70, 42, 17], // Anden
  [58, -86, -50, 20], // Hudson Bay
  [26, -64, -52, 20], // Westatlantik
  [28, -128, -42, 22], // Ostpazifik
  [-72, -170, -62, 24], // Rossmeer
  [64, 92, -36, 24], // Sibirien
  [32, 96, -30, 14], // Tibet, nördlicher Rand
  [38, 140, 36, 15], // Japan
  [-32, 22, 28, 16], // südliches Afrika
  // Kleinere Dellen und Beulen (Tiefseegräben, Gebirge, Hotspots): Lage grob
  // nach dem Schwerefeld, für das Bild kräftiger als in Wirklichkeit.
  [19, -66, -38, 8], // Puerto-Rico-Graben
  [36, 22, -34, 8], // Hellenischer Bogen
  [40, 52, -32, 9], // Kaspisches Meer
  [12, 128, -36, 8], // Philippinengraben
  [30, 143, -34, 8], // Izu-Bonin-Graben
  [-22, -174, -36, 9], // Tongagraben
  [-38, 178, -30, 8], // Kermadecgraben
  [51, -175, -34, 9], // Aleuten
  [46, 153, -32, 8], // Kurilen
  [-24, -76, -36, 8], // Atacamagraben
  [14, -96, -32, 8], // Mittelamerikagraben
  [-10, 108, -38, 9], // Sundagraben
  [2, 24, -34, 11], // Kongobecken
  [22, 6, -28, 10], // Sahara
  [10, 40, 34, 9], // Äthiopien
  [30, -8, 30, 8], // Atlas
  [62, 10, 32, 9], // Skandinavien
  [54, 40, -28, 10], // Osteuropa
  [36, 74, 38, 8], // Karakorum
  [46, 104, -28, 9], // Mongolei
  [20, -156, 38, 8], // Hawaii
  [40, -110, 34, 10], // Rocky Mountains
  [38, -86, -30, 10], // Mississippi
  [72, -40, 34, 10], // Grönland
  [-4, -56, -32, 11], // Amazonas
  [-40, -10, 32, 9], // Tristan da Cunha
  [-20, 0, -28, 11], // Südatlantik
  [-22, 58, 34, 8], // Réunion
  [-28, 90, -32, 12], // Indischer Ozean
  [-26, 134, -30, 11], // Australien
  [-44, 168, 34, 8], // Neuseeland
  [-10, -140, 30, 10], // Marquesas
  [-38, -112, -30, 12], // Südostpazifik
  [-78, 20, 32, 11], // Dronning-Maud-Land
];
const RAD = Math.PI / 180;
/** Anteil des Radius je Meter Undulation (rund 7000-fach überhöht). */
const SCALE = 0.0011;
const STEP = 2;
const COLS = 360 / STEP;
const ROWS = 180 / STEP;

const peaks = BUMPS.map(([lat, lon, height, width]) => ({
  x: Math.cos(lat * RAD) * Math.cos(lon * RAD),
  y: Math.cos(lat * RAD) * Math.sin(lon * RAD),
  z: Math.sin(lat * RAD),
  height,
  sharp: 1 / (1 - Math.cos(width * RAD)),
}));

/** Tabelle in 2°: Je Bild wird die Undulation einige 10 000 Mal gebraucht. */
const table = new Float32Array((ROWS + 1) * (COLS + 1));
for (let row = 0; row <= ROWS; row += 1)
  for (let col = 0; col <= COLS; col += 1) {
    const lat = (row * STEP - 90) * RAD;
    const lon = (col * STEP - 180) * RAD;
    const [x, y, z] = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
    let sum = 0;
    for (const peak of peaks) sum += peak.height * Math.exp((x * peak.x + y * peak.y + z * peak.z - 1) * peak.sharp);
    table[row * (COLS + 1) + col] = sum * SCALE;
  }

/** Abweichung von der Kugel an einer Stelle (Anteil des Radius, etwa −0.12…0.1). */
export function geoidShape(latitude, longitude) {
  const y = Math.min(ROWS - 1e-6, Math.max(0, (latitude + 90) / STEP));
  const x = (((((longitude + 180) % 360) + 360) % 360) / STEP) % COLS;
  const [r, c] = [Math.floor(y), Math.floor(x)];
  const [fy, fx] = [y - r, x - c];
  const at = r * (COLS + 1) + c;
  const below = table[at] + (table[at + 1] - table[at]) * fx;
  const above = table[at + COLS + 1] + (table[at + COLS + 2] - table[at + COLS + 1]) * fx;
  return below + (above - below) * fy;
}
