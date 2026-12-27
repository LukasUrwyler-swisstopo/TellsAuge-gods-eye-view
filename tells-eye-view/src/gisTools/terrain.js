/**
 * @file Geländeableitungen eines Höhenrasters (Ribbon ▸ Gelände): Hillshade,
 * Neigung (Grad oder Prozent) und Exposition (Grad, Nord = 0, im
 * Uhrzeigersinn). Gradienten nach Horn (1981) aus dem 3×3-Fenster; Formeln
 * wie ESRI ("How Hillshade / Slope / Aspect works") und GDAL gdaldem.
 * Fehlende Nachbarn (Rand, NoData) werden am Mittelpunkt gespiegelt fortgesetzt.
 * Quellen: Horn, B. K. P. (1981): Hill shading and the reflectance map.
 * Proc. IEEE 69(1), 14–47. Wahlweise nach Zevenbergen & Thorne (1987), Earth
 * Surf. Process. Landforms 12, 47–56 (glatteres Gelände, wie gdaldem -alg).
 * Randzellen wahlweise als NoData (gdaldem ohne -compute_edges). Burrough & McDonnell (1998): Principles of GIS.
 * @module gisTools/terrain
 */

const RAD = Math.PI / 180;

/** Gradienten dz/dx, dz/dy (Horn) einer Zelle; NaN, wenn die Mitte fehlt. */
function gradients(values, width, height, col, row, resX, resY, { algorithm, edges }) {
  const z = values[row * width + col];
  if (Number.isNaN(z)) return null;
  const raw = (c, r) => (c < 0 || r < 0 || c >= width || r >= height ? Number.NaN : values[r * width + c]);
  // Fehlt ein Nachbar (Rand, NoData), am Mittelpunkt gespiegelt fortgesetzt:
  // so bleibt der Gradient am Kachelrand gleich und es entsteht keine Naht.
  const at = (c, r) => {
    const v = raw(c, r);
    if (!Number.isNaN(v)) return v;
    const mirror = raw(2 * col - c, 2 * row - r);
    return Number.isNaN(mirror) ? z : 2 * z - mirror;
  };
  if (!edges) {
    for (let r = row - 1; r <= row + 1; r += 1) for (let c = col - 1; c <= col + 1; c += 1) if (Number.isNaN(raw(c, r))) return null;
  }
  if (algorithm === 'zevenbergen-thorne') return { dzdx: (at(col + 1, row) - at(col - 1, row)) / (2 * resX), dzdy: (at(col, row + 1) - at(col, row - 1)) / (2 * resY) };
  const a = at(col - 1, row - 1);
  const b = at(col, row - 1);
  const c = at(col + 1, row - 1);
  const d = at(col - 1, row);
  const f = at(col + 1, row);
  const g = at(col - 1, row + 1);
  const h = at(col, row + 1);
  const i = at(col + 1, row + 1);
  return {
    dzdx: (c + 2 * f + i - (a + 2 * d + g)) / (8 * resX),
    dzdy: (g + 2 * h + i - (a + 2 * b + c)) / (8 * resY),
  };
}

/** Exposition im Bogenmass nach ESRI (für die Schummerung), oder null (flach). */
function aspectMath(dzdx, dzdy) {
  if (dzdx !== 0) {
    let aspect = Math.atan2(dzdy, -dzdx);
    if (aspect < 0) aspect += 2 * Math.PI;
    return aspect;
  }
  if (dzdy > 0) return Math.PI / 2;
  if (dzdy < 0) return 1.5 * Math.PI;
  return null;
}

/** Schummerung 0…255 für eine Lichtrichtung. */
function shade(slope, aspect, azimuth, altitude) {
  const zenith = (90 - altitude) * RAD;
  const azimuthMath = (((360 - azimuth + 90) % 360) * RAD);
  const value = Math.cos(zenith) * Math.cos(slope) + (aspect === null ? 0 : Math.sin(zenith) * Math.sin(slope) * Math.cos(azimuthMath - aspect));
  return Math.max(0, 255 * value);
}

/**
 * Eine Geländeableitung.
 * @param {{values: Float32Array, width: number, height: number, res: number, cellSize?: (row: number) => [number, number]}} grid
 *   `cellSize`: Zellgrösse in Metern [Ost-West, Nord-Süd] je Zeile (geografische Raster), sonst `res`.
 * @param {{mode: 'hillshade'|'slope'|'slope-percent'|'aspect', azimuth?: number, altitude?: number, zFactor?: number, multidirectional?: boolean}} options
 *   Mehrfachrichtung wie gdaldem -multidirectional: 225°, 270°, 315° und 360°,
 *   je gewichtet mit cos²(Exposition − Azimut); Idee: Mark 1992, USGS OFR 92-422.
 * @returns {Float32Array} NaN, wo die Höhe fehlt; Exposition NaN auf flachen Zellen.
 */
export function terrainDerivative(grid, { mode = 'hillshade', azimuth = 315, altitude = 45, zFactor = 1, multidirectional = false, algorithm = 'horn', edges = true } = {}) {
  const { values, width, height, res, cellSize = null } = grid;
  const out = new Float32Array(width * height);
  const directions = multidirectional ? [225, 270, 315, 360] : [azimuth];
  for (let row = 0; row < height; row += 1) {
    const [resX, resY] = cellSize ? cellSize(row) : [res, res];
    for (let col = 0; col < width; col += 1) {
      const index = row * width + col;
      const g = gradients(values, width, height, col, row, resX, resY, { algorithm, edges });
      if (!g) {
        out[index] = Number.NaN;
        continue;
      }
      const dzdx = g.dzdx * zFactor;
      const dzdy = g.dzdy * zFactor;
      const rise = Math.sqrt(dzdx * dzdx + dzdy * dzdy);
      if (mode === 'slope') out[index] = Math.atan(rise) / RAD;
      else if (mode === 'slope-percent') out[index] = rise * 100;
      else if (mode === 'aspect') {
        if (dzdx === 0 && dzdy === 0) out[index] = Number.NaN;
        else {
          const a = Math.atan2(dzdy, -dzdx) / RAD;
          out[index] = a < 0 ? 90 - a : a > 90 ? 360 - a + 90 : 90 - a;
        }
      } else {
        const slope = Math.atan(rise);
        const aspect = aspectMath(dzdx, dzdy);
        if (directions.length === 1 || aspect === null) out[index] = shade(slope, aspect, directions[0], altitude);
        else {
          // Die vier Gewichte ergeben zusammen immer 2.
          let sum = 0;
          for (const direction of directions) sum += Math.cos(aspect - (450 - direction) * RAD) ** 2 * shade(slope, aspect, direction, altitude);
          out[index] = sum / 2;
        }
      }
    }
  }
  return out;
}
