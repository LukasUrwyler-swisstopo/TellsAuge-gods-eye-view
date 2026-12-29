import * as Cesium from 'cesium';
import { holdContinuousRender, releaseContinuousRender } from '../renderGovernor.js';
import { AFTER, TRACK_STEP, boulderTracks, coarseField, coarseFrame, dustPuffs, frameAt, meshWindow, nearestIndex, randomOf, traceOrigins } from './slideMotion.js';

/**
 * @file 3D-Animation des Bergsturzes auf dem Globus: die Sturzmasse als Netz,
 * das sich mit der gerechneten Mächtigkeit hebt und senkt, dazu rollende
 * Blöcke und Staubwolken (slideMotion.js). Gezeichnet mit eigenen Befehlen in
 * der Cesium-Szene; Mächtigkeit und Geschwindigkeit liegen in Texturen, je
 * Zeitbild werden nur diese ersetzt. Die Wolken werden von hinten nach vorne
 * sortiert und nach den festen Teilen gezeichnet (die reihenfolgenunabhängige
 * Transparenz von Cesium mittelte sie zu einer flachen Fläche).
 *
 * Farben: die Bildpunkte von SWISSIMAGE im Abbruchgebiet (releasePhoto.js).
 * Jeder Teil der Masse behält die Farbe des Orts, von dem er stammt. Ohne
 * Luftbild (Ausland, kein Netz) bleibt es bei gerechneten Fels- und Eisfarben.
 *
 * Die Karte (Google 3D, Geländemodell) weicht einige Meter vom Höhenmodell der
 * Rechnung ab und zeigt den Berg vor dem Abbruch. Darum rückt alles auf dem
 * Sehstrahl etwas zur Kamera (das Bild verschiebt sich dabei nicht), und die
 * Abrissnische erscheint als frischer Fels auf der alten Oberfläche.
 * @module simulation/slideScene
 */

const HOLD = 'rock-avalanche';
const NODES = 24;
/** Licht aus Nordwesten (Ost, Nord, oben), wie eine Reliefschattierung. */
const SUN = new Cesium.Cartesian3(-0.48, 0.42, 0.77);
/** Staub: so viele Bildpunkte je Seite hat das Muster einer Wolke. */
const PUFF = 128;

const COMMON = `
// Auf dem Sehstrahl zur Kamera rücken: gleiches Bild, aber vor der Karte.
vec4 gevForward(vec4 eye, float metres) {
  float len = length(eye.xyz);
  return vec4(eye.xyz * (1.0 - min(0.5, metres / max(len, 1.0))), 1.0);
}
float gevLift(vec4 eye) { return clamp(0.012 * length(eye.xyz), 5.0, 45.0); }
`;

const MASS_VERTEX = `
in vec3 position;
in vec2 node;
uniform sampler2D u_bed;
uniform sampler2D u_before;
uniform sampler2D u_after;
uniform float u_share;
uniform float u_spacing;
uniform vec4 u_from; // Rahmen der Ursprünge: Spalte, Zeile, Breite, Höhe
out vec2 v_origin;
out float v_mass;
out float v_scar;
out vec2 v_velocity;
out vec2 v_place;
out vec3 v_normal;
${COMMON}
vec4 flow(ivec2 at) { return mix(texelFetch(u_before, at, 0), texelFetch(u_after, at, 0), u_share); }
float level(ivec2 at) {
  at = clamp(at, ivec2(0), textureSize(u_bed, 0) - 1);
  return texelFetch(u_bed, at, 0).r + flow(at).r;
}
vec2 origin(float both) {
  float a = floor(both / 4096.0);
  vec2 share = vec2(a, both - 4096.0 * a) / 4095.0;
  vec2 cell = u_from.xy + share * u_from.zw;
  return vec2(cell.x, -cell.y) * u_spacing;
}
void main() {
  ivec2 at = ivec2(node);
  v_origin = mix(origin(texelFetch(u_before, at, 0).a), origin(texelFetch(u_after, at, 0).a), u_share);
  vec4 here = flow(at);
  float scar = texelFetch(u_bed, at, 0).g;
  v_mass = here.r;
  v_scar = scar;
  v_velocity = here.gb;
  v_place = vec2(node.x, -node.y) * u_spacing;
  v_normal = normalize(vec3(level(at - ivec2(1, 0)) - level(at + ivec2(1, 0)), level(at + ivec2(0, 1)) - level(at - ivec2(0, 1)), 2.0 * u_spacing));
  vec4 eye = czm_modelView * vec4(position + vec3(0.0, 0.0, max(here.r, scar)), 1.0);
  gl_Position = czm_projection * gevForward(eye, gevLift(eye));
}`;

const NOISE = `
float gevHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float gevNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gevHash(i), gevHash(i + vec2(1.0, 0.0)), f.x), mix(gevHash(i + vec2(0.0, 1.0)), gevHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
const vec3 GEV_SUN = vec3(-0.48, 0.42, 0.77);
vec3 gevRock(float n, float ice) {
  vec3 rock = mix(vec3(0.25, 0.225, 0.2), vec3(0.66, 0.61, 0.54), n);
  return mix(rock, mix(vec3(0.55, 0.62, 0.68), vec3(0.93, 0.96, 0.98), n), ice);
}`;

