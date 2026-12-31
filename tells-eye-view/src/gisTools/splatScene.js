import * as Cesium from 'cesium';
import { REACH, SUN, colorsOf, detailShare, localPositions } from './splatLayer.js';

/**
 * @file Zeichnet Splats auf dem Globus: je Punkt eine flache, ausgerichtete
 * Scheibe (elliptisches Splatting nach Zwicker et al. 2001), ohne Netz und ohne
 * Sortieren nach der Tiefe. Zwei Durchgänge:
 * 1. Deckend: der innere Teil jeder Scheibe mit genauer Tiefe je Bildpunkt.
 *    Zum Rand hin sinkt sie etwas ein, die nächste Mitte gewinnt (Schütz &
 *    Wimmer 2015). Das ergibt die geschlossene Oberfläche.
 * 2. Weich: die ganze Scheibe mit Gauss-Abfall, eingemischt nur dort, wo sie an
 *    der eben gezeichneten Oberfläche liegt. Das verwischt die Grenzen
 *    (Sichtbarkeit und Mischen getrennt, nach Botsch et al. 2005).
 *
 * Flüssig bleibt es durch Blöcke (splatModel.js): Was ausserhalb des Bilds
 * liegt, fällt weg; ein entfernter Block zeichnet nur so viele, dafür grössere
 * Scheiben, wie der Bildschirm auflöst.
 *
 * Wie die Punktwolken laufen die Scheiben im Durchgang der 3D-Kacheln, damit
 * Zeichnungen auf ihnen liegen (layers/swissSpecialFlights/pointCloudLayer.js).
 * @module gisTools/splatScene
 */

/** So weit (Anteil des Radius) reicht der deckende Teil. */
const CORE = 0.68;

const VERTEX = `
in vec2 corner;
in vec3 place;
in vec4 turn;
in vec4 size;
in vec4 color;
uniform float u_scale;
uniform float u_grow;
uniform float u_relief;
uniform float u_part;
uniform vec3 u_sun;
out vec3 v_point;
out vec3 v_way;
out vec3 v_eye;
flat out float v_radius;
flat out vec4 v_color;
mat3 gevTurn(vec4 q) {
  vec3 a = q.xyz * 2.0;
  float xx = q.x * a.x, yy = q.y * a.y, zz = q.z * a.z;
  float xy = q.x * a.y, xz = q.x * a.z, yz = q.y * a.z;
  float wx = q.w * a.x, wy = q.w * a.y, wz = q.w * a.z;
  return mat3(1.0 - yy - zz, xy + wz, xz - wy, xy - wz, 1.0 - xx - zz, yz + wx, xz + wy, yz - wx, 1.0 - xx - yy);
}
void main() {
  vec4 eye = czm_modelView * vec4(place, 1.0);
  float away = -eye.z;
  mat3 own = gevTurn(normalize(turn));
  // Nie kleiner als ein Bildpunkt, sonst entstehen Löcher und Flimmern.
  float pixel = czm_metersPerPixel(eye);
  vec3 s = size.xyz * u_scale * u_grow;
  s.xy = max(s.xy, vec2(0.8 * pixel));
  s.z = max(s.z, 0.03 * s.x);
  mat3 axes = mat3(czm_modelView) * own;
  vec3 a = axes[0] * s.x;
  vec3 b = axes[1] * s.y;
  vec3 c = axes[2] * s.z;
  // Umriss im Bild: Ellipse der auf die Bildebene projizierten Achsen.
  vec2 lean = eye.xy / eye.z;
  vec2 pa = a.xy - lean * a.z;
  vec2 pb = b.xy - lean * b.z;
  vec2 pc = c.xy - lean * c.z;
  float xx = pa.x * pa.x + pb.x * pb.x + pc.x * pc.x;
  float yy = pa.y * pa.y + pb.y * pb.y + pc.y * pc.y;
  float xy = pa.x * pa.y + pb.x * pb.y + pc.x * pc.y;
  float mid = 0.5 * (xx + yy);
  float off = length(vec2(0.5 * (xx - yy), xy));
  float l1 = mid + off;
  float l2 = max(mid - off, 0.0);
  vec2 along = off > 1e-6 * mid ? normalize(abs(xx - l2) > abs(yy - l2) ? vec2(xx - l2, xy) : vec2(xy, yy - l2)) : vec2(1.0, 0.0);
  vec2 way = (along * corner.x * sqrt(l1) + vec2(-along.y, along.x) * corner.y * sqrt(l2)) * u_part;
  vec3 q = vec3(eye.xy + way, eye.z);
  // Im System der Scheibe (Rand = 1): Abstand zur Mitte und Sehstrahl.
  vec3 d = vec3(way, 0.0);
  vec3 ray = q / away;
  vec3 inv = 1.0 / (s * s);
  v_point = vec3(dot(a, d), dot(b, d), dot(c, d)) * inv;
  v_way = vec3(dot(a, ray), dot(b, ray), dot(c, ray)) * inv;
  v_eye = q;
  v_radius = s.x;
  vec3 normal = own[2];
  float sun = clamp(dot(normal, u_sun) / u_sun.z, 0.25, 1.35);
  v_color = vec4(color.rgb * (1.0 + u_relief * size.w * (sun - 1.0)), 1.0);
  gl_Position = czm_projection * vec4(q, 1.0);
  // Hinter oder dicht vor der Kamera: weg damit.
  if (away < 0.5 * s.x + 0.1) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const FRAGMENT = `
