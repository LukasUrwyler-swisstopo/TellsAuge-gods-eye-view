/**
 * @file Weltprojektionen, die proj4js nicht mitbringt, im Format seiner
 * Projektionsmodule (`init`, `forward`, `inverse`, `names`): Natural Earth,
 * Winkel-Tripel und Eckert IV. Kugelformeln wie in PROJ (natearth.cpp,
 * aitoff.cpp, eck4.cpp); `this.a` ist der Radius, `this.long0` der
 * Mittelmeridian, `this.x0`/`this.y0` der Versatz.
 *
 * Quellen: Šavrič, Jenny, Patterson, Petrovič & Hurni (2011): A Polynomial
 * Equation for the Natural Earth Projection, CaGIS 38(4); Snyder (1993):
 * Flattening the Earth (Winkel-Tripel = Mittel aus Aitoff und
 * Plattkarte mit φ1 = arccos(2/π)); Snyder & Voxland (1989): An Album of Map
 * Projections, USGS PP 1453 (Eckert IV).
 *
 * Ausserhalb der Karte liefert `inverse` den nächsten Punkt am Rand (wie die
 * Module von proj4js): Beim Umrechnen der Kacheln bekommen so auch Dreiecke
 * über dem Rand Quellkoordinaten, und der Weltumriss schneidet sauber ab
 * (map2dView.js). Ob ein Punkt auf der Karte liegt, sagt die Rückrechnung.
 * @module map2d/customProjections
 */

const EPS = 1e-11;
const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI / 2;

/** Länge in [−π, π]. */
export const wrapLon = (lam) =>
  Math.abs(lam) <= Math.PI ? lam : lam - TWO_PI * Math.round(lam / TWO_PI);

const clampAbs = (value, max) => Math.max(-max, Math.min(max, value));

// ── Natural Earth (Polynom von Šavrič et al. 2011) ──
const NE_A = [0.8707, -0.131979, -0.013791, 0.003971, -0.001529];
const NE_B = [1.007226, 0.015085, -0.044475, 0.028874, -0.005916];
const NE_C = [NE_B[0], 3 * NE_B[1], 7 * NE_B[2], 9 * NE_B[3], 11 * NE_B[4]];
const NE_MAX_Y = 0.8707 * 0.52 * Math.PI;

const neX = (phi2) => {
  const phi4 = phi2 * phi2;
  return NE_A[0] + phi2 * (NE_A[1] + phi2 * (NE_A[2] + phi4 * phi2 * (NE_A[3] + phi2 * NE_A[4])));
};

export const naturalEarth = {
  names: ['natearth', 'Natural_Earth'],
  init() {},
  forward(p) {
    const lam = wrapLon(p.x - this.long0);
    const phi = p.y;
    const phi2 = phi * phi;
    const phi4 = phi2 * phi2;
    p.x = this.a * lam * neX(phi2) + this.x0;
    p.y = this.a * phi * (NE_B[0] + phi2 * (NE_B[1] + phi4 * (NE_B[2] + NE_B[3] * phi2 + NE_B[4] * phi4))) + this.y0;
    return p;
  },
  inverse(p) {
    const x = (p.x - this.x0) / this.a;
    const y = clampAbs((p.y - this.y0) / this.a, NE_MAX_Y);
    // Newton für φ aus y.
    let phi = y;
    for (let i = 0; i < 100; i += 1) {
      const y2 = phi * phi;
      const y4 = y2 * y2;
      const f = phi * (NE_B[0] + y2 * (NE_B[1] + y4 * (NE_B[2] + NE_B[3] * y2 + NE_B[4] * y4))) - y;
      const df = NE_C[0] + y2 * (NE_C[1] + y4 * (NE_C[2] + NE_C[3] * y2 + NE_C[4] * y4));
      const step = f / df;
      phi -= step;
      if (Math.abs(step) < EPS) break;
    }
    const lam = clampAbs(x / neX(phi * phi), Math.PI);
    p.x = wrapLon(lam + this.long0);
    p.y = phi;
    return p;
  },
};

// ── Eckert IV (flächentreu) ──
const ECK4_CX = 0.42223820031577120149; // 2 / √(π(4+π))
const ECK4_CY = 1.32650042817700232218; // 2 √(π/(4+π))
const ECK4_CP = 3.57079632679489661922; // 2 + π/2

