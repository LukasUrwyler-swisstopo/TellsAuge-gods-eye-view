/**
 * @file Bewegung für die 3D-Animation des Bergsturzes, ohne Cesium: grobe
 * Felder je Zeitbild, Bahnen der Blöcke im gerechneten Geschwindigkeitsfeld,
 * Staubwolken dort, wo dicke Masse schnell fliesst. Alles ist eine Funktion
 * der Zeit, damit der Zeitregler vor- und zurücklaufen kann.
 *
 * Masse, Mächtigkeit und Geschwindigkeit stammen aus der Rechnung. Blöcke und
 * Staub sind Veranschaulichung: Die Blöcke schwimmen mit der Masse, der Staub
 * folgt einfachen Regeln (Austritt mit der Geschwindigkeit, Aufsteigen,
 * Ausbreiten, Absinken der Dichte), nicht einer Luftströmungsrechnung.
 * @module simulation/slideMotion
 */

/** Ab dieser Geschwindigkeit (m/s) wirbelt die Masse Staub auf. */
const DUST_SPEED = 9;
/** Zeitschritt der Blockbahnen (s). */
export const TRACK_STEP = 0.5;
/** So lange bleibt der Staub nach dem Stillstand sichtbar (s). */
export const AFTER = 45;

/** Zufallszahlen mit festem Anfang: gleiche Simulation, gleiche Animation. */
export function randomOf(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let v = Math.imul(a ^ (a >>> 15), 1 | a);
    v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v;
    return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
  };
}

/** Zeitbild und Anteil zum nächsten: `[i, share]`. */
export function frameAt(frames, time) {
  let [lo, hi] = [0, frames.length - 1];
  if (time >= frames[hi].time) return [hi, 0];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].time <= time) lo = mid;
    else hi = mid;
  }
  const span = frames[hi].time - frames[lo].time;
  return [lo, span > 0 ? Math.max(0, (time - frames[lo].time) / span) : 0];
}

/**
 * Fenster und Schrittweite des Netzes: alles, was die Masse je berührt und das
 * Abbruchgebiet, in höchstens `most` Knoten.
 */
export function meshWindow(frames, scar, width, height, most = 160_000) {
  let [c0, r0, c1, r1] = [width, height, 0, 0];
  const take = (a, b, c, d) => {
    [c0, r0, c1, r1] = [Math.min(c0, a), Math.min(r0, b), Math.max(c1, c), Math.max(r1, d)];
  };
  for (const { box: [c, r, w, h] } of frames) take(c, r, c + w - 1, r + h - 1);
  for (let i = 0; i < scar.length; i += 1) if (scar[i] > 0) take(i % width, Math.floor(i / width), i % width, Math.floor(i / width));
  const k = Math.max(1, Math.ceil(Math.sqrt(((c1 - c0 + 1) * (r1 - r0 + 1)) / most)));
  // Ein Knoten Rand, soweit das Raster reicht.
  c0 = Math.max(0, c0 - k);
  r0 = Math.max(0, r0 - k);
  return { c0, r0, k, cols: Math.max(2, Math.ceil(Math.min(c1 + k + 1 - c0, width - c0) / k)), rows: Math.max(2, Math.ceil(Math.min(r1 + k + 1 - r0, height - r0) / k)) };
}

/** Mittel eines Rasters je Knoten; Lücken zählen nicht, ganz leer = `empty`. */
export function coarseField(values, width, height, { c0, r0, k, cols, rows }, empty = 0) {
  const out = new Float32Array(cols * rows);
  for (let row = 0; row < rows; row += 1)
    for (let col = 0; col < cols; col += 1) {
      let [sum, n] = [0, 0];
      for (let r = r0 + row * k; r < Math.min(height, r0 + (row + 1) * k); r += 1)
        for (let c = c0 + col * k; c < Math.min(width, c0 + (col + 1) * k); c += 1) {
          const v = values[r * width + c];
          if (v !== v) continue;
          sum += v;
          n += 1;
        }
      out[row * cols + col] = n ? sum / n : empty;
    }
  return out;
}