in vec3 v_point;
in vec3 v_way;
in vec3 v_eye;
flat in float v_radius;
flat in vec4 v_color;
uniform float u_soft;
uniform float u_part;
uniform float u_front;
uniform float u_opacity;
uniform float u_split;
void main() {
  // Swipe: nur die eigene Seite der Trennlinie (geoprocessing/swipeSides.js).
  if (u_split > 1.5 || u_split * (gl_FragCoord.x - czm_splitPosition) < 0.0) discard;
  // Transparenz als feines Raster: braucht keine Reihenfolge.
  if (fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) >= u_opacity) discard;
  // Wo der Sehstrahl der Mitte am nächsten kommt.
  float t = -dot(v_point, v_way) / dot(v_way, v_way);
  vec3 near = v_point + t * v_way;
  float r2 = dot(near, near);
  if (r2 > u_part * u_part) discard;
  float depth = t - v_eye.z;
  float cover = 1.0;
  if (u_soft > 0.0) {
    cover = 0.85 * u_soft * (exp(-3.0 * r2) - 0.0498) / 0.9502;
    depth -= v_radius;
  } else depth += 0.6 * v_radius * r2;
  // Etwas vor die Karte rücken: Gelände und Google 3D weichen einige Meter ab.
  depth = max(depth - u_front, czm_currentFrustum.x * 1.0001);
#ifdef LOG_DEPTH
  czm_writeLogDepth(depth - czm_currentFrustum.x + 1.0);
#else
  vec4 clip = czm_projection * vec4(0.0, 0.0, -depth, 1.0);
  gl_FragDepth = 0.5 * clip.z / clip.w + 0.5;
