import { DRY, GRAVITY, INSIDE } from './shallowWater.js';

/**
 * @file Derselbe Rechenkern wie shallowWater.js auf der Grafikkarte (WebGL 2):
 * ein Zeichendurchgang je Zeitschritt, Zustand in Gleitkomma-Texturen
 * (einfache Genauigkeit). Die Formeln müssen mit shallowWater.js übereinstimmen
 * (dort stehen die Quellen).
 * @module simulation/shallowWaterGpu
 */

/** Kantenlänge eines Blocks beim Suchen der grössten Geschwindigkeit. */
const POOL = 8;
/** Zeilen je Streifen beim Lesen und Schreiben der Texturen. */
const STRIP = 256;
const NO_HEIGHT = -1e30;

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const STEP = (voellmy) => `#version 300 es
${voellmy ? '#define VOELLMY' : ''}
precision highp float;
precision highp sampler2D;
uniform sampler2D ground, state, stats, loss;
uniform float dt, k, inflow, rain, infiltration, time, friction, wetFrom;
#ifdef VOELLMY
uniform vec2 voellmy;
float ownG;
#endif
layout(location = 0) out vec4 outState;
layout(location = 1) out vec4 outStats;
layout(location = 2) out vec4 outLoss;
const float G0 = ${GRAVITY.toFixed(2)};
const float DRY = ${DRY.toExponential()};

// Beitrag einer Kante für die eigene Zelle (L), Normale nach aussen: (dh, dn, dt, Abfluss über den Rand).
vec4 edge(ivec2 at, ivec2 step, float hL, vec2 q, float zL) {
  vec4 gr = texelFetch(ground, at + step, 0);
  float uL = hL > DRY ? q.x / hL : 0.0;
  float vL = hL > DRY ? q.y / hL : 0.0;
  float hR, uR, vR, zR = gr.x;
  bool open = gr.y != 1.0;
#ifdef VOELLMY
  float G = 0.5 * (ownG + gr.w);
  float rest = 0.5 * G * hL * hL;
#else
  const float G = G0;
  const float rest = 0.0;
#endif
  if (open) {
    if (hL <= 0.0) return vec4(0.0);
    if (zR <= ${NO_HEIGHT.toExponential()}) zR = zL;
    hR = min(hL, hL + zL - zR);
    if (gr.y == 2.0 || uL < 0.0 || hR <= 0.0) return vec4(0.0, rest - 0.5 * G * hL * hL, 0.0, 0.0);
    uR = uL;
    vR = vL;
  } else {
    vec4 s = texelFetch(state, at + step, 0);
    hR = s.x + gr.z * inflow + rain;
    if (hL <= 0.0 && hR <= 0.0) return vec4(0.0);
    vec2 other = step.x != 0 ? vec2(s.y * float(step.x), s.z) : vec2(s.z * float(step.y), s.y);
    uR = hR > DRY ? other.x / hR : 0.0;
    vR = hR > DRY ? other.y / hR : 0.0;
  }
  float wL = zL + hL;
  float wR = zR + hR;
  float zE = min(max(zL, zR), min(wL, wR));
  float a = min(wL - zE, hL);
  float b = min(wR - zE, hR);
  float fm = 0.0;
  float fn = 0.0;
  if (a > 0.0 || b > 0.0) {
    float cL = sqrt(G * a);
    float cR = sqrt(G * b);
    float sL, sR;
    if (a <= 0.0) {
      sL = uR - 2.0 * cR;
      sR = uR + cR;
    } else if (b <= 0.0) {
      sL = uL - cL;
      sR = uL + 2.0 * cL;
    } else {
      float us = 0.5 * (uL + uR) + cL - cR;
      float cs = abs(0.5 * (cL + cR) + 0.25 * (uL - uR));
      sL = min(uL - cL, us - cs);
      sR = max(uR + cR, us + cs);
    }
    float mL = a * uL;
    float mR = b * uR;
    float pL = mL * uL + 0.5 * G * a * a;
    float pR = mR * uR + 0.5 * G * b * b;
    if (sL >= 0.0) {
      fm = mL;
      fn = pL;
    } else if (sR <= 0.0) {
      fm = mR;
      fn = pR;
    } else {
      float w = 1.0 / (sR - sL);
      fm = (sR * mL - sL * mR + sL * sR * (b - a)) * w;
      fn = (sR * pL - sL * pR + sL * sR * (mR - mL)) * w;
    }
  }
  float ft = fm >= 0.0 ? fm * vL : fm * vR;
  float drop = zL - zR;
  float fall = wL - wR;
  float pull = 0.0;
  if (drop * fall > 0.0) {
    float m = min(hL, hR);
    pull = sign(drop) * 0.25 * G * min(abs(drop), m) * min(abs(fall), m);
  }
  return vec4(-fm, -(fn + 0.5 * G * (hL + a) * (zE - zL) - pull - rest), -ft, open ? fm : 0.0);
}

void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 gr = texelFetch(ground, at, 0);
  outLoss = vec4(0.0);
  if (gr.y != 1.0) {
    outState = vec4(0.0);
    outStats = vec4(0.0, 0.0, 0.0, -1.0);
    return;
  }
  vec4 s = texelFetch(state, at, 0);
  float h = s.x + gr.z * inflow + rain;
#ifdef VOELLMY
  ownG = gr.w;
#endif
  vec4 e = edge(at, ivec2(1, 0), h, s.yz, gr.x);
  vec4 w = edge(at, ivec2(-1, 0), h, vec2(-s.y, s.z), gr.x);
  vec4 d = edge(at, ivec2(0, 1), h, s.zy, gr.x);
  vec4 u = edge(at, ivec2(0, -1), h, vec2(-s.z, s.y), gr.x);
  h = max(0.0, h + k * (e.x + w.x + d.x + u.x));
  vec2 q = s.yz + k * vec2(e.y - w.y + d.z + u.z, d.y - u.y + e.z + w.z);
  float lost = min(h, infiltration);
  h -= lost;
  if (h <= DRY) q = vec2(0.0);
  float flow = length(q);
  float slope = 1.0;
#ifdef VOELLMY
  if (flow > 0.0) {
    float steep = gr.w / G0;
    float left = flow - dt * voellmy.x * gr.w * h;
    float f = left > 0.0 ? 2.0 * left / (flow * (1.0 + sqrt(1.0 + 4.0 * dt * G0 * left / (voellmy.y * steep * h * h)))) : 0.0;
    slope = 1.0 / sqrt(steep);
    q *= f;
    flow *= f;
  }
#else
  if (flow > 0.0) {
    float f = 2.0 / (1.0 + sqrt(1.0 + 4.0 * dt * friction * flow / pow(h, 7.0 / 3.0)));
    q *= f;
    flow *= f;
  }
#endif
  outState = vec4(h, q, s.w + k * (e.w + w.w + d.w + u.w));
  outLoss = vec4(texelFetch(loss, at, 0).x + lost, 0.0, 0.0, 0.0);
  vec4 m = texelFetch(stats, at, 0);
  if (h > DRY && h >= wetFrom) m = vec4(max(m.xyz, vec3(h, slope * flow / h, flow)), m.w < 0.0 ? time : m.w);
  outStats = m;
}`;