export const eckert4 = {
  names: ['eck4', 'Eckert_IV'],
  init() {},
  forward(p) {
    const lam = wrapLon(p.x - this.long0);
    // Hilfswinkel θ: θ + sinθ cosθ + 2 sinθ = (2 + π/2) sinφ, Startwert wie PROJ.
    const target = ECK4_CP * Math.sin(p.y);
    let v = p.y * p.y;
    let theta = p.y * (0.895168 + v * (0.0218849 + v * 0.00826809));
    for (let i = 0; i < 30; i += 1) {
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      v = (theta + s * (c + 2) - target) / (1 + c * (c + 2) - s * s);
      theta -= v;
      if (Math.abs(v) < EPS) break;
    }
    p.x = this.a * ECK4_CX * lam * (1 + Math.cos(theta)) + this.x0;
    p.y = this.a * ECK4_CY * Math.sin(theta) + this.y0;
    return p;
  },
  inverse(p) {
    const x = (p.x - this.x0) / this.a;
    const y = (p.y - this.y0) / this.a;
    const theta = Math.asin(clampAbs(y / ECK4_CY, 1));
    const raw = x / (ECK4_CX * (1 + Math.cos(theta)));
    const lam = Number.isFinite(raw) ? clampAbs(raw, Math.PI) : 0;
    const sinPhi = (theta + Math.sin(theta) * (Math.cos(theta) + 2)) / ECK4_CP;
    p.x = wrapLon(lam + this.long0);
    p.y = Math.asin(Math.max(-1, Math.min(1, sinPhi)));
    return p;
  },
};

// ── Winkel-Tripel (Mittel aus Aitoff und Plattkarte) ──
/** x, y auf der Einheitskugel; `cosPhi1` = cos der Breite der Plattkarte. */
function winkelXY(lam, phi, cosPhi1) {
  const c = 0.5 * lam;
  const d = Math.acos(Math.max(-1, Math.min(1, Math.cos(phi) * Math.cos(c))));
  let ax = 0;
  let ay = 0;
  if (d !== 0) {
    const k = d / Math.sin(d);
    ax = 2 * k * Math.cos(phi) * Math.sin(c);
    ay = k * Math.sin(phi);
  }
  return [0.5 * (ax + lam * cosPhi1), 0.5 * (ay + phi)];
}

export const winkelTripel = {
  names: ['wintri', 'Winkel_Tripel'],
  init() {
    // Standardbreite der Plattkarte: lat_1, sonst arccos(2/π) (Winkel 1921).
    this.cosPhi1 = Number.isFinite(this.lat1) && this.lat1 !== 0 ? Math.cos(this.lat1) : 2 / Math.PI;
  },
  forward(p) {
    const [x, y] = winkelXY(wrapLon(p.x - this.long0), p.y, this.cosPhi1);
    p.x = this.a * x + this.x0;
    p.y = this.a * y + this.y0;
    return p;
  },
  inverse(p) {
    // Keine geschlossene Umkehrung: Newton in 2D mit numerischer Jacobi-Matrix.
    const x = (p.x - this.x0) / this.a;
    const y = (p.y - this.y0) / this.a;
    let lam = x / ((1 + this.cosPhi1) / 2);
    let phi = y;
    lam = Math.max(-Math.PI, Math.min(Math.PI, lam));
    phi = Math.max(-HALF_PI, Math.min(HALF_PI, phi));
    // Ausserhalb der Karte endet die Iteration am Rand (lam, phi begrenzt):
    // dieser Randpunkt ist das Ergebnis.
    const h = 1e-7;
    for (let i = 0; i < 40; i += 1) {
      const [fx, fy] = winkelXY(lam, phi, this.cosPhi1);
      const ex = fx - x;
      const ey = fy - y;
      if (Math.abs(ex) < 1e-12 && Math.abs(ey) < 1e-12) break;
      const [lx, ly] = winkelXY(lam + h, phi, this.cosPhi1);
      const [px, py] = winkelXY(lam, phi + (phi > 0 ? -h : h), this.cosPhi1);
      const sh = phi > 0 ? -h : h;
      const j11 = (lx - fx) / h;
      const j21 = (ly - fy) / h;
      const j12 = (px - fx) / sh;
      const j22 = (py - fy) / sh;
      const det = j11 * j22 - j12 * j21;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-15) break;
      const dl = (ex * j22 - ey * j12) / det;
      const dp = (ey * j11 - ex * j21) / det;
      lam = clampAbs(lam - dl, Math.PI);
      phi = clampAbs(phi - dp, HALF_PI);
      if (Math.abs(dl) < 1e-13 && Math.abs(dp) < 1e-13) break;
    }
    p.x = wrapLon(lam + this.long0);
    p.y = phi;
    return p;
  },
};

export const CUSTOM_PROJECTIONS = Object.freeze([naturalEarth, winkelTripel, eckert4]);

/** Die drei Projektionen bei proj4 anmelden (mehrfach aufrufbar). */
export function addCustomProjections(proj4) {
  const known = proj4?.Proj?.projections;
  if (!known?.add) return;
  for (const projection of CUSTOM_PROJECTIONS)
    if (!known.get?.(projection.names[0])) known.add(projection);
}
