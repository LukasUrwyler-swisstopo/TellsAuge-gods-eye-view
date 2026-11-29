/**
 * @file Lokale Startvorgaben für die Anzeige.
 *
 * Gelten nur, wenn die Seite OHNE Share-Link geöffnet wird (z.B. über den
 * Launcher). Ein Share-Link, eine Szene oder eine spätere Wahl im
 * Anzeige-Panel behalten Vorrang. Die Schlüssel sind die des Share-Zustands
 * (`VisualSettings.restoreShareState`).
 * @module app/startupDefaults
 */
export const STARTUP_VISUAL_DEFAULTS = Object.freeze({
  // HUD ein, im ArcGIS-Pro-Layout
  hudVariant: 'arcgis',
  hudVisible: true,
  // Erkennung "Dicht": Dichte 100 %, Zuteilung elastisch, Ausblenden 7 %,
  // Aussen 1 %
  detectionMode: 'DENSE',
  detectionDensity: 100,
  detectionAllocation: 'ELASTIC',
  detectionFadePct: 7,
  detectionOutsideOpacityPct: 1,
  // Kein runder Scope-Ausschnitt (Weichzeichnung 100 %), kein Himmelsring
  scopeEnabled: false,
  scopeFeatherPct: 100,
  celestialRing: false,
  // Bloom aus, Schärfen ein mit 85 %
  bloom: false,
  sharpen: true,
  sharpenIntensity: 85,
});

/**
 * Startansicht von Tell’s Auge: das Bundeshaus in Bern, von Süden über die
 * Aare gesehen. Werte wie im Share-Link (`lat`, `lon`, `alt` = ellipsoidische
 * Höhe WGS84 in m, `heading`/`pitch`/`roll` in Grad), vorgegeben von Lukas:
 * #v=2&lat=46.9423&lon=7.4443&alt=757&heading=359&pitch=-18&roll=0
 */
export const STARTUP_CAMERA = Object.freeze({
  lat: 46.9423,
  lon: 7.4443,
  alt: 757,
  heading: 359,
  pitch: -18,
  roll: 0,
});
