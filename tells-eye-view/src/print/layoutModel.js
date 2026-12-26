/**
 * @file Kartenlayout (Register "Karte"): Seitenaufteilung, Massstäbe,
 * Gitterintervalle und Massstabsbalken – reine Rechnungen ohne Cesium.
 *
 * Aufbau in Anlehnung an die Landeskarte: Titel oben, Kartenfeld mit
 * Koordinatenrand (LV95 bzw. WGS84), Legende, Massstab, Nordpfeil, Datum und
 * Quellen am Rand (quer: rechts, hoch: unten). Masse in Millimetern.
 * Massstabsreihe der Landeskarten: 1:10'000 bis 1:1'000'000 (swisstopo),
 * ergänzt um Plan- und Übersichtsmassstäbe.
 * @module print/layoutModel
 */

/** Papierformate ISO 216 (kurze, lange Seite in mm). */
export const PAPERS = Object.freeze({
  A4: [210, 297],
  A3: [297, 420],
});

/** Wählbare Massstäbe (Massstabszahl). */
export const NICE_SCALES = Object.freeze([
  1000, 2000, 2500, 5000, 10000, 25000, 50000, 100000, 200000, 500000,
  1000000, 2000000, 5000000, 10000000, 25000000, 50000000,
]);

const MARGIN = 10; // Druckrand
const COORD = 8; // Band für die Koordinatenbeschriftung
const TITLE = 12; // Titelzeile
const SIDEBAR = 64; // Randspalte (quer)
const FOOTER = 58; // Randleiste (hoch)

/**
 * Die Seite und ihre Bereiche.
 * @param {'A4'|'A3'} paper
 * @param {'landscape'|'portrait'} orientation
 */
export function pageLayout(paper = 'A4', orientation = 'landscape') {
  const [short, long] = PAPERS[paper] || PAPERS.A4;
  const landscape = orientation !== 'portrait';
  const width = landscape ? long : short;
  const height = landscape ? short : long;
  const title = { x: MARGIN, y: MARGIN, width: width - 2 * MARGIN, height: TITLE };
  const top = MARGIN + TITLE + COORD;
  if (landscape) {
    const side = { x: width - MARGIN - SIDEBAR, y: top - COORD, width: SIDEBAR, height: height - MARGIN - (top - COORD) };
    const frame = {
      x: MARGIN + COORD,
      y: top,
      width: side.x - 4 - COORD - (MARGIN + COORD),
      height: height - MARGIN - COORD - top,
    };
    return { paper, orientation: 'landscape', width, height, title, frame, side, coord: COORD };
  }
  const frame = {
    x: MARGIN + COORD,
    y: top,
    width: width - 2 * (MARGIN + COORD),
    height: height - MARGIN - FOOTER - COORD - top,
  };
  const side = { x: MARGIN, y: height - MARGIN - FOOTER + 2, width: width - 2 * MARGIN, height: FOOTER - 2 };
  return { paper, orientation: 'portrait', width, height, title, frame, side, coord: COORD };
}

/**
 * Der Landeskarten-nahe Massstab für einen Ausschnitt.
 * @param {number} groundWidthM Breite des gewünschten Ausschnitts (m).
 * @param {number} frameWidthMm Breite des Kartenfelds (mm).
 */
export function autoScale(groundWidthM, frameWidthMm) {
  const exact = groundWidthM / (frameWidthMm / 1000);
  if (!Number.isFinite(exact) || exact <= 0) return 25000;
  let best = NICE_SCALES[0];
  for (const scale of NICE_SCALES)
    if (Math.abs(Math.log(scale / exact)) < Math.abs(Math.log(best / exact))) best = scale;
  return best;
}

/** Gitterabstand (m) für eine Spannweite: höchstens `maxLines` Linien. */
export function gridStep(spanM, maxLines = 7) {
  const steps = [10, 20, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000, 200000, 500000];
  return steps.find((step) => spanM / step <= maxLines) ?? 1_000_000;
}

/** Gradnetz-Abstand (°) für eine Spannweite in Grad. */
export function graticuleStep(spanDeg, maxLines = 7) {
  const steps = [1 / 60, 2 / 60, 5 / 60, 10 / 60, 15 / 60, 30 / 60, 1, 2, 5, 10, 15, 30];
  return steps.find((step) => spanDeg / step <= maxLines) ?? 45;
}

/**
 * Massstabsbalken: runde Länge (1-2-5) von höchstens `maxMm` Papierlänge.
 * @returns {{lengthM: number, mm: number, segments: number, label: (m: number) => string}}
 */
export function scaleBar(scale, maxMm = 50) {
  const maxM = (scale * maxMm) / 1000;
  const power = 10 ** Math.floor(Math.log10(maxM));
  const lengthM = [5, 2, 1].map((f) => f * power).find((value) => value <= maxM) ?? power;
  const mm = (lengthM / scale) * 1000;
  // 1 und 5 teilen sich in 5 Felder, 2 in 4 Felder (runde Zwischenwerte).
  const segments = lengthM / power === 2 ? 4 : 5;
  return { lengthM, mm, segments };
}

/** Meter mit Schweizer Tausendertrennung: 2'600'000. */
export function swissThousands(value) {
  return Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

/** Massstab als Text: 1:25'000. */
export const formatScale = (scale) => `1:${swissThousands(scale)}`;

/** Länge für den Massstabsbalken: 500 m, 1 km, 2.5 km. */
export function formatLength(meters) {
  if (meters >= 1000) {
    const km = meters / 1000;
    return `${Number.isInteger(km) ? km : km.toFixed(1)} km`;
  }
  return `${Math.round(meters)} m`;
}

/** Grad und Minuten: 7°30′ E. */
export function formatDegMin(value, positive, negative) {
  const abs = Math.abs(value);
  let degrees = Math.floor(abs);
  let minutes = Math.round((abs - degrees) * 60);
  if (minutes === 60) {
    degrees += 1;
    minutes = 0;
  }
  return `${degrees}°${minutes ? `${String(minutes).padStart(2, '0')}′` : ''} ${value >= 0 ? positive : negative}`;
}