const REDUCE = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D source;
uniform bool first;
out vec4 result;
void main() {
  ivec2 size = textureSize(source, 0);
  ivec2 from = ivec2(gl_FragCoord.xy) * ${POOL};
  float top = 0.0;
  for (int y = 0; y < ${POOL}; y += 1)
    for (int x = 0; x < ${POOL}; x += 1) {
      ivec2 at = from + ivec2(x, y);
      if (at.x >= size.x || at.y >= size.y) continue;
      vec4 s = texelFetch(source, at, 0);
      float v = s.x;
      if (first) v = s.x > ${DRY.toExponential()} ? max(abs(s.y), abs(s.z)) / s.x + sqrt(${GRAVITY.toFixed(2)} * s.x) : (s.x >= 0.0 ? 0.0 : 1.0e38);
      if (!(v <= 1.0e37)) v = 1.0e38;
      top = max(top, v);
    }
  result = vec4(top, 0.0, 0.0, 0.0);
}`;

/** Name der Grafikkarte, soweit der Browser ihn nennt. */
function rendererName(gl) {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
}

/**
 * Löser auf der Grafikkarte, mit denselben Methoden wie `createCpuSolver`;
 * null, wenn es keine brauchbare gibt (kein WebGL 2, zu gross, nur Software).
 * @param {import('./shallowWater.js').FloodModel} model
 * @param {{software?: boolean}} [options] `software`: auch eine nachgebildete Grafikkarte nehmen
 */
export function createGpuSolver({ width, height, res, z, kind, source, manning = 0, wetFrom = 0.01, voellmy = null, gravity = null }, { software = false } = {}) {
  if (typeof OffscreenCanvas === 'undefined') return null;
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2', { powerPreference: 'high-performance', antialias: false, depth: false });
  if (!gl) return null;
  const drop = () => {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return null;
  };
  const name = rendererName(gl);
  if (!gl.getExtension('EXT_color_buffer_float') || Math.max(width, height) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return drop();
  if (!software && /swiftshader|llvmpipe|software|basic render/i.test(name)) return drop();

  const program = (fragment) => {
    const out = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(out, shader);
    }
    gl.linkProgram(out);
    if (!gl.getProgramParameter(out, gl.LINK_STATUS)) throw new Error(`WebGL: ${gl.getProgramInfoLog(out) || gl.getShaderInfoLog(gl.getAttachedShaders(out)[1])}`);
    const places = new Map();
    return { use: () => gl.useProgram(out), at: (id) => places.get(id) ?? places.set(id, gl.getUniformLocation(out, id)).get(id) };
  };
  const texture = (w, h, format) => {
    const out = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, out);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.NEAREST);
    return out;
  };
  const target = (textures) => {
    const out = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, out);
    textures.forEach((entry, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, entry, 0));
    gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    return out;
  };

  // Höhen relativ zum tiefsten Punkt: so bleiben auch auf 3000 m ü. M. Zehntelmillimeter übrig.
  let base = Infinity;
  for (let i = 0; i < z.length; i += 1) if (kind[i] === INSIDE && z[i] < base) base = z[i];
  const ground = texture(width, height, gl.RGBA32F);
  const rows = new Float32Array(width * Math.min(STRIP, height) * 4);
  for (let row = 0; row < height; row += STRIP) {
    const count = Math.min(STRIP, height - row);
    for (let i = 0; i < width * count; i += 1) {
      const cell = row * width + i;
      rows[i * 4] = Number.isFinite(z[cell]) ? z[cell] - base : NO_HEIGHT;
      rows[i * 4 + 1] = kind[cell];
      rows[i * 4 + 2] = source[cell];
      if (gravity) rows[i * 4 + 3] = gravity[cell];
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row, width, count, gl.RGBA, gl.FLOAT, rows);
  }
  const sides = [0, 1].map(() => {
    const textures = [texture(width, height, gl.RGBA32F), texture(width, height, gl.RGBA32F), texture(width, height, gl.R32F)];
    const buffer = target(textures);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, -1]);
    gl.clearBufferfv(gl.COLOR, 2, [0, 0, 0, 0]);
    return { textures, buffer };
  });
  const pools = [];
  for (let w = width, h = height; w > 1 || h > 1; ) {
    w = Math.ceil(w / POOL);
    h = Math.ceil(h / POOL);
    const own = texture(w, h, gl.R32F);
    pools.push({ w, h, texture: own, buffer: target([own]) });
  }
  if (gl.getError() !== gl.NO_ERROR || gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return drop();

  const step = program(STEP(Boolean(voellmy)));
  const reduce = program(REDUCE);
  const bind = (list) =>
    list.forEach((entry, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, entry);
    });
  step.use();
  ['ground', 'state', 'stats', 'loss'].forEach((id, unit) => gl.uniform1i(step.at(id), unit));
  if (voellmy) gl.uniform2f(step.at('voellmy'), voellmy.mu, voellmy.xi);
  else gl.uniform1f(step.at('friction'), GRAVITY * manning * manning);
  gl.uniform1f(step.at('wetFrom'), wetFrom);
  let now = 0;

  /** Eine Textur streifenweise lesen: `take(Zelle, Daten, Index)`. */
  function read(attachment, take) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, sides[now].buffer);
    gl.readBuffer(gl.COLOR_ATTACHMENT0 + attachment);
    for (let row = 0; row < height; row += STRIP) {
      const count = Math.min(STRIP, height - row);
      gl.readPixels(0, row, width, count, gl.RGBA, gl.FLOAT, rows);
      for (let i = 0; i < width * count; i += 1) take(row * width + i, rows, i * 4);
    }
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
  }
  const check = () => {
    if (gl.isContextLost()) throw Object.assign(new Error('GPU context lost'), { code: 'gpu-lost' });
  };

  return {
    engine: 'gpu',
    name,
    step(dt, { inflow = 0, rain = 0, infiltration = 0, time = 0 } = {}) {
      step.use();
      for (const [id, value] of Object.entries({ dt, k: dt / res, inflow, rain, infiltration, time })) gl.uniform1f(step.at(id), value);
      bind([ground, ...sides[now].textures]);
      now = 1 - now;
      gl.bindFramebuffer(gl.FRAMEBUFFER, sides[now].buffer);
      gl.viewport(0, 0, width, height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    speed() {
      reduce.use();
      let from = sides[now].textures[0];
      pools.forEach((pool, i) => {
        gl.uniform1i(reduce.at('first'), i === 0 ? 1 : 0);
        bind([from]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, pool.buffer);
        gl.viewport(0, 0, pool.w, pool.h);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        from = pool.texture;
      });
      const out = new Float32Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, out);
      check();
      return out[0] < 1e37 ? out[0] : Infinity;
    },
    snapshot({ flow = false } = {}) {
      const depth = new Float32Array(width * height);
      const [east, south] = flow ? [new Float32Array(width * height), new Float32Array(width * height)] : [null, null];
      let [stored, outflow, infiltrated] = [0, 0, 0];
      read(0, (cell, data, i) => {
        depth[cell] = data[i];
        if (flow) {
          east[cell] = data[i + 1];
          south[cell] = data[i + 2];
        }
        stored += data[i];
        outflow += data[i + 3];
      });
      read(2, (_cell, data, i) => {
        infiltrated += data[i];
      });
      check();
      const area = res * res;
      return { depth, ...(flow ? { east, south } : {}), stored: stored * area, outflow: outflow * area, infiltrated: infiltrated * area, created: 0 };
    },
    result() {
      const out = { maxDepth: new Float32Array(width * height), maxSpeed: new Float32Array(width * height), maxFlow: new Float32Array(width * height), arrival: new Float32Array(width * height) };
      read(1, (cell, data, i) => {
        out.maxDepth[cell] = data[i];
        out.maxSpeed[cell] = data[i + 1];
        out.maxFlow[cell] = data[i + 2];
        out.arrival[cell] = data[i + 3];
      });
      return out;
    },
    destroy: drop,
  };
}
