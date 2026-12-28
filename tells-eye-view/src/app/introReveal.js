/**
 * @file Der letzte Teil des Intros (app/loaderIntro.js): Aus den Zeichen über der
 * Karte wird das echte Bild (Vorgabe von Lukas, 2026-12-28), ohne Zwischenstufe
 * aus Bildpunkten: Der dunkle Grund wird weich durchsichtig, so dass die Karte
 * selbst zwischen den Zeichen hervorkommt; die Zeichen nehmen ihre Farben an
 * und lösen sich zuletzt darin auf. Das läuft als breite, weiche Welle von der
 * Mitte nach aussen; der Grund ist zwischen den Zellen geglättet, darum sieht
 * man keine Kästchen.
 * @module app/introReveal
 */

/** Breite der Welle gegenüber dem Weg bis zum Rand: gross = alles fast gleichzeitig. */
const WAVE = 1.4;

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

/** Fortschritt 0 … 1 einer Zelle; `distance` 0 (Mitte) … 1 (Rand). */
export const progressAt = (t, distance) => clamp01((t * (1 + WAVE) - clamp01(distance)) / WAVE);

/** Deckung von Grund und Zeichen und Anteil der Kartenfarbe beim Fortschritt `own`. */
export const blendAt = (own) => ({
  color: smooth(own / 0.4),
  ground: 1 - smooth((own - 0.05) / 0.65),
  glyph: 1 - smooth((own - 0.3) / 0.7),
});

/**
 * @param {object} options
 * @param {object} options.grid Zeichenraster über der Karte (introGrid.js)
 * @param {Uint8ClampedArray|null} options.truth Farben der Karte, ein Pixel je
 *   Zelle (RGBA); null: Die Zeichen behalten ihre Farbe
 * @param {{x: number, y: number, halfWidth: number, halfHeight: number}} options.centre
 *   Mitte und halbe Grösse des Kartenfensters in Zellen
 * @returns {{draw: (t: number) => void}} `t` 0 … 1
 */
export function createIntroReveal({ grid, truth, centre }) {
  const { cols, visible } = grid;
  const from = grid.colors.slice();
  const ground = new Uint8ClampedArray(grid.codes.length).fill(255);
  const reach = Math.hypot(centre.halfWidth, centre.halfHeight);
  return {
    draw(t) {
      for (let r = visible.r0; r < visible.r1; r += 1)
        for (let c = visible.c0; c < visible.c1; c += 1) {
          const index = r * cols + c;
          const { color, ground: dark, glyph } = blendAt(progressAt(t, Math.hypot(c - centre.x, r - centre.y) / reach));
          const at = index * 4;
          const share = truth?.[at + 3] ? color : 0;
          for (let k = 0; k < 3; k += 1) grid.colors[at + k] = from[at + k] + (share ? (truth[at + k] - from[at + k]) * share : 0);
          grid.colors[at + 3] = from[at + 3] * glyph;
          ground[index] = 255 * dark;
        }
      grid.draw({ ground });
    },
  };
}