const MASS_FRAGMENT = `
in float v_mass;
in float v_scar;
in vec2 v_velocity;
in vec2 v_place;
in vec3 v_normal;
in vec2 v_origin;
uniform float u_time;
uniform float u_ice;
uniform sampler2D u_photo;
uniform vec4 u_photoPlace; // Ort im Netz → Bild: Anfang, Massstab
uniform vec3 u_mean;
uniform float u_hasPhoto;
${NOISE}
vec2 onPhoto(vec2 p) { return (p - u_photoPlace.xy) * u_photoPlace.zw; }
// Struktur des Luftbilds im Massstab 1:1, an den Rändern gespiegelt: Helligkeit
// gegenüber der Umgebung. Der Farbton kommt vom Ursprung; das Bild selbst dort
// zu lesen gäbe Schlieren, wo die Masse gestreckt und gestaucht wurde.
float grain(vec2 p) {
  vec2 uv = abs(mod(onPhoto(p), 2.0) - 1.0);
  const vec3 GREY = vec3(0.299, 0.587, 0.114);
  return clamp((dot(texture(u_photo, uv).rgb, GREY) + 0.06) / (dot(textureLod(u_photo, uv, 5.0).rgb, GREY) + 0.06), 0.45, 1.9);
}
// Dauer eines Durchgangs (s): kurz, sonst verzieht das Geschwindigkeitsfeld das Muster.
const float CYCLE = 1.6;
float rubble(vec2 p) { return 0.45 * gevNoise(p / 11.0) + 0.33 * gevNoise(p / 4.1) + 0.22 * gevNoise(p / 1.7); }
void main() {
  // Muster wandert mit der Masse: zwei versetzte Durchgänge, ineinander überblendet.
  vec2 phase = fract(vec2(u_time / CYCLE, u_time / CYCLE + 0.5));
  vec2 pa = v_place - v_velocity * phase.x * CYCLE;
  vec2 pb = v_place - v_velocity * phase.y * CYCLE + 37.0;
  float turn = abs(2.0 * phase.x - 1.0);
  float n = mix(rubble(pa), rubble(pb), turn);
  // Vor dem Abbruch steht das Luftbild unverändert da, danach zerbricht es.
  float loose = smoothstep(4.0, 90.0, distance(v_place, v_origin));
  // Je weiter der Weg, desto besser ist die Masse durchmischt.
  vec3 tone = mix(textureLod(u_photo, onPhoto(v_origin), 5.0).rgb, u_mean, mix(0.25, 0.65, smoothstep(300.0, 2500.0, distance(v_place, v_origin))));
  vec3 picture = mix(texture(u_photo, onPhoto(v_origin)).rgb, tone * mix(grain(pa), grain(pb), turn), loose);
  bool mass = v_mass > 0.12 + 0.6 * n;
  if (!mass && v_scar < 0.6) discard;
  vec3 normal = normalize(v_normal + vec3(dFdx(n), dFdy(n), 0.0) * 1.5);
  float light = 0.42 + 0.72 * max(0.0, dot(normal, GEV_SUN));
  float ice = u_ice * smoothstep(0.35, 0.75, gevNoise(v_place / 47.0 - v_velocity * 0.0) * 0.6 + n * 0.5);
  vec3 color = mass ? gevRock(clamp((n - 0.2) * 1.6, 0.0, 1.0), ice) : gevRock(0.45 + 0.4 * n, 0.0) * 0.82;
  vec3 dusty = vec3(0.70, 0.66, 0.60);
  if (u_hasPhoto > 0.5) {
    float grey = max(0.08, dot(u_mean, vec3(0.299, 0.587, 0.114)));
    // Frischer Fels in der Nische: im Farbton des Luftbilds.
    color = mass ? picture * mix(1.0, 0.72 + 0.62 * n, loose) : dot(color, vec3(0.333)) * u_mean / grey;
    dusty = mix(dusty, 0.66 * u_mean / grey, 0.4);
    // Das Luftbild ist schon beleuchtet: Schatten erst, wenn sich die Masse bewegt.
    if (mass) light = mix(1.0, 0.66 + 0.5 * max(0.0, dot(normal, GEV_SUN)), loose);
  }
  // Schnelle Teile sind staubiger.
  if (mass) color = mix(color, dusty, 0.35 * smoothstep(12.0, 45.0, length(v_velocity)));
  out_FragColor = vec4(color * light, 1.0);
}`;

const ROCK_VERTEX = `
in vec3 corner;
in vec4 place;
in vec4 turn;
in vec4 tint; // Farbe des Luftbilds am Startplatz, Alpha 0 = keine
out vec4 v_tint;
out vec3 v_local;
out float v_seed;
${COMMON}
void main() {
  vec3 p = corner * place.w;
  p += 2.0 * cross(turn.xyz, cross(turn.xyz, p) + turn.w * p);
  v_local = p;
  v_tint = tint;
  v_seed = fract(place.w * 7.31);
  vec4 eye = czm_modelView * vec4(place.xyz + p, 1.0);
  gl_Position = czm_projection * gevForward(eye, gevLift(eye) + place.w);
}`;

