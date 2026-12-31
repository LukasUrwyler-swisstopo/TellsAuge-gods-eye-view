import { t } from '../i18n/index.js';

/**
 * @file Höhenlinien aus einem Höhenraster (Marching Squares), wie das
 * Werkzeug "Contour" von RustGIS (crates/analysis/src/tools/contour.rs,
 * Apache-2.0; hier neu geschrieben).
 *
 * Das Raster: Werte an den Zellmitten, Zeile 0 im Norden, NaN = keine Daten.
 * Je Quadrat aus vier Zellmitten wird für jede Höhe zwischen seinem kleinsten
 * und grössten Wert der Schnitt auf den Kanten linear interpoliert; ein
 * Quadrat mit NaN liefert nichts. Sattel (Fall 5/10) entscheidet der Mittelwert.
 * Die Stücke werden über die Kante, auf der ihre Enden liegen, zu Linien
 * verkettet (exakt, ohne Rundung).
 *
 * Quelle: Lorensen & Cline (1987): Marching Cubes, SIGGRAPH; Maple (2003):
 * Geometric design and space planning using the marching squares and
 * marching cube algorithms.
 * @module gisTools/contours
 */

/** Höchstens so viele Höhenstufen je Lauf (Schutz vor zu feiner Äquidistanz). */
export const MAX_CONTOUR_LEVELS = 1000;

/** Kleinster und grösster gültiger Wert eines Rasters. */
export function valueRange(values) {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v !== v) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return Number.isFinite(min) ? [min, max] : null;
}

/** Index der ersten und letzten Stufe strikt zwischen min und max. */
function levelIndexRange([min, max], interval, base) {
  // Eine Stufe genau am tiefsten/höchsten Wert berührt nur Punkte (Länge 0).
  return [Math.floor((min - base) / interval) + 1, Math.ceil((max - base) / interval) - 1];
}

/** Die Höhenstufen strikt zwischen min und max für eine Äquidistanz (auf Vielfache). */
export function contourLevels([min, max], interval, base = 0) {
  if (!(interval > 0)) return [];
  const [first, last] = levelIndexRange([min, max], interval, base);
  if (last - first + 1 > MAX_CONTOUR_LEVELS) throw new Error(t('Too many contour levels for this interval'));
  const levels = [];
  for (let k = first; k <= last; k += 1) levels.push(base + k * interval);
  return levels;
}

/**
 * Höhenlinien eines Rasters.
 * @param {{originX: number, originY: number, width: number, height: number, res: number, values: Float32Array}} grid
 *   LV95-Raster (Ursprung = Nordwest-Ecke).
 * @param {number} interval Äquidistanz (m).
 * @param {{indexEvery?: number, base?: number, offset?: {col: number, row: number}}} [options] Jede n-te
 *   Linie ab der Basishöhe ist Zähllinie. `offset`: Lage des Rasters als Block in einem grösseren; Linien, die
 *   am Blockrand enden, tragen dann ihre Kanten in `ends` (für `createContourJoiner`).
 * @returns {Array<{level: number, index: boolean, coords: number[][], ends?: (string|null)[]}>} Linien in LV95.
 */
