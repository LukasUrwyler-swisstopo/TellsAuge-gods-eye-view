/**
 * @file Bewegung für die 3D-Animation des Bergsturzes, ohne Cesium: grobe
 * Felder je Zeitbild, Bahnen der Blöcke im gerechneten Geschwindigkeitsfeld,
 * eine Staubwolke, die mit der Front zu Tal läuft. Alles ist eine Funktion
 * der Zeit, damit der Zeitregler vor- und zurücklaufen kann.
 *
 * Masse, Mächtigkeit und Geschwindigkeit stammen aus der Rechnung. Blöcke und
 * Staub sind Veranschaulichung: Die Blöcke schwimmen mit der Masse, der Staub
 * folgt einem vereinfachten Dichtestrom (`dustCloud`), nicht einer
 * Luftströmungsrechnung.
 * @module simulation/slideMotion
 */

/** Ab dieser Geschwindigkeit (m/s) wirbelt die Masse Staub auf. */
const DUST_SPEED = 9;
/** Zeitschritt der Blockbahnen (s). */
export const TRACK_STEP = 0.5;
/** So lange bleibt der Staub nach dem Stillstand sichtbar (s). */
export const AFTER = 60;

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

/** Geschwindigkeit (Ost, Süd in m/s) eines Zeitbilds an einer Zelle und ob dort Masse liegt; ausserhalb 0. */
function velocity({ box: [c0, r0, w, h], depth, east, south }, col, row, out) {
  const c = Math.floor(col) - c0;
  const r = Math.floor(row) - r0;
  if (c < 0 || r < 0 || c >= w || r >= h) out[0] = out[1] = out[2] = 0;
  else {
    out[0] = east[r * w + c] / 100;
    out[1] = south[r * w + c] / 100;
    out[2] = depth[r * w + c] ? 1 : 0;
  }
}

/**
 * Geländehöhe zwischen den Knoten und Steigung gegen Osten (`axis` 0) oder Norden
 * (1) über rund 60 m, damit einzelne Felsstufen nicht ablenken.
 */
function terrainOf(ground, { cols, rows }, spacing) {
  const heightAt = (x, y) => {
    const [col, row] = [Math.min(cols - 1.001, Math.max(0, x - 0.5)), Math.min(rows - 1.001, Math.max(0, y - 0.5))];
    const [i, j] = [Math.floor(col), Math.floor(row)];
    const [u, v] = [col - i, row - j];
    const o = j * cols + i;
    const [right, below] = [i + 1 < cols ? 1 : 0, j + 1 < rows ? cols : 0];
    return (ground[o] * (1 - u) + ground[o + right] * u) * (1 - v) + (ground[o + below] * (1 - u) + ground[o + below + right] * u) * v;
  };
  const reach = Math.max(1, 30 / spacing);
  const rise = (x, y, axis) => (axis ? heightAt(x, y - reach) - heightAt(x, y + reach) : heightAt(x + reach, y) - heightAt(x - reach, y)) / (2 * reach * spacing);
  return { heightAt, rise };
}

/**
 * Bahnen der Blöcke: Startpunkte nach der Dicke der Abbruchmasse verteilt.
 * Die Masse nimmt sie mit; springende Blöcke streuen seitlich und sind etwas
 * schneller. Was aus der Masse herausgerät, rollt mit eigenem Schwung weiter,
 * bis die Rollreibung es bremst.
 * @returns {{count: number, steps: number, tracks: Float32Array, size: Float32Array, hop: Float32Array}}
 *   `tracks`: je Block und Schritt Spalte, Zeile (in Zellen) und zurückgelegter Weg (m)
 */