#endif
  out_FragColor = vec4(czm_gammaCorrect(clamp(v_color.rgb, 0.0, 1.0)), cover);
}`;

/**
 * @param {object} options
 * @param {object} options.scene Cesium-Szene
 * @param {object} options.entry Eintrag des Ergebnis-Layers (`model`: splatModel.js, `place`, `symbology`, `opacity` …);
 *   Stil und Deckkraft werden je Bild gelesen
 * @param {() => number} [options.split] Seite bei Swipe (`swipeShaderSide`)
 * @param {string} [options.credit] Urheber der Farben
 */
export function createSplatScene({ scene, entry, split = () => 0, credit = '' }) {
  const { model: splats, place } = entry;
  const modelMatrix = Cesium.Matrix4.fromArray(place.matrix);
  const sun = Cesium.Cartesian3.fromArray(SUN);
  const own = credit ? new Cesium.Credit(credit, true) : null;
  let gpu = null;
  let failed = false;
  let destroyed = false;
  let drawn = 0;

  function build(context) {
    const { Buffer, BufferUsage, ComponentDatatype, DrawCommand, IndexDatatype, Pass, PrimitiveType, RenderState, ShaderProgram, VertexArray } = Cesium;
    if (!context.webgl2) throw new Error('WebGL 2 is required');
    const owned = [];
    const keep = (thing) => {
      owned.push(thing);
      return thing;
    };
    try {
      const positions = localPositions(splats, place);
      const buffer = (typedArray, usage = BufferUsage.STATIC_DRAW) => {
        const out = Buffer.createVertexBuffer({ context, typedArray, usage });
        // Alle Blöcke teilen die Puffer: Sie werden zusammen freigegeben, nicht mit jedem VertexArray.
        out.vertexArrayDestroyable = false;
        return keep(out);
      };
      const corners = buffer(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]));
      const indexBuffer = keep(Buffer.createIndexBuffer({ context, typedArray: new Uint16Array([0, 1, 2, 0, 2, 3]), usage: BufferUsage.STATIC_DRAW, indexDatatype: IndexDatatype.UNSIGNED_SHORT }));
      indexBuffer.vertexArrayDestroyable = false;
      const colors = colorsOf(entry);
      const placeBuffer = buffer(positions);
      const turnBuffer = buffer(splats.turn);
      const sizeBuffer = buffer(splats.size);
      const colorBuffer = buffer(colors, BufferUsage.DYNAMIC_DRAW);
      const shaderProgram = keep(ShaderProgram.fromCache({ context, vertexShaderSource: VERTEX, fragmentShaderSource: FRAGMENT, attributeLocations: { corner: 0, place: 1, turn: 2, size: 3, color: 4 } }));
      // Jetzt übersetzen: Ein Fehler hier hält die Szene nicht an.
      void shaderProgram.allUniforms;
      const solid = RenderState.fromCache({ depthTest: { enabled: true, func: Cesium.DepthFunction.LESS_OR_EQUAL }, depthMask: true, cull: { enabled: false }, stencilTest: Cesium.StencilConstants.setCesium3DTileBit(), stencilMask: Cesium.StencilConstants.CESIUM_3D_TILE_MASK });
      const veil = RenderState.fromCache({ depthTest: { enabled: true, func: Cesium.DepthFunction.LESS_OR_EQUAL }, depthMask: false, cull: { enabled: false }, blending: Cesium.BlendingState.ALPHA_BLEND });
      const biggest = splats.sizeUnit * 65535 * REACH;
      const blocks = [];
      for (let b = 0; b + 1 < splats.starts.length; b += 1) {
        const [first, end] = [splats.starts[b], splats.starts[b + 1]];
        const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        for (let o = first * 3; o < end * 3; o += 1) {
          const axis = o % 3;
          if (positions[o] < box[axis]) box[axis] = positions[o];
          if (positions[o] > box[axis + 3]) box[axis + 3] = positions[o];
        }
        const sphere = Cesium.BoundingSphere.fromCornerPoints(new Cesium.Cartesian3(...box.slice(0, 3)), new Cesium.Cartesian3(...box.slice(3)));
        Cesium.BoundingSphere.transform(sphere, modelMatrix, sphere);
        sphere.radius += 3 * biggest;
        const part = (index, vertexBuffer, componentsPerAttribute, componentDatatype, bytes, normalize) => ({ index, vertexBuffer, componentsPerAttribute, componentDatatype, normalize, offsetInBytes: first * bytes, strideInBytes: bytes, instanceDivisor: 1 });
        const vertexArray = keep(
          new VertexArray({
            context,
            attributes: [
              { index: 0, vertexBuffer: corners, componentsPerAttribute: 2, componentDatatype: ComponentDatatype.FLOAT },
              part(1, placeBuffer, 3, ComponentDatatype.FLOAT, 12, false),
              part(2, turnBuffer, 4, ComponentDatatype.SHORT, 8, true),
              part(3, sizeBuffer, 4, ComponentDatatype.UNSIGNED_SHORT, 8, true),
              part(4, colorBuffer, 4, ComponentDatatype.UNSIGNED_BYTE, 4, true),
            ],
            indexBuffer,
          }),
        );
        const block = { count: end - first, sphere, grow: 1, commands: [] };
        const uniforms = {
          u_scale: () => biggest * entry.symbology.size,
          u_grow: () => block.grow,
          u_relief: () => entry.symbology.relief,
          u_front: () => entry.symbology.front,
          u_opacity: () => entry.opacity,
          u_split: split,
          u_sun: () => sun,
        };
        const command = (renderState, more) => new DrawCommand({ boundingVolume: sphere, modelMatrix, primitiveType: PrimitiveType.TRIANGLES, owner: api, vertexArray, shaderProgram, renderState, pass: Pass.CESIUM_3D_TILE, instanceCount: block.count, uniformMap: { ...uniforms, ...more } });
        block.commands = [command(solid, { u_soft: () => 0, u_part: () => CORE }), command(veil, { u_soft: () => entry.symbology.soft, u_part: () => 1 })];
        blocks.push(block);
      }
      return { owned, blocks, colorBuffer, colors };
    } catch (error) {
      for (const thing of owned.reverse()) if (!thing.isDestroyed?.()) thing.destroy();
      throw error;
    }
  }

  const api = {
    /** Cesium-Primitive. */
    update(frameState) {
      if (failed || !entry.visible || frameState.mode !== Cesium.SceneMode.SCENE3D || !frameState.passes.render) return;
      try {
        gpu ??= build(frameState.context);
        const colors = colorsOf(entry);
        if (gpu.colors !== colors) {
          gpu.colorBuffer.copyFromArrayView(colors);
          gpu.colors = colors;
        }
      } catch (error) {
        failed = true;
        console.warn('[Splatting] not available:', error);
        return;
      }
      const { camera, context, commandList } = frameState;
      const slope = camera.frustum.sseDenominator;
      drawn = 0;
      for (const block of gpu.blocks) {
        // Meter je Bildpunkt an der nächsten Stelle des Blocks.
        const away = Math.max(1, Cesium.Cartesian3.distance(camera.positionWC, block.sphere.center) - block.sphere.radius);
        const share = slope > 0 ? detailShare(splats.spacing, (away * slope) / context.drawingBufferHeight) : 1;
        const count = Math.ceil(block.count * share);
        block.grow = 1 / Math.sqrt(count / block.count);
        for (const command of block.commands) command.instanceCount = count;
        drawn += count;
      }
      for (const { commands } of gpu.blocks) commandList.push(commands[0]);
      if (entry.symbology.soft > 0) for (const { commands } of gpu.blocks) commandList.push(commands[1]);
      if (own) frameState.creditDisplay?.addCreditToNextFrame(own);
    },
    isDestroyed: () => destroyed,
    destroy() {
      if (destroyed) return undefined;
      destroyed = true;
      for (const thing of gpu?.owned.reverse() ?? []) if (!thing.isDestroyed?.()) thing.destroy();
      gpu = null;
      return undefined;
    },
  };
  scene.primitives.add(api);
  return {
    get failed() {
      return failed;
    },
    /** Scheiben im letzten Bild (alle Blöcke, auch ausserhalb des Ausschnitts). */
    get drawn() {
      return drawn;
    },
    remove() {
      // Entfernen zerstört das Primitive.
      if (!scene.isDestroyed?.()) scene.primitives.remove(api);
      else api.destroy();
    },
  };
}
