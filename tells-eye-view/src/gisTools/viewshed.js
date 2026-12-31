/**
 * @file Sichtbarkeit (Viewshed): Welche Zellen eines Höhenrasters sieht ein
 * Beobachter? Vom Standort geht je Randzelle des Kreises ein Strahl aus; eine
 * Zelle ist sichtbar, wenn ihr Ziel über dem steilsten Punkt davor liegt
 * (Franklin & Ray 1994, "R2"; Höhen auf dem Strahl zwischen zwei Zellen linear).
 * Erdkrümmung und Refraktion senken entfernte Zellen um d² · (1 − k) / 2R,
 * k = 0.13 (Gauss, wie `gdal_viewshed` mit 0.85714).
 * @module gisTools/viewshed
 */

const EARTH = 6_371_000;
export const REFRACTION = 0.13;

/**
 * @param {{originX, originY, width, height, res, values}} grid
 * @param {{x: number, y: number}} from Standort im Bezugssystem des Rasters
 * @param {{observer?: number, target?: number, radius?: number, azimuth?: number[]|null, refraction?: number, curvature?: boolean}} [options]
 *   `observer`, `target`: Höhe über dem Raster (m); `azimuth`: [von, bis] in Grad im Uhrzeigersinn, oder null
 * @returns {{seen: Uint8Array, count: number, tested: number, eye: number, state: Uint8Array}|null} 1 = sichtbar; null: Standort ohne Höhe
 */
export function viewshed(grid, from, { observer = 1.7, target = 0, radius = Infinity, azimuth = null, curvature = true, refraction = REFRACTION } = {}) {
  const { originX, originY, width, height, res, values } = grid;
  const c0 = Math.floor((from.x - originX) / res);
  const r0 = Math.floor((originY - from.y) / res);
  if (c0 < 0 || r0 < 0 || c0 >= width || r0 >= height) return null;
  const base = values[r0 * width + c0];
  if (base !== base) return null;
  const eye = base + observer;
  const bend = curvature ? (1 - refraction) / (2 * EARTH) : 0;
  /** 0 = nicht geprüft, 1 = verdeckt, 2 = sichtbar. */
  const state = new Uint8Array(width * height);
  /** Abstand des Strahls von der Zellmitte: Der nächste Strahl entscheidet. */
  const away = new Float32Array(width * height).fill(Infinity);
  state[r0 * width + c0] = 2;
  const reach = Math.min(Math.ceil(radius / res), Math.max(c0, width - 1 - c0, r0, height - 1 - r0));
  const inSector = (dc, dr) => {
    if (!azimuth) return true;
    const angle = ((Math.atan2(dc, -dr) * 180) / Math.PI + 360) % 360;
    const [a, b] = azimuth.map((v) => ((v % 360) + 360) % 360);
    return a <= b ? angle >= a && angle <= b : angle >= a || angle <= b;
  };
  const cast = (ec, er) => {
    const steps = Math.max(Math.abs(ec), Math.abs(er));
    const alongX = Math.abs(ec) >= Math.abs(er);
    let steepest = -Infinity;
    for (let k = 1; k <= steps; k += 1) {
      const u = (ec * k) / steps;
      const v = (er * k) / steps;
      const distance = Math.hypot(u, v) * res;
      if (distance > radius + res * 0.5) break;
      const [fc, fr] = [c0 + u, r0 + v];
      const [col, row] = [Math.round(fc), Math.round(fr)];
      if (col < 0 || row < 0 || col >= width || row >= height) break;
      const i = row * width + col;
      // Höhe auf dem Strahl: zwischen den beiden Zellen quer zur Hauptrichtung.
      let ground = values[i];
      const off = alongX ? fr - row : fc - col;
      if (off) {
        const j = alongX ? (row + Math.sign(off)) * width + col : i + Math.sign(off);
        const inside = alongX ? row + Math.sign(off) >= 0 && row + Math.sign(off) < height : col + Math.sign(off) >= 0 && col + Math.sign(off) < width;
        const other = inside ? values[j] : Number.NaN;
        if (other === other && ground === ground) ground += (other - ground) * Math.abs(off);
      }
      if (ground !== ground) continue;
      const drop = distance * distance * bend;
      if (Math.abs(off) < away[i] && distance <= radius) {
        // Das Ziel steht auf der Zelle selbst.
        away[i] = Math.abs(off);
        state[i] = (values[i] + target - drop - eye) / (Math.hypot(col - c0, row - r0) * res) >= steepest - 1e-9 ? 2 : 1;
      }
      const slope = (ground - drop - eye) / distance;
      if (slope > steepest) steepest = slope;
    }
  };
  for (let k = -reach; k <= reach; k += 1) {
    for (const [ec, er] of [[k, -reach], [k, reach], [-reach, k], [reach, k]]) if (inSector(ec, er)) cast(ec, er);
  }
  const seen = new Uint8Array(width * height);
  let [count, tested] = [0, 0];
  for (let i = 0; i < state.length; i += 1) {
    if (!state[i] || values[i] !== values[i]) continue;
    tested += 1;
    if (state[i] === 2) {
      seen[i] = 1;
      count += 1;
    }
  }
  return { seen, tested, count, eye, state };
}
