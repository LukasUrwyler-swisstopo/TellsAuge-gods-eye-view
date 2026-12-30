import * as Cesium from 'cesium';
import { holdContinuousRender, releaseContinuousRender } from '../renderGovernor.js';
import { dustNoise } from './dustNoise.js';
import { AFTER, DUST_PARTS, DUST_STEP, TRACK_STEP, boulderTracks, coarseField, coarseFrame, dustCloud, frameAt, meshWindow, nearestIndex, randomOf, traceOrigins } from './slideMotion.js';

/**
 * @file 3D-Animation des Bergsturzes auf dem Globus: die Sturzmasse als Netz,
 * das sich mit der gerechneten Mächtigkeit hebt und senkt, dazu rollende
 * Blöcke und eine Staubwolke, die mit der Front läuft (slideMotion.js). Gezeichnet mit eigenen Befehlen in
 * der Cesium-Szene; Mächtigkeit und Geschwindigkeit liegen in Texturen, je
 * Zeitbild werden nur diese ersetzt. Die Wolken werden von hinten nach vorne
 * sortiert und nach den festen Teilen gezeichnet (die reihenfolgenunabhängige
 * Transparenz von Cesium mittelte sie zu einer flachen Fläche). Ihr Muster ist
 * räumlich (dustNoise.js) und geht über benachbarte Wolken hinweg: Dünner
 * Staub zerfällt darum in Schwaden, nicht in einzelne Bälle.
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
/** Bildpunkte je Seite des Wirbelmusters. */
const NOISE_SIDE = 64;
/** Knoten je Seite der Karte, in der die Oberkante der Wolke für ihren Schatten steht. */
const SHADE = 144;
/** So stark scheinen Masse und Blöcke durch den Staub (0 = gar nicht). */
const THROUGH = { mass: 0.3, rocks: 0.5 };
/** Werte je Wolke im Puffer: Ort und Radius, Richtung und Tempo, Aussehen. */
const CLOUD = 12;
/** Speicher für die Felder der Zeitbilder auf dem Netz (Byte). */
const FIELD_BYTES = 420e6;