export function contourLines(grid, interval, { indexEvery = 5, base = 0, offset = null } = {}) {
  const { width, height, values, originX, originY, res } = grid;
  const range = valueRange(values);
  if (!range || width < 2 || height < 2) return [];
  const levels = contourLevels(range, interval, base);
  if (!levels.length) return [];
  const [first, last] = levelIndexRange(range, interval, base);
  const x = (col) => originX + (col + 0.5) * res;
  const y = (row) => originY - (row + 0.5) * res;
  // Je Stufe: Stücke als Paare von Kanten-Schlüsseln, Punkte je Schlüssel.
  const perLevel = new Map();
  const bucket = (k) => {
    let entry = perLevel.get(k);
    if (!entry) {
      entry = { points: new Map(), links: new Map() };
      perLevel.set(k, entry);
    }
    return entry;
  };
  const link = (entry, a, b) => {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ]) {
      const list = entry.links.get(from);
      if (list) list.push(to);
      else entry.links.set(from, [to]);
    }
  };
  for (let row = 0; row < height - 1; row += 1) {
    for (let col = 0; col < width - 1; col += 1) {
      // Ecken: 0 oben links, 1 oben rechts, 2 unten rechts, 3 unten links.
      const v0 = values[row * width + col];
      const v1 = values[row * width + col + 1];
      const v2 = values[(row + 1) * width + col + 1];
      const v3 = values[(row + 1) * width + col];
      if (v0 !== v0 || v1 !== v1 || v2 !== v2 || v3 !== v3) continue;
      const lo = Math.min(v0, v1, v2, v3);
      const hi = Math.max(v0, v1, v2, v3);
      const kLo = Math.max(first, Math.ceil((lo - base) / interval));
      const kHi = Math.min(last, Math.floor((hi - base) / interval));
      for (let k = kLo; k <= kHi; k += 1) {
        const level = base + k * interval;
        let code = 0;
        if (v0 >= level) code |= 8;
        if (v1 >= level) code |= 4;
        if (v2 >= level) code |= 2;
        if (v3 >= level) code |= 1;
        if (code === 0 || code === 15) continue;
        const entry = bucket(k);
        // Kantenpunkte: Schlüssel eindeutig je Kante des Rasters.
        const edge = (name) => {
          let key;
          let px;
          let py;
          if (name === 't') {
            key = `h${row}|${col}`;
            const f = (level - v0) / (v1 - v0);
            px = x(col) + f * res;
            py = y(row);
          } else if (name === 'b') {
            key = `h${row + 1}|${col}`;
            const f = (level - v3) / (v2 - v3);
            px = x(col) + f * res;
            py = y(row + 1);
          } else if (name === 'l') {
            key = `v${row}|${col}`;
            const f = (level - v0) / (v3 - v0);
            px = x(col);
            py = y(row) - f * res;
          } else {
            key = `v${row}|${col + 1}`;
            const f = (level - v1) / (v2 - v1);
            px = x(col + 1);
            py = y(row) - f * res;
          }
          if (!entry.points.has(key)) entry.points.set(key, [px, py]);
          return key;
        };
        const seg = (a, b) => link(entry, edge(a), edge(b));
        switch (code) {
          case 1: case 14: seg('l', 'b'); break;
          case 2: case 13: seg('b', 'r'); break;
          case 3: case 12: seg('l', 'r'); break;
          case 4: case 11: seg('t', 'r'); break;
          case 6: case 9: seg('t', 'b'); break;
          case 7: case 8: seg('l', 't'); break;
          case 5:
          case 10: {
            // Sattel: der Mittelwert entscheidet, welche Ecken verbunden sind.
            const centreHigh = (v0 + v1 + v2 + v3) / 4 >= level;
            if ((code === 5) === centreHigh) {
              seg('l', 't');
              seg('b', 'r');
            } else {
              seg('t', 'r');
              seg('l', 'b');
            }
            break;
          }
          default:
            break;
        }
      }
    }
  }
  /** Schlüssel einer Kante auf dem Blockrand im ganzen Raster, sonst null. */
  const border = (k, key) => {
    const [row, col] = key.slice(1).split('|').map(Number);
    const outside = key[0] === 'h' ? row === 0 || row === height - 1 : col === 0 || col === width - 1;
    return outside ? `${k}:${key[0]}${row + offset.row}|${col + offset.col}` : null;
  };
  // Verketten: von Enden (ein Nachbar) aus, dann die Ringe.
  const lines = [];
  for (const [k, entry] of [...perLevel].sort((a, b) => a[0] - b[0])) {
    const level = base + k * interval;
    const used = new Set();
    const edgeId = (a, b) => (a < b ? `${a}#${b}` : `${b}#${a}`);
    const walk = (start) => {
      const keys = [start];
      let previous = null;
      let current = start;
      for (;;) {
        const next = (entry.links.get(current) || []).find((candidate) => candidate !== previous && !used.has(edgeId(current, candidate)));
        if (!next) break;
        used.add(edgeId(current, next));
        keys.push(next);
        previous = current;
        current = next;
        if (current === start) break;
      }
      return keys;
    };
    const emit = (keys) => {
      if (keys.length < 2) return;
      const line = { level, index: indexEvery > 0 && k % indexEvery === 0, coords: keys.map((key) => entry.points.get(key)) };
      const ends = offset && keys[0] !== keys.at(-1) ? [border(k, keys[0]), border(k, keys.at(-1))] : null;
      if (ends?.some(Boolean)) line.ends = ends;
      lines.push(line);
    };
    for (const [key, neighbours] of entry.links)
      if (neighbours.length === 1 && !used.has(edgeId(key, neighbours[0]))) emit(walk(key));
    for (const [key, neighbours] of entry.links)
      for (const neighbour of neighbours) if (!used.has(edgeId(key, neighbour))) emit(walk(key));
  }
  return lines;
}

/**
 * Fügt Höhenlinien über die Ränder der Blöcke zusammen, exakt über die gemeinsame
 * Rasterkante. `add` gibt die Linien zurück, die schon ganz sind; `finish` die übrigen.
 */
export function createContourJoiner() {
  const pieces = [];
  return {
    add(lines) {
      const done = [];
      for (const line of lines) (line.ends ? pieces : done).push(line);
      return done;
    },
    finish() {
      const at = new Map();
      for (const piece of pieces)
        for (const end of piece.ends) {
          if (!end) continue;
          if (at.has(end)) at.get(end).push(piece);
          else at.set(end, [piece]);
        }
      const used = new Set();
      /** Kette ab `piece`, das Ende `from` voran. */
      const chain = (piece, from) => {
        const parts = [];
        let current = piece;
        let entry = from;
        while (current && !used.has(current)) {
          used.add(current);
          const forward = current.ends[0] === entry;
          const coords = forward ? current.coords : [...current.coords].reverse();
          parts.push(parts.length ? coords.slice(1) : coords);
          entry = forward ? current.ends[1] : current.ends[0];
          const last = current;
          current = entry ? at.get(entry)?.find((other) => other !== last && !used.has(other)) : null;
        }
        return { level: piece.level, index: piece.index, coords: parts.flat() };
      };
      const lines = [];
      // Zuerst ab freien Enden, dann die Ringe aus mehreren Stücken.
      for (const piece of pieces) {
        if (used.has(piece)) continue;
        const free = piece.ends.find((end) => !end || at.get(end).length < 2);
        if (free !== undefined) lines.push(chain(piece, free));
      }
      for (const piece of pieces) if (!used.has(piece)) lines.push(chain(piece, piece.ends[0]));
      pieces.length = 0;
      return lines;
    },
  };
}

/** Höhenlinien als GeoJSON (LV95, EPSG:2056). */
export function contoursToGeoJson(lines, name = 'Höhenlinien', epsg = 2056) {
  return {
    type: 'FeatureCollection',
    name,
    crs: { type: 'name', properties: { name: `urn:ogc:def:crs:EPSG::${epsg}` } },
    features: lines.map((line) => ({
      type: 'Feature',
      properties: { hoehe: line.level, zaehllinie: line.index },
      geometry: { type: 'LineString', coordinates: line.coords.map(([e, n]) => [Math.round(e * 100) / 100, Math.round(n * 100) / 100]) },
    })),
  };
}