/** Ein Zeitbild je Knoten als RGBA: Mächtigkeit (m), Geschwindigkeit Ost und Nord (m/s), Ursprung (`traceOrigins`). */
export function coarseFrame({ box: [bc, br, bw, bh], depth, east, south }, { c0, r0, k, cols, rows }) {
  const out = new Float32Array(cols * rows * 4);
  for (let r = 0; r < bh; r += 1) {
    const row = Math.floor((br + r - r0) / k);
    if (row < 0 || row >= rows) continue;
    for (let c = 0; c < bw; c += 1) {
      const i = r * bw + c;
      const h = depth[i];
      if (!h) continue;
      const col = Math.floor((bc + c - c0) / k);
      if (col < 0 || col >= cols) continue;
      const o = (row * cols + col) * 4;
      out[o] += h;
      out[o + 1] += h * east[i];
      out[o + 2] -= h * south[i];
    }
  }
  const share = 1 / (100 * k * k);
  for (let o = 0; o < out.length; o += 4) {
    if (!out[o]) continue;
    out[o + 1] /= out[o] * 100;
    out[o + 2] /= out[o] * 100;
    out[o] *= share;
  }
  return out;
}

/**
 * Je Knoten die Nummer des nächsten gültigen Knotens (Breitensuche); -1, wenn
 * es keinen gibt.
 */
export function nearestIndex(valid, cols, rows) {
  const n = cols * rows;
  const near = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  let end = 0;
  for (let i = 0; i < n; i += 1)
    if (valid(i)) {
      near[i] = i;
      queue[end] = i;
      end += 1;
    }
  for (let at = 0; at < end; at += 1) {
    const i = queue[at];
    const col = i % cols;
    const take = (j) => {
      if (near[j] >= 0) return;
      near[j] = near[i];
      queue[end] = j;
      end += 1;
    };
    if (col > 0) take(i - 1);
    if (col + 1 < cols) take(i + 1);
    if (i >= cols) take(i - cols);
    if (i + cols < n) take(i + cols);
  }
  return near;
}

/** Schritte je Achse, in denen der Ursprung abgelegt wird: zwei × 12 Bit in einer Gleitkommazahl. */
export const ORIGIN_STEPS = 4095;

/** Durchmischung: Anteil der Nachbarn je zurückgelegter Knotenweite. */
const MIXING = 0.04;

/**
 * Woher kommt die Masse an jedem Knoten? Rückwärts den gerechneten
 * Geschwindigkeiten nach, von Zeitbild zu Zeitbild (semi-Lagrange). Der
 * Benachbarte Teile durchmischen sich dabei, je schneller, desto mehr. Der
 * Ursprung im Abbruchgebiet kommt gepackt in den vierten Kanal der Felder;
 * Knoten ohne Masse erhalten den Wert des nächsten Knotens mit Masse.
 * @param {Float32Array} cut Abbruchmasse je Knoten
 * @returns {number[]|null} Rahmen der Ursprünge in Knoten: [Spalte, Zeile, Breite, Höhe]
 */