/** Weicher Übergang von 0 (bei a) nach 1 (bei b). */
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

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
uniform float u_span; // Sekunden zwischen den beiden Zeitbildern
uniform float u_spacing;
uniform vec4 u_from; // Rahmen der Ursprünge: Spalte, Zeile, Breite, Höhe
out vec2 v_origin;
out float v_mass;
out float v_scar;
out vec2 v_velocity;
out vec2 v_place;
out vec3 v_normal;
${COMMON}
// Zwischen zwei Zeitbildern läuft die Masse weiter, statt überzublenden: das
// frühere Bild wird mit der Geschwindigkeit nachgeschoben, das spätere zurück.
vec2 g_back;
vec2 g_ahead;
vec4 between(sampler2D field, vec2 p) {
  ivec2 last = textureSize(field, 0) - 1;
  p = clamp(p, vec2(0.0), vec2(last));
  ivec2 a = ivec2(p);
  ivec2 b = min(a + 1, last);
  vec2 f = p - vec2(a);
  return mix(mix(texelFetch(field, a, 0), texelFetch(field, ivec2(b.x, a.y), 0), f.x), mix(texelFetch(field, ivec2(a.x, b.y), 0), texelFetch(field, b, 0), f.x), f.y);
}
vec4 flow(ivec2 at) { return mix(between(u_before, vec2(at) - g_back), between(u_after, vec2(at) + g_ahead), u_share); }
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
  vec4 a = texelFetch(u_before, at, 0);
  vec4 b = texelFetch(u_after, at, 0);
  float weight = a.r * (1.0 - u_share) + b.r * u_share;
  vec2 way = weight > 0.0 ? (a.r * a.gb * (1.0 - u_share) + b.r * b.gb * u_share) / weight * u_span / u_spacing : vec2(0.0);
  way.y = -way.y;
  way *= min(1.0, 16.0 / max(1.0, length(way)));
  g_back = way * u_share;
  g_ahead = way * (1.0 - u_share);
  ivec2 last = textureSize(u_bed, 0) - 1;
  v_origin = mix(origin(texelFetch(u_before, clamp(ivec2(round(vec2(at) - g_back)), ivec2(0), last), 0).a), origin(texelFetch(u_after, clamp(ivec2(round(vec2(at) + g_ahead)), ivec2(0), last), 0).a), u_share);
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
uniform float u_cover;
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
  // Zweiter Durchgang über dem Staub: nur Lücken lassen die Masse durch.
  float gap = u_cover < 1.0 ? (mass ? smoothstep(0.4, 0.75, gevNoise(pa / 60.0)) : 0.0) : 1.0;
  out_FragColor = vec4(color * light, u_cover * gap);
}`;

const ROCK_VERTEX = `
in vec3 corner;
in vec4 place;
in vec4 turn;
in vec4 tint; // Farbe des Luftbilds am Startplatz, Alpha 0 = keine
out vec4 v_tint;
out vec2 v_where;
out vec3 v_local;
out float v_seed;
${COMMON}
void main() {
  vec3 p = corner * place.w;
  p += 2.0 * cross(turn.xyz, cross(turn.xyz, p) + turn.w * p);
  v_local = p;
  v_tint = tint;
  v_where = place.xy;
  v_seed = fract(place.w * 7.31);
  vec4 eye = czm_modelView * vec4(place.xyz + p, 1.0);
  gl_Position = czm_projection * gevForward(eye, gevLift(eye) + place.w);
}`;

const ROCK_FRAGMENT = `
in vec3 v_local;
in float v_seed;
in vec4 v_tint;
in vec2 v_where;
uniform float u_ice;
uniform float u_cover;
${NOISE}
void main() {
  vec3 normal = normalize(cross(dFdx(v_local), dFdy(v_local)));
  // Ableitungen im Bild: Die Seite zur Kamera zählt.
  vec3 view = normalize(czm_inverseNormal * vec3(0.0, 0.0, 1.0));
  if (dot(normal, view) < 0.0) normal = -normal;
  float light = 0.38 + 0.8 * max(0.0, dot(normal, GEV_SUN));
  vec3 color = mix(gevRock(0.35 + 0.5 * v_seed, v_seed < u_ice * 0.8 ? 0.85 : 0.0), v_tint.rgb * (0.85 + 0.35 * v_seed), v_tint.a);
  // Zweiter Durchgang über dem Staub: Trupps von Blöcken tauchen auf und wieder ab.
  float gap = u_cover < 1.0 ? smoothstep(0.42, 0.78, gevNoise(v_where / 110.0)) : 1.0;
  out_FragColor = vec4(color * light, u_cover * gap);
}`;

const DUST_VERTEX = `
in vec2 corner;
in vec4 place;   // Ort, Radius
in vec4 motion;  // Bewegungsrichtung, Tempo (m/s)
in vec4 look;    // Deckkraft, Zufall, Höhe in der Wolke, Alter (s)
uniform float u_stretch;
out vec2 v_corner;
out vec3 v_offset; // von der Mitte der Wolke, im Bild (m)
flat out vec4 v_look;
flat out vec4 v_place;
flat out vec4 v_motion;
${COMMON}
void main() {
  vec4 eye = czm_modelView * vec4(place.xyz, 1.0);
  vec3 way = (czm_modelView * vec4(motion.xyz, 0.0)).xyz;
  float across = length(way.xy);
  vec2 along = across > 1e-3 ? way.xy / across : vec2(1.0, 0.0);
  vec2 side = vec2(-along.y, along.x);
  float radius = place.w;
  v_corner = corner;
  v_look = look;
  v_place = place;
  v_motion = motion;
  // Nah an der Kamera ausblenden, sonst füllt eine Wolke das ganze Bild.
  v_look.x *= smoothstep(0.6, 2.5, length(eye.xyz) / radius);
  // Schnelles wird nur leicht gestreckt: Quellwolken, keine Lanzen.
  float pull = u_stretch * across * smoothstep(20.0, 80.0, motion.w);
  v_offset = vec3(along * corner.x * radius * (1.0 + pull) + side * corner.y * radius, 0.0);
  eye.xy += v_offset.xy;
  gl_Position = czm_projection * gevForward(eye, gevLift(eye) + 0.8 * radius);
}`;

const DUST_FRAGMENT = `
in vec2 v_corner;
in vec3 v_offset;
flat in vec4 v_look;
flat in vec4 v_place;
flat in vec4 v_motion;
uniform highp sampler3D u_noise;
uniform float u_scale; // Kante des Musterwürfels (m)
uniform float u_top;   // so hoch (m) reicht die Wolke etwa
uniform float u_time;
uniform vec3 u_dust;
uniform vec3 u_light;  // Sonne im örtlichen System
uniform sampler2D u_roof; // Oberkante der Wolke (m)
uniform vec4 u_roofPlace; // Ort → Bild: Anfang, Massstab
float roof(vec2 p) { return textureLod(u_roof, (p - u_roofPlace.xy) * u_roofPlace.zw, 0.0).r; }
void main() {
  float r2 = dot(v_corner, v_corner);
  if (r2 > 1.0 || v_look.x < 0.003) discard;
  float seed = v_look.y;
  float age = v_look.w;
  float radius = v_place.w;
  mat3 toLocal = transpose(mat3(czm_modelView));
  float bulge = sqrt(1.0 - r2);
  // Ort auf der Vorderseite der Wolke, im Gelände (m).
  vec3 off = toLocal * (v_offset + vec3(0.0, 0.0, 0.7 * radius * bulge));
  vec3 here = v_place.xyz + off;
  float fast = smoothstep(18.0, 65.0, v_motion.w);
  float calm = smoothstep(8.0, 30.0, age) * (1.0 - fast);

  // Eigenes Muster: rollt mit der Wolke vornüber und ist bei Tempo in der
  // Bewegungsrichtung gestreckt (feine Fasern im Innern statt am Umriss).
  vec3 way = v_motion.xyz;
  vec3 axis = normalize(vec3(-way.y, way.x, 1e-3));
  float roll = 5.0 * (1.0 - exp(-age / 14.0));
  vec3 own = off - way * dot(off, way) * 0.62 * fast;
  own = own * cos(roll) + cross(axis, own) * sin(roll) + axis * dot(axis, own) * (1.0 - cos(roll));
  own = own / u_scale + fract(seed * vec3(7.13, 13.7, 31.9));
  // Gemeinsames Muster im Raum: zieht langsam auf und davon.
  vec3 all = here / u_scale + vec3(0.006, 0.004, -0.011) * u_time;
  vec3 curl = texture(u_noise, 0.37 * all).gba - 0.5;
  own += 0.10 * curl;
  all += 0.22 * curl;
  vec4 a = texture(u_noise, own);
  vec4 b = texture(u_noise, all);
  float head = mix(a.r, b.r, 0.25 + 0.5 * calm);
  float haze = mix(a.g, b.g, 0.35 + 0.5 * calm);
  float big = texture(u_noise, 0.31 * all + 0.4).b;

  // Oben und mit dem Alter löst sich der Staub auf.
  float high = clamp(v_look.z + off.z / u_top, 0.0, 1.4);
  float loose = clamp(0.45 * smoothstep(0.2, 1.0, high) + 0.65 * smoothstep(6.0, 45.0, age), 0.0, 1.0);
  float n = smoothstep(0.30, 0.82, mix(head, haze, 0.25 + 0.5 * loose) + 0.35 * (big - 0.45));
  // Auch der Umriss ist verwirbelt: keine Kreise.
  vec2 bent = v_corner + 1.05 * (curl.xy + 0.8 * (a.gb - 0.5));
  float body = clamp(1.0 - dot(bent, bent), 0.0, 1.0) * smoothstep(1.0, 0.15, r2);
  float density = body - mix(1.1, 1.25, loose) * (1.0 - n);
  density = smoothstep(0.0, mix(0.6, 0.85, loose), density) * smoothstep(0.0, 0.4, body);
  float thin = mix(1.0, 0.22, smoothstep(0.35, 1.15, high));
  float cover = 1.0 - exp(-v_look.x * density * thin);
  if (cover < 0.004) discard;

  // Licht: Wölbung der Wolke und Falten des Musters gegen die Sonne.
  vec3 normal = normalize(off + vec3(0.0, 0.0, 0.25 * radius));
  float fold = mix(texture(u_noise, own + 0.045 * u_light).r, texture(u_noise, all + 0.045 * u_light).r, 0.25 + 0.5 * calm);
  float sun = clamp(0.5 + 0.3 * dot(normal, u_light) + 2.2 * (head - fold), 0.0, 1.0);
  // Eigenschatten: wie viel Staub liegt auf dem Weg zur Sonne und darüber?
  float bump = u_top * (0.12 + 0.45 * (head - 0.6));
  float shade = 0.0;
  for (float d = 0.22; d < 1.3; d *= 1.75) {
    vec3 p = here + u_light * d * u_top;
    shade += clamp((roof(p.xy) - p.z - bump) / u_top, 0.0, 0.6) * d;
  }
  float deep = clamp((roof(here.xy) - here.z - bump) / u_top, 0.0, 1.0);
  float lit = exp(-2.6 * shade);
  float open = exp(-1.0 * deep);
  float light = mix(0.40, 0.57, open) + 0.46 * sun * lit;
  // Im Schatten bräunlich, im Licht und wo es dünn wird fast weiss.
  vec3 color = u_dust * light * mix(vec3(1.05, 0.97, 0.86), vec3(1.0), clamp(lit * (0.35 + 0.65 * sun), 0.0, 1.0));
  color = mix(color, vec3(dot(color, vec3(0.333))) * 1.08, 0.25 * loose);
  out_FragColor = vec4(clamp(color, 0.0, 1.0), cover);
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
  const window = meshWindow(frames, scar, width, height, Math.min(160_000, FIELD_BYTES / 16 / frames.length));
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
  const boulders = boulderTracks({ frames, scar, width, res, ground, window, biggest: 11 * Math.min(1.8, scale) });
  const dust = dustCloud({ fields, frames, ground, window, res, scale });
  /** So dick (m) ist die Wolke etwa: darüber liegt das Licht, darunter der Schatten. */
  const cloudTop = 190 * Math.sqrt(scale);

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
  let between = 0;
  let shown = false;
  let dusty = true;
  let destroyed = false;
  let stale = true;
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

  // Karte der Wolkenoberkante im örtlichen System, etwas grösser als das Netz.
  const [roofW, roofH] = [spanX * 1.2, spanY * 1.2];
  const roofPlace = new Cesium.Cartesian4(-roofW / 2, -roofH / 2, 1 / roofW, 1 / roofH);
  const roofFloor = new Float32Array(SHADE * SHADE);
  for (let j = 0; j < SHADE; j += 1)
    for (let i = 0; i < SHADE; i += 1) {
      const col = Math.min(cols - 1, Math.max(0, Math.floor((((i + 0.5) / SHADE - 0.5) * 1.2 + 0.5) * cols)));
      const row = Math.min(rows - 1, Math.max(0, Math.floor((0.5 - ((j + 0.5) / SHADE - 0.5) * 1.2) * rows)));
      roofFloor[j * SHADE + i] = ground[row * cols + col] - middle;
    }
  const roofRaw = new Float32Array(SHADE * SHADE);
  const roofData = new Float32Array(SHADE * SHADE * 4);
  /** Oberkante aus den Wolken dieser Zeit: je Knoten die höchste, danach geglättet. */
  function raiseRoof(alive) {
    roofRaw.set(roofFloor);
    const [dx, dy] = [roofW / SHADE, roofH / SHADE];
    for (const puff of alive) {
      // Der Schleier ist zu dünn für einen Schatten.
      if (puff[9] < 0.12 || puff[13] === 2) continue;
      const [x, y] = [(puff[1] + roofW / 2) / dx - 0.5, (puff[2] + roofH / 2) / dy - 0.5];
      const radius = 0.85 * puff[4];
      for (let j = Math.max(0, Math.ceil(y - radius / dy)); j <= Math.min(SHADE - 1, y + radius / dy); j += 1)
        for (let i = Math.max(0, Math.ceil(x - radius / dx)); i <= Math.min(SHADE - 1, x + radius / dx); i += 1) {
          const left = radius * radius - ((i - x) * dx) ** 2 - ((j - y) * dy) ** 2;
          if (left <= 0) continue;
          const top = puff[3] + 0.8 * Math.sqrt(left) * Math.min(1, 1.6 * puff[9]);
          if (top > roofRaw[j * SHADE + i]) roofRaw[j * SHADE + i] = top;
        }
    }
    for (let j = 0; j < SHADE; j += 1)
      for (let i = 0; i < SHADE; i += 1) {
        const [a, b, c, d] = [Math.max(0, i - 1), Math.min(SHADE - 1, i + 1), Math.max(0, j - 1) * SHADE, Math.min(SHADE - 1, j + 1) * SHADE];
        const o = j * SHADE;
        roofData[(o + i) * 4] = 0.25 * roofRaw[o + i] + 0.125 * (roofRaw[o + a] + roofRaw[o + b] + roofRaw[c + i] + roofRaw[d + i]) + 0.0625 * (roofRaw[c + a] + roofRaw[c + b] + roofRaw[d + a] + roofRaw[d + b]);
      }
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
      const jump = boulders.hop[b] * Math.min(32, 0.0085 * speed * speed) * Math.abs(Math.sin(way / (14 + 5 * size)));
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
    const { Buffer, BufferUsage, ComponentDatatype, DrawCommand, IndexDatatype, Pass, PixelDatatype, PixelFormat, PrimitiveType, RenderState, Sampler, ShaderProgram, Texture, TextureMagnificationFilter, TextureMinificationFilter, Texture3D, TextureWrap, VertexArray } = Cesium;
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
      const veil = RenderState.fromCache({ depthTest: { enabled: true, func: Cesium.DepthFunction.LESS_OR_EQUAL }, depthMask: false, cull: { enabled: false }, blending: Cesium.BlendingState.ALPHA_BLEND });
      /** Dasselbe nochmals, durchscheinend: kommt nach dem Staub. */
      const again = ({ renderState, uniformMap, ...options }, part) => command({ ...options, renderState: veil, uniformMap: { ...uniformMap, u_cover: () => part } });
      const opaque = { u_cover: () => 1 };
      const parts = [
        {
          vertexArray: massArray,
          shaderProgram: program(MASS_VERTEX, MASS_FRAGMENT, ['position', 'node']),
          renderState: solid,
          pass: Pass.OPAQUE,
          uniformMap: { u_bed: () => bedTexture, u_before: () => pair[0], u_after: () => pair[1], u_share: () => share, u_span: () => between, u_spacing: () => spacing, u_time: () => time, u_ice: () => ice, u_from: () => fromCells, u_photo: () => photoTexture, u_photoPlace: () => photoPlace, u_mean: () => mean, u_hasPhoto: () => (photo ? 1 : 0), ...opaque },
        },
      ];
      let rocks = null;
      let clouds = null;
      if (boulders.count) {
        const shape = rockShape();
        rocks = { place: buffer(placeData, BufferUsage.DYNAMIC_DRAW), turn: buffer(turnData, BufferUsage.DYNAMIC_DRAW) };
        parts.push(
          {
            vertexArray: own(new VertexArray({ context, attributes: [attribute(0, buffer(shape.positions), 3), attribute(1, rocks.place, 4, 1), attribute(2, rocks.turn, 4, 1), attribute(3, buffer(tintData), 4, 1)], indexBuffer: indices(shape.indices, IndexDatatype.UNSIGNED_SHORT) })),
            shaderProgram: program(ROCK_VERTEX, ROCK_FRAGMENT, ['corner', 'place', 'turn', 'tint']),
            renderState: solid,
            pass: Pass.OPAQUE,
            instanceCount: boulders.count,
            uniformMap: { u_ice: () => ice, ...opaque },
          },
        );
      }
      if (dust.count) {
        const data = new Float32Array(dust.count * CLOUD);
        const instances = buffer(data, BufferUsage.DYNAMIC_DRAW);
        const part = (index) => ({ index, vertexBuffer: instances, componentsPerAttribute: 4, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: (index - 1) * 16, strideInBytes: CLOUD * 4, instanceDivisor: 1 });
        const noise = own(
          new Texture3D({
            context,
            pixelFormat: PixelFormat.RGBA,
            pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
            flipY: false,
            sampler: new Sampler({ wrapR: TextureWrap.REPEAT, wrapS: TextureWrap.REPEAT, wrapT: TextureWrap.REPEAT, minificationFilter: TextureMinificationFilter.LINEAR, magnificationFilter: TextureMagnificationFilter.LINEAR }),
            source: { width: NOISE_SIDE, height: NOISE_SIDE, depth: NOISE_SIDE, arrayBufferView: dustNoise(NOISE_SIDE) },
          }),
        );
        const filter = context.textureFloatLinear ? 'LINEAR' : 'NEAREST';
        const roof = own(new Texture({ context, width: SHADE, height: SHADE, pixelFormat: PixelFormat.RGBA, pixelDatatype: PixelDatatype.FLOAT, flipY: false, sampler: new Sampler({ wrapS: TextureWrap.CLAMP_TO_EDGE, wrapT: TextureWrap.CLAMP_TO_EDGE, minificationFilter: TextureMinificationFilter[filter], magnificationFilter: TextureMagnificationFilter[filter] }), source: { width: SHADE, height: SHADE, arrayBufferView: roofData } }));
        const patternSize = 190 * Math.sqrt(scale);
        clouds = {
          data,
          instances,
          roof,
          command: command({
            vertexArray: own(new VertexArray({ context, attributes: [attribute(0, buffer(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1])), 2), part(1), part(2), part(3)], indexBuffer: indices(new Uint16Array([0, 1, 2, 0, 2, 3]), IndexDatatype.UNSIGNED_SHORT) })),
            shaderProgram: program(DUST_VERTEX, DUST_FRAGMENT, ['corner', 'place', 'motion', 'look']),
            renderState: RenderState.fromCache({ depthTest: { enabled: true }, depthMask: false, cull: { enabled: false }, blending: Cesium.BlendingState.ALPHA_BLEND }),
            pass: Pass.OPAQUE,
            instanceCount: dust.count,
            uniformMap: { u_noise: () => noise, u_scale: () => patternSize, u_top: () => cloudTop, u_time: () => time, u_dust: () => dustColor, u_light: () => SUN, u_roof: () => roof, u_roofPlace: () => roofPlace, u_stretch: () => 0.45 },
          }),
          through: parts.map((options, i) => again(options, i ? THROUGH.rocks : THROUGH.mass)),
        };
      }
      return { owned, commands: parts.map(command), pair, slots, rocks, clouds };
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
    between = frames[wanted[1]].time - frames[f].time;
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

  const spot = new Float64Array(3);
  /** Die Wolken dieser Zeit, die hintersten zuerst; gibt ihre Zahl zurück. */
  function sortClouds(camera) {
    const { data, instances } = gpu.clouds;
    const eye = Cesium.Matrix4.multiplyByPoint(toLocal, camera.positionWC, new Cesium.Cartesian3());
    const look = Cesium.Matrix4.multiplyByPointAsVector(toLocal, camera.directionWC, new Cesium.Cartesian3());
    const alive = [];
    const { tracks } = dust;
    for (let i = 0; i < dust.count; i += 1) {
      const age = time - dust.birth[i];
      if (age <= 0 || age >= dust.life[i]) continue;
      const last = ((dust.start[i + 1] ?? tracks.length) - dust.start[i]) / DUST_PARTS - 1;
      const at = Math.min(last - 1e-4, age / DUST_STEP);
      const o = dust.start[i] + Math.floor(at) * DUST_PARTS;
      const w = at - Math.floor(at);
      const value = (axis) => tracks[o + axis] * (1 - w) + tracks[o + DUST_PARTS + axis] * w;
      const moved = (axis) => (tracks[o + DUST_PARTS + axis] - tracks[o + axis]) / DUST_STEP;
      const [x, y, z, radius] = [value(0), value(1), value(2), value(3)];
      local(x, y, z, spot, 0);
      const share = age / dust.life[i];
      const speed = Math.hypot(moved(0), moved(1)) * spacing;
      // Optische Dicke: nimmt ab, wo sich derselbe Staub auf mehr Raum verteilt.
      const depth = [1.25, 1.0, 0.34][dust.kind[i]] * smooth(0, 0.7, age) * (1 - smooth(0.3, 1, share)) * Math.min(1, ((dust.kind[i] === 2 ? 110 : 55) * scale) / radius) ** 0.8 * (dust.kind[i] === 2 ? 1 : 0.1 + 1.1 * smooth(0.2, 0.75, dust.thick[i]));
      const c = Math.min(cols - 1, Math.max(0, Math.floor(x)));
      const above = z - ground[Math.min(rows - 1, Math.max(0, Math.floor(y))) * cols + c];
      alive.push([(spot[0] - eye.x) * look.x + (spot[1] - eye.y) * look.y + (spot[2] - eye.z) * look.z, spot[0], spot[1], spot[2], radius, moved(0) * spacing, -moved(1) * spacing, moved(2), speed, depth, dust.seed[i], Math.min(1, above / cloudTop), dust.kind[i] === 2 ? age + 25 : age, dust.kind[i]]);
    }
    raiseRoof(alive);
    gpu.clouds.roof.copyFrom({ source: { width: SHADE, height: SHADE, arrayBufferView: roofData } });
    alive.sort((a, b) => b[0] - a[0]);
    alive.forEach((puff, i) => {
      const length = Math.hypot(puff[5], puff[6], puff[7]) || 1;
      for (let part = 1; part < 13; part += 1) data[i * CLOUD + part - 1] = part >= 5 && part <= 7 ? puff[part] / length : puff[part];
    });
    if (alive.length) instances.copyFromArrayView(data.subarray(0, alive.length * CLOUD));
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
      const count = gpu.clouds && dusty ? sortClouds(frameState.camera) : 0;
      if (count) {
        gpu.clouds.command.instanceCount = count;
        frameState.commandList.push(gpu.clouds.command, ...gpu.clouds.through);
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
    duration: frames.at(-1).time + (dust.count ? AFTER : 0),
    counts: { boulders: boulders.count, dust: dust.count, nodes: cols * rows, missing: known.reduce((n, ok) => n + 1 - ok, 0) },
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
    /** Staub weglassen: freie Sicht auf die Masse. */
    setDust(on) {
      dusty = on;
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