export function boulderTracks({ frames, scar, width, res, ground = null, window = null, count = 2600, biggest = 12, seed = 7 }) {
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
  const own = new Float64Array(count * 2);
  const stray = new Float32Array(count * 2);
  const terrain = ground && window ? terrainOf(ground, window, window.k * res) : null;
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
    size[b] = Math.min(biggest, 0.15 * biggest * (1 - random()) ** -0.6);
    hop[b] = random() < 0.55 ? 0.25 + 0.75 * random() ** 1.5 : 0;
    // Abweichung in Richtung (rad) und Tempo: Springende streuen.
    stray.set(hop[b] ? [0.6 * (random() - 0.5), 0.9 + 0.3 * random()] : [0, 1], b * 2);
  }
  const [a, z] = [[0, 0, 0], [0, 0, 0]];
  for (let step = 0; step < steps; step += 1) {
    const [f, share] = frameAt(frames, step * TRACK_STEP);
    const next = frames[Math.min(f + 1, frames.length - 1)];
    for (let b = 0; b < count; b += 1) {
      const o = (b * steps + step) * 3;
      tracks[o] = place[b * 2];
      tracks[o + 1] = place[b * 2 + 1];
      velocity(frames[f], place[b * 2], place[b * 2 + 1], a);
      velocity(next, place[b * 2], place[b * 2 + 1], z);
      let [u, v] = [own[b * 2], own[b * 2 + 1]];
      if (a[2] || z[2]) {
        // Mitgenommen in rund 0.7 s.
        const w = !a[2] ? 1 : !z[2] ? 0 : share;
        const [mu, mv] = [a[0] * (1 - w) + z[0] * w, a[1] * (1 - w) + z[1] * w];
        const [turn, faster] = [stray[b * 2], stray[b * 2 + 1]];
        u += (faster * (mu * Math.cos(turn) - mv * Math.sin(turn)) - u) * Math.min(1, TRACK_STEP / 0.7);
        v += (faster * (mu * Math.sin(turn) + mv * Math.cos(turn)) - v) * Math.min(1, TRACK_STEP / 0.7);
      } else if (u || v) {
        if (terrain) {
          const [x, y] = [(place[b * 2] - window.c0) / window.k, (place[b * 2 + 1] - window.r0) / window.k];
          u -= 5 * terrain.rise(x, y, 0) * TRACK_STEP;
          v += 5 * terrain.rise(x, y, 1) * TRACK_STEP;
        }
        const speed = Math.hypot(u, v);
        // Rollreibung, dazu Stösse, die mit dem Tempo zunehmen.
        const left = Math.max(0, 1 - ((3.2 + 0.05 * speed) * TRACK_STEP) / Math.max(speed, 1e-6));
        u *= left;
        v *= left;
      }
      [own[b * 2], own[b * 2 + 1]] = [u, v];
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

/** Zeitschritt der Staubbahnen (s). */
export const DUST_STEP = 0.5;
/** Werte je Bahnpunkt: Spalte, Zeile (Knoten), Höhe (m), Radius (m). */
export const DUST_PARTS = 4;

/**
 * Staubwolke als Dichtestrom: Teilchen lösen sich von der Oberfläche der
 * schnellen Masse, am meisten an der Front, und laufen mit ihr zu Tal.
 *
 * - Über der Masse nimmt sie der Staub mit (Mitnahme in 2 bis 6 s).
 * - Staubige Luft ist schwerer als reine: Sie fliesst hangabwärts und auf der
 *   Gegenseite wieder hinauf; mit der Verdünnung lässt das nach.
 * - Eingemischte Luft bremst sie und lässt sie wachsen (Weg ~ Radius).
 * - Wird sie im Talboden gebremst, quillt sie auf, danach steigt sie langsam.
 * - Ein Teil an der Front bleibt als niedriger, dünner Saum am Boden und löst
 *   sich bald auf, ein anderer steigt als dünner Schleier hoch und verweht: So quillt die Front weich vor, statt an einer Kante zu enden.
 *
 * Die Beiwerte sind nach den Aufnahmen vom 28.05.2025 in Blatten gewählt, nicht
 * gemessen.
 * @param {object} options
 * @param {Float32Array} options.ground Geländehöhe je Knoten (ohne Lücken)
 * @returns {{count: number, birth: Float32Array, life: Float32Array, seed: Float32Array, kind: Uint8Array, thick: Float32Array, start: Uint32Array, tracks: Float32Array}}
 *   `kind`: 1 Saum am Boden, 2 Schleier; `thick`: Dichte des Schubs (0 … 1), `tracks`: ab `start[i]` je Schritt `DUST_STEP` die Werte `DUST_PARTS`
 */
/**
 * Staub ohne Nachbarn löst sich auf: Was über einen Grat gerät oder am Schluss
 * übrig bleibt, stünde sonst als einzelner Ballen in der Luft.
 */
function dissolveAlone({ count, birth, life }, tracks, spacing, { reach = 160, seconds = 4, least = 30, fade = 4 } = {}) {
  const crowd = new Map();
  const eachStep = (i, visit) => {
    for (let step = 0; step * DUST_STEP <= life[i] && step * DUST_PARTS < tracks[i].length; step += 1) {
      const col = Math.floor((tracks[i][step * DUST_PARTS] * spacing) / reach) + 512;
      const row = Math.floor((tracks[i][step * DUST_PARTS + 1] * spacing) / reach) + 512;
      const slot = Math.floor((birth[i] + step * DUST_STEP) / seconds);
      if (visit((slot * 4096 + row) * 4096 + col, step) === false) return;
    }
  };
  for (let i = 0; i < count; i += 1) {
    let last = -1;
    eachStep(i, (key) => {
      if (key !== last) crowd.set(key, (crowd.get(key) ?? 0) + 1);
      last = key;
    });
  }
  const until = Float32Array.from(life);
  for (let i = 0; i < count; i += 1) {
    eachStep(i, (key, step) => {
      let near = 0;
      for (let dy = -4096; dy <= 4096; dy += 4096) for (let dx = -1; dx <= 1; dx += 1) near += crowd.get(key + dy + dx) ?? 0;
      if (near >= least) return true;
      until[i] = Math.min(life[i], step * DUST_STEP + fade);
      return false;
    });
  }
  life.set(until);
}

export function dustCloud({ fields, frames, ground, window: { cols, rows, k }, res, scale = 1, count = 5200, seed = 11 }) {
  const random = randomOf(seed);
  const spacing = k * res;
  const end = frames.at(-1).time + AFTER;
  const weights = fields.map((field, f) => {
    const before = fields[Math.max(0, f - 1)];
    let sum = 0;
    const list = [];
    for (let i = 0; i < field.length; i += 4) {
      const speed = Math.hypot(field[i + 1], field[i + 2]);
      if (field[i] < 0.3 || speed < DUST_SPEED) continue;
      const front = f > 0 && !(before[i] > 0.3);
      sum += Math.min(field[i], 8) ** 0.3 * (speed - DUST_SPEED) * (front ? 6 : 1);
      list.push([i / 4, sum, front]);
    }
    return { sum: sum * ((frames[f + 1]?.time ?? frames[f].time) - frames[f].time), list };
  });
  const total = weights.reduce((sum, entry) => sum + entry.sum, 0);
  const n = weights.map(({ sum }) => (total ? Math.round((count * sum) / total) : 0));
  const all = n.reduce((sum, value) => sum + value, 0);
  const out = { count: all, birth: new Float32Array(all), life: new Float32Array(all), seed: new Float32Array(all), kind: new Uint8Array(all), thick: new Float32Array(all), start: new Uint32Array(all), tracks: null };
  const tracks = [];

  const { heightAt, rise } = terrainOf(ground, { cols, rows }, spacing);

  let at = 0;
  let written = 0;
  weights.forEach(({ list }, f) => {
    const span = (frames[f + 1]?.time ?? frames[f].time) - frames[f].time;
    const reachable = list.at(-1)?.[1] ?? 0;
    for (let p = 0; p < n[f]; p += 1) {
      const pick = random() * reachable;
      let [lo, hi] = [0, list.length - 1];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid][1] < pick) lo = mid + 1;
        else hi = mid;
      }
      const [node, , front] = list[lo];
      const low = front && random() < 0.4;
      const veil = !low && random() < 0.24;
      const birth = frames[f].time + random() * span;
      const life = low ? 9 + 12 * random() : 34 + 62 * random();
      let x = (node % cols) + random();
      let y = Math.floor(node / cols) + random();
      // Seit dem Zeitbild ist die Masse weitergelaufen.
      const since = birth - frames[f].time;
      // Was nahe beieinander und zur selben Zeit entsteht, bleibt zusammen: daraus
      // werden Quellköpfe, und die Front rückt in runden Zungen vor.
      const cluster = randomOf(seed + Math.floor((x * spacing) / 130) * 7919 + Math.floor((y * spacing) / 130) * 104729 + Math.floor(birth / 3) * 1299709);
      const head = cluster();
      // Dichte und dünne Schübe wechseln ab: Dazwischen sieht man das Geröll.
      const thick = cluster();
      const turn = 0.5 * (cluster() - 0.5) + (low ? 0.6 : 0.3) * (random() - 0.5);
      // An der Front drückt die verdrängte Luft den Staub vor die Masse hinaus.
      const faster = (front ? 1.08 : 0.88) + 0.3 * cluster() + 0.12 * random();
      const [eastward, northward] = [fields[f][node * 4 + 1] * faster, fields[f][node * 4 + 2] * faster];
      let u = eastward * Math.cos(turn) - northward * Math.sin(turn);
      let v = eastward * Math.sin(turn) + northward * Math.cos(turn);
      x += (u * since) / spacing;
      y -= (v * since) / spacing;
      const lift = low ? 0.12 : veil ? 0.9 + 0.9 * random() : (0.1 + 1.25 * head ** 2) * (0.35 + 0.85 * random());
      const size = scale * (0.45 + 1.1 * random() ** 1.5);
      let radius = (low ? 21 : veil ? 34 : 19) * size;
      const largest = (low ? 85 : veil ? 230 : 150) * Math.sqrt(scale) * (0.4 + 0.8 * random() ** 1.3);
      let above = 0;
      let up = 0;
      const steps = Math.max(2, Math.ceil(Math.min(life, end - birth) / DUST_STEP) + 1);
      [out.birth[at], out.life[at], out.seed[at], out.kind[at], out.start[at]] = [birth, life, random(), low ? 1 : veil ? 2 : 0, written];
      out.thick[at] = thick;
      const track = new Float32Array(steps * DUST_PARTS);
      for (let step = 0; step < steps; step += 1) {
        track.set([x, y, heightAt(x, y) + above + 0.5 * radius, radius], step * DUST_PARTS);
        const age = step * DUST_STEP;
        const before = Math.hypot(u, v);
        const [g] = frameAt(frames, birth + age);
        const o = (Math.min(rows - 1, Math.max(0, Math.floor(y))) * cols + Math.min(cols - 1, Math.max(0, Math.floor(x)))) * 4;
        const below = fields[g];
        const carried = below[o] > 0.3 && Math.hypot(below[o + 1], below[o + 2]) > before ? Math.min(1, DUST_STEP / (1.5 + radius / 40)) : 0;
        u += (below[o + 1] - u) * carried;
        v += (below[o + 2] - v) * carried;
        const heavy = 6.2 * Math.exp(-age / 30) * DUST_STEP;
        u -= heavy * rise(x, y, 0);
        v -= heavy * rise(x, y, 1);
        const speed = Math.hypot(u, v);
        const drag = 1 / (1 + (0.07 * speed * DUST_STEP) / Math.max(radius, 12));
        u *= drag;
        v *= drag;
        const slower = Math.max(0, before - Math.hypot(u, v));
        radius += DUST_STEP * (0.05 * speed + 1.2) * Math.max(0, 1 - (radius / largest) ** 2);
        up += (lift * (0.09 * speed + 2.4 * Math.min(1, age / 8)) - up) * (DUST_STEP / 3) + 0.45 * lift * slower;
        above = Math.max(0, above + up * DUST_STEP);
        x += (u * DUST_STEP) / spacing;
        y -= (v * DUST_STEP) / spacing;
      }
      tracks.push(track);
      written += track.length;
      at += 1;
    }
  });
  dissolveAlone(out, tracks, spacing);
  out.tracks = new Float32Array(written);
  tracks.forEach((track, i) => out.tracks.set(track, out.start[i]));
  return out;
}
