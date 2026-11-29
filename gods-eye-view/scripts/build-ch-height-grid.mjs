/**
 * Erzeugt `src/data/chHeightGrid.js`: ein Raster der Differenz
 * "ellipsoidische Höhe auf Bessel 1841 (CH1903+) minus Gebrauchshöhe LN02".
 *
 * Quelle ist der amtliche Transformationsdienst REFRAME von swisstopo
 * (`ln02tobessel`: HTRANS für LN02 -> LHN95 und Geoidmodell CHGeo2004). Die
 * Differenz hängt von Lage UND Höhe ab (orthometrische Korrektur), deshalb
 * werden zwei Höhen abgefragt und dazwischen linear interpoliert.
 *
 * Aufruf (einmalig, nur wenn das Raster neu gerechnet werden soll):
 *   node scripts/build-ch-height-grid.mjs
 */
import { writeFile } from 'node:fs/promises';

const SERVICE = 'https://geodesy.geo.admin.ch/reframe/ln02tobessel';
// LV95 (EPSG:2056); deckt den Datenbereich des swisstopo-Geländedienstes.
const EAST0 = 2_460_000;
const NORTH0 = 1_050_000;
const STEP = 10_000;
const COLUMNS = 41;
const ROWS = 28;
const HEIGHTS = [0, 3000];
const PARALLEL = 8;

async function difference(east, north, height) {
  const url = `${SERVICE}?easting=${east}&northing=${north}&altitude=${height}&format=json`;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const value = Number((await response.json()).altitude);
      if (!Number.isFinite(value)) throw new Error('no altitude in answer');
      return value - height;
    } catch (error) {
      if (attempt >= 4) throw new Error(`${url}: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
}

const jobs = [];
for (const [layer, height] of HEIGHTS.entries())
  for (let row = 0; row < ROWS; row += 1)
    for (let column = 0; column < COLUMNS; column += 1)
      jobs.push({ layer, height, row, column });
const grids = HEIGHTS.map(() => new Array(ROWS * COLUMNS));
let next = 0;
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    while (next < jobs.length) {
      const job = jobs[next];
      next += 1;
      const value = await difference(
        EAST0 + job.column * STEP,
        NORTH0 + job.row * STEP,
        job.height,
      );
      // Zentimeter genügen; das Modell selbst ist nicht genauer.
      grids[job.layer][job.row * COLUMNS + job.column] = Math.round(value * 100);
    }
  }),
);

const rowsOf = (grid) =>
  Array.from({ length: ROWS }, (_, row) =>
    `    ${grid.slice(row * COLUMNS, (row + 1) * COLUMNS).join(', ')},`,
  ).join('\n');
const source = `/**
 * @file Differenz "ellipsoidische Höhe auf Bessel 1841 (CH1903+) minus
 * Gebrauchshöhe LN02" als Raster in LV95 (EPSG:2056), in Zentimetern.
 *
 * ERZEUGT von \`scripts/build-ch-height-grid.mjs\` aus dem swisstopo-Dienst
 * REFRAME (HTRANS + CHGeo2004); nicht von Hand ändern. Zeilen von Süd nach
 * Nord, Spalten von West nach Ost. \`low\` gilt für die Höhe 0 m, \`high\` für
 * \`referenceHeight\`; dazwischen wird linear interpoliert.
 * @module data/chHeightGrid
 */
export const CH_HEIGHT_GRID = Object.freeze({
  east0: ${EAST0},
  north0: ${NORTH0},
  step: ${STEP},
  columns: ${COLUMNS},
  rows: ${ROWS},
  referenceHeight: ${HEIGHTS[1]},
  low: Int16Array.of(
${rowsOf(grids[0])}
  ),
  high: Int16Array.of(
${rowsOf(grids[1])}
  ),
});
`;
const target = new URL('../src/data/chHeightGrid.js', import.meta.url);
await writeFile(target, source, 'utf8');
console.info(`${jobs.length} Werte geschrieben: ${target.pathname}`);
