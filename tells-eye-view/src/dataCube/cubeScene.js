import { rampRgb } from '../data/colorRamps.js';
import { formatNumber } from '../i18n/index.js';
import { flowArrows, flowAt, flowHigh } from './flowRun.js';

/**
 * @file Zeichnet den Data Cube im Register (WebGL 2, ohne Bibliothek) in zwei
 * Darstellungen: "surface" = die Oberfläche eines Zeitpunkts in x, y, z, die
 * sich mit der Zeit verformt; "cube" = Raum-Zeit-Würfel mit x, y in der Ebene
 * und der Zeit nach oben, je Zeitpunkt eine Scheibe, dazu zwei Schnitte
 * (Ort gegen Zeit). Beschriftung auf einer 2D-Fläche darüber.
 * @module dataCube/cubeScene
 */

export const COLOR_MODES = Object.freeze({ image: 0, value: 1, change: 2, relief: 3, flow: 4 });
/** Mehr Stützpunkte je Seite hat das Netz der Oberfläche nicht; die Farben bleiben voll aufgelöst. */
const MESH_SIDE = 1000;
const NONE = -99999;
/** Zeilen der Schnitt-Textur über die Zeit. */
const SECTION_ROWS = 256;
/** Textur-Einheit nur zum Anlegen; gezeichnet wird mit 0 bis 8. */
const SPARE_UNIT = 15;

const COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;
const COLOUR = `
uniform sampler2D uZA, uZB, uZ0, uImage, uRamp, uDiff;
uniform int uColor;
uniform float uMix, uLod, uRes;
uniform vec2 uRange, uSize, uExtent, uImageExtent;
uniform float uSpan;
uniform sampler2D uFlow;
uniform vec2 uFlowOffset, uFlowSize;
uniform float uFlowRes, uFlowHigh;
float at(sampler2D map, ivec2 cell) { return texelFetch(map, clamp(cell, ivec2(0), ivec2(uSize) - 1), 0).r; }
float valueAt(ivec2 cell) {
  float a = at(uZA, cell);
  if (uMix <= 0.0) return a;
  float b = at(uZB, cell);
  return a < -90000.0 || b < -90000.0 ? a : mix(a, b, uMix);
}
vec4 colourAt(vec2 metres) {
  ivec2 cell = ivec2(floor(metres / uRes));
  float z = valueAt(cell);
  if (uColor == 0) {
    vec4 photo = texture(uImage, metres / uImageExtent);
    return photo.a > 0.5 ? vec4(photo.rgb, 1.0) : vec4(0.0);
  }
  if (uColor == 4) {
    vec2 spot = floor((metres + uFlowOffset) / uFlowRes);
    if (any(lessThan(spot, vec2(0.0))) || any(greaterThanEqual(spot, uFlowSize))) return vec4(0.0);
    float speed = texelFetch(uFlow, ivec2(spot), 0).r;
    return speed < -90000.0 ? vec4(0.0) : vec4(texture(uRamp, vec2(clamp(speed / uFlowHigh, 0.0, 1.0), 0.5)).rgb, 1.0);
  }
  if (z < -90000.0) return vec4(0.0);
  if (uColor == 1) return vec4(texture(uRamp, vec2(clamp((z - uRange.x) / (uRange.y - uRange.x), 0.0, 1.0), 0.5)).rgb, 1.0);
  if (uColor == 2) {
    float first = at(uZ0, cell);
    if (first < -90000.0) return vec4(0.0);
    float d = z - first;
    if (abs(d) <= uLod) return vec4(0.93, 0.93, 0.93, 1.0);
    return vec4(texture(uDiff, vec2(clamp(0.5 + 0.5 * d / uSpan, 0.0, 1.0), 0.5)).rgb, 1.0);
  }
  return vec4(0.82, 0.82, 0.82, 1.0);
}
`;
const SURFACE_VS = `${COMMON}
in vec2 aCell;
uniform sampler2D uShapeA, uShapeB;
uniform mat4 uView;
uniform float uShapeMix, uRes, uBase, uExaggeration, uFlat;
uniform vec2 uSize, uExtent;
out vec2 vMetres;
out float vOk;
float shape(sampler2D map) { return texelFetch(map, ivec2(aCell), 0).r; }
void main() {
  float a = shape(uShapeA);
  float b = shape(uShapeB);
  float z = a < -90000.0 || b < -90000.0 ? a : mix(a, b, uShapeMix);
  vOk = uFlat > 0.5 || z > -90000.0 ? 1.0 : 0.0;
  if (uFlat > 0.5) z = uBase;
  vMetres = (aCell + 0.5) * uRes;
  vec3 p = vec3(vMetres.x - uExtent.x / 2.0, uExtent.y / 2.0 - vMetres.y, (max(z, uBase - 5000.0) - uBase) * uExaggeration);
  if (vOk < 0.5) p.z = 0.0;
  gl_Position = uView * vec4(p, 1.0);
}`;
const SURFACE_FS = `${COMMON}
in vec2 vMetres;
in float vOk;
uniform sampler2D uShapeA, uShapeB;
uniform float uShapeMix, uExaggeration, uShade, uGhost, uFlat;
${COLOUR}
out vec4 outColor;
float shapeAt(ivec2 cell) {
  float a = at(uShapeA, cell);
  float b = at(uShapeB, cell);
  return a < -90000.0 || b < -90000.0 ? a : mix(a, b, uShapeMix);
}
void main() {
  if (vOk < 0.999) discard;
  ivec2 cell = ivec2(floor(vMetres / uRes));
  float light = 1.0;
  if (uFlat < 0.5) {
    float c = shapeAt(cell);
    float e = shapeAt(cell + ivec2(1, 0)); float w = shapeAt(cell - ivec2(1, 0));
    float s = shapeAt(cell + ivec2(0, 1)); float n = shapeAt(cell - ivec2(0, 1));
    if (e < -90000.0) e = c; if (w < -90000.0) w = c; if (s < -90000.0) s = c; if (n < -90000.0) n = c;
    vec3 normal = normalize(vec3((w - e) * uExaggeration, (s - n) * uExaggeration, 2.0 * uRes));
    // Licht aus Nordwesten, 45 Grad hoch, wie bei Schummerungen üblich.
    light = clamp(dot(normal, vec3(-0.5, 0.5, 0.7071)), 0.0, 1.0);
  }
  if (uGhost > 0.5) { outColor = vec4(vec3(0.16, 0.42, 0.95) * (0.55 + 0.6 * light), 0.38); return; }
  vec4 colour = colourAt(vMetres);
  if (colour.a < 0.5) colour = vec4(0.45, 0.45, 0.45, 1.0);
  outColor = vec4(colour.rgb * mix(1.0, 0.35 + 0.85 * light, uShade), 1.0);
}`;
const SLICE_VS = `${COMMON}
in vec2 aCorner;
uniform mat4 uView;
uniform vec2 uExtent;
uniform float uHeight;
out vec2 vMetres;
void main() {
  vMetres = aCorner * uExtent;
  gl_Position = uView * vec4(vMetres.x - uExtent.x / 2.0, uExtent.y / 2.0 - vMetres.y, uHeight, 1.0);
}`;
const SLICE_FS = `${COMMON}
in vec2 vMetres;
uniform float uAlpha;
${COLOUR}
out vec4 outColor;
void main() {
  vec4 colour = colourAt(vMetres);
  if (colour.a < 0.5) discard;
  outColor = vec4(colour.rgb, uAlpha);
}`;
const WALL_VS = `${COMMON}
in vec2 aCorner;
uniform mat4 uView;
uniform vec3 uFrom, uAlong, uUp;
out vec2 vAt;
void main() {
  vAt = aCorner;
  gl_Position = uView * vec4(uFrom + uAlong * aCorner.x + uUp * aCorner.y, 1.0);
}`;
const WALL_FS = `${COMMON}
in vec2 vAt;
uniform sampler2D uWall;
out vec4 outColor;
void main() {
  vec4 colour = texture(uWall, vAt);
  if (colour.a < 0.5) discard;
  outColor = vec4(colour.rgb, 1.0);
}`;
const LINE_VS = `${COMMON}
in vec3 aPoint;
uniform mat4 uView;
void main() { gl_Position = uView * vec4(aPoint, 1.0); }`;
const LINE_FS = `${COMMON}
uniform vec4 uInk;
out vec4 outColor;
void main() { outColor = uInk; }`;