const ROCK_FRAGMENT = `
in vec3 v_local;
in float v_seed;
in vec4 v_tint;
uniform float u_ice;
${NOISE}
void main() {
  vec3 normal = normalize(cross(dFdx(v_local), dFdy(v_local)));
  // Ableitungen im Bild: Die Seite zur Kamera zählt.
  vec3 view = normalize(czm_inverseNormal * vec3(0.0, 0.0, 1.0));
  if (dot(normal, view) < 0.0) normal = -normal;
  float light = 0.38 + 0.8 * max(0.0, dot(normal, GEV_SUN));
  vec3 color = mix(gevRock(0.35 + 0.5 * v_seed, v_seed < u_ice * 0.8 ? 0.85 : 0.0), v_tint.rgb * (0.85 + 0.35 * v_seed), v_tint.a);
  out_FragColor = vec4(color * light, 1.0);
}`;

const DUST_VERTEX = `
in vec2 corner;
in vec4 start;   // Ort, Zeit der Entstehung
in vec4 motion;  // Anfangsgeschwindigkeit, Lebensdauer
in vec4 shape;   // Radius, Wachstum, Aufstieg, Zufall
uniform float u_time;
out vec2 v_corner;
out float v_alpha;
out float v_seed;
out float v_age;
${COMMON}
void main() {
  float age = u_time - start.w;
  float share = age / motion.w;
  v_corner = corner;
  v_seed = shape.w;
  v_age = share;
  if (age <= 0.0 || share >= 1.0) {
    v_alpha = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float radius = shape.x + shape.y * (1.0 - exp(-age / 11.0));
  vec3 at = start.xyz + motion.xyz * 4.5 * (1.0 - exp(-age / 4.5));
  at.z += 0.55 * radius + shape.z * (1.0 - exp(-age / 18.0));
  vec4 eye = czm_modelView * vec4(at, 1.0);
  float len = length(eye.xyz);
  // Nah an der Kamera ausblenden, sonst füllt eine Wolke das ganze Bild.
  v_alpha = 0.72 * smoothstep(0.0, 0.08, share) * pow(1.0 - share, 1.3) * smoothstep(0.6, 2.5, len / radius);
  eye.xy += corner * radius;
  gl_Position = czm_projection * gevForward(eye, gevLift(eye) + 0.8 * radius);
}`;

const DUST_FRAGMENT = `
in vec2 v_corner;
in float v_alpha;
in float v_seed;
in float v_age;
uniform sampler2D u_puff;
uniform vec3 u_dust;
uniform vec3 u_sun;
void main() {
  float r = length(v_corner);
  if (r > 1.0 || v_alpha < 0.004) discard;
  float turn = 6.283 * v_seed + 0.7 * v_age * (v_seed - 0.5);
  mat2 spin = mat2(cos(turn), sin(turn), -sin(turn), cos(turn));
  vec2 uv = 0.5 + 0.42 * (spin * v_corner);
  float n = texture(u_puff, uv).r;
  float toward = texture(u_puff, uv + 0.05 * (spin * vec2(-0.6, 0.8))).r;
  float body = smoothstep(0.0, 0.55, (1.0 - r) * 1.2 + (n - 0.5) * 1.3 - 0.14);
  // Wie eine Kugel beleuchtet, vom Rauschen aufgeraut: quellende Wolken statt Nebel.
  vec3 ball = normalize(vec3(v_corner + 1.6 * vec2(toward - n, n - toward), sqrt(max(0.05, 1.0 - r * r))));
  float light = 0.60 + 0.42 * max(0.0, dot(ball, u_sun)) + 0.55 * (n - 0.5);
  vec3 color = u_dust;
  color *= 0.9 + 0.2 * fract(v_seed * 9.7);
  out_FragColor = vec4(clamp(color * light, 0.0, 1.0), v_alpha * body);
}`;

/** Ein kantiger Block: Zwanzigflächner, einmal unterteilt, Ecken verschoben. */
function rockShape() {
  const g = (1 + Math.sqrt(5)) / 2;
  const points = [[-1, g, 0], [1, g, 0], [-1, -g, 0], [1, -g, 0], [0, -1, g], [0, 1, g], [0, -1, -g], [0, 1, -g], [g, 0, -1], [g, 0, 1], [-g, 0, -1], [-g, 0, 1]];
  const faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const middle = new Map();
  const mid = (a, b) => {
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (!middle.has(key)) middle.set(key, points.push(points[a].map((v, i) => (v + points[b][i]) / 2)) - 1);
    return middle.get(key);
  };
  const fine = faces.flatMap(([a, b, c]) => {
    const [ab, bc, ca] = [mid(a, b), mid(b, c), mid(c, a)];
    return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]];
  });
  const random = randomOf(3);
  const corners = points.map((p) => {
    const length = Math.hypot(...p);
    const radius = 0.36 + 0.2 * random();
    return p.map((v, i) => (v / length) * radius * [1.15, 0.9, 0.8][i]);
  });
  return { positions: new Float32Array(corners.flat()), indices: new Uint16Array(fine.flat()) };
}

