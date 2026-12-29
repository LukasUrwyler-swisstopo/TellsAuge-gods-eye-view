/**
 * @file Rechenkern der Simulationen Hochwasser und Bergsturz: die
 * tiefengemittelten Flachwassergleichungen (2D, volle Impulsgleichung) auf
 * einem Raster, explizit mit finiten Volumen erster Ordnung.
 *
 * - Fluss an jeder Zellkante: Riemann-Löser HLL mit den Wellen-
 *   geschwindigkeiten für trockene Zellen; Querimpuls stromaufwärts (Toro 2001,
 *   "Shock-Capturing Methods for Free-Surface Shallow Flows").
 * - Sohle: hydrostatische Rekonstruktion nach Chen & Noelle (2017, SIAM J.
 *   Numer. Anal. 55:758–784). Ein ruhender See bleibt in Ruhe, und dünne
 *   Schichten fliessen auch auf steilem Gelände. Zwischen zwei Zellen fehlt der
 *   Rekonstruktion gegenüber g·h·Δw der Anteil ½·g·Δz·Δw (Δz Geländestufe, Δw
 *   Gefälle des Wasserspiegels); er wird ergänzt, begrenzt durch die Tiefe.
 *   Ohne ihn wäre Normalabfluss bis zu 23 % zu tief (Stufe ≈ Wassertiefe).
 * - Reibung nach Manning-Strickler, implizit (Rückwärts-Euler, exakt gelöst).
 * - Bergsturz (`voellmy`, `gravity`): Reibung nach Voellmy statt Manning
 *   (trockene Reibung µ, turbulenter Anteil ξ in m/s²), ebenfalls implizit;
 *   die trockene Reibung hält die Masse an und lässt sie liegen. Auf steilem
 *   Gelände wirkt nur g·cos²φ (φ Hangneigung), bezogen auf senkrechte
 *   Mächtigkeit und waagrechte Geschwindigkeit; Reibung und Geschwindigkeit
 *   entlang des Hangs (Hergarten & Robl 2015, NHESS 15:671–685, Gl. 10–20,
 *   Bewegung in Fallrichtung angenommen).
 * - Zeitschritt nach Courant-Friedrichs-Lewy.
 *
 * Einheiten: m, s, m³. Zeilen laufen von Nord nach Süd; `hv` ist positiv nach
 * Süden. Dieselben Formeln stehen für die Grafikkarte in shallowWaterGpu.js.
 * @module simulation/shallowWater
 */

export const GRAVITY = 9.81;
/** Unter dieser Tiefe (m) steht das Wasser: kein Impuls. */
export const DRY = 1e-4;
/** Zellart: ausserhalb (Wasser fliesst ab), im Perimeter, Wand. */
export const OUTSIDE = 0;
export const INSIDE = 1;
export const WALL = 2;

/**
 * @typedef {object} FloodModel
 * @property {number} width
 * @property {number} height
 * @property {number} res Zellgrösse (m)
 * @property {Float32Array} z Geländehöhe (m); NaN ausserhalb ist erlaubt
 * @property {Uint8Array} kind OUTSIDE | INSIDE | WALL; der Rand des Rasters ist nie INSIDE
 * @property {Float32Array} source Zufluss je Zelle bei voller Ganglinie (m/s)
 * @property {number} manning Rauheit n (s/m^⅓)
 * @property {number} wetFrom ab dieser Tiefe zählt eine Zelle als überflutet (m)
 * @property {{mu: number, xi: number}} [voellmy] Reibung nach Voellmy statt Manning; braucht `gravity`
 * @property {Float32Array} [gravity] g·cos²φ je Zelle (m/s²), überall gültig
 */

/**
 * Löser auf der CPU (doppelte Genauigkeit). Gerechnet wird nur, wo Wasser ist.
 * @param {FloodModel} model
 */