export function traceOrigins({ fields, frames, cut, window: { cols, rows }, spacing }) {
  const n = cols * rows;
  let [c0, r0, c1, r1] = [cols, rows, -1, -1];
  for (let i = 0; i < n; i += 1) {
    if (!(cut[i] > 0)) continue;
    const row = Math.floor(i / cols);
    const col = i - row * cols;
    [c0, r0, c1, r1] = [Math.min(c0, col), Math.min(r0, row), Math.max(c1, col), Math.max(r1, row)];
  }
  if (c1 < 0) return null;
  const frame = [c0, r0, Math.max(1, c1 - c0), Math.max(1, r1 - r0)];
  const step = (value, from, span) => Math.round(ORIGIN_STEPS * Math.min(1, Math.max(0, (value - from) / span)));
  let before = new Float32Array(n * 2);
  let after = new Float32Array(n * 2);
  const store = (field, origins) => {
    for (let i = 0; i < n; i += 1) field[i * 4 + 3] = step(origins[i * 2], frame[0], frame[2]) * (ORIGIN_STEPS + 1) + step(origins[i * 2 + 1], frame[1], frame[3]);
  };
  const start = nearestIndex((i) => cut[i] > 0, cols, rows);
  for (let i = 0; i < n; i += 1) {
    before[i * 2] = start[i] % cols;
    before[i * 2 + 1] = Math.floor(start[i] / cols);
  }
  store(fields[0], before);
  for (let f = 1; f < fields.length; f += 1) {
    const [last, now] = [fields[f - 1], fields[f]];
    const dt = frames[f].time - frames[f - 1].time;
    let any = false;
    for (let i = 0; i < n; i += 1) {
      if (!(now[i * 4] > 0)) continue;
      any = true;
      let row = Math.floor(i / cols);
      let col = i - row * cols;
      const parts = Math.max(1, Math.min(8, Math.ceil((Math.hypot(now[i * 4 + 1], now[i * 4 + 2]) * dt) / spacing / 2)));
      for (let p = 0; p < parts; p += 1) {
        const share = 1 - (p + 0.5) / parts;
        const o = (Math.round(row) * cols + Math.round(col)) * 4;
        // Wo in einem der Bilder nichts liegt, zählt das andere.
        const w = !last[o] ? 1 : !now[o] ? 0 : share;
        col = Math.min(cols - 1, Math.max(0, col - ((last[o + 1] * (1 - w) + now[o + 1] * w) * dt) / parts / spacing));
        row = Math.min(rows - 1, Math.max(0, row + ((last[o + 2] * (1 - w) + now[o + 2] * w) * dt) / parts / spacing));
      }
      const x = Math.min(cols - 2, Math.floor(col));
      const y = Math.min(rows - 2, Math.floor(row));
      const [u, v] = [col - x, row - y];
      const a = (y * cols + x) * 2;
      const b = a + cols * 2;
      for (let axis = 0; axis < 2; axis += 1) after[i * 2 + axis] = (before[a + axis] * (1 - u) + before[a + 2 + axis] * u) * (1 - v) + (before[b + axis] * (1 - u) + before[b + 2 + axis] * u) * v;
    }
    if (any) {
      const mixed = Float32Array.from(after);
      for (let row = 1; row + 1 < rows; row += 1)
        for (let col = 1; col + 1 < cols; col += 1) {
          const i = row * cols + col;
          if (!(now[i * 4] > 0)) continue;
          const part = Math.min(0.5, (MIXING * Math.hypot(now[i * 4 + 1], now[i * 4 + 2]) * dt) / spacing);
          if (part < 1e-3) continue;
          const around = [i - 1, i + 1, i - cols, i + cols].filter((j) => now[j * 4] > 0);
          for (let axis = 0; axis < 2 && around.length; axis += 1) mixed[i * 2 + axis] += part * (around.reduce((sum, j) => sum + after[j * 2 + axis], 0) / around.length - after[i * 2 + axis]);
        }
      after.set(mixed);
      const near = nearestIndex((i) => now[i * 4] > 0, cols, rows);
      for (let i = 0; i < n; i += 1) {
        after[i * 2] = after[near[i] * 2];
        after[i * 2 + 1] = after[near[i] * 2 + 1];
      }
      [before, after] = [after, before];
    }
    store(now, before);
  }
  return frame;
}

/** Geschwindigkeit (Ost, Süd in m/s) eines Zeitbilds an einer Zelle; ausserhalb 0. */
function velocity({ box: [c0, r0, w, h], east, south }, col, row, out) {
  const c = Math.floor(col) - c0;
  const r = Math.floor(row) - r0;
  if (c < 0 || r < 0 || c >= w || r >= h) out[0] = out[1] = 0;
  else {
    out[0] = east[r * w + c] / 100;
    out[1] = south[r * w + c] / 100;
  }
}

/**
 * Bahnen der Blöcke: Startpunkte nach der Dicke der Abbruchmasse verteilt,
 * danach mit der Geschwindigkeit der Masse mitgetragen.
 * @returns {{count: number, steps: number, tracks: Float32Array, size: Float32Array, hop: Float32Array}}
 *   `tracks`: je Block und Schritt Spalte, Zeile (in Zellen) und zurückgelegter Weg (m)
 */