/** Wolkenmuster: Rauschen in vier Stufen, nahtlos genug für gedrehte Ausschnitte. */
function puffPixels() {
  const random = randomOf(5);
  const out = new Float32Array(PUFF * PUFF);
  let weight = 1;
  for (let cells = 5; cells <= 40; cells *= 2) {
    const nodes = Float32Array.from({ length: (cells + 1) ** 2 }, random);
    for (let y = 0; y < PUFF; y += 1)
      for (let x = 0; x < PUFF; x += 1) {
        const [fx, fy] = [(x / PUFF) * cells, (y / PUFF) * cells];
        const [i, j] = [Math.floor(fx), Math.floor(fy)];
        const smooth = (v) => v * v * (3 - 2 * v);
        const [u, v] = [smooth(fx - i), smooth(fy - j)];
        const at = (c, r) => nodes[r * (cells + 1) + c];
        out[y * PUFF + x] += weight * ((at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v);
      }
    weight /= 2;
  }
  const bytes = new Uint8Array(PUFF * PUFF * 4);
  out.forEach((value, i) => bytes.fill(Math.round((255 * value) / 1.875), i * 4, i * 4 + 4));
  return bytes;
}

/**
 * @param {object} options
 * @param {object} options.scene Cesium-Szene
 * @param {object} options.box Gitter {originX, originY, width, height, res}
 * @param {(x: number, y: number) => number[]} options.inverse Koordinaten → Länge, Breite (Grad)
 * @param {(lon: number, lat: number, h: number) => number} options.toEllipsoid Höhe → ellipsoidisch
 * @param {Float32Array} options.bed Gelände nach dem Abbruch
 * @param {Float32Array} options.scar Dicke der abgebrochenen Masse (m)
 * @param {Array} options.frames Zeitbilder (slideRun.js `cropFrame`)
 * @param {number} options.volume Abbruchvolumen (m³)
 * @param {number} [options.ice] Eisanteil der Farbe (0 … 1)
 * @param {{size: number, box: number[], data: Uint8ClampedArray, mean: number[]}|null} [options.photo] Luftbild (releasePhoto.js)
 * @param {(error: Error) => void} [options.onError] die Darstellung ging nicht
 */
export function createSlideScene({ scene, box, inverse, toEllipsoid, bed, scar, frames, volume, ice = 0, photo = null, onError = () => {} }) {
  const { originX, originY, width, height, res } = box;
  const window = meshWindow(frames, scar, width, height);
  const { c0, r0, k, cols, rows } = window;
  const spacing = k * res;
  const ground = coarseField(bed, width, height, window, Number.NaN);
  const cut = coarseField(scar, width, height, window);
  let [low, high] = [Infinity, -Infinity];
  for (const z of ground)
    if (z === z) {
      low = Math.min(low, z);
      high = Math.max(high, z);
    }
  // Knoten ohne Geländehöhe (Rand des Perimeters, Lücken): Höhe des nächsten
  // Knotens, gezeichnet wird dort nichts (sonst hängt eine Wand ins Tal).
  const known = Uint8Array.from(ground, (z) => (z === z ? 1 : 0));
  const near = nearestIndex((i) => known[i] === 1, cols, rows);
  for (let i = 0; i < ground.length; i += 1) if (!known[i] && near[i] >= 0) ground[i] = ground[near[i]];
  const fields = frames.map((frame) => coarseFrame(frame, window));
  const from = traceOrigins({ fields, frames, cut, window, spacing }) ?? [0, 0, 1, 1];
  // Grösse von Blöcken und Staub nach dem Volumen: 1 bei 1 Mio. m³.
  const scale = Math.min(2.4, Math.max(0.3, (volume / 1e6) ** (1 / 3)));
  const boulders = boulderTracks({ frames, scar, width, res, biggest: 11 * Math.min(1.8, scale) });
  const dust = dustPuffs({ fields, frames, window, res, scale });

  // ── Lage: örtliches System (Ost, Nord, oben) um die Mitte ────────────────
  const x0 = originX + c0 * res;
  const y0 = originY - r0 * res;
  const [spanX, spanY] = [cols * spacing, rows * spacing];
  const middle = 0.5 * (low + high);
  // Luftbild: Ort im Netz (Knoten 0 = Mitte der ersten Zelle) → Bildkoordinaten.
  const photoPlace = new Cesium.Cartesian4(0, 0, 1, 1);
  if (photo) {
    const [xMin, yMin, xMax, yMax] = photo.box;
    Cesium.Cartesian4.fromElements(xMin - x0 - spacing / 2, yMax - y0 + spacing / 2, 1 / (xMax - xMin), -1 / (yMax - yMin), photoPlace);
  }
  const mean = Cesium.Cartesian3.fromArray(photo?.mean ?? [0.5, 0.5, 0.5]);
  const dustColor = Cesium.Cartesian3.lerp(new Cesium.Cartesian3(0.8, 0.735, 0.645), new Cesium.Cartesian3(0.93, 0.94, 0.95), photo ? 0.25 : 0.7 * ice, new Cesium.Cartesian3());
  if (photo) {
    // Staub ist fein zerriebenes Gestein: heller, mit einem Hauch des Farbtons.
    const grey = Math.max(0.08, 0.299 * mean.x + 0.587 * mean.y + 0.114 * mean.z);
    Cesium.Cartesian3.lerp(dustColor, Cesium.Cartesian3.multiplyByScalar(mean, 0.78 / grey, new Cesium.Cartesian3()), 0.25, dustColor);
  }
  const credit = photo ? new Cesium.Credit('© swisstopo (SWISSIMAGE)', true) : null;
  const geographic = (x, y, z) => {
    const [lon, lat] = inverse(x, y);
    return Cesium.Cartesian3.fromDegrees(lon, lat, toEllipsoid(lon, lat, z));
  };
  const centre = geographic(x0 + spanX / 2, y0 - spanY / 2, middle);
  const modelMatrix = Cesium.Transforms.eastNorthUpToFixedFrame(centre);
  const toLocal = Cesium.Matrix4.inverseTransformation(modelMatrix, new Cesium.Matrix4());
  const lattice = new Float64Array((NODES + 1) ** 2 * 3);
  for (let j = 0; j <= NODES; j += 1)
    for (let i = 0; i <= NODES; i += 1) {
      const p = Cesium.Matrix4.multiplyByPoint(toLocal, geographic(x0 + (spanX * i) / NODES, y0 - (spanY * j) / NODES, middle), new Cesium.Cartesian3());
      lattice.set([p.x, p.y, p.z], (j * (NODES + 1) + i) * 3);
    }
  /** Ort im örtlichen System; `col`, `row` in Knoten (Mitte = ½), `z` Höhe des Modells. */
  const local = (col, row, z, out, o) => {
    const fx = Math.min(NODES - 1e-6, Math.max(0, (col / cols) * NODES));
    const fy = Math.min(NODES - 1e-6, Math.max(0, (row / rows) * NODES));
    const [i, j] = [Math.floor(fx), Math.floor(fy)];
    const [u, v] = [fx - i, fy - j];
    const a = (j * (NODES + 1) + i) * 3;
    const b = a + (NODES + 1) * 3;
    for (let axis = 0; axis < 3; axis += 1) out[o + axis] = (lattice[a + axis] * (1 - u) + lattice[a + 3 + axis] * u) * (1 - v) + (lattice[b + axis] * (1 - u) + lattice[b + 3 + axis] * u) * v;
    out[o + 2] += z - middle;
  };
  /** Oberfläche (Gelände, Masse, alte Oberfläche im Abrissgebiet) an einem Ort. */
  const surface = (col, row, before, after, share) => {
    const x = Math.min(cols - 1.001, Math.max(0, col - 0.5));
    const y = Math.min(rows - 1.001, Math.max(0, row - 0.5));
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [u, v] = [x - i, y - j];
    const at = (n) => ground[n] + Math.max(cut[n], before[n * 4] * (1 - share) + after[n * 4] * share);
    const n = j * cols + i;
    return (at(n) * (1 - u) + at(n + 1) * u) * (1 - v) + (at(n + cols) * (1 - u) + at(n + cols + 1) * u) * v;
  };
  const sphere = new Cesium.BoundingSphere(centre, Math.hypot(spanX, spanY, high - low) / 2 + 400);

  let gpu = null;
  let failed = false;
  let time = 0;
  let share = 0;
  let shown = false;
  let destroyed = false;
  let stale = true;
  const sun = new Cesium.Cartesian3(0, 0, 1);
  const placeData = new Float32Array(boulders.count * 4);
  const turnData = new Float32Array(boulders.count * 4);
  const tintData = new Float32Array(boulders.count * 4);
  if (photo)
    for (let b = 0; b < boulders.count; b += 1) {
      const p = b * boulders.steps * 3;
      const pixel = (value) => Math.min(photo.size - 1, Math.max(0, Math.floor(value * photo.size)));
      const col = pixel((originX + boulders.tracks[p] * res - photo.box[0]) / (photo.box[2] - photo.box[0]));
      const row = pixel((photo.box[3] - (originY - boulders.tracks[p + 1] * res)) / (photo.box[3] - photo.box[1]));
      const o = (row * photo.size + col) * 4;
      // Schatten im Luftbild ergäben schwarze Blöcke: etwas zur mittleren Farbe.
      tintData.set([...photo.mean.map((value, axis) => 0.6 * (photo.data[o + axis] / 255) + 0.4 * value), 1], b * 4);
    }

  function placeBoulders() {
    const [f, part] = frameAt(frames, time);
    const before = fields[f];
    const after = fields[Math.min(f + 1, fields.length - 1)];
    const at = Math.min(boulders.steps - 1, time / TRACK_STEP);
    const s = Math.min(boulders.steps - 1, Math.floor(at));
    const next = Math.min(boulders.steps - 1, s + 1);
    const w = at - s;
    const { tracks } = boulders;
    for (let b = 0; b < boulders.count; b += 1) {
      const p = (b * boulders.steps + s) * 3;
      const q = (b * boulders.steps + next) * 3;
      const col = (tracks[p] * (1 - w) + tracks[q] * w - c0) / k;
      const row = (tracks[p + 1] * (1 - w) + tracks[q + 1] * w - r0) / k;
      const way = tracks[p + 2] * (1 - w) + tracks[q + 2] * w;
      const speed = (tracks[q + 2] - tracks[p + 2]) / TRACK_STEP;
      const size = boulders.size[b];
      // Springende Blöcke: Bögen, höher bei mehr Tempo.
      const jump = boulders.hop[b] * Math.min(14, 0.006 * speed * speed) * Math.abs(Math.sin(way / (6 + 5 * size)));
      local(col, row, surface(col, row, before, after, part) + 0.18 * size + jump, placeData, b * 4);
      placeData[b * 4 + 3] = size;
      // Rollen: Drehachse quer zur Bewegung, Winkel = Weg durch Radius.
      const [dx, dy] = [tracks[q] - tracks[p], tracks[p + 1] - tracks[q + 1]];
      const length = Math.hypot(dx, dy);
      const angle = way / Math.max(0.8, size) + b;
      const sin = Math.sin(angle / 2);
      turnData[b * 4] = length > 1e-6 ? (-dy / length) * sin : sin * 0.6;
      turnData[b * 4 + 1] = length > 1e-6 ? (dx / length) * sin : sin * 0.8;
      turnData[b * 4 + 2] = 0;
      turnData[b * 4 + 3] = Math.cos(angle / 2);
    }
  }

  function build(context) {
    const { Buffer, BufferUsage, ComponentDatatype, DrawCommand, IndexDatatype, Pass, PixelDatatype, PixelFormat, PrimitiveType, RenderState, Sampler, ShaderProgram, Texture, TextureMagnificationFilter, TextureMinificationFilter, TextureWrap, VertexArray } = Cesium;
    const owned = [];
    const own = (thing) => {
      owned.push(thing);
      return thing;
    };
    const nearest = new Sampler({ wrapS: TextureWrap.CLAMP_TO_EDGE, wrapT: TextureWrap.CLAMP_TO_EDGE, minificationFilter: TextureMinificationFilter.NEAREST, magnificationFilter: TextureMagnificationFilter.NEAREST });
    const texture = (data) => own(new Texture({ context, width: cols, height: rows, pixelFormat: PixelFormat.RGBA, pixelDatatype: PixelDatatype.FLOAT, flipY: false, sampler: nearest, source: { width: cols, height: rows, arrayBufferView: data } }));
    const buffer = (typedArray, usage = BufferUsage.STATIC_DRAW) => Buffer.createVertexBuffer({ context, typedArray, usage });
    const attribute = (index, vertexBuffer, componentsPerAttribute, instanceDivisor = 0) => ({ index, vertexBuffer, componentsPerAttribute, componentDatatype: ComponentDatatype.FLOAT, instanceDivisor });
    const program = (vertexShaderSource, fragmentShaderSource, names) => {
      const out = own(ShaderProgram.fromCache({ context, vertexShaderSource, fragmentShaderSource, attributeLocations: Object.fromEntries(names.map((name, i) => [name, i])) }));
      // Jetzt übersetzen: Ein Fehler hier hält die Szene nicht an.
      void out.allUniforms;
      return out;
    };
    const indices = (typedArray, indexDatatype) => Buffer.createIndexBuffer({ context, typedArray, usage: BufferUsage.STATIC_DRAW, indexDatatype });
    const command = (options) => new DrawCommand({ boundingVolume: sphere, modelMatrix, primitiveType: PrimitiveType.TRIANGLES, owner: api, ...options });
    try {
      // Masse: Netz nur dort, wo je etwas liegt.
      const n = cols * rows;
      const position = new Float32Array(n * 3);
      const node = new Float32Array(n * 2);
      const used = new Uint8Array(n);
      for (let i = 0; i < n; i += 1) if (cut[i] > 0) used[i] = 1;
      for (const field of fields) for (let i = 0; i < n; i += 1) if (field[i * 4] > 0) used[i] = 1;
      for (let row = 0; row < rows; row += 1)
        for (let col = 0; col < cols; col += 1) {
          const i = row * cols + col;
          local(col + 0.5, row + 0.5, ground[i], position, i * 3);
          node.set([col, row], i * 2);
        }
      const triangles = [];
      for (let row = 0; row + 1 < rows; row += 1)
        for (let col = 0; col + 1 < cols; col += 1) {
          const i = row * cols + col;
          if (!known[i] || !known[i + 1] || !known[i + cols] || !known[i + cols + 1]) continue;
          if (used[i] || used[i + 1] || used[i + cols] || used[i + cols + 1]) triangles.push(i, i + cols, i + 1, i + 1, i + cols, i + cols + 1);
        }
      const base = new Float32Array(n * 4);
      for (let i = 0; i < n; i += 1) base.set([ground[i] - low, cut[i]], i * 4);
      const bedTexture = texture(base);
      const photoSize = photo?.size ?? 1;
      const photoTexture = own(
        new Texture({
          context,
          width: photoSize,
          height: photoSize,
          pixelFormat: PixelFormat.RGBA,
          pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
          flipY: false,
          source: { width: photoSize, height: photoSize, arrayBufferView: photo ? new Uint8Array(photo.data.buffer, photo.data.byteOffset, photo.data.length) : new Uint8Array(4) },
        }),
      );
      if (photo) photoTexture.generateMipmap();
      photoTexture.sampler = new Sampler({ wrapS: TextureWrap.CLAMP_TO_EDGE, wrapT: TextureWrap.CLAMP_TO_EDGE, minificationFilter: photo ? TextureMinificationFilter.LINEAR_MIPMAP_LINEAR : TextureMinificationFilter.LINEAR, magnificationFilter: TextureMagnificationFilter.LINEAR });
      const fromCells = Cesium.Cartesian4.fromArray(from);
      const pair = [texture(fields[0]), texture(fields[Math.min(1, fields.length - 1)])];
      const slots = [0, Math.min(1, fields.length - 1)];
      const massArray = own(new VertexArray({ context, attributes: [attribute(0, buffer(position), 3), attribute(1, buffer(node), 2)], indexBuffer: indices(new Uint32Array(triangles), IndexDatatype.UNSIGNED_INT) }));
      const solid = RenderState.fromCache({ depthTest: { enabled: true }, cull: { enabled: false } });
      const commands = [
        command({
          vertexArray: massArray,
          shaderProgram: program(MASS_VERTEX, MASS_FRAGMENT, ['position', 'node']),
          renderState: solid,
          pass: Pass.OPAQUE,
          uniformMap: { u_bed: () => bedTexture, u_before: () => pair[0], u_after: () => pair[1], u_share: () => share, u_spacing: () => spacing, u_time: () => time, u_ice: () => ice, u_from: () => fromCells, u_photo: () => photoTexture, u_photoPlace: () => photoPlace, u_mean: () => mean, u_hasPhoto: () => (photo ? 1 : 0) },
        }),
      ];
      let rocks = null;
      let clouds = null;
      if (boulders.count) {
        const shape = rockShape();
        rocks = { place: buffer(placeData, BufferUsage.DYNAMIC_DRAW), turn: buffer(turnData, BufferUsage.DYNAMIC_DRAW) };
        commands.push(
          command({
            vertexArray: own(new VertexArray({ context, attributes: [attribute(0, buffer(shape.positions), 3), attribute(1, rocks.place, 4, 1), attribute(2, rocks.turn, 4, 1), attribute(3, buffer(tintData), 4, 1)], indexBuffer: indices(shape.indices, IndexDatatype.UNSIGNED_SHORT) })),
            shaderProgram: program(ROCK_VERTEX, ROCK_FRAGMENT, ['corner', 'place', 'turn', 'tint']),
            renderState: solid,
            pass: Pass.OPAQUE,
            instanceCount: boulders.count,
            uniformMap: { u_ice: () => ice },
          }),
        );
      }
      if (dust.length) {
        const cloud = new Float32Array(dust.length * 12);
        dust.forEach((puff, i) => {
          const f = frameAt(frames, puff.birth)[0];
          const z = surface(puff.col, puff.row, fields[f], fields[f], 0);
          local(puff.col, puff.row, z, cloud, i * 12);
          cloud[i * 12 + 3] = puff.birth;
          // Der Staub folgt zuerst dem Hang.
          const ahead = 30;
          const down = surface(puff.col + (puff.east * ahead) / 30 / spacing, puff.row - (puff.north * ahead) / 30 / spacing, fields[f], fields[f], 0) - z;
          cloud.set([puff.east, puff.north, Math.max(-40, Math.min(10, down)), puff.life, puff.radius, puff.growth, puff.rise, puff.seed], i * 12 + 4);
        });
        const instances = buffer(cloud, BufferUsage.DYNAMIC_DRAW);
        const part = (index) => ({ index, vertexBuffer: instances, componentsPerAttribute: 4, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: (index - 1) * 16, strideInBytes: 48, instanceDivisor: 1 });
        const puffTexture = own(new Texture({ context, width: PUFF, height: PUFF, pixelFormat: PixelFormat.RGBA, pixelDatatype: PixelDatatype.UNSIGNED_BYTE, flipY: false, sampler: new Sampler({ wrapS: TextureWrap.MIRRORED_REPEAT, wrapT: TextureWrap.MIRRORED_REPEAT, minificationFilter: TextureMinificationFilter.LINEAR, magnificationFilter: TextureMagnificationFilter.LINEAR }), source: { width: PUFF, height: PUFF, arrayBufferView: puffPixels() } }));
        clouds = {
          all: cloud,
          sorted: new Float32Array(cloud.length),
          instances,
          command: command({
            vertexArray: own(new VertexArray({ context, attributes: [attribute(0, buffer(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1])), 2), part(1), part(2), part(3)], indexBuffer: indices(new Uint16Array([0, 1, 2, 0, 2, 3]), IndexDatatype.UNSIGNED_SHORT) })),
            shaderProgram: program(DUST_VERTEX, DUST_FRAGMENT, ['corner', 'start', 'motion', 'shape']),
            renderState: RenderState.fromCache({ depthTest: { enabled: true }, depthMask: false, cull: { enabled: false }, blending: Cesium.BlendingState.ALPHA_BLEND }),
            pass: Pass.OPAQUE,
            instanceCount: dust.length,
            uniformMap: { u_time: () => time, u_puff: () => puffTexture, u_dust: () => dustColor, u_sun: () => sun },
          }),
        };
      }
      return { owned, commands, pair, slots, rocks, clouds };
    } catch (error) {
      for (const thing of owned) if (!thing.isDestroyed?.()) thing.destroy();
      throw error;
    }
  }

  /** Texturen und Blöcke auf die aktuelle Zeit bringen. */
  function advance() {
    const [f, part] = frameAt(frames, time);
    const wanted = [f, Math.min(f + 1, frames.length - 1)];
    share = part;
    // Einen Schritt weiter ist das "danach" von vorhin das neue "davor".
    if (gpu.slots[1] === wanted[0] && gpu.slots[0] !== wanted[0]) {
      gpu.pair.reverse();
      gpu.slots.reverse();
    }
    wanted.forEach((index, i) => {
      if (gpu.slots[i] === index) return;
      gpu.pair[i].copyFrom({ source: { width: cols, height: rows, arrayBufferView: fields[index] } });
      gpu.slots[i] = index;
    });
    if (gpu.rocks) {
      placeBoulders();
      gpu.rocks.place.copyFromArrayView(placeData);
      gpu.rocks.turn.copyFromArrayView(turnData);
    }
    stale = false;
  }

  /** Die Wolken dieser Zeit, die hintersten zuerst; gibt ihre Zahl zurück. */
  function sortClouds(camera) {
    const { all, sorted, instances } = gpu.clouds;
    const eye = Cesium.Matrix4.multiplyByPoint(toLocal, camera.positionWC, new Cesium.Cartesian3());
    const look = Cesium.Matrix4.multiplyByPointAsVector(toLocal, camera.directionWC, new Cesium.Cartesian3());
    const alive = [];
    for (let o = 0; o < all.length; o += 12) {
      const age = time - all[o + 3];
      if (age <= 0 || age >= all[o + 7]) continue;
      const drift = 4.5 * (1 - Math.exp(-age / 4.5));
      const up = all[o + 10] * (1 - Math.exp(-age / 18));
      alive.push([o, (all[o] + all[o + 4] * drift - eye.x) * look.x + (all[o + 1] + all[o + 5] * drift - eye.y) * look.y + (all[o + 2] + all[o + 6] * drift + up - eye.z) * look.z]);
    }
    alive.sort((a, b) => b[1] - a[1]);
    alive.forEach(([o], i) => sorted.set(all.subarray(o, o + 12), i * 12));
    if (alive.length) instances.copyFromArrayView(sorted.subarray(0, alive.length * 12));
    // Sonne im System der Kamera.
    Cesium.Cartesian3.normalize(Cesium.Matrix4.multiplyByPointAsVector(camera.viewMatrix, Cesium.Matrix4.multiplyByPointAsVector(modelMatrix, SUN, new Cesium.Cartesian3()), new Cesium.Cartesian3()), sun);
    return alive.length;
  }

  const api = {
    /** Cesium-Primitive. */
    update(frameState) {
      if (!shown || failed || frameState.mode !== Cesium.SceneMode.SCENE3D || !frameState.passes.render) return;
      try {
        if (!gpu) {
          placeBoulders();
          gpu = build(frameState.context);
        }
        if (stale) advance();
      } catch (error) {
        failed = true;
        console.warn('[Slide] 3D animation not available:', error);
        onError(error);
        return;
      }
      frameState.commandList.push(...gpu.commands);
      if (credit) frameState.creditDisplay?.addCreditToNextFrame(credit);
      const count = gpu.clouds ? sortClouds(frameState.camera) : 0;
      if (count) {
        gpu.clouds.command.instanceCount = count;
        frameState.commandList.push(gpu.clouds.command);
      }
    },
    isDestroyed: () => destroyed,
    destroy() {
      if (destroyed) return undefined;
      destroyed = true;
      releaseContinuousRender(HOLD);
      for (const thing of gpu?.owned ?? []) if (!thing.isDestroyed?.()) thing.destroy();
      gpu = null;
      return undefined;
    },
  };
  scene.primitives.add(api);

  return {
    /** Dauer der Animation: bis zum Stillstand, danach setzt sich der Staub (s). */
    duration: frames.at(-1).time + (dust.length ? AFTER : 0),
    counts: { boulders: boulders.count, dust: dust.length, nodes: cols * rows, missing: known.reduce((n, ok) => n + 1 - ok, 0) },
    get failed() {
      return failed;
    },
    get shown() {
      return shown;
    },
    get time() {
      return time;
    },
    setTime(next) {
      time = Math.max(0, next);
      stale = true;
      scene.requestRender?.();
    },
    show(on) {
      shown = on;
      stale = true;
      if (!on) releaseContinuousRender(HOLD);
      scene.requestRender?.();
    },
    /** Während des Abspielens zeichnet die Szene laufend. */
    playing(on) {
      if (on) holdContinuousRender(HOLD);
      else releaseContinuousRender(HOLD);
    },
    /** Kamera schräg von unten auf Hang und Ablagerung: `from`, `to` = Abriss und Front [x, y]. */
    flyTo(camera, from, to) {
      const heading = Math.atan2(from[0] - to[0], from[1] - to[1]) + 0.5;
      camera.flyToBoundingSphere(new Cesium.BoundingSphere(centre, 1), {
        duration: 2,
        offset: new Cesium.HeadingPitchRange(heading, Cesium.Math.toRadians(-26), 1.15 * Math.hypot(spanX, spanY) + 500),
      });
    },
    destroy() {
      if (!scene.isDestroyed?.() && !scene.primitives.isDestroyed?.()) scene.primitives.remove(api);
      api.destroy();
    },
  };
}