export function createCpuSolver({ width, height, res, z, kind, source, manning = 0, wetFrom = 0.01, voellmy = null, gravity = null }) {
  const cells = width * height;
  const h = new Float64Array(cells);
  const hu = new Float64Array(cells);
  const hv = new Float64Array(cells);
  // Änderung je Zeitschritt, noch ohne dt/dx.
  const dh = new Float64Array(cells);
  const du = new Float64Array(cells);
  const dv = new Float64Array(cells);
  const maxDepth = new Float32Array(cells);
  const maxSpeed = new Float32Array(cells);
  const maxFlow = new Float32Array(cells);
  const arrival = new Float32Array(cells).fill(-1);
  const g = GRAVITY;
  const friction = g * manning * manning;
  // Nasse Spalten je Zeile [lo, hi]; leer: lo > hi.
  const lo = new Int32Array(height).fill(width);
  const hi = new Int32Array(height).fill(-1);
  const insideLo = new Int32Array(height).fill(width);
  const insideHi = new Int32Array(height).fill(-1);
  const sources = [];
  for (let i = 0; i < cells; i += 1) {
    if (kind[i] !== INSIDE) continue;
    const row = Math.floor(i / width);
    const col = i - row * width;
    if (col < insideLo[row]) insideLo[row] = col;
    if (col > insideHi[row]) insideHi[row] = col;
    if (source[i] > 0) sources.push(i);
  }
  let top = 0;
  let outflow = 0;
  let infiltrated = 0;
  let created = 0;

  /** Fluss über die Kanten einer Richtung; `n` Normal-, `t` Querimpuls. */
  function edges(from, to, stride, qn, qt, dn, dt) {
    let left = 0;
    let g = GRAVITY;
    // Bergsturz: g ändert sich von Zelle zu Zelle. Der Ruhedruck ½·g·h² der eigenen
    // Zelle wird je Kante abgezogen, sonst schöbe er eine ruhende Masse an.
    let rest = 0;
    for (let i = from; i <= to; i += 1) {
      const j = i + stride;
      let ki = kind[i];
      let kj = kind[j];
      if (ki !== INSIDE && kj !== INSIDE) continue;
      let hL = ki === INSIDE ? h[i] : 0;
      let hR = kj === INSIDE ? h[j] : 0;
      if (hL <= 0 && hR <= 0) continue;
      let uL = hL > DRY ? qn[i] / hL : 0;
      let uR = hR > DRY ? qn[j] / hR : 0;
      let vL = hL > DRY ? qt[i] / hL : 0;
      let vR = hR > DRY ? qt[j] / hR : 0;
      let zL = z[i];
      let zR = z[j];
      if (gravity) {
        g = 0.5 * (gravity[i] + gravity[j]);
        rest = 0.5 * g;
      }
      if (ki !== INSIDE || kj !== INSIDE) {
        // Rand: offen nur für Wasser, das hinaus fliesst, im Gefälle des Geländes draussen.
        const out = ki === INSIDE;
        const other = out ? kj : ki;
        const hIn = out ? hL : hR;
        const uIn = out ? uL : -uR;
        const zIn = out ? zL : zR;
        let zOut = out ? zR : zL;
        if (zOut !== zOut) zOut = zIn;
        const hOut = Math.min(hIn, hIn + zIn - zOut);
        if (other === WALL || uIn < 0 || hOut <= 0) {
          const p = (0.5 * g - rest) * hIn * hIn;
          if (out) dn[i] -= p;
          else dn[j] += p;
          continue;
        }
        if (out) {
          hR = hOut;
          zR = zOut;
          uR = uL;
          vR = vL;
        } else {
          hL = hOut;
          zL = zOut;
          uL = uR;
          vL = vR;
        }
      }
      const wL = zL + hL;
      const wR = zR + hR;
      const zE = Math.min(Math.max(zL, zR), Math.min(wL, wR));
      const a = Math.min(wL - zE, hL);
      const b = Math.min(wR - zE, hR);
      let fm = 0;
      let fn = 0;
      if (a > 0 || b > 0) {
        const cL = Math.sqrt(g * a);
        const cR = Math.sqrt(g * b);
        let sL;
        let sR;
        if (a <= 0) {
          sL = uR - 2 * cR;
          sR = uR + cR;
        } else if (b <= 0) {
          sL = uL - cL;
          sR = uL + 2 * cL;
        } else {
          const us = 0.5 * (uL + uR) + cL - cR;
          const cs = Math.abs(0.5 * (cL + cR) + 0.25 * (uL - uR));
          sL = Math.min(uL - cL, us - cs);
          sR = Math.max(uR + cR, us + cs);
        }
        const mL = a * uL;
        const mR = b * uR;
        const pL = mL * uL + 0.5 * g * a * a;
        const pR = mR * uR + 0.5 * g * b * b;
        if (sL >= 0) {
          fm = mL;
          fn = pL;
        } else if (sR <= 0) {
          fm = mR;
          fn = pR;
        } else {
          const w = 1 / (sR - sL);
          fm = (sR * mL - sL * mR + sL * sR * (b - a)) * w;
          fn = (sR * pL - sL * pR + sL * sR * (mR - mL)) * w;
        }
      }
      const ft = fm >= 0 ? fm * vL : fm * vR;
      // Fehlende Hangabtriebskraft erster Ordnung (siehe Dateikopf), je Zelle die Hälfte.
      const drop = zL - zR;
      const fall = wL - wR;
      let pull = 0;
      if (drop * fall > 0) {
        const m = Math.min(hL, hR);
        pull = Math.sign(drop) * 0.25 * g * Math.min(Math.abs(drop), m) * Math.min(Math.abs(fall), m);
      }
      if (ki === INSIDE) {
        dh[i] -= fm;
        dn[i] -= fn + 0.5 * g * (hL + a) * (zE - zL) - pull - rest * hL * hL;
        dt[i] -= ft;
      } else left -= fm;
      if (kj === INSIDE) {
        dh[j] += fm;
        dn[j] += fn + 0.5 * g * (hR + b) * (zE - zR) + pull - rest * hR * hR;
        dt[j] += ft;
      } else left += fm;
    }
    return left;
  }

  return {
    engine: 'cpu',
    /** Grösste Wellengeschwindigkeit |v| + √(g·h) (m/s). */
    speed: () => top,
    /**
     * Ein Zeitschritt.
     * @param {number} dt Sekunden
     * @param {{inflow?: number, rain?: number, infiltration?: number, time?: number}} water
     *   `inflow`: Sekunden bei voller Ganglinie, `rain` und `infiltration`: Wassersäule (m), `time`: Zeit danach (s)
     */
    step(dt, { inflow = 0, rain = 0, infiltration = 0, time = 0 } = {}) {
      if (inflow > 0)
        for (const i of sources) {
          h[i] += source[i] * inflow;
          const row = Math.floor(i / width);
          const col = i - row * width;
          if (col < lo[row]) lo[row] = col;
          if (col > hi[row]) hi[row] = col;
        }
      if (rain > 0)
        for (let row = 0; row < height; row += 1) {
          if (insideHi[row] < 0) continue;
          lo[row] = insideLo[row];
          hi[row] = insideHi[row];
          for (let i = row * width + lo[row]; i <= row * width + hi[row]; i += 1) if (kind[i] === INSIDE) h[i] += rain;
        }
      let left = 0;
      for (let row = 0; row < height; row += 1) {
        const base = row * width;
        if (hi[row] >= 0) left += edges(base + lo[row] - 1, base + hi[row], 1, hu, hv, du, dv);
        if (row + 1 < height) {
          const a = Math.min(lo[row], lo[row + 1]);
          const b = Math.max(hi[row], hi[row + 1]);
          if (b >= 0) left += edges(base + a, base + b, width, hv, hu, dv, du);
        }
      }
      outflow += left * dt * res;
      const k = dt / res;
      top = 0;
      let before = [width, -1];
      for (let row = 0; row < height; row += 1) {
        // Wasser kommt höchstens eine Zelle weiter.
        const own = [lo[row], hi[row]];
        const next = row + 1 < height ? [lo[row + 1], hi[row + 1]] : [width, -1];
        const a = Math.max(insideLo[row], Math.min(before[0], own[0], next[0]) - 1);
        const b = Math.min(insideHi[row], Math.max(before[1], own[1], next[1]) + 1);
        before = own;
        lo[row] = width;
        hi[row] = -1;
        for (let col = a; col <= b; col += 1) {
          const i = row * width + col;
          if (kind[i] !== INSIDE) continue;
          let d = h[i] + k * dh[i];
          let qx = hu[i] + k * du[i];
          let qy = hv[i] + k * dv[i];
          dh[i] = 0;
          du[i] = 0;
          dv[i] = 0;
          if (d < 0) {
            created -= d * res * res;
            d = 0;
          }
          if (infiltration > 0 && d > 0) {
            const lost = Math.min(d, infiltration);
            infiltrated += lost * res * res;
            d -= lost;
          }
          h[i] = d;
          if (d <= DRY) {
            hu[i] = 0;
            hv[i] = 0;
            if (d > 0) {
              if (col < lo[row]) lo[row] = col;
              hi[row] = col;
            }
            continue;
          }
          let q = Math.sqrt(qx * qx + qy * qy);
          // Verhältnis der Geschwindigkeit am Hang zur waagrechten (1/cos φ).
          let slope = 1;
          if (q > 0 && voellmy) {
            const steep = gravity[i] / g;
            const left = q - dt * voellmy.mu * gravity[i] * d;
            const f = left > 0 ? (2 * left) / (q * (1 + Math.sqrt(1 + (4 * dt * g * left) / (voellmy.xi * steep * d * d)))) : 0;
            slope = 1 / Math.sqrt(steep);
            qx *= f;
            qy *= f;
            q *= f;
          } else if (q > 0) {
            const f = 2 / (1 + Math.sqrt(1 + (4 * dt * friction * q) / (d * d * Math.cbrt(d))));
            qx *= f;
            qy *= f;
            q *= f;
          }
          hu[i] = qx;
          hv[i] = qy;
          if (col < lo[row]) lo[row] = col;
          hi[row] = col;
          const v = (q / d) * slope;
          const s = Math.max(Math.abs(qx), Math.abs(qy)) / d + Math.sqrt(g * d);
          if (s > top) top = s;
          if (d >= wetFrom) {
            if (d > maxDepth[i]) maxDepth[i] = d;
            if (v > maxSpeed[i]) maxSpeed[i] = v;
            if (q > maxFlow[i]) maxFlow[i] = q;
            if (arrival[i] < 0) arrival[i] = time;
          }
        }
      }
    },
    /** Zustand für ein Zeitbild: Tiefen und Volumen (m³); `flow`: auch Tiefe × Geschwindigkeit nach Osten und Süden. */
    snapshot({ flow = false } = {}) {
      let stored = 0;
      for (let i = 0; i < cells; i += 1) stored += h[i];
      return { depth: Float32Array.from(h), ...(flow ? { east: Float32Array.from(hu), south: Float32Array.from(hv) } : {}), stored: stored * res * res, outflow, infiltrated, created };
    },
    result: () => ({ maxDepth, maxSpeed, maxFlow, arrival }),
    destroy() {},
  };
}