export function boulderTracks({ frames, scar, width, res, count = 900, biggest = 12, seed = 7 }) {
  const random = randomOf(seed);
  const cells = [];
  let total = 0;
  for (let i = 0; i < scar.length; i += 1)
    if (scar[i] > 0) {
      total += scar[i];
      cells.push([i, total]);
    }
  if (!cells.length) return { count: 0, steps: 0, tracks: new Float32Array(0), size: new Float32Array(0), hop: new Float32Array(0) };
  const steps = Math.floor(frames.at(-1).time / TRACK_STEP) + 1;
  const tracks = new Float32Array(count * steps * 3);
  const size = new Float32Array(count);
  const hop = new Float32Array(count);
  const place = new Float64Array(count * 2);
  for (let b = 0; b < count; b += 1) {
    const at = random() * total;
    let [lo, hi] = [0, cells.length - 1];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cells[mid][1] < at) lo = mid + 1;
      else hi = mid;
    }
    const cell = cells[lo][0];
    place[b * 2] = (cell % width) + random();
    place[b * 2 + 1] = Math.floor(cell / width) + random();
    // Viele kleine, wenige grosse Blöcke (Potenzgesetz).
    size[b] = Math.min(biggest, 0.16 * biggest * (1 - random()) ** -0.7);
    hop[b] = random() < 0.4 ? 0.3 + 0.7 * random() : 0;
  }
  const [a, z] = [[0, 0], [0, 0]];
  for (let step = 0; step < steps; step += 1) {
    const [f, share] = frameAt(frames, step * TRACK_STEP);
    const next = frames[Math.min(f + 1, frames.length - 1)];
    for (let b = 0; b < count; b += 1) {
      const o = (b * steps + step) * 3;
      tracks[o] = place[b * 2];
      tracks[o + 1] = place[b * 2 + 1];
      velocity(frames[f], place[b * 2], place[b * 2 + 1], a);
      velocity(next, place[b * 2], place[b * 2 + 1], z);
      const [u, v] = [a[0] * (1 - share) + z[0] * share, a[1] * (1 - share) + z[1] * share];
      const moved = Math.hypot(u, v) * TRACK_STEP;
      if (step + 1 < steps) tracks[o + 5] = tracks[o + 2] + (moved > 0.1 ? moved : 0);
      if (moved > 0.1) {
        place[b * 2] += (u * TRACK_STEP) / res;
        place[b * 2 + 1] += (v * TRACK_STEP) / res;
      }
    }
  }
  return { count, steps, tracks, size, hop };
}

/**
 * Staubwolken: je Zeitbild so viele, wie dicke Masse schnell fliesst.
 * @returns {Array<{birth, life, col, row, east, south, radius, growth, rise, seed}>} Lage in Knoten des Netzes
 */
export function dustPuffs({ fields, frames, window: { cols, k }, res, scale = 1, count = 2600, seed = 11 }) {
  const random = randomOf(seed);
  const weights = fields.map((field) => {
    let sum = 0;
    const list = [];
    for (let i = 0; i < field.length; i += 4) {
      const speed = Math.hypot(field[i + 1], field[i + 2]);
      if (field[i] < 0.3 || speed < DUST_SPEED) continue;
      sum += Math.min(field[i], 8) ** 0.5 * (speed - DUST_SPEED);
      list.push([i / 4, sum]);
    }
    return { sum, list };
  });
  const total = weights.reduce((sum, entry) => sum + entry.sum, 0);
  if (!total) return [];
  const puffs = [];
  weights.forEach(({ sum, list }, f) => {
    const n = Math.round((count * sum) / total);
    const span = (frames[f + 1]?.time ?? frames[f].time + 1) - frames[f].time;
    for (let p = 0; p < n; p += 1) {
      const at = random() * sum;
      let [lo, hi] = [0, list.length - 1];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid][1] < at) lo = mid + 1;
        else hi = mid;
      }
      const node = list[lo][0];
      const [east, north] = [fields[f][node * 4 + 1], fields[f][node * 4 + 2]];
      const strength = Math.min(1.6, Math.hypot(east, north) / 40);
      const size = scale * (0.6 + 0.8 * random());
      puffs.push({
        birth: frames[f].time + random() * span,
        life: 22 + 38 * random() * (0.6 + 0.4 * strength),
        col: (node % cols) + random(),
        row: Math.floor(node / cols) + random(),
        east: east * (0.45 + 0.5 * random()),
        north: north * (0.45 + 0.5 * random()),
        radius: Math.max(k * res * 0.8, 16 * size),
        growth: 75 * size * (0.5 + strength),
        rise: 90 * size * (0.3 + strength) * (0.4 + 0.6 * random()),
        seed: random(),
      });
    }
  });
  return puffs;
}