// ── Matrizen (spaltenweise) ─────────────────────────────────────────────────
export const multiply = (a, b) => {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c += 1)
    for (let r = 0; r < 4; r += 1) for (let k = 0; k < 4; k += 1) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => a.map((v) => v / (Math.hypot(...a) || 1));

/** Blick aus einer Umlaufbahn um `target`: Azimut (0 = von Süden), Neigung über dem Horizont, Abstand. */
export function orbitView({ azimuth, tilt, distance, target }, aspect, fov = 0.7) {
  const eye = [target[0] - Math.sin(azimuth) * Math.cos(tilt) * distance, target[1] - Math.cos(azimuth) * Math.cos(tilt) * distance, target[2] + Math.sin(tilt) * distance];
  const back = unit([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const right = unit(cross([0, 0, 1], back));
  const up = cross(back, right);
  const look = [right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0, -dot(right, eye), -dot(up, eye), -dot(back, eye), 1];
  const f = 1 / Math.tan(fov / 2);
  const [near, far] = [distance / 200, distance * 20];
  const lens = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
  return { matrix: multiply(lens, look), eye, right, up, back, f, aspect };
}
/** Strahl durch einen Bildpunkt (−1 … 1, y nach oben). */
export const rayOf = ({ eye, right, up, back, f, aspect }, nx, ny) => ({ eye, direction: unit([0, 1, 2].map((i) => (right[i] * nx * aspect) / f + (up[i] * ny) / f - back[i])) });

/** Erster Treffer eines Strahls auf der Oberfläche: Spalte und Zeile, oder null. */
export function hitSurface({ eye, direction }, { width, height, res }, heightOf, [low, high]) {
  const [w, h] = [width * res, height * res];
  // Abschnitt des Strahls im Quader um die Oberfläche.
  let [t0, t1] = [0, Infinity];
  for (const [origin, d, a, b] of [[eye[0], direction[0], -w / 2, w / 2], [eye[1], direction[1], -h / 2, h / 2], [eye[2], direction[2], low, high]]) {
    if (Math.abs(d) < 1e-12) {
      if (origin < a || origin > b) return null;
      continue;
    }
    const [p, q] = [(a - origin) / d, (b - origin) / d];
    t0 = Math.max(t0, Math.min(p, q));
    t1 = Math.min(t1, Math.max(p, q));
  }
  if (!(t1 > t0)) return null;
  const step = Math.max((t1 - t0) / 20_000, res * 0.5);
  for (let s = t0; s <= t1 + step; s += step) {
    const [x, y, z] = [eye[0] + direction[0] * s, eye[1] + direction[1] * s, eye[2] + direction[2] * s];
    const [col, row] = [Math.floor((x + w / 2) / res), Math.floor((h / 2 - y) / res)];
    if (col < 0 || row < 0 || col >= width || row >= height) continue;
    const ground = heightOf(col, row);
    if (ground === ground && z <= ground) return { col, row };
  }
  return null;
}

/** 2- und 98-%-Wert aus höchstens 200 000 Stichproben. */
export function percentRange(arrays, of = (value) => value) {
  const total = arrays.reduce((sum, list) => sum + list.length, 0);
  const step = Math.max(1, Math.floor(total / 200_000));
  const sample = [];
  arrays.forEach((list, k) => {
    for (let i = 0; i < list.length; i += step) {
      const value = of(list[i], i, k);
      if (value === value) sample.push(value);
    }
  });
  if (!sample.length) return [0, 1];
  sample.sort((a, b) => a - b);
  const [low, high] = [sample[Math.floor(0.02 * (sample.length - 1))], sample[Math.ceil(0.98 * (sample.length - 1))]];
  return high > low ? [low, high] : [low - 0.5, low + 0.5];
}
/** Grösste Änderung (98 %) gegen den ersten Zeitpunkt, für symmetrische Farben. */
export function changeSpan(frames) {
  const [low, high] = percentRange(frames.slice(1), (value, i) => value - frames[0][i]);
  return Math.max(Math.abs(low), Math.abs(high)) || 1;
}

/** Index des zeitlich nächsten Eintrags. */
export const nearestIndex = (epochs, time) => epochs.reduce((best, epoch, i) => (Math.abs(epoch.time - time) < Math.abs(epochs[best].time - time) ? i : best), 0);
/** Alle Zeitpunkte des Würfels (Werte und Bilder) mit den dort gültigen Scheiben. */
export function stepsOf(cube) {
  const times = new Map();
  for (const epoch of [...cube.epochs, ...(cube.images?.epochs ?? [])]) if (!times.has(epoch.label)) times.set(epoch.label, epoch);
  return [...times.values()]
    .sort((a, b) => a.time - b.time)
    .map(({ time, year, label }) => ({ time, year, label, z: nearestIndex(cube.epochs, time), image: cube.images ? nearestIndex(cube.images.epochs, time) : -1, shape: cube.relief ? nearestIndex(cube.relief.epochs, time) : -1 }));
}

/**
 * @param {HTMLCanvasElement} canvas WebGL-Fläche
 * @param {HTMLCanvasElement} overlay 2D-Fläche für die Beschriftung
 * @param {object} cube aus cubeRun.js
 */
export function createCubeScene(canvas, overlay, cube) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: true });
  if (!gl) return null;
  const { frame, frames, flow } = cube;
  const speedHigh = flow ? flowHigh(flow) : 1;
  /** Lage des groben Gitters der Fliessgeschwindigkeit gegenüber den Zeitscheiben (m). */
  const flowOffset = flow ? [frame.originX - flow.grid.originX, flow.grid.originY - frame.originY] : [0, 0];
  const extent = [frame.width * frame.res, frame.height * frame.res];
  const steps = stepsOf(cube);
  const range = percentRange(frames);
  const span = changeSpan(frames);
  const shapes = cube.relief?.frames ?? null;
  const shapeRange = shapes ? percentRange(shapes) : [0, 0];
  let [base, top] = [Infinity, -Infinity];
  for (const values of shapes ?? [])
    for (const value of values) {
      if (value < base) base = value;
      if (value > top) top = value;
    }
  if (!shapes) [base, top] = [0, 0];
  const size = Math.max(...extent);
  const timeHeight = 0.75 * size;
  const [firstTime, lastTime] = [steps[0].time, steps.at(-1).time];
  const heightOfTime = (time) => ((time - firstTime) / Math.max(1, lastTime - firstTime)) * timeHeight;

  const options = { mode: 'surface', color: cube.images ? 'image' : cube.z.kind === 'height' ? 'change' : 'value', step: steps.length - 1, mix: 0, exaggeration: 1, ghost: false, arrows: Boolean(flow), alpha: 0.85, walls: true, selected: null, inkText: '#e8ecf2' };
  const home = () => ({ azimuth: 0.45, tilt: 0.6, distance: size * (options.mode === 'cube' ? 1.45 : 1) * Math.max(1.35, 1.7 / ((canvas.clientWidth || 1) / (canvas.clientHeight || 1))), target: [0, 0, options.mode === 'cube' ? timeHeight / 2 : ((shapeRange[0] + shapeRange[1]) / 2 - base) * options.exaggeration] });
  let camera = home();
  let view = null;
  let queued = 0;
  let dead = false;

  // ── Programme ──
  function program(vs, fs) {
    const id = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(id, shader);
    }
    gl.linkProgram(id);
    if (!gl.getProgramParameter(id, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(id));
    const places = new Map();
    return { id, at: (name) => (places.has(name) ? places.get(name) : (places.set(name, gl.getUniformLocation(id, name)), places.get(name))) };
  }
  const surface = program(SURFACE_VS, SURFACE_FS);
  const slice = program(SLICE_VS, SLICE_FS);
  const wall = program(WALL_VS, WALL_FS);
  const line = program(LINE_VS, LINE_FS);

  // ── Texturen, erst beim ersten Gebrauch ──
  const textures = new Map();
  function texture(key, fill, { linear = false, mipmap = false } = {}) {
    let id = textures.get(key);
    if (id) return id;
    id = gl.createTexture();
    // Eigene Einheit: sonst ersetzt die neue Textur jene, die der laufende Aufruf schon gebunden hat.
    gl.activeTexture(gl.TEXTURE0 + SPARE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, id);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    fill();
    if (mipmap) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmap ? gl.LINEAR_MIPMAP_LINEAR : linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    textures.set(key, id);
    return id;
  }
  const valueTexture = (list, name, k) =>
    texture(`${name}${k}`, () => {
      const values = Float32Array.from(list[k], (value) => (value === value ? value : NONE));
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, frame.width, frame.height, 0, gl.RED, gl.FLOAT, values);
    });
  const zTexture = (k) => valueTexture(frames, 'z', k);
  // z = Höhe: Form und Werte sind dieselben Scheiben.
  const shapeTexture = (k) => (shapes === frames ? zTexture(k) : shapes ? valueTexture(shapes, 'shape', k) : zTexture(0));
  const imageTexture = (k) =>
    k < 0
      ? texture('noimage', () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)))
      : texture(`image${k}`, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cube.images.grid.width, cube.images.grid.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(cube.images.frames[k].buffer)), { linear: true, mipmap: true });
  const flowTexture = (time) => {
    const k = flow ? flowAt(flow, time) : -1;
    return k < 0 ? imageTexture(-1) : texture(`flow${k}`, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, flow.grid.width, flow.grid.height, 0, gl.RED, gl.FLOAT, Float32Array.from(flow.pairs[k].speed, (value) => (value === value ? value : NONE))));
  };
  const valueRamp = cube.z.kind === 'height' ? 'height' : cube.z.id === 'brightness' ? 'gray' : 'rdylgn';
  const rampTexture = (ramp) =>
    texture(`ramp${ramp}`, () => {
      const bytes = new Uint8Array(256 * 4);
      for (let i = 0; i < 256; i += 1) bytes.set([...rampRgb(ramp, i / 255), 255], i * 4);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    }, { linear: true });

  // ── Netz und Ecken ──
  const array = (data, items, target = gl.ARRAY_BUFFER) => {
    const id = gl.createBuffer();
    gl.bindBuffer(target, id);
    gl.bufferData(target, data, gl.STATIC_DRAW);
    return { id, items };
  };
  const [mx, my] = [Math.min(MESH_SIDE, frame.width), Math.min(MESH_SIDE, frame.height)];
  const cells = new Float32Array(mx * my * 2);
  for (let r = 0; r < my; r += 1)
    for (let c = 0; c < mx; c += 1) {
      cells[(r * mx + c) * 2] = Math.round((c * (frame.width - 1)) / Math.max(1, mx - 1));
      cells[(r * mx + c) * 2 + 1] = Math.round((r * (frame.height - 1)) / Math.max(1, my - 1));
    }
  const triangles = new Uint32Array((mx - 1) * (my - 1) * 6);
  for (let r = 0, o = 0; r < my - 1; r += 1)
    for (let c = 0; c < mx - 1; c += 1, o += 6) {
      const i = r * mx + c;
      triangles.set([i, i + mx, i + 1, i + 1, i + mx, i + mx + 1], o);
    }
  const mesh = array(cells, 2);
  gl.bindVertexArray(null);
  const faces = array(triangles, 1, gl.ELEMENT_ARRAY_BUFFER);
  const quad = array(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), 2);
  const loose = { id: gl.createBuffer(), items: 3 };

  function bind(own, buffer, name) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer.id);
    const place = gl.getAttribLocation(own.id, name);
    gl.enableVertexAttribArray(place);
    gl.vertexAttribPointer(place, buffer.items, gl.FLOAT, false, 0, 0);
  }
  function sampler(own, unitNo, name, id) {
    gl.activeTexture(gl.TEXTURE0 + unitNo);
    gl.bindTexture(gl.TEXTURE_2D, id);
    gl.uniform1i(own.at(name), unitNo);
  }
  const colorOf = () => (options.color === 'image' && !cube.images ? 'relief' : options.color);
  function colours(own, step, next, mix) {
    sampler(own, 0, 'uZA', zTexture(step.z));
    sampler(own, 1, 'uZB', zTexture(next.z));
    sampler(own, 2, 'uZ0', zTexture(0));
    sampler(own, 3, 'uImage', imageTexture(colorOf() === 'image' ? (mix > 0.5 ? next : step).image : -1));
    sampler(own, 4, 'uRamp', rampTexture(colorOf() === 'flow' ? 'viridis' : valueRamp));
    sampler(own, 8, 'uFlow', flowTexture((mix > 0.5 ? next : step).time));
    gl.uniform2f(own.at('uFlowOffset'), ...flowOffset);
    gl.uniform2f(own.at('uFlowSize'), flow?.grid.width ?? 0, flow?.grid.height ?? 0);
    gl.uniform1f(own.at('uFlowRes'), flow?.grid.res ?? 1);
    gl.uniform1f(own.at('uFlowHigh'), speedHigh);
    sampler(own, 5, 'uDiff', rampTexture('rdbu'));
    gl.uniform1i(own.at('uColor'), COLOR_MODES[colorOf()]);
    gl.uniform1f(own.at('uMix'), mix);
    gl.uniform1f(own.at('uLod'), cube.total.lod);
    gl.uniform1f(own.at('uRes'), frame.res);
    gl.uniform2f(own.at('uRange'), ...range);
    gl.uniform2f(own.at('uSize'), frame.width, frame.height);
    gl.uniform2f(own.at('uExtent'), ...extent);
    const photo = cube.images?.grid;
    gl.uniform2f(own.at('uImageExtent'), ...(photo ? [photo.width * photo.res, photo.height * photo.res] : extent));
    gl.uniform1f(own.at('uSpan'), span);
  }

  function drawSurface(step, next, mix, ghost) {
    gl.useProgram(surface.id);
    gl.uniformMatrix4fv(surface.at('uView'), false, new Float32Array(view.matrix));
    colours(surface, step, next, mix);
    sampler(surface, 6, 'uShapeA', shapeTexture(ghost ? 0 : Math.max(0, step.shape)));
    sampler(surface, 7, 'uShapeB', shapeTexture(ghost ? 0 : Math.max(0, next.shape)));
    gl.uniform1f(surface.at('uShapeMix'), ghost ? 0 : mix);
    gl.uniform1f(surface.at('uBase'), base);
    gl.uniform1f(surface.at('uExaggeration'), options.exaggeration);
    gl.uniform1f(surface.at('uFlat'), shapes ? 0 : 1);
    gl.uniform1f(surface.at('uShade'), colorOf() === 'image' ? 0.25 : 1);
    gl.uniform1f(surface.at('uGhost'), ghost ? 1 : 0);
    bind(surface, mesh, 'aCell');
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, faces.id);
    gl.drawElements(gl.TRIANGLES, triangles.length, gl.UNSIGNED_INT, 0);
  }

  /** Farbe eines Werts wie im Shader, für die Schnitte. */
  function paint(value, first, out, o) {
    const mode = colorOf();
    if (value !== value || (mode === 'change' && first !== first)) return;
    const d = value - first;
    const rgb = mode === 'change' ? (Math.abs(d) <= cube.total.lod ? [237, 237, 237] : rampRgb('rdbu', 0.5 + (0.5 * d) / span)) : rampRgb(valueRamp, (value - range[0]) / (range[1] - range[0]));
    out[o] = rgb[0];
    out[o + 1] = rgb[1];
    out[o + 2] = rgb[2];
    out[o + 3] = 255;
  }
  /** Farbe der Fliessgeschwindigkeit an einer Zelle der Zeitscheiben, für die Schnitte. */
  function paintFlow(pair, col, row, out, o) {
    const [c, r] = [Math.floor(((col + 0.5) * frame.res + flowOffset[0]) / flow.grid.res), Math.floor(((row + 0.5) * frame.res + flowOffset[1]) / flow.grid.res)];
    const value = c < 0 || r < 0 || c >= flow.grid.width || r >= flow.grid.height ? Number.NaN : flow.pairs[pair].speed[r * flow.grid.width + c];
    if (value === value) out.set([...rampRgb('viridis', Math.min(1, value / speedHigh)), 255], o);
  }
  const wallTextures = new Map();
  /** Schnitt Ort gegen Zeit; zwischen zwei Zeitpunkten gilt der nähere (nicht interpoliert). */
  function wallTexture(axis, at, upto) {
    const key = [axis, at, colorOf(), upto].join('|');
    const known = wallTextures.get(axis);
    if (known?.key === key) return known.id;
    const count = axis === 'x' ? frame.width : frame.height;
    const bytes = new Uint8Array(count * SECTION_ROWS * 4);
    const mode = colorOf();
    for (let r = 0; r < SECTION_ROWS; r += 1) {
      const time = firstTime + (r / (SECTION_ROWS - 1)) * (lastTime - firstTime);
      if (time > upto) continue;
      const z = nearestIndex(cube.epochs, time);
      const picture = mode === 'image' ? nearestIndex(cube.images.epochs, time) : -1;
      for (let i = 0; i < count; i += 1) {
        const [col, row] = axis === 'x' ? [i, at] : [at, i];
        const o = (r * count + i) * 4;
        if (picture >= 0) {
          const { grid, frames: photos } = cube.images;
          const [px, py] = [Math.floor(((col + 0.5) * frame.res) / grid.res), Math.floor(((row + 0.5) * frame.res) / grid.res)];
          if (px < grid.width && py < grid.height) bytes.set(photos[picture].subarray((py * grid.width + px) * 4, (py * grid.width + px) * 4 + 4), o);
        } else if (mode === 'flow') paintFlow(flowAt(flow, time), col, row, bytes, o);
        else paint(frames[z][row * frame.width + col], frames[0][row * frame.width + col], bytes, o);
      }
    }
    if (known) gl.deleteTexture(known.id);
    textures.delete(`wall${axis}`);
    const id = texture(`wall${axis}`, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, count, SECTION_ROWS, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes));
    wallTextures.set(axis, { key, id });
    return id;
  }
  function drawWall(axis, at, upto) {
    gl.useProgram(wall.id);
    gl.uniformMatrix4fv(wall.at('uView'), false, new Float32Array(view.matrix));
    sampler(wall, 0, 'uWall', wallTexture(axis, at, upto));
    const [w, h] = extent;
    const offset = (at + 0.5) * frame.res;
    gl.uniform3f(wall.at('uFrom'), ...(axis === 'x' ? [-w / 2, h / 2 - offset, 0] : [offset - w / 2, h / 2, 0]));
    gl.uniform3f(wall.at('uAlong'), ...(axis === 'x' ? [w, 0, 0] : [0, -h, 0]));
    gl.uniform3f(wall.at('uUp'), 0, 0, timeHeight);
    bind(wall, quad, 'aCorner');
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  function drawLines(points, rgba, kind = gl.LINES) {
    gl.useProgram(line.id);
    gl.uniformMatrix4fv(line.at('uView'), false, new Float32Array(view.matrix));
    gl.uniform4f(line.at('uInk'), ...rgba);
    gl.bindBuffer(gl.ARRAY_BUFFER, loose.id);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points.flat()), gl.DYNAMIC_DRAW);
    bind(line, loose, 'aPoint');
    gl.drawArrays(kind, 0, points.length);
  }
  const arrowSets = new Map();
  /** Bewegungspfeile als Dreiecke knapp über der Oberfläche bzw. der gewählten Scheibe. */
  function drawArrows(step) {
    const k = flowAt(flow, step.time);
    const stride = Math.max(1, Math.ceil(Math.max(flow.grid.width, flow.grid.height) / 45));
    if (!arrowSets.has(k)) arrowSets.set(k, flowArrows({ grid: flow.grid, ...flow.pairs[k], high: speedHigh }, { stride }));
    const shape = options.mode === 'surface' && shapes ? shapes[Math.max(0, step.shape)] : null;
    const plane = options.mode === 'cube' ? heightOfTime(step.time) : 0;
    const place = ([x, y], lift) => {
      const [px, py] = [x - frame.originX, frame.originY - y];
      let z = plane;
      if (shape) {
        const [c, r] = [Math.min(frame.width - 1, Math.max(0, Math.floor(px / frame.res))), Math.min(frame.height - 1, Math.max(0, Math.floor(py / frame.res)))];
        const ground = shape[r * frame.width + c];
        z = ground === ground ? (ground - base) * options.exaggeration : null;
      }
      return z === null ? null : [px - extent[0] / 2, extent[1] / 2 - py, z + lift * size];
    };
    // Dunkler Rand, darüber der helle Pfeil: auf jedem Untergrund lesbar.
    for (const [wide, lift, ink] of [[0.075, 0.004, [0.05, 0.07, 0.12, 1]], [0.04, 0.006, [1, 1, 1, 1]]]) {
      const points = [];
      const grow = wide > 0.05 ? 0.12 : 0;
      for (const { from, to, left, right } of arrowSets.get(k)) {
        const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
        const length = Math.hypot(dx, dy) || 1;
        const w = (wide * stride * flow.grid.res) / length;
        const side = [-dy * w, dx * w];
        const neck = [from[0] + dx * 0.7, from[1] + dy * 0.7];
        const out = (p) => [p[0] + (p[0] - neck[0]) * grow, p[1] + (p[1] - neck[1]) * grow];
        const corners = [[from[0] - side[0], from[1] - side[1]], [from[0] + side[0], from[1] + side[1]], [neck[0] - side[0], neck[1] - side[1]], [neck[0] + side[0], neck[1] + side[1]], out(to), out(left), out(right)].map((p) => place(p, lift));
        if (corners.some((corner) => !corner)) continue;
        const [a, b, c, d, tip, l, r] = corners;
        points.push(a, b, c, c, b, d, tip, l, r);
      }
      if (points.length) drawLines(points, ink, gl.TRIANGLES);
    }
  }
  const ringLines = (z) => {
    const [w, h] = [extent[0] / 2, extent[1] / 2];
    const corners = [[-w, -h, z], [w, -h, z], [w, h, z], [-w, h, z]];
    return corners.flatMap((corner, i) => [corner, corners[(i + 1) % 4]]);
  };

  /** Lage im Raum einer Zelle der Zeitscheiben. */
  function placeOf({ col, row }) {
    const [x, y] = [(col + 0.5) * frame.res - extent[0] / 2, extent[1] / 2 - (row + 0.5) * frame.res];
    if (options.mode === 'cube') return [x, y, heightOfTime(steps[options.step].time)];
    const z = shapes ? shapes[Math.max(0, steps[options.step].shape)][row * frame.width + col] : base;
    return [x, y, ((z === z ? z : base) - base) * options.exaggeration];
  }
  function project([x, y, z]) {
    const m = view.matrix;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (w <= 0) return null;
    return [((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) * 0.5 * overlay.width, (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * 0.5 * overlay.height];
  }

  function label() {
    const pen = overlay.getContext('2d');
    const k = overlay.width / Math.max(1, overlay.clientWidth || overlay.width);
    pen.clearRect(0, 0, overlay.width, overlay.height);
    pen.font = `${12 * k}px "Segoe UI", sans-serif`;
    pen.textBaseline = 'middle';
    const write = (text, at, { align = 'left', dx = 0, dy = 0, strong = false } = {}) => {
      if (!at) return;
      pen.textAlign = align;
      pen.lineWidth = 3 * k;
      pen.strokeStyle = 'rgba(10, 14, 20, 0.85)';
      pen.fillStyle = strong ? '#ffffff' : options.inkText;
      pen.strokeText(text, at[0] + dx * k, at[1] + dy * k);
      pen.fillText(text, at[0] + dx * k, at[1] + dy * k);
    };
    const [w, h] = [extent[0] / 2, extent[1] / 2];
    if (options.mode === 'cube') {
      // Senkrechte Kante, die im Bild am weitesten links steht, trägt die Zeitachse.
      const corner = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => ({ x, y, at: project([x, y, 0]) })).filter((entry) => entry.at).sort((a, b) => a.at[0] - b.at[0])[0];
      if (corner) {
        let last = Infinity;
        steps.forEach((step, i) => {
          const at = project([corner.x, corner.y, heightOfTime(step.time)]);
          if (!at || Math.abs(at[1] - last) < 13 * k) return;
          last = at[1];
          write(step.label, at, { align: 'right', dx: -8, strong: i === options.step });
        });
      }
    }
    const floor = 0;
    for (const [text, x, y] of [['N', 0, h * 1.06], ['E', w * 1.06, 0], ['S', 0, -h * 1.06], ['W', -w * 1.06, 0]]) write(text, project([x, y, floor]), { align: 'center' });
    write(`${formatNumber(Math.round(extent[0]))} m`, project([0, -h, floor]), { align: 'center', dy: 30 });
    if (options.selected) {
      const at = project(placeOf(options.selected));
      if (at) {
        pen.beginPath();
        pen.arc(at[0], at[1], 6 * k, 0, 7);
        pen.lineWidth = 4 * k;
        pen.strokeStyle = '#0b0f16';
        pen.stroke();
        pen.lineWidth = 2 * k;
        pen.strokeStyle = '#ffffff';
        pen.stroke();
      }
    }
    // Datum gross oben links: gehört auch ins Video.
    const step = steps[options.step];
    const next = steps[Math.min(steps.length - 1, options.step + 1)];
    pen.font = `600 ${22 * k}px "Segoe UI", sans-serif`;
    write(options.mix > 0 ? new Date(step.time + options.mix * (next.time - step.time)).toISOString().slice(0, 7) : step.label, [16 * k, 24 * k], { strong: true });
    if (options.mix > 0) {
      pen.font = `${12 * k}px "Segoe UI", sans-serif`;
      write(options.betweenText ?? '', [16 * k, 46 * k]);
    }
  }

  function render() {
    queued = 0;
    if (dead) return;
    const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
    const [w, h] = [Math.max(1, Math.round(canvas.clientWidth * ratio)), Math.max(1, Math.round(canvas.clientHeight * ratio))];
    for (const one of [canvas, overlay])
      if (one.width !== w || one.height !== h) {
        one.width = w;
        one.height = h;
      }
    view = orbitView(camera, w / h);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.09, 0.11, 0.14, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    const step = steps[options.step];
    const next = steps[Math.min(steps.length - 1, options.step + 1)];
    if (options.mode === 'surface') {
      drawSurface(step, next, options.mix, false);
      if (flow && options.arrows) drawArrows(options.mix > 0.5 ? next : step);
      if (options.ghost && shapes) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        drawSurface(step, next, 0, true);
        gl.depthMask(true);
      }
    } else {
      drawLines([...ringLines(0), ...ringLines(timeHeight), ...ringLines(0).filter((_, i) => i % 2 === 0).flatMap(([x, y]) => [[x, y, 0], [x, y, timeHeight]])], [0.45, 0.52, 0.62, 1]);
      if (options.walls && options.selected) {
        drawWall('x', options.selected.row, step.time);
        drawWall('y', options.selected.col, step.time);
      }
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const shown = steps.map((entry, i) => ({ entry, i })).filter(({ i }) => i <= options.step);
      // Von hinten nach vorne: von oben gesehen die unterste zuerst.
      if (view.eye[2] < timeHeight / 2) shown.reverse();
      gl.useProgram(slice.id);
      gl.uniformMatrix4fv(slice.at('uView'), false, new Float32Array(view.matrix));
      bind(slice, quad, 'aCorner');
      gl.depthMask(false);
      for (const { entry, i } of shown) {
        colours(slice, entry, entry, 0);
        gl.uniform1f(slice.at('uHeight'), heightOfTime(entry.time));
        gl.uniform1f(slice.at('uAlpha'), i === options.step ? 1 : options.alpha);
        if (i === options.step) gl.depthMask(true);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.depthMask(false);
      }
      gl.depthMask(true);
      drawLines(ringLines(heightOfTime(step.time)), [0.65, 0.85, 1, 1]);
      if (flow && options.arrows) drawArrows(step);
    }
    label();
  }
  const request = () => {
    if (!queued && !dead) queued = requestAnimationFrame(render);
  };

  /** Zelle der Zeitscheiben unter einem Bildpunkt (CSS-Pixel), oder null. */
  function pick(px, py) {
    if (!view) return null;
    const ray = rayOf(view, (px / canvas.clientWidth) * 2 - 1, 1 - (py / canvas.clientHeight) * 2);
    if (options.mode === 'cube' || !shapes) {
      const plane = options.mode === 'cube' ? heightOfTime(steps[options.step].time) : 0;
      const s = (plane - ray.eye[2]) / ray.direction[2];
      if (!(s > 0)) return null;
      const [col, row] = [Math.floor((ray.eye[0] + ray.direction[0] * s + extent[0] / 2) / frame.res), Math.floor((extent[1] / 2 - ray.eye[1] - ray.direction[1] * s) / frame.res)];
      return col >= 0 && row >= 0 && col < frame.width && row < frame.height ? { col, row } : null;
    }
    const values = shapes[Math.max(0, steps[options.step].shape)];
    return hitSurface(ray, frame, (col, row) => (values[row * frame.width + col] - base) * options.exaggeration, [0, (top - base) * options.exaggeration + 1]);
  }

  // ── Bedienung: links drehen, rechts oder Umschalt schieben, Rad zoomen, Klick wählt ──
  let drag = null;
  const listeners = [];
  const on = (target, type, run, how) => {
    target.addEventListener(type, run, how);
    listeners.push(() => target.removeEventListener(type, run, how));
  };
  let onSelect = null;
  on(overlay, 'contextmenu', (event) => event.preventDefault());
  on(overlay, 'pointerdown', (event) => {
    drag = { x: event.clientX, y: event.clientY, moved: 0, pan: event.button === 2 || event.shiftKey };
    overlay.setPointerCapture?.(event.pointerId);
  });
  on(overlay, 'pointermove', (event) => {
    if (!drag) return;
    const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
    drag.moved += Math.abs(dx) + Math.abs(dy);
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.pan) {
      const scale = (2 * camera.distance * Math.tan(0.35)) / Math.max(1, canvas.clientHeight);
      const target = camera.target.map((value, i) => value - view.right[i] * dx * scale + view.up[i] * dy * scale);
      camera = { ...camera, target };
    } else camera = { ...camera, azimuth: camera.azimuth + dx * 0.006, tilt: Math.min(1.55, Math.max(-0.3, camera.tilt + dy * 0.006)) };
    request();
  });
  on(overlay, 'pointerup', (event) => {
    const own = drag;
    drag = null;
    if (!own || own.moved > 5 || own.pan) return;
    const box = overlay.getBoundingClientRect();
    const cell = pick(event.clientX - box.left, event.clientY - box.top);
    if (cell) onSelect?.(cell);
  });
  on(overlay, 'pointercancel', () => (drag = null));
  on(overlay, 'wheel', (event) => {
    event.preventDefault();
    camera = { ...camera, distance: Math.min(size * 8, Math.max(size / 60, camera.distance * Math.exp(event.deltaY * 0.0012))) };
    request();
  }, { passive: false });
  const watcher = globalThis.ResizeObserver ? new ResizeObserver(request) : null;
  watcher?.observe(canvas);
  on(canvas, 'webglcontextlost', (event) => {
    event.preventDefault();
    dead = true;
  });
  request();

  return {
    steps,
    range,
    span,
    valueRamp,
    speedHigh,
    hasShape: Boolean(shapes),
    set(patch) {
      const mode = options.mode;
      Object.assign(options, patch);
      if (options.mode !== mode) camera = home();
      request();
    },
    onSelect: (listener) => (onSelect = listener),
    home() {
      camera = home();
      request();
    },
    render,
    get camera() {
      return camera;
    },
    pick,
    destroy() {
      dead = true;
      cancelAnimationFrame(queued);
      watcher?.disconnect();
      for (const off of listeners) off();
      for (const id of textures.values()) gl.deleteTexture(id);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
